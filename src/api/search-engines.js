// What this server tells search engines, once it lets them list it (SEARCH_INDEXING, src/api/http.js):
// the pages they may list, which /sitemap.xml names (src/api/pages-routes.js), and which of those
// changed, by IndexNow (https://www.indexnow.org): one message to its shared address reaches
// Bing, Yandex and the others that take part. Google does not, and reads the sitemap.
//
// IndexNow is for what was just added, changed or removed, never for a whole site again and
// again. So the first message names the main pages and the lists, and from then on only: the page
// of a dub that came or went, a list whose number of titles changed, and /new and /dub-check when
// other titles are new on them. Older dubs are for the sitemap.
//
// Asked every hour (src/server.js, src/cloudflare.js), it speaks twice a day at most, two hours after
// the times of the updates, when they have ended. Unreachable, it tries again the next hour;
// refused, the next time. What changed meanwhile is not lost: it is worked out from what the
// search engines were last told, kept in app_settings.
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
import { lastUpdateTime } from '../worker/update-times.js'
import { answerPath, DUB_CHECK_PATH, listPath, namedLists } from './dub-check-page.js'
import { isLocalHost, searchIndexing } from './http.js'

export const INDEXED_PAGES = ['/', '/new', DUB_CHECK_PATH, '/configure', '/collections', '/help']

const ADDRESS = 'https://api.indexnow.org/indexnow'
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

// { taken: true } or { taken: false, why, again } (again: worth trying in an hour)
async function send(base, paths, fetchImpl) {
  const ownKey = await indexNowKey()
  try {
    const { ok, status } = await fetchImpl(ADDRESS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'Seetiyo' },
      body: JSON.stringify({ host: new URL(base).host, key: ownKey, keyLocation: `${base}/${ownKey}.txt`, urlList: paths.slice(0, MOST).map((path) => base + path) }),
      signal: AbortSignal.timeout(10_000),
    })
    return { taken: ok, why: `it answered ${status}`, again: status >= 500 }
  } catch (error) {
    return { taken: false, why: errorMessage(error), again: true }
  }
}

// Tells the search engines what changed, when it is time to. Returns how many pages it told of; it
// never throws, as nothing else waits for it.
export async function tellSearchEngines({ now = new Date(), fetchImpl = fetch, log = console } = {}) {
  const base = toldAddress()
  if (!base) return 0
  try {
    // { base, at, known }: when they were last told, and what (pagesNow, or null when that was refused)
    const last = JSON.parse((await settings()).get(TOLD_SETTING) ?? 'null')
    const told = last?.base === base ? last : null
    const due = lastUpdateTime('sync', new Date(now.getTime() - AFTER_UPDATE_MS)).getTime() + AFTER_UPDATE_MS
    if (told && new Date(told.at).getTime() >= due) return 0

    const pages = await pagesNow()
    const paths = changedPaths(told?.known ?? null, pages)
    const { taken, why, again } = paths.length ? await send(base, paths, fetchImpl) : { taken: true }
    if (!taken) log.warn(`[indexnow] ${paths.length} pages not sent: ${why}`)
    if (again) return 0
    const value = JSON.stringify({ base, at: now.toISOString(), known: taken ? pages : told?.known ?? null })
    await db.insert(appSettings).values({ key: TOLD_SETTING, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } })
    if (!taken) return 0
    if (paths.length) log.log(`[indexnow] told search engines of ${paths.length} pages`)
    return paths.length
  } catch (error) {
    log.warn(`[indexnow] nothing sent: ${errorMessage(error)}`)
    return 0
  }
}
