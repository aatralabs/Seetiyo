// What this server tells search engines, once it lets them list it (SEARCH_INDEXING, src/api/http.js):
// the pages they may list, which /sitemap.xml names (src/api/pages-routes.js), and which of those
// changed, by IndexNow (https://www.indexnow.org): one message to its shared address reaches
// Bing, Yandex and the others that take part. Google does not, and reads the sitemap.
// Too busy, the same message goes to one of the others, which passes it on to all of them too.
//
// IndexNow is for what was just added, changed or removed, never for a whole site again and
// again. So the first message names the main pages and the lists, and from then on only: the page
// of a dub that came or went, a list whose number of titles changed, and /new and /dub-check when
// other titles are new on them. Older dubs are for the sitemap.
//
// Asked every hour (src/server.js, src/cloudflare.js), it speaks twice a day at most, two hours after
// the times of the updates, when they have ended. Unreachable, it tries again the next hour;
// refused, the next time. What changed meanwhile is not lost: it is worked out from what the
// search engines were last told, kept in app_settings. The day of each change is kept with it, for
// the sitemap (changeDays): a page has a day there only once this server saw it change.
//
// Only addresses of pages everyone may read are sent, never anything about a person or a link. A
// server without an https PUBLIC_URL sends nothing, nor does one with INDEXNOW=off.

import { createHash, randomBytes } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { newOnStreaming } from '../catalog/browse.js'
import { dubLists, listedDubs } from '../catalog/dub-check.js'
import { errorMessage } from '../db/health.js'
import { db } from '../db/index.js'
import { appSettings } from '../db/schema.js'
import { isoDate } from '../helpers.js'
import { lastUpdateTime } from '../worker/update-times.js'
import { answerPath, DUB_CHECK_PATH, listPath, namedLists } from './dub-check-page.js'
import { isLocalHost, searchIndexing } from './http.js'

export const INDEXED_PAGES = ['/', '/new', DUB_CHECK_PATH, '/configure', '/collections', '/help']

// The shared address first, then two that take part. The first counts the messages of everyone who
// sends from the same address, so a server that shares its own with many others, as in a cloud,
// can be told 429 (too many requests) at its very first.
const ADDRESSES = ['https://api.indexnow.org/indexnow', 'https://searchadvisor.naver.com/indexnow', 'https://indexnow.yep.com/indexnow']
const MOST = 10_000 // addresses in one message; there are never as many changes in half a day
const AFTER_UPDATE_MS = 2 * 60 * 60_000
const KEY_SETTING = 'indexnow_key'
const TOLD_SETTING = 'indexnow'

// This server's address when it may tell search engines about itself, else null
function toldAddress() {
  if (!searchIndexing() || String(process.env.INDEXNOW || 'on').trim().toLowerCase() === 'off') return null
  try {
    const url = new URL(process.env.PUBLIC_URL)
    return url.protocol === 'https:' && !isLocalHost(url.hostname) ? url.href.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

// ============ The key ============
// Shows that a message comes from this server: the search engines find it at /<key>.txt. Made
// once and kept in app_settings; it opens nothing else.

let key = null
async function indexNowKey() {
  if (key) return key
  await db.insert(appSettings).values({ key: KEY_SETTING, value: randomBytes(16).toString('hex') }).onConflictDoNothing()
  key = (await settings()).get(KEY_SETTING)
  return key
}
export const isIndexNowKey = async (name) => toldAddress() !== null && name === await indexNowKey()

async function settings() {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, [KEY_SETTING, TOLD_SETTING]))
  return new Map(rows.map((row) => [row.key, row.value]))
}

// ============ What changed ============

// What the search engines at this address were last told, or null: { base, at, said, known, changed }.
// at: when; said: who answered what; known: what they know (pagesNow), null when the first message was refused;
// changed: { path: the day it last changed }, of the pages seen to change since
const lastTold = (value, base) => {
  const told = JSON.parse(value ?? 'null')
  return told?.base === base ? told : null
}

// { path: 'YYYY-MM-DD' }: the days of the pages that this server saw change
export async function changeDays() {
  const base = toldAddress()
  return base ? lastTold((await settings()).get(TOLD_SETTING), base)?.changed ?? {} : {}
}

const marked = (titles) => createHash('sha256').update(titles.map((title) => `${title.type}:${title.tmdb_id}`).join()).digest('hex').slice(0, 12)

// What the pages show now, short enough to keep: { movie, tv: the TMDB ids of the dubs that have
// a page, pages: { path: something that changes when the page does } }
async function pagesNow() {
  const [dubs, lists, recent] = await Promise.all([listedDubs(), dubLists(), newOnStreaming('ta')])
  return {
    movie: dubs.movie,
    tv: dubs.tv,
    pages: {
      '/new': marked([...recent.original, ...recent.dubbed]),
      [DUB_CHECK_PATH]: marked(recent.dubbed.filter((title) => title.stated)),
      ...Object.fromEntries(namedLists(lists).map((list) => [listPath(list), list.count])),
    },
  }
}

// The paths to tell of, given what the search engines know (null: nothing yet)
function changedPaths(known, now) {
  if (!known) return [...new Set([...INDEXED_PAGES, ...Object.keys(now.pages)])]
  const paths = Object.keys({ ...now.pages, ...known.pages }).filter((path) => known.pages[path] !== now.pages[path])
  for (const type of ['movie', 'tv']) {
    const [before, after] = [new Set(known[type]), new Set(now[type])]
    for (const id of new Set([...known[type], ...now[type]])) if (before.has(id) !== after.has(id)) paths.push(answerPath(type, id))
  }
  return paths
}

// The days of the changes, with those told of now; without those of pages that are gone
function daysAfter(changed, paths, pages, day) {
  const there = new Set([...Object.keys(pages.pages), ...['movie', 'tv'].flatMap((type) => pages[type].map((id) => answerPath(type, id)))])
  return Object.fromEntries(Object.entries({ ...changed, ...Object.fromEntries(paths.map((path) => [path, day])) }).filter(([path]) => there.has(path)))
}

// { status, said }: what one address answered, with the reason when it refused; status 0 when it
// could not be reached
async function post(address, body, fetchImpl) {
  const { hostname } = new URL(address)
  try {
    const response = await fetchImpl(address, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'Seetiyo' },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    const reason = response.ok ? '' : (await response.text()).replace(/\s+/g, ' ').slice(0, 300)
    return { status: response.status, said: `${hostname}: ${response.status} ${reason}`.trim() }
  } catch (error) {
    return { status: 0, said: `${hostname}: ${errorMessage(error)}` }
  }
}

// { taken, said, again }: whether they took it, who answered what and, when they did not take it,
// whether to try again in an hour. Only an address that is too busy sends us to the next.
async function send(base, paths, fetchImpl) {
  const ownKey = await indexNowKey()
  const body = JSON.stringify({ host: new URL(base).host, key: ownKey, keyLocation: `${base}/${ownKey}.txt`, urlList: paths.slice(0, MOST).map((path) => base + path) })
  const said = []
  let status
  for (const address of ADDRESSES) {
    const answer = await post(address, body, fetchImpl)
    status = answer.status
    said.push(answer.said)
    if (status !== 429) break
  }
  return { taken: status >= 200 && status < 300, said: said.join('; '), again: status === 0 || status >= 500 }
}

// Tells the search engines what changed, when it is time to. Returns how many pages it told of; it
// never throws, as nothing else waits for it.
export async function tellSearchEngines({ now = new Date(), fetchImpl = fetch, log = console } = {}) {
  const base = toldAddress()
  if (!base) return 0
  try {
    const told = lastTold((await settings()).get(TOLD_SETTING), base)
    const due = lastUpdateTime('sync', new Date(now.getTime() - AFTER_UPDATE_MS)).getTime() + AFTER_UPDATE_MS
    if (told && new Date(told.at).getTime() >= due) return 0

    const pages = await pagesNow()
    const paths = changedPaths(told?.known ?? null, pages)
    const { taken, said, again } = paths.length ? await send(base, paths, fetchImpl) : { taken: true, said: told.said }
    if (!taken) log.warn(`[indexnow] ${paths.length} pages not sent: ${said}`)
    if (again) return 0
    // the first message says what is there, not what changed
    const changed = told?.changed ?? {}
    const value = JSON.stringify({
      base, at: now.toISOString(), said,
      known: taken ? pages : told?.known ?? null,
      changed: taken && told?.known ? daysAfter(changed, paths, pages, isoDate(now)) : changed,
    })
    await db.insert(appSettings).values({ key: TOLD_SETTING, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } })
    if (!taken) return 0
    if (paths.length) log.log(`[indexnow] told search engines of ${paths.length} pages`)
    return paths.length
  } catch (error) {
    log.warn(`[indexnow] nothing sent: ${errorMessage(error)}`)
    return 0
  }
}
