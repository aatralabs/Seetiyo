// Titles a named source states have a Tamil dub: evidence for dub detection (dub-detector.js),
// mostly for what the public list (dub-list.js) hardly covers: anime, cartoons and Indian series.
//
// Three sources. AniLumi (https://anilumi.in/hindi-dub, CC BY 4.0) lists the official Indian dubs
// of anime with the platform that has each; its file is read at every dub run. checked-dubs.json
// holds titles checked one by one, each with who states the dub and a link to it. A few there say
// the opposite (dub: false): a service's own show whose page lists its audio languages without
// Tamil. censor-dubs.json holds the Indian films that India's film censor board certified in
// Tamil too, made by scripts/censor-dubs.mjs (ODbL). A title none of them names keeps the
// evidence or the estimate it has.
//
// AniLumi names its anime by title, without a TMDB id, so each is searched on TMDB until it is
// found, and only a certain match counts (matchAnime): a wrong one would make a dub of another
// show. A file that can't be read, or has suddenly lost half its anime, changes nothing: what
// was read last stays in use.

import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { appSettings } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { titleId } from '../helpers.js'
import { dubListEnabled } from './dub-list.js'
import censor from './censor-dubs.json' with { type: 'json' }
import checked from './checked-dubs.json' with { type: 'json' }

const ANIME_URL = 'https://raw.githubusercontent.com/lariyaharsh88/indian-anime-dubs/HEAD/data/dubs.json'
const ANIME_SOURCE = 'AniLumi'
const CENSOR_BOARD = 'India’s film censor board'
const SETTING_KEY = 'anime_dubs'
const TIMEOUT_MS = 30_000
// It held 105 Tamil dubs in December 2026: far fewer means a broken file, not a shorter list
const MIN_ANIME = 50
const FAILS_BEFORE_STOP = 5
const TMDB_ANIMATION = 16
// TMDB has empty second entries of some shows, with the very same name
const MIN_VOTES = 3
// How many times the votes of the next one make the better known of two with one name certain
const FAR_BETTER_KNOWN = 5

// title id → what was found: { stated_dub: who states it } or { no_tamil_audio: who has it without }.
// Of two that state a dub, the one checked by hand is named.
export const CHECKED_DUBS = new Map([
  ...censor.dubs.map(({ id }) => [titleId('movie', id), { stated_dub: CENSOR_BOARD }]),
  ...checked.map(({ type, id, source, dub }) => [titleId(type, id), dub === false ? { no_tamil_audio: source } : { stated_dub: source }]),
])

// The Tamil dubs in AniLumi's file: Map its name for the anime → { names, year }. A name can end
// in the year that tells two series apart (doraemon-2005). Left out is a row whose dub is only of
// another series than the one it is named after: "Crunchyroll (Trigun Stargaze (2026) only)".
export function officialAnimeDubs(data) {
  const dubs = new Map()
  for (const row of Array.isArray(data) ? data : []) {
    if (row?.language !== 'Tamil' || row.status !== 'official_dub' || !row.title || !row.anime_slug) continue
    if (/\bonly\)/i.test(row.platforms || '')) continue
    const [, slug, year] = /^(.*?)(?:-((?:19|20)\d\d))?$/.exec(row.anime_slug)
    dubs.set(row.anime_slug, { names: [row.title, slug.replaceAll('-', ' ')], year: Number(year) || null })
  }
  return dubs
}

const fold = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '')

// The anime of these names on TMDB: 's<id>' a series, 'f<id>' a film, or null when it isn't
// certain. Certain is: exactly one of the names, and the only such anime or by far the better
// known; or, when TMDB calls it something else, the first result for two different names.
export async function matchAnime(client, { names, year }) {
  const wanted = new Set(names.map(fold))
  const firsts = new Map()
  for (const name of names) {
    const results = [
      ...(await client.searchSeries(name)).map((one) => ({ ...one, key: `s${one.id}` })),
      ...(await client.searchMovie(name)).map((one) => ({ ...one, key: `f${one.id}` })),
    ].filter((one) => one.genre_ids?.includes(TMDB_ANIMATION) && one.vote_count >= MIN_VOTES
      && (!year || Math.abs(Number((one.first_air_date || one.release_date || '').slice(0, 4)) - year) <= 1))
    const [best, next] = results
      .filter((one) => [one.name, one.original_name, one.title, one.original_title].some((title) => title && wanted.has(fold(title))))
      .sort((a, b) => b.vote_count - a.vote_count)
    if (best) return !next || best.vote_count >= FAR_BETTER_KNOWN * next.vote_count ? best.key : null
    firsts.set(fold(name), results[0]?.key)
  }
  const [first, ...others] = firsts.values()
  return first && others.length > 0 && others.every((key) => key === first) ? first : null
}

async function fetchAnime(fetchImpl = fetch) {
  const response = await fetchImpl(ANIME_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return response.json()
}

// What is kept, as JSON in app_settings: { AniLumi's name: 's<TMDB id>' or 'f<TMDB id>' }
async function readStored() {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, SETTING_KEY)).limit(1)
  return row ? JSON.parse(row.value) : {}
}

const statedBy = (found, checkedDubs) => new Map([
  ...checkedDubs,
  ...Object.values(found).map((key) => [titleId(key[0] === 's' ? 'tv' : 'movie', Number(key.slice(1))), { stated_dub: ANIME_SOURCE }]),
])

// Reads AniLumi's file and looks up the anime in it not found yet. stated: Map title id → its
// signal (as CHECKED_DUBS), the checked titles included.
export async function updateStatedDubs({ client, readAnime = fetchAnime, checked: checkedDubs = CHECKED_DUBS, log = console }) {
  const known = await readStored()
  const stats = { anime_dubs: 0, anime_found: Object.keys(known).length, anime_problem: null }
  let dubs
  try {
    dubs = officialAnimeDubs(await readAnime())
    if (dubs.size < MIN_ANIME || dubs.size < Object.keys(known).length / 2) throw new Error(`only ${dubs.size} Tamil dubs in it`)
  } catch (error) {
    stats.anime_problem = `AniLumi's list of anime dubs could not be read (${errorMessage(error)})`
    log.warn?.(`[dubs] ${stats.anime_problem}; the last one read stays in use`)
    return { stated: statedBy(known, checkedDubs), stats }
  }

  const found = Object.fromEntries(Object.entries(known).filter(([name]) => dubs.has(name)))
  let failed = 0
  let failsInARow = 0
  for (const [name, dub] of dubs) {
    if (name in found) continue
    try {
      const key = await matchAnime(client, dub)
      failsInARow = 0
      if (key) found[name] = key
    } catch (error) {
      failed++
      log.warn?.(`[dubs] looking up the anime ${name} failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP) break
    }
  }
  if (failed > 0) stats.anime_problem = `${failed} anime of AniLumi's list could not be looked up`
  stats.anime_dubs = dubs.size
  stats.anime_found = Object.keys(found).length
  const value = JSON.stringify(found)
  await db.insert(appSettings).values({ key: SETTING_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } })
  return { stated: statedBy(found, checkedDubs), stats }
}

// What the sources say of a title, {} for one none of them names
export function statedSignal(stated, mediaType, tmdbId) {
  return stated?.get(titleId(mediaType, tmdbId)) ?? {}
}

// The same for one title, from what was read last (a title opened outside the daily run): as a
// column of a read, and the signal of a title that column gives
export const statedColumn = sql`(SELECT value FROM app_settings WHERE key = ${SETTING_KEY})`
export function storedStatedSignal(mediaType, tmdbId, stored) {
  if (!dubListEnabled()) return {}
  return statedSignal(statedBy(stored ? JSON.parse(stored) : {}, CHECKED_DUBS), mediaType, tmdbId)
}
