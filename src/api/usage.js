// How the server is used, counted per day for the owner page: requests, installs (manifests),
// the rows opened, searches, details pages, setup pages, links made and saved, TMDB lookups,
// errors. Totals only (usage_counts): no addresses, no link ids, nothing about a person.
//
// Counts are added up in memory and written together: by a Node server every 30 seconds
// (startUsageWrites), on Cloudflare by the first request after five minutes: there many copies of
// the Worker run at once, each with counts of its own, and every write is one of the day's
// database queries. A copy that shuts down loses what it had not written yet, so counts there
// are close, not exact.
// On Cloudflare the cache in front of the Worker also answers repeat requests for rows,
// details pages and manifests without running it: those are not counted at all.
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { usageCounts } from '../db/schema.js'
import { CATALOG_IDS } from '../catalog/engine.js'
import { BROWSE_CATALOGS } from '../catalog/browse.js'
import { todayInIndia } from '../helpers.js'

const WRITE_EVERY_MS = 30_000
const WRITE_EVERY_ON_CLOUDFLARE_MS = 5 * 60_000
const pending = new Map() // 'event\tkey' -> count
let lastWrite = Date.now()

export function countUsage(event, key = '') {
  const id = `${event}\t${key}`
  pending.set(id, (pending.get(id) || 0) + 1)
}

// Counts not written yet: [{ event, key, count }]
export function pendingUsage() {
  return [...pending].map(([id, count]) => {
    const [event, key] = id.split('\t')
    return { event, key, count }
  })
}

// On Cloudflare: whether this copy's counts have waited long enough to be written
export function usageDue(now = Date.now()) {
  return pending.size > 0 && now - lastWrite >= WRITE_EVERY_ON_CLOUDFLARE_MS
}

// Writes the counts kept in memory (one statement). A failure loses them: counts are a guide,
// never worth failing or slowing a request for.
export async function writeUsage(day = todayInIndia()) {
  const rows = pendingUsage().map(({ event, key, count }) => ({ id: `${day}|${event}|${key}`, day, event, key, count }))
  pending.clear()
  lastWrite = Date.now()
  if (rows.length === 0) return 0
  try {
    await db.insert(usageCounts).values(rows)
      .onConflictDoUpdate({ target: usageCounts.id, set: { count: sql`${usageCounts.count} + excluded.count` } })
  } catch (error) {
    console.warn(`[usage] counts not kept: ${error.message}`)
    return 0
  }
  return rows.length
}

// A Node server writes the counts every 30 seconds; returns the function that stops that and
// writes what is left (for shutting down)
export function startUsageWrites() {
  const timer = setInterval(() => { writeUsage() }, WRITE_EVERY_MS)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    return writeUsage()
  }
}

// ============ What a request counts as ============

const KNOWN_ROWS = new Set([...CATALOG_IDS, ...BROWSE_CATALOGS.map((catalog) => catalog.id)])
const LINK_PREFIX = /^\/(?:u1\.[A-Za-z0-9_-]{20,6000}|s1\.[A-Za-z0-9_-]{22})(?=\/)/
const FILE = /\.(?:css|js|mjs|svg|png|ico|jpg|webp|woff2?|txt|webmanifest|xml)$/i
const CATALOG = /^\/catalog\/(movie|series)\/([^/]+?)(?:\/([^/]+?))?(?:\.json)?$/
const META = /^\/meta\/(movie|series)\//
// A path part decoded, or `fallback` for a broken escape (%ZZ), which is no row
const decodedOr = (text, fallback) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return fallback
  }
}

// A row id as counted: the rows and Discover lists themselves; a row someone picked (an
// actor, a service) by its kind, "ta_pick_cast"; an MDBList list as "mdblist"
export function rowKey(id) {
  if (KNOWN_ROWS.has(id)) return id
  const pick = /^([a-z]{2})_pick_([a-z]+)_/.exec(id)
  if (pick) return `${pick[1]}_pick_${pick[2]}`
  if (id.startsWith('mdbl_')) return 'mdblist'
  return 'other'
}

// Robots say so in their User-Agent (Googlebot, bingbot, a chat app fetching a link's preview).
// Cubot makes phones.
const CRAWLER = /(?<!cu)bot\b|crawl|spider|slurp|facebookexternalhit|whatsapp\//i
export const isCrawler = (userAgent) => CRAWLER.test(userAgent || '')
const VISITS = new Set(['new_page', 'in_tamil_page', 'in_tamil_answer', 'setup_page'])

// The counts one answered request adds: [[event, key]]. area: rows, search, details,
// manifest, collections, setup, new (the page /new), in_tamil (/dub-check), status,
// owner or other. crawler: a search engine or another robot asked (isCrawler): of the pages for
// everyone, it counts as that and not as a visit.
export function requestCounts(method, path, status, { crawler = false } = {}) {
  if (FILE.test(path) || path === '/health') return []
  const link = LINK_PREFIX.exec(path)
  const rest = link ? path.slice(link[0].length) : path
  const ok = status >= 200 && status < 300
  const counts = []
  let area = 'other'
  const catalog = CATALOG.exec(rest)
  if (catalog) {
    const search = /(?:^|&)search=/.test(catalog[3] || '')
    area = search ? 'search' : 'rows'
    if (ok) counts.push(search ? ['search', catalog[1]] : ['row', rowKey(decodedOr(catalog[2], 'other'))])
  } else if (META.test(rest)) {
    area = 'details'
    if (ok) counts.push(['details', META.exec(rest)[1]])
  } else if (rest === '/manifest.json') {
    area = 'manifest'
    if (ok) counts.push(['manifest', link ? 'link' : 'plain'])
  } else if (rest === '/collections.json' || rest.startsWith('/collections/')) {
    area = 'collections'
    if (ok) counts.push(['collections', ''])
  } else if (rest === '/configure' || rest.startsWith('/api/config')) {
    area = 'setup'
    if (ok && method === 'GET' && rest === '/configure') counts.push(['setup_page', ''])
    if (ok && method === 'POST' && rest === '/api/config') counts.push(['link_made', ''])
    if (ok && method === 'POST' && rest === '/api/config/saved/save') counts.push(['link_saved', ''])
  } else if (path === '/new') {
    area = 'new'
    if (ok) counts.push(['new_page', ''])
  } else if (path === '/dub-check' || path.startsWith('/dub-check/')) {
    // what was asked is never kept: only that the page (or a list on it), or an answer, was opened
    area = 'in_tamil'
    if (ok && method === 'GET') counts.push([/^\/dub-check\/(?:film|series)\//.test(path) ? 'in_tamil_answer' : 'in_tamil_page', ''])
  } else if (rest === '/status' || rest.startsWith('/api/status') || rest === '/help') {
    area = 'status'
  } else if (rest === '/owner' || rest.startsWith('/api/owner')) {
    area = 'owner'
  }
  if (crawler && VISITS.has(counts[0]?.[0])) counts.splice(0, 1, ['crawled', area])
  counts.unshift(['request', area])
  if (status >= 500) counts.push(['error', area])
  else if (status === 429) counts.push(['rate_limited', area])
  return counts
}

export function countRequest(method, path, status, userAgent) {
  for (const [event, key] of requestCounts(method, path, status, { crawler: isCrawler(userAgent) })) countUsage(event, key)
}
