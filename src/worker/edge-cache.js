// On Cloudflare, Workers Cache keeps what apps read (src/api/index.js, EDGE) for hours, so that
// a request seldom runs the Worker. Every kept answer carries tags (src/worker/edge-tags.js), and
// a Cron Trigger every hour (EDGE_CHECK_CRON) clears the tags whose answers changed
// since the last clear:
//   - the rows were rebuilt (a row's results written: catalog_results.fetched_at), or an update
//     job that stores titles ended, completed or partly done (the browse lists, search and the
//     collections read the titles as they are): rows, details pages and collections;
//   - only the remake lookup ran: details pages;
//   - the date changed in UTC (what is out yet, the OTT lists' days): rows, details pages and
//     collections;
//   - only the date in India changed: the birthday rows.
// A failed run changed nothing and clears nothing; manifests run out by themselves within the
// hour. A clear that fails throws (the cron run shows as failed, with the reason in the Worker's
// logs) and is tried again the next hour; meanwhile what is kept runs out by itself. An install
// link's own answers are cleared when it is saved (src/config/saved-links.js). A Node server has
// no such cache and never runs this.
//
// The check runs in a request, not in the Cron Trigger itself: Cloudflare accepts a clear made
// from a Cron Trigger (it answers success) but clears nothing, by tag or by path, while the same
// clear made in a request works (tested on a Worker of its own, 2026-12-13). So the trigger sends
// a request to the Worker itself (checkEdgeCacheThroughSelf, ctx.exports), and that request runs
// the check (answerEdgeCheck, src/cloudflare.js). It carries a header only the Worker can make: a
// value worked out from the server's TMDB key, which nobody outside knows (Cloudflare drops the
// props a Worker gives its own request when the Worker is placed near its database, "placement"
// in its settings, so props cannot be the mark; tested 2026-12-14). A request from outside
// without it never reaches the check.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { cacheClears, catalogResults, refreshQueue } from '../db/schema.js'
import { isoDate, todayInIndia } from '../helpers.js'
import { errorMessage } from '../db/health.js'
import { renewSharedVersion } from '../db/shared-version.js'
import { EDGE_TAGS } from './edge-tags.js'

export const EDGE_CHECK_CRON = '30 * * * *'
const CLEAR_ID = 'edge'
const ALL_CHANGED = [EDGE_TAGS.rows, EDGE_TAGS.details, EDGE_TAGS.collections]

const EDGE_CHECK_HEADER = 'x-seetiyo-edge-check'
const EDGE_CHECK_PATH = '/edge-check'
const NO_STORE = { 'cache-control': 'no-store' }

// The header's value: worked out from the server's TMDB key (secret: TMDB_API_KEY), so only the
// Worker can make it; null without a key
const edgeCheckMark = (secret) => (secret ? createHmac('sha256', secret).update('seetiyo edge cache check').digest('hex') : null)

// Whether this request is the Worker's own cache check: GET /edge-check with the header
export function isEdgeCheck(request, secret) {
  if (request?.method !== 'GET' || pathOf(request.url) !== EDGE_CHECK_PATH) return false
  const sent = request.headers?.get(EDGE_CHECK_HEADER)
  const mark = edgeCheckMark(secret)
  if (!sent || !mark || sent.length > 200) return false
  const digest = (value) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(sent), digest(mark))
}

const pathOf = (url) => {
  try {
    return new URL(url).pathname
  } catch {
    return null
  }
}

// The Cron Trigger's side: asks the Worker itself to run the check, and throws when it failed
export async function checkEdgeCacheThroughSelf(ctx, secret) {
  const mark = edgeCheckMark(secret)
  if (!mark) throw new Error('The cache in front of the Worker cannot be checked: TMDB_API_KEY is not set')
  const self = ctx?.exports?.default
  if (!self) throw new Error('The cache in front of the Worker cannot be checked: the Worker cannot send itself a request here (ctx.exports)')
  const response = await self.fetch(`https://seetiyo.internal${EDGE_CHECK_PATH}`, { method: 'GET', headers: { [EDGE_CHECK_HEADER]: mark } })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || `The cache check failed (${response.status})`)
  return body?.cleared ?? null
}

// The request's side: runs the check (check: clearEdgeCacheIfDue with the request's purge) and
// answers { cleared } or, with status 500, { error }
export async function answerEdgeCheck(check) {
  try {
    return Response.json({ cleared: await check() }, { headers: NO_STORE })
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 500, headers: NO_STORE })
  }
}

// When the rows and the titles last changed, and when the details pages alone (remakes): Dates or null
async function lastChanges() {
  const done = inArray(refreshQueue.status, ['completed', 'partial'])
  const [[rebuilt], [stored], [remakes]] = await Promise.all([
    db.select({ at: sql`max(${catalogResults.fetched_at})`.mapWith(catalogResults.fetched_at) }).from(catalogResults),
    db.select({ at: sql`max(${refreshQueue.completed_at})`.mapWith(refreshQueue.completed_at) }).from(refreshQueue).where(and(done, ne(refreshQueue.kind, 'remakes'))),
    db.select({ at: sql`max(${refreshQueue.completed_at})`.mapWith(refreshQueue.completed_at) }).from(refreshQueue).where(and(done, eq(refreshQueue.kind, 'remakes'))),
  ])
  const latest = (...dates) => dates.filter(Boolean).reduce((a, b) => (a && a > b ? a : b), null)
  return { rows: latest(rebuilt?.at, stored?.at), details: remakes?.at ?? null }
}

const after = (date, cleared) => Boolean(date) && date.getTime() > cleared.getTime()

// What to clear now, and why: { tags, reasons } (tags empty when nothing is due). last: the last
// clear's { cleared_at: Date, utc_day, india_day }, or null; changed: lastChanges()
export function dueClear(last, changed, now = new Date()) {
  if (!last) return { tags: [...ALL_CHANGED, EDGE_TAGS.indiaDate], reasons: ['not cleared before'] }
  const tags = new Set()
  const reasons = []
  if (after(changed.rows, last.cleared_at)) {
    ALL_CHANGED.forEach((tag) => tags.add(tag))
    reasons.push('the rows or titles changed')
  }
  if (after(changed.details, last.cleared_at)) {
    tags.add(EDGE_TAGS.details)
    reasons.push('remakes were looked up')
  }
  if (last.utc_day !== isoDate(now)) {
    ALL_CHANGED.forEach((tag) => tags.add(tag))
    reasons.push('a new day (UTC)')
  }
  if (last.india_day !== todayInIndia(now.getTime())) {
    tags.add(EDGE_TAGS.indiaDate)
    reasons.push('a new day in India')
  }
  return { tags: [...tags], reasons }
}

// Clears what is due. purge: the Worker's cache.purge. Returns { tags, reasons } of what was
// cleared, or null when nothing was due. Throws when the cache could not be cleared.
export async function clearEdgeCacheIfDue({ purge, now = new Date(), log = console } = {}) {
  const [last] = await db.select().from(cacheClears).where(eq(cacheClears.id, CLEAR_ID)).limit(1)
  const due = dueClear(last ?? null, await lastChanges(), now)
  if (due.tags.length === 0) return null
  const why = due.reasons.join(', ')
  // first what links share, so that no link gets the old answer out of it after its own is cleared
  await renewSharedVersion(now)
  let result
  try {
    result = await purge({ tags: due.tags })
  } catch (error) {
    throw new Error(`The cache was not cleared (${why}): ${errorMessage(error)}`, { cause: error })
  }
  // Cloudflare answers { success, errors }: anything but success is a failure
  if (result?.success !== true) throw new Error(`The cache was not cleared (${why}): ${(result?.errors || []).map((e) => e.message).join('; ') || `Cloudflare answered ${JSON.stringify(result) ?? 'nothing'}`}`)
  const value = { cleared_at: now, utc_day: isoDate(now), india_day: todayInIndia(now.getTime()) }
  await db.insert(cacheClears).values({ id: CLEAR_ID, ...value }).onConflictDoUpdate({ target: cacheClears.id, set: value })
  log.log?.(`[cache] Cleared ${due.tags.join(', ')}: ${why} (Cloudflare answered ${JSON.stringify(result)})`)
  return due
}
