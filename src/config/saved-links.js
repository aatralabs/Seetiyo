// Saved links: settings kept on the server behind an install link that never changes
// (docs/configure.md). A saved link looks like https://host/s1.<id>/manifest.json.
//
// The settings are kept in the saved_links table, sealed with the config secret exactly as an
// install link's token is (sealConfig), so a copy of the database alone shows no keys.
// Reading them takes only the link: that is how the apps use it. Changing them, deleting
// them, or seeing the keys again takes the link's edit code, which the server never keeps
// and cannot show again.
//
// Two kinds of edit code:
// - one the server made (five random words, 51 bits): it also finds its link on its own, through a keyed
//   hash of it (code_key), since nobody can guess it;
// - one the person chose: it works only together with the link, as a chosen code can be
//   guessed, and a guessed code must never open someone's settings by itself.
//
// How each is kept (edit_hash), so that a copy of the database alone cannot be checked
// against guesses, and checking a code takes the server well under a millisecond:
// - "m1$<keyed hash>", a code the server made: an HMAC with a key from the config secret.
//   Being random, it needs nothing slower.
// - "o2$<keyed hash of its proof>", a code the person chose: it may be guessed, and may be one
//   they use elsewhere, so it is first made into a proof that is slow to work out (PBKDF2,
//   600,000 rounds, salted with the link). The setup page works the proof out in the browser
//   (public/configure/codes.js) and sends it in place of the code; given the code itself,
//   the server works it out.
//
// The collections link Nuvio on a TV imports from, /collections/<collections id>.json, has an
// id of its own: it holds no keys and does not give the install link away.

import { createHash, createHmac, pbkdf2, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { Buffer } from 'node:buffer'
import { eq, and, sql } from 'drizzle-orm'
import { db, latestOnly } from '../db/index.js'
import { savedLinks } from '../db/schema.js'
import { sharedVersion } from '../db/shared-version.js'
import { sealConfig, openConfig, SAVED_PREFIX } from './user-config.js'
import { getConfigSecret } from './secret.js'
import { background, purgeCached, ON_CLOUDFLARE } from '../runtime.js'
import { isoDate, TtlCache } from '../helpers.js'
import '../../public/configure/words.js'

const pbkdf2Async = promisify(pbkdf2)

export const LINK_ID_REGEX = /^[A-Za-z0-9_-]{22}$/
const COLLECTIONS_ID_REGEX = /^[A-Za-z0-9_-]{16}$/

// ============ Edit codes ============
// Five words picked at random from 1,206 short, everyday ones (public/configure/words.js), so a
// person can remember it: mango-tiger-crisp-ocean-plank, 51 bits. Guesses are limited by the
// rate limits, and a copy of the database alone cannot be checked against them (the keyed
// hash). Typing is forgiving: capitals, spaces, dashes or other signs between the words.
export const EDIT_WORDS = globalThis.SeetiyoWords.split(' ')
const WORD_SET = new Set(EDIT_WORDS)
const CODE_WORDS = 5

export function newEditCode() {
  return Array.from({ length: CODE_WORDS }, () => EDIT_WORDS[randomInt(EDIT_WORDS.length)]).join('-')
}

// The code as typed, made canonical (words between dashes, in small letters), or null when it
// cannot be a code the server made
export function cleanEditCode(input) {
  if (typeof input !== 'string' || input.length > 80) return null
  const words = input.toLowerCase().split(/[^a-z]+/).filter(Boolean)
  if (words.length !== CODE_WORDS || !words.every((word) => WORD_SET.has(word))) return null
  return words.join('-')
}

// A code the person chooses: 8 to 40 characters, any letters, digits or signs. Capital letters
// and extra spaces do not matter, so it is kept as typed but compared in small letters.
export const OWN_CODE_MIN = 8
export const OWN_CODE_MAX = 40

export function ownCanonical(input) {
  if (typeof input !== 'string' || input.length > 200) return ''
  return input.normalize('NFC').replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

// The chosen code made canonical, or null when it does not keep to the rules
export function cleanOwnCode(input) {
  const code = ownCanonical(input)
  const length = Array.from(code).length
  if (length < OWN_CODE_MIN || length > OWN_CODE_MAX) return null
  if (new Set(code).size === 1) return null
  // one that reads as a code the server made would be taken for one
  if (cleanEditCode(code)) return null
  return code
}

// The proof of a chosen code, as base64url: PBKDF2-SHA256 of the code made canonical, salted
// with the link. The setup page works out the same (public/configure/codes.js).
const OWN_PROOF_ROUNDS = 600_000
export const PROOF_REGEX = /^[A-Za-z0-9_-]{43}$/
// The server works a proof out only for a page that cannot (opened over plain http, with no Web
// Crypto), and never on Cloudflare: there it would take far more than a request's 10 ms of
// computing, and every page is on https. On Node two at most are worked out at once, so a run
// of them never ties up the threads the rest of the server needs.
export const SERVER_WORKS_PROOFS = !ON_CLOUDFLARE
const PROOFS_AT_ONCE = 2
let proofsRunning = 0
const proofsWaiting = []
export async function ownCodeProof(code, linkId) {
  if (proofsRunning >= PROOFS_AT_ONCE) await new Promise((resolve) => proofsWaiting.push(resolve))
  proofsRunning++
  try {
    return (await pbkdf2Async(ownCanonical(code), `seetiyo-own-code:${linkId}`, OWN_PROOF_ROUNDS, 32, 'sha256')).toString('base64url')
  } finally {
    proofsRunning--
    proofsWaiting.shift()?.()
  }
}

// An HMAC with a key from the config secret, one key for each use
async function keyedHash(use, text) {
  const key = createHash('sha256').update(`seetiyo-${use}:${await getConfigSecret()}`).digest()
  return createHmac('sha256', key).update(text).digest('base64url')
}

// What a code the server made finds its link by (code_key)
const codeKey = (code) => keyedHash('edit-code', code)
// What each kind of code is checked by (edit_hash)
const madeHash = async (code) => `m1$${await keyedHash('edit-hash', code)}`
const ownHash = async (proof) => `o2$${await keyedHash('edit-hash', proof)}`
const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const isOwnHash = (stored) => String(stored).startsWith('o2$')

// Whether what was given opens a link whose code is kept as stored: 'ok'; 'wrong', a code of
// the link's kind that is not its code; or 'unfit', something that cannot be a code of its
// kind (a made code's link given only a proof, or a link kept the way of an older version),
// which is no guess at the code and is not counted; or 'needs-proof', a chosen code given as
// text where the server does not work proofs out (SERVER_WORKS_PROOFS), not counted either.
// given: { code, proof }, the code as typed and, for a chosen code, its proof (either may be
// missing). Without a proof the server works it out from the code.
export async function checkEditCode(linkId, given, stored) {
  const kind = String(stored).split('$')[0]
  if (kind === 'm1') {
    const code = cleanEditCode(given?.code)
    if (!code) return 'unfit'
    return sameText(await madeHash(code), stored) ? 'ok' : 'wrong'
  }
  if (kind === 'o2') {
    let proof = typeof given?.proof === 'string' && PROOF_REGEX.test(given.proof) ? given.proof : null
    if (!proof && cleanOwnCode(given?.code)) {
      if (!SERVER_WORKS_PROOFS) return 'needs-proof'
      proof = await ownCodeProof(given.code, linkId)
    }
    if (!proof) return 'unfit'
    return sameText(await ownHash(proof), stored) ? 'ok' : 'wrong'
  }
  return 'unfit'
}

// ============ The settings behind a link, kept a minute ============
// Every request an app makes with the link reads them; a save or a delete forgets them at once.
const CACHE_TTL_MS = 60_000
const cache = new TtlCache(CACHE_TTL_MS, 2000) // id -> { config, collectionsId } | null

export function clearSavedLinkCache(id = null) {
  if (id === null) cache.clear()
  else cache.delete(id)
}

// { config, collectionsId } behind a link, or null: no such link, or settings that cannot be
// opened (the server's secret changed). latest: as last saved, never from memory, for the link's
// setup page and for everything on Cloudflare (see the user routes in src/api/index.js), and with
// the version of what links share there (sharedVersion, src/db/shared-version.js); else up to a
// minute old
export async function readSavedLink(id, { latest = false } = {}) {
  if (!LINK_ID_REGEX.test(String(id))) return null
  const hit = latest ? undefined : cache.get(id)
  if (hit !== undefined) return hit
  const [row] = await db.select({ settings: savedLinks.settings, collectionsId: savedLinks.collections_id, usedToday: sql`${savedLinks.used_on} IS NOT DISTINCT FROM current_date`, ...(latest ? { sharedVersion } : {}) }).from(savedLinks)
    .where(latest ? and(eq(savedLinks.id, id), latestOnly) : eq(savedLinks.id, id)).limit(1)
  if (row?.usedToday) rememberUsed(id) // noted already, perhaps by another copy of the server
  const config = row ? openConfig(row.settings, await getConfigSecret()) : null
  return cache.set(id, config ? { config, collectionsId: row.collectionsId, sharedVersion: row.sharedVersion } : null)
}

// The settings behind a collections link, or null
export async function readSavedCollections(collectionsId) {
  if (!COLLECTIONS_ID_REGEX.test(String(collectionsId))) return null
  const [row] = await db.select({ settings: savedLinks.settings }).from(savedLinks).where(and(eq(savedLinks.collections_id, collectionsId), latestOnly)).limit(1)
  return row ? openConfig(row.settings, await getConfigSecret()) : null
}

// ============ Making, opening, changing and deleting a link ============

// A new saved link: { id, collectionsId, editCode }
export async function createSavedLink(config) {
  const editCode = newEditCode()
  const values = {
    id: randomBytes(16).toString('base64url'),
    collections_id: randomBytes(12).toString('base64url'),
    settings: sealConfig(config, await getConfigSecret()),
    edit_hash: await madeHash(editCode),
    code_key: await codeKey(editCode),
  }
  await db.insert(savedLinks).values(values)
  clearSavedLinkCache(values.id)
  return { id: values.id, collectionsId: values.collections_id, editCode }
}

// Checks the edit code of a link: { status: 'ok', config, collectionsId, code, own }, or
// { status } 'missing' (no such link, or settings that cannot be opened), 'wrong' (a code of
// its kind that is not its code) or 'unfit' (checkEditCode). given: { code, proof }.
// code: the code as the page shows it (mango-tiger-crisp-ocean-plank, or a chosen one in small letters;
// null for a chosen one given only as its proof); own: whether the person chose it.
export async function openSavedLink(id, given) {
  if (!LINK_ID_REGEX.test(String(id))) return { status: 'missing' }
  const [row] = await db.select().from(savedLinks).where(and(eq(savedLinks.id, id), latestOnly)).limit(1)
  if (!row) return { status: 'missing' }
  const checked = await checkEditCode(id, given, row.edit_hash)
  if (checked !== 'ok') return { status: checked }
  const config = openConfig(row.settings, await getConfigSecret())
  if (!config) return { status: 'missing' }
  const own = isOwnHash(row.edit_hash)
  const typedOwn = cleanOwnCode(given.code) ? ownCanonical(given.code) : null
  return { status: 'ok', config, collectionsId: row.collections_id, own, code: own ? typedOwn : cleanEditCode(given.code) }
}

// The link a code the server made belongs to: its id, or null (no such code, or a code that
// cannot be one the server made). A chosen code never finds a link.
export async function findSavedLinkByCode(editCode) {
  const code = cleanEditCode(editCode)
  if (!code) return null
  const [row] = await db.select({ id: savedLinks.id, editHash: savedLinks.edit_hash }).from(savedLinks).where(and(eq(savedLinks.code_key, await codeKey(code)), latestOnly)).limit(1)
  return row && (await checkEditCode(row.id, { code }, row.editHash)) === 'ok' ? row.id : null
}

// A new edit code for a link whose code was checked (openSavedLink); the old one stops working.
// ownProof: the proof of the code the person chose (ownCodeProof), or null for a new one from
// the server. Returns the server's code as the page shows it, or null for a chosen one.
export async function changeEditCode(id, ownProof = null) {
  if (ownProof) {
    await db.update(savedLinks).set({ edit_hash: await ownHash(ownProof), code_key: null, updated_at: sql`now()` }).where(eq(savedLinks.id, id))
    return null
  }
  const code = newEditCode()
  await db.update(savedLinks).set({ edit_hash: await madeHash(code), code_key: await codeKey(code), updated_at: sql`now()` }).where(eq(savedLinks.id, id))
  return code
}

// Saves new settings behind a link whose edit code was checked (openSavedLink)
export async function updateSavedLink(id, config) {
  const [row] = await db.update(savedLinks).set({ settings: sealConfig(config, await getConfigSecret()), updated_at: sql`now()` })
    .where(eq(savedLinks.id, id)).returning({ collectionsId: savedLinks.collections_id })
  clearSavedLinkCache(id)
  if (row) await forgetKeptAnswers(id, row.collectionsId)
}

export async function deleteSavedLink(id) {
  const [row] = await db.delete(savedLinks).where(eq(savedLinks.id, id)).returning({ collectionsId: savedLinks.collections_id })
  clearSavedLinkCache(id)
  if (row) await forgetKeptAnswers(id, row.collectionsId)
}

// On Cloudflare, the cache in front of the Worker keeps a link's manifest, rows, details and
// collections for up to a few hours: after a save or a delete, they are cleared so that the
// apps get the change at their next start. Should that fail (Cloudflare allows a few clearings
// a minute), the kept answers run out by themselves; the save itself has been made.
async function forgetKeptAnswers(id, collectionsId) {
  try {
    await purgeCached([`/${SAVED_PREFIX}${id}/`, `/collections/${collectionsId}.json`])
  } catch (error) {
    console.warn(`[saved-links] kept answers not cleared: ${error.message}`)
  }
}

// ============ The day a link was last used ============
// Written once a day per link at most, without holding up the app's request: for the server
// owner, to see which links are in use (and remove the ones nobody uses).
const usedToday = new Map() // id -> 'YYYY-MM-DD'
const USED_MAX = 20000

function rememberUsed(id) {
  if (usedToday.size >= USED_MAX) usedToday.clear()
  usedToday.set(id, isoDate())
}

export function markSavedLinkUsed(id) {
  if (usedToday.get(id) === isoDate()) return
  rememberUsed(id)
  background(db.update(savedLinks).set({ used_on: sql`current_date` })
    .where(and(eq(savedLinks.id, id), sql`${savedLinks.used_on} IS DISTINCT FROM current_date`))
    .catch((error) => {
      usedToday.delete(id)
      console.warn(`[saved-links] could not note a link as used: ${error.message}`)
    }))
}

// ============ For the server's owner (the owner page) ============
// A link is unused when no app has asked for it for six months, or none ever has and it is a
// month old. Its edit date counts too: someone changing their settings is using the link.
const UNUSED = sql`((${savedLinks.used_on} IS NOT NULL AND ${savedLinks.used_on} < current_date - 182 AND ${savedLinks.updated_at} < now() - interval '182 days')
  OR (${savedLinks.used_on} IS NULL AND ${savedLinks.updated_at} < now() - interval '30 days'))`

// { total, week, month, never, unused }: used in the last 7 and 30 days, never used, unused
export async function savedLinkCounts() {
  const [row] = await db.select({
    total: sql`count(*)::int`,
    week: sql`(count(*) FILTER (WHERE ${savedLinks.used_on} > current_date - 7))::int`,
    month: sql`(count(*) FILTER (WHERE ${savedLinks.used_on} > current_date - 30))::int`,
    never: sql`(count(*) FILTER (WHERE ${savedLinks.used_on} IS NULL))::int`,
    unused: sql`(count(*) FILTER (WHERE ${UNUSED}))::int`,
  }).from(savedLinks)
  return row
}

// Deletes the unused links; returns how many
export async function deleteUnusedSavedLinks() {
  const deleted = await db.delete(savedLinks).where(UNUSED).returning({ id: savedLinks.id })
  clearSavedLinkCache()
  return deleted.length
}
