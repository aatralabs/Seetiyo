// API server for Seetiyo addon
// Nuvio addon protocol compliance
// @ts-nocheck

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { compress } from 'hono/compress'
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { getCatalogType, CatalogEngine } from '../catalog/engine.js'
import { withTmdbKey } from '../tmdb/key-context.js'
import { namesakeMetas, searchFallbackMetas } from '../catalog/search-fallback.js'
import { browseCatalog, filterRowInfo, listMetas } from '../catalog/browse.js'
import { buildCollections, buildChosenCollections, collectionChoices, collectionKeys, readCollectionsCode } from '../catalog/collections.js'
import { tmdbClient } from '../tmdb/service.js'
import {
  SEARCH_ROW_IDS, DEFAULT_PREFS, LINK_PATTERN, SAVED_PREFIX, decryptConfig, withoutKeys, defaultConfig, redactPath,
  listRowInfo,
} from '../config/user-config.js'
import { readSavedLink, readSavedCollections, markSavedLinkUsed } from '../config/saved-links.js'
import { readSharedVersion } from '../db/shared-version.js'
import { sharedAnswer } from '../worker/shared-answers.js'
import { getListRowMetas } from '../mdblist/list-rows.js'
import { getConfigSecret } from '../config/secret.js'
import { publicFile, servePublicFile, brandPictures } from './public-files.js'
import { coverImage } from '../catalog/covers.js'
import { rateLimit, RateLimitError, tooManyRequests } from './rate-limit.js'
import { VERSION } from '../version.js'
import { ON_CLOUDFLARE, background, edgeCaching } from '../runtime.js'
import { rateLimiters, DATA_ATTRIBUTION, requireUserKeys, publicBaseUrl, versionedAsset, pageHeaders } from './http.js'
import { renderProblemPage } from './problem-page.js'
import { statusPageUrl } from './status.js'
import { SEARCH_ENABLED_CATALOG_IDS, browseCatalogIds, buildUserManifest, getManifest } from './manifest.js'
import configureRoutes, { configurePage, savedLinkInfo } from './configure-routes.js'
import pagesRoutes, { homePage } from './pages-routes.js'
import { IMDB_ID_PATTERN, TtlCache, jsonBody, searchText } from '../helpers.js'
import { countRequest, usageDue, writeUsage } from './usage.js'
import { mayAskTmdb, takeTmdbLookup } from './tmdb-lookups.js'
import { EDGE_TAGS } from '../worker/edge-tags.js'

const app = new Hono()
// Counted for the owner page's statistics (usage.js): first, so it sees every answer as sent
app.use('*', async (c, next) => {
  await next()
  countRequest(c.req.method, c.req.path, c.res.status, c.req.header('user-agent'))
  if (ON_CLOUDFLARE && usageDue()) background(writeUsage())
})
// What apps read (manifests, rows, details, collections, covers) is open to every origin, for
// Stremio's web app and the like. /api/ is used only by this server's own pages, on its own
// origin: another site's page cannot call it from its visitors' browsers (to guess owner or
// edit codes from many addresses, say)
const openToApps = cors()
app.use('*', (c, next) => (c.req.path.startsWith('/api/') ? next() : openToApps(c, next)))
// On Cloudflare a cache in front of the Worker (Workers Cache) would keep an answer that says
// nothing about caching for two hours: every answer says, and one that doesn't is never kept
app.use('*', async (c, next) => {
  await next()
  if (edgeCaching() && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
})
// Rows and details pages are JSON that shrinks to about a fifth; apps ask for gzip by default
if (!ON_CLOUDFLARE) app.use('*', compress()) // Cloudflare compresses answers itself
const limitAll = rateLimit(rateLimiters.global)
app.use('*', async (c, next) => {
  // next() gives something back as well, so what came back does not say whether it was let through
  let allowed = false
  const answer = await limitAll(c, () => { allowed = true; return next() })
  return !allowed && wantsPage(c) ? problemPage(c, 'busy') : answer
})
// Answers are what their Content-Type says; a browser must not guess otherwise
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
})
// Nothing under an install link is for search engines, whatever it is (its setup page, its
// manifest, its rows); its page says so as well. Not a lock: the link itself is the secret.
const UNDER_LINK = new RegExp(`^/${LINK_PATTERN}(?:/|$)`)
app.use('*', async (c, next) => {
  await next()
  if (UNDER_LINK.test(c.req.path)) c.header('X-Robots-Tag', 'noindex, nofollow')
})
// Good answers may be cached for a few minutes. Anything else (not found, a rate limit, a TMDB
// or database failure) must not be: the next try may well succeed.
// On Cloudflare, the cache in front of the Worker keeps good answers longer (EDGE), so that most
// requests never run the Worker or reach the database. What a link's owner changes is cleared
// from it when they save (src/config/saved-links.js). Rows, details pages and collections change
// with the update jobs and the date: rows and collections are kept for hours, and what changed is
// cleared within the hour (src/worker/edge-cache.js, which finds it by the tags below); should
// that fail, they run out by themselves. A kept answer that has run out is still given while a
// fresh one is made (for an hour or a day after the times below, so these are how long an answer
// is fresh, not the longest it may be given), and for a day when the Worker fails (the database
// is down). The headers are Cloudflare's alone: they never reach the apps.
const EDGE_HEADER = 'Cloudflare-CDN-Cache-Control'
const edgeFor = (seconds, staleSeconds) => `public, max-age=${seconds}, stale-while-revalidate=${staleSeconds}, stale-if-error=86400`
const EDGE = {
  manifest: { keep: edgeFor(3600, 3600), tags: () => [EDGE_TAGS.manifest] },
  // a birthday row goes by the date in India
  rows: { keep: edgeFor(6 * 3600, 86400), tags: (c) => [EDGE_TAGS.rows, ...(c.req.path.includes('birthday') ? [EDGE_TAGS.indiaDate] : [])] },
  details: { keep: edgeFor(3 * 3600, 86400), tags: () => [EDGE_TAGS.details] },
  collections: { keep: edgeFor(6 * 3600, 86400), tags: () => [EDGE_TAGS.collections] },
}
// An answer that lacks something for a passing reason (TMDB or MDBList did not answer, a lookup
// limit was reached) is given but never kept, by the app or at the edge: the next try may well
// have it all
const incomplete = (c) => () => c.set('incomplete', true)
const keepable = (c) => c.res.ok && !c.get('incomplete')
const keepAtEdge = (c, edge) => {
  if (!edge || !keepable(c) || !edgeCaching()) return
  c.header(EDGE_HEADER, edge.keep)
  c.header('Cache-Tag', edge.tags(c).join(','))
}
const cacheGoodAnswers = (value, edge = null) => async (c, next) => {
  await next()
  c.header('Cache-Control', keepable(c) ? value : 'no-store')
  keepAtEdge(c, edge)
}
app.use('/manifest*', cacheGoodAnswers('public, max-age=300', EDGE.manifest))
app.use('/catalog/*', cacheGoodAnswers('public, max-age=120', EDGE.rows))
app.use('/meta/*', cacheGoodAnswers('public, max-age=300', EDGE.details))
app.use('/collections.json', cacheGoodAnswers('public, max-age=300', EDGE.collections))
// A saved link's collections change when the person saves: always asked for again. Only the
// files under it: /collections itself is a setup page, which is never kept
app.use('/collections/:file', cacheGoodAnswers('no-cache', EDGE.collections))

// JSON errors; never leak stack traces or query details to clients
app.onError((error, c) => {
  // Paths may hold an install token (with the user's API key): never log it
  console.error(`[api] ${c.req.method} ${redactPath(c.req.path)} failed:`, error)
  return wantsPage(c) ? problemPage(c, 'failed') : c.json({ error: 'Something went wrong here. Wait a moment and try again.' }, 500)
})
app.notFound((c) => (wantsPage(c) ? problemPage(c, 'lost') : c.json({ error: 'Not found' }, 404)))

// A person opening an address in a browser gets a page that says what to do; an app, or the
// pages' own requests, the JSON
function wantsPage(c) {
  return c.req.method === 'GET' && (c.req.header('accept') || '').includes('text/html') && !c.req.path.startsWith('/api/')
}
function problemPage(c, problem) {
  pageHeaders(c)
  c.header('Vary', 'Accept')
  const { status, html } = renderProblemPage(problem, { attribution: DATA_ATTRIBUTION, assets: { css: versionedAsset('/configure/page.css') }, statusPage: statusPageUrl() })
  return c.html(html, status)
}

// Shared pagination parameter validation
// Handles NaN, fractional, negative, and non-numeric inputs gracefully
// The furthest an app may page into a list: no list holds this many titles, so a larger skip or
// page gives an empty page (unbounded, 1e20 was a database error)
const MAX_OFFSET = 100_000

function parsePaginationParams(limitStr, pageStr) {
  const defaultLimit = 20
  const defaultPage = 1
  const maxLimit = 100

  let limit
  if (limitStr === undefined || limitStr === null || limitStr === '') {
    limit = defaultLimit
  } else {
    const num = Number(limitStr)
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
      limit = defaultLimit
    } else {
      limit = Math.min(num, maxLimit)
    }
  }

  let page
  if (pageStr === undefined || pageStr === null || pageStr === '') {
    page = defaultPage
  } else {
    const num = Number(pageStr)
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
      page = defaultPage
    } else {
      page = Math.min(num, MAX_OFFSET)
    }
  }

  return { limit, page }
}

// ============ Health Check ============
// 200 when the database answers, 503 otherwise (usable as a container health check). One that
// takes the question and says nothing for HEALTH_WAIT_MS does not answer either.
const HEALTH_WAIT_MS = 5000
app.get('/health', async (c) => {
  const timestamp = new Date().toISOString()
  let timer
  try {
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${HEALTH_WAIT_MS / 1000} seconds`)), HEALTH_WAIT_MS) })
    await Promise.race([db.execute(sql`select 1`), late])
    return c.json({ status: 'ok', database: 'ok', timestamp })
  } catch (error) {
    console.error('[health] database check failed:', error.message)
    return c.json({ status: 'degraded', database: 'unavailable', timestamp }, 503)
  } finally {
    clearTimeout(timer)
  }
})

app.get('/manifest.json', async (c) => c.json({ ...(await getManifest()), ...brandPictures(publicBaseUrl(c)) }))

// ============ Stremio/Nuvio protocol helpers ============
function stripJsonSuffix(value) {
  return value.endsWith('.json') ? value.slice(0, -5) : value
}

// Stremio sends catalog extras as a final, form-encoded path segment:
//   /catalog/:type/:id/search=Mr.%20X&skip=20.json
// Parsed from the raw request URL (not the router's decoded path) so that a
// '.' inside the query, an encoded '&' or '=', or a malformed '%' escape
// cannot break parsing. URLSearchParams never throws on bad escapes.
function parseExtraSegment(requestUrl) {
  const rawPath = new URL(requestUrl).pathname
  const segment = rawPath.slice(rawPath.lastIndexOf('/') + 1)
  return new URLSearchParams(stripJsonSuffix(segment))
}

// Stremio `skip` is an item offset; anything but a non-negative integer is ignored, and one
// past MAX_OFFSET is MAX_OFFSET
function parseSkip(value) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? Math.min(n, MAX_OFFSET) : null
}

// ============ Catalog Endpoint (Nuvio/Stremio compatible) ============
// Shared handler for every catalog route. Returns { metas }.
// type === null means "resolve the type from the authoritative type map" (alias route).
// allowed: the row ids a configured install link shows (null = any row);
// prefs: that link's read-time filters (hide upcoming, minimum rating, released after); a
// plain request gets the defaults, so it shows what a new install link would.
// Ratings are left to the app: Seetiyo sends imdb_id and Nuvio shows MDBList ratings itself.
// userKey: the install link's own TMDB key (used for the search fallback), or null.
async function serveCatalog(c, { type, catalogId, search, genre = null, skip, allowed = null, prefs = DEFAULT_PREFS, userKey = null }) {
  if (type !== 'movie' && type !== 'series') {
    return c.notFound()
  }
  if (allowed && !allowed.has(catalogId)) {
    return c.notFound()
  }

  // Lists read live from the library: a browse catalog (its `genre` extra says which genre,
  // year or person) or one filter as a row
  const browse = browseCatalog(catalogId)
  const filterRow = browse ? null : filterRowInfo(catalogId)
  if (browse || filterRow) {
    if (type !== (browse || filterRow).type) return c.notFound()
    // A Discover list fills a whole screen, so it comes 100 at a time (the apps' own page
    // size); a row on Home comes 20 at a time like the other rows
    const { limit, page } = parsePaginationParams(c.req.query('limit') ?? (browse ? '100' : undefined), c.req.query('page'))
    return listAnswer(c, { catalogId, genre, skip: skip ?? (page - 1) * limit, limit, prefs })
  }

  // The row must exist, with the type asked for
  if (getCatalogType(catalogId) !== type) {
    return c.notFound()
  }

  const { limit, page } = parsePaginationParams(c.req.query('limit'), c.req.query('page'))
  const trimmedSearch = searchText(search)

  // Search extra is only honoured on dedicated search catalogues
  if (trimmedSearch && !SEARCH_ENABLED_CATALOG_IDS.has(catalogId)) {
    return c.json({ metas: [] })
  }

  // Persisted catalog_results (read-only)
  if (!trimmedSearch) return listAnswer(c, { catalogId, skip: skip ?? (page - 1) * limit, limit, prefs })

  let metas
  try {
    // Our own matches first (ranked); TMDB's matches follow where this page reaches past
    // their end. Fewer than the page are only ever given with every match (complete).
    const start = skip ?? (page - 1) * limit
    const { matches, complete, person, previews } = await ownMatches(c, { catalogId, query: trimmedSearch, start, limit, prefs })
    const asked = { query: trimmedSearch, mediaType: type === 'series' ? 'tv' : 'movie', catalogId, prefs }
    // None of the first few of ours has the very name searched for: the well-known titles that
    // have it go before them (the same on every page, so that each title comes once)
    const buried = matches.length >= FIRST_SEEN && !person && !matches.slice(0, FIRST_SEEN).some((match) => match.exact)
    const namesakes = buried ? await searchTmdb(c, userKey, () => namesakeMetas(asked)) : []
    const shownIds = new Set(namesakes.map((meta) => meta.id))
    const ours = matches.filter((match) => !shownIds.has(match.id))
    for (const match of ours) shownIds.add(match.id)
    const from = Math.max(0, start - namesakes.length)
    metas = namesakes.slice(start, start + limit)
    const shown = ours.slice(from, from + limit - metas.length).map((match) => match.titleId)
    metas = metas.concat(shown.every((id) => previews?.[id]) ? shown.map((id) => previews[id]) : await CatalogEngine.previewsInOrder(shown))
    if (metas.length < limit && complete) {
      metas = metas.concat(await searchTmdb(c, userKey, () => searchFallbackMetas({ ...asked, shownIds, start: Math.max(0, from - ours.length), count: limit - metas.length, onIncomplete: incomplete(c) })))
    }
  } catch (error) {
    if (error.message && error.message.includes('exceeds maximum length')) {
      return c.json({ error: error.message }, 400)
    }
    throw error
  }

  return c.json({ metas })
}

// A page of a row or a list: on Cloudflare the one every link with the same preferences is given
// (src/worker/shared-answers.js), else read here
async function listAnswer(c, list) {
  const shared = await sharedAnswer('list', list, sharedVersionOf(c))
  return shared === null ? c.json({ metas: await listMetas(list) }) : c.body(shared, 200, JSON_TYPE)
}
// What a search finds among the titles we store (searchCatalogMatches), from there as well, then
// with the previews of the page by title id: most of them are the ones shown
async function ownMatches(c, { catalogId, query, start, limit, prefs }) {
  const shared = await sharedAnswer('search', { catalogId, query, start, limit, prefs }, sharedVersionOf(c))
  return shared === null ? CatalogEngine.searchCatalogMatches(catalogId, query, prefs, { upTo: start + limit }) : JSON.parse(shared)
}
// The version of what links share: read with a saved link's settings, else when it is asked for
const sharedVersionOf = (c) => c.get('savedLink')?.sharedVersion ?? readSharedVersion
const JSON_TYPE = { 'Content-Type': 'application/json' }

// How many results a phone or a TV shows of a search before one scrolls
const FIRST_SEEN = 5

// Titles from TMDB for a search (src/catalog/search-fallback.js). Never fails the search: no key,
// a rate limit or a TMDB problem gives no extra results.
async function searchTmdb(c, userKey, work) {
  if (!mayAskTmdb(userKey)) return []
  // a search counts once: what TMDB answered is kept for its second question
  if (!c.get('searchCounted') && takeTmdbLookup(c, userKey, 'searchFallback')) {
    incomplete(c)()
    return []
  }
  c.set('searchCounted', true)
  try {
    return await withTmdbKey(userKey, work)
  } catch (error) {
    console.warn(`[search] TMDB fallback unavailable: ${error.message}`)
    incomplete(c)()
    return []
  }
}

// A catalog request's extras. Stremio puts them in a last path segment
// (/catalog/movie/<id>/search=x&skip=20.json); other clients may use the query string
// (?search=…&skip=…&limit=…&page=…)
function catalogExtras(c) {
  const segment = c.req.param('extra') ? parseExtraSegment(c.req.url) : null
  const get = (name) => (segment ? segment.get(name) : c.req.query(name))
  return { search: get('search'), genre: get('genre'), skip: parseSkip(get('skip')) }
}

// /catalog/:type/:id.json (also without .json), with or without an extras segment
app.get('/catalog/:type/:id/:extra?', (c) => serveCatalog(c, {
  type: c.req.param('type'),
  catalogId: stripJsonSuffix(c.req.param('id')),
  ...catalogExtras(c),
}))

// ============ Metadata Endpoint (Stremio-compatible) ============
// Returns a single Stremio Meta Object for a title id: tt<imdb> or tmdb:<id>
// Canonical route: GET /meta/:type/<id>.json
// Internal alias: GET /meta/:type/:id (no .json suffix)
// Lookup scoped by media_type + tmdb_id to prevent movie/TV ID collisions
app.get('/meta/:type/:id', (c) => serveMeta(c, { userKey: null }))

// IMDb ids of titles we don't store, as TMDB resolved them: '<type>:<imdb id>' → TMDB id
// (null: TMDB has no such title of that type)
const IMDB_LOOKUP_TTL_MS = 24 * 60 * 60 * 1000
const IMDB_LOOKUP_MISS_TTL_MS = 60 * 60 * 1000
const imdbLookups = new TtlCache(IMDB_LOOKUP_TTL_MS, 5000)

export function clearImdbLookups() {
  imdbLookups.clear()
}

// The TMDB id of an IMDb id we don't store, or null: no TMDB key to ask with (a public server
// serves keyless requests from the database only), TMDB doesn't know it, or TMDB failed
// (another addon may still answer). Counts as a metadata lookup for the rate limits.
async function tmdbIdForUnknownImdbId(imdbId, type, userKey, beforeCacheFill) {
  if (!mayAskTmdb(userKey)) return null
  const cacheKey = `${type}:${imdbId}`
  const cached = imdbLookups.get(cacheKey)
  if (cached !== undefined) return cached
  beforeCacheFill()
  let found
  try {
    found = await withTmdbKey(userKey, () => tmdbClient.findByImdbId(imdbId))
  } catch (error) {
    console.warn(`[meta] TMDB lookup of ${imdbId} failed: ${error.message}`)
    return null
  }
  const tmdbId = (type === 'series' ? found.tv : found.movie) ?? null
  return imdbLookups.set(cacheKey, tmdbId, tmdbId ? IMDB_LOOKUP_TTL_MS : IMDB_LOOKUP_MISS_TTL_MS)
}

// userKey: the TMDB key from a configured install link. Lookups that miss the database
// then use the user's key (their own TMDB quota) and a per-key rate limit. Without one,
// a server with REQUIRE_USER_KEYS=true serves only titles already in the database.
// ageLimit: the age limit of the install link asking, or null. Such a link opens only titles
// within its limit: an app also reaches a title's page from outside this addon's rows (its
// own recommendations, another addon's search, a link someone sent).
async function serveMeta(c, { userKey, ageLimit = null }) {
  const type = c.req.param('type')
  let id = c.req.param('id')

  // Strip trailing .json suffix for canonical Stremio route compatibility
  if (id.endsWith('.json')) {
    id = id.slice(0, -5)
  }

  // Validate type
  if (type === 'person') {
    // Person/actor metadata is not supported by this addon.
    // Return an empty response so Nuvio doesn't retry indefinitely.
    return c.json({ meta: null })
  }
  if (type !== 'movie' && type !== 'series') {
    return c.json({ error: 'Invalid type' }, 400)
  }

  // The page of a title we store is the same for everyone, but for the links it is not for
  if (ageLimit === null && (IMDB_ID_PATTERN.test(id) || /^tmdb:\d+$/.test(id))) {
    const shared = await sharedAnswer('page', { type, id }, sharedVersionOf(c))
    if (shared !== null) return c.body(shared, 200, JSON_TYPE)
  }

  // Titles missing from the DB are fetched from TMDB and written to the DB.
  // That path is rate limited per client and overall, so arbitrary IDs cannot
  // be used to exhaust the TMDB quota or flood the database. One request is charged once.
  let charged = false
  const beforeCacheFill = () => {
    if (charged) return
    charged = true
    if (!userKey && requireUserKeys()) {
      const error = new Error('Install the addon from /configure with your own TMDB key to look up new titles')
      error.isConfigRequired = true
      throw error
    }
    const refused = takeTmdbLookup(c, userKey, 'metaFill')
    if (refused) throw new RateLimitError('Too many metadata lookups', refused.retryAfterSec)
  }

  let meta
  let page // what we store for it, read once
  try {
    // Titles are served under their IMDb id when known (tt…), else tmdb:<id>. Apps ask by IMDb
    // id for titles we don't store too (a search result, a recommendation, a film from an
    // actor's page): TMDB says which title it is, and it is then fetched like any new title.
    if (IMDB_ID_PATTERN.test(id)) {
      try {
        page = await CatalogEngine.storedPage(id, type)
      } catch {
        return c.json({ error: 'Internal server error' }, 500)
      }
      const tmdbId = page?.title.tmdb_id ?? await tmdbIdForUnknownImdbId(id, type, userKey, beforeCacheFill)
      if (!tmdbId) return c.json({ meta: null }, 404)
      id = `tmdb:${tmdbId}`
    }
    if (!/^tmdb:\d+$/.test(id)) {
      return c.json({ error: 'Invalid ID format' }, 400)
    }
    meta = await withTmdbKey(userKey, () => CatalogEngine.getTitleMeta(id, type, { beforeCacheFill, onIncomplete: incomplete(c), page }))
  } catch (error) {
    if (error.isRateLimited) {
      return tooManyRequests(c, error.retryAfterSec, error.message)
    }
    if (error.isConfigRequired) {
      return c.json({ error: error.message }, 403)
    }
    if (error.isDB) {
      // Database query or cache-fill write failure → internal server error
      return c.json({ error: 'Internal server error' }, 500)
    }
    if (error.isTMDB) {
      // TMDB network/API failure on cache miss → upstream error
      return c.json({ error: 'Upstream metadata unavailable' }, 502)
    }
    return c.json({ error: 'Internal server error' }, 500)
  }

  // Not a title TMDB knows (under this type): the same answer whichever id form was asked
  // for, so the app moves on to its next addon
  if (!meta) return c.json({ meta: null }, 404)
  // Over the link's age limit, or with no certificate: answered like a title we do not have.
  // The age is read from the stored title (a title new to us was stored just now).
  if (ageLimit !== null) {
    const titleId = `${type === 'series' ? 'tv' : 'movie'}_${id.replace(':', '_')}`
    let stored
    try {
      stored = await CatalogEngine.getPreviewsByIds([titleId], { age_limit: ageLimit })
    } catch {
      return c.json({ error: 'Internal server error' }, 500)
    }
    if (!stored.get(titleId)?.passes) return c.json({ meta: null }, 404)
  }
  // (a long episode list goes out as it was read)
  return c.body(jsonBody('meta', meta), 200, JSON_TYPE)
}

// ============ Logo, icons and background (public/) ============
app.get('*', async (c, next) => (publicFile(c.req.path)?.body ? servePublicFile(c) : next()))

// ============ Root Endpoint ============
app.get('/', (c) => {
  // The home page, also for a search engine or a link preview, which may ask for anything
  // (Accept: */*, or none); this JSON only for who asks for JSON
  c.header('Vary', 'Accept')
  const accept = c.req.header('accept') || ''
  if (accept.includes('text/html') || !accept.includes('application/json')) return homePage(c)
  return c.json({
    name: 'Seetiyo',
    version: VERSION,
    status: 'operational',
    message: 'Tamil-first catalog addon for Nuvio and Stremio',
    configure: '/configure',
    status_page: '/status',
    help: '/help',
    attribution: DATA_ATTRIBUTION,
  })
})

// ============ Nuvio collections and the pictures of their tiles ============

// Nuvio collections (src/catalog/collections.js): the file Nuvio imports, by link or pasted.
// It names lists, not an install link, and holds nothing private.
//   ?only=streaming,stars   only these ready-made collections (all of them without it)
//   ?pin=stars | ?pin=none  which ones Nuvio keeps above the home rows (without it: streaming)
//   ?c=<packed>             the collections a person chose on the configure page (collectionsLink)
app.get('/collections.json', async (c) => {
  if (c.req.query('c') !== undefined) {
    const chosen = readCollectionsCode(c.req.query('c'))
    if (!chosen) return c.json({ error: 'This collections link is damaged. Make it again on the setup page.' }, 400)
    return c.json(await buildChosenCollections(chosen.entries, { lists: chosen.lists, baseUrl: publicBaseUrl(c) }))
  }
  const only = collectionKeys(c.req.query('only'))
  if (only && only.size === 0) return c.json({ error: `Unknown collection. Choose from: ${collectionChoices().map((choice) => choice.key).join(', ')}.` }, 400)
  return c.json(await buildCollections({ only, pinned: collectionKeys(c.req.query('pin')), baseUrl: publicBaseUrl(c) }))
})

// A saved link's collections (src/config/saved-links.js): the link stays the same, and gives
// the collections as last saved, so Nuvio on a TV imports the same link again after a change.
// It holds no keys and does not give the install link away.
app.get('/collections/:file', async (c) => {
  const match = c.req.param('file').match(/^([A-Za-z0-9_-]{16})\.json$/)
  const config = match ? await readSavedCollections(match[1]) : null
  if (!config) return c.json({ error: 'This collections link is no longer on this server. Make a new one on the setup page.' }, 404)
  return c.json(await buildChosenCollections(config.collections, { lists: new Set(config.prefs.discover), baseUrl: publicBaseUrl(c) }))
})

// The pictures of the collection tiles that change by themselves (src/catalog/covers.js).
// Kept for an hour by the apps, which then ask again with the ETag.
app.get('/covers/:language/:cover/:variant', async (c) => {
  let image
  try {
    image = await coverImage({ ...c.req.param(), ifNoneMatch: c.req.header('if-none-match') || null })
  } catch (error) {
    // TMDB could not be reached: the app tries again later
    console.warn(`[covers] ${c.req.path}: ${error.message}`)
    c.header('Cache-Control', 'no-store')
    return c.json({ error: 'The picture could not be fetched; try again later' }, 503)
  }
  if (!image) return c.notFound()
  c.header('Cache-Control', 'public, max-age=3600')
  c.header('ETag', image.etag)
  if (image.notModified) return c.body(null, 304)
  c.header('Content-Type', image.type)
  return c.body(image.body)
})

// What the setup, status and owner pages ask for and are told is never kept anywhere
app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

// The setup page and its API, then the status, help and owner pages
app.route('/', configureRoutes)
app.route('/', pagesRoutes)

// Routes under a configured install link, saved (/s1.<id>/…) or holding the settings itself
// (/u1.<token>/…): manifest.json, catalog/…, meta/…, configure.
// A link whose settings cannot be read (deleted, another secret, tampered) gets an empty
// "please reconfigure" manifest and empty rows, never an error.
const userRoutes = new Hono()
userRoutes.use('*', async (c, next) => {
  const link = c.req.param('config')
  if (link.startsWith(SAVED_PREFIX)) {
    const id = link.slice(SAVED_PREFIX.length)
    // On Cloudflare an answer made from settings kept in memory, even for a few seconds, could be
    // kept at the edge after a save had cleared it (the save forgets them only in its own copy of
    // the Worker): there, the settings are read as last saved for every request
    const saved = await readSavedLink(id, { latest: edgeCaching() })
    c.set('userConfig', saved?.config ?? null)
    c.set('savedLink', { id, collectionsId: saved?.collectionsId ?? null, sharedVersion: saved?.sharedVersion })
    if (saved) markSavedLinkUsed(id)
  } else {
    c.set('userConfig', decryptConfig(link, await getConfigSecret()))
  }
  await next()
})
// A saved link's manifest changes when the person saves, so the apps ask for it whole each time
// (once per app start); a link holding its settings never changes
userRoutes.use('/manifest.json', async (c, next) => {
  await next()
  c.header('Cache-Control', !c.res.ok ? 'no-store' : c.get('savedLink') ? 'no-cache' : 'private, max-age=300')
  keepAtEdge(c, EDGE.manifest)
})
userRoutes.use('/catalog/*', cacheGoodAnswers('private, max-age=120', EDGE.rows))
userRoutes.use('/meta/*', cacheGoodAnswers('private, max-age=300', EDGE.details))

userRoutes.get('/manifest.json', async (c) => c.json({ ...(await buildUserManifest(c.get('userConfig'))), ...brandPictures(publicBaseUrl(c)) }))
// A link's own setup page, opened on Set up (/configure) or on its Collections (/collections)
async function linkPage(c, start) {
  const config = c.get('userConfig')
  const saved = c.get('savedLink')
  if (saved) {
    // the settings as last saved: the person may have saved a moment ago
    const latest = config && (await readSavedLink(saved.id, { latest: true }))?.config
    if (!latest) return configurePage(c, defaultConfig(), { start, notice: 'This link is no longer on this server. Set Seetiyo up again below and install the new link.' })
    const keys = { tmdb: Boolean(latest.keys.tmdb), mdblist: Boolean(latest.keys.mdblist) }
    return configurePage(c, withoutKeys(latest), { start, saved: { ...await savedLinkInfo(c, saved.id, saved.collectionsId), keys } })
  }
  return config
    ? configurePage(c, config, { start, keptInLink: true })
    : configurePage(c, defaultConfig(), { start, notice: 'Your old install link no longer works on this server. Set it up again below and reinstall.' })
}
userRoutes.get('/configure', (c) => linkPage(c, 'make'))
userRoutes.get('/collections', (c) => linkPage(c, 'collections'))

async function userCatalog(c, extras) {
  const config = c.get('userConfig')
  if (!config) return c.json({ metas: [] })
  const catalogId = stripJsonSuffix(c.req.param('id'))
  const allowed = new Set(config.rows.map((row) => row.id))
  if (config.prefs.search) SEARCH_ROW_IDS.forEach((id) => allowed.add(id))
  browseCatalogIds(config.prefs.discover).forEach((id) => allowed.add(id))
  const list = listRowInfo(catalogId)
  if (list) {
    if (!allowed.has(catalogId) || c.req.param('type') !== list.type) return c.notFound()
    const metas = await getListRowMetas({ listId: list.listId, kind: list.kind, key: config.keys.mdblist, tmdbKey: config.keys.tmdb || null, skip: extras.skip, prefs: config.prefs, onIncomplete: incomplete(c) })
    return c.json({ metas })
  }
  return serveCatalog(c, {
    type: c.req.param('type'),
    catalogId,
    ...extras,
    allowed,
    prefs: config.prefs,
    userKey: config.keys.tmdb || null,
  })
}
userRoutes.get('/catalog/:type/:id/:extra?', (c) => userCatalog(c, catalogExtras(c)))
userRoutes.get('/meta/:type/:id', (c) => serveMeta(c, {
  userKey: c.get('userConfig')?.keys.tmdb || null,
  ageLimit: c.get('userConfig')?.prefs.age_limit ?? null,
}))

app.route(`/:config{${LINK_PATTERN}}`, userRoutes)

export default app
export { parsePaginationParams }
// for the server (src/server.js) and the tests
export { rateLimiters } from './http.js'
export { clearManifestCache } from './manifest.js'
