// What the API's routes share: the rate limits, the attribution, the server's address,
// the pages' headers and request bodies (src/api/index.js and its route files)
// @ts-nocheck

import { bodyLimit } from 'hono/body-limit'
import { JUSTWATCH_ATTRIBUTION } from '../catalog/streaming.js'
import { publicFile } from './public-files.js'
import { networkAddress } from '../runtime.js'
import { createRateLimiter, trustedProxies } from './rate-limit.js'
import { createSharedRateLimiter } from './shared-limits.js'

// ============ Rate limits (per client address) ============
export const rateLimiters = {
  // Every request: generous, stops floods without affecting normal browsing
  global: createRateLimiter({ name: 'global', limit: 600, windowMs: 60_000 }),
  // /meta requests that miss the DB and reach TMDB (per client, and overall)
  metaFill: createRateLimiter({ name: 'metaFill', limit: 30, windowMs: 60_000 }),
  metaFillTotal: createRateLimiter({ name: 'metaFillTotal', limit: 300, windowMs: 60_000, maxKeys: 1 }),
  // /meta TMDB lookups made with a user's own key (per key; their own TMDB quota)
  metaFillUser: createRateLimiter({ name: 'metaFillUser', limit: 60, windowMs: 60_000 }),
  // Searches that also ask TMDB (search fallback): per client and overall, or per user key
  searchFallback: createRateLimiter({ name: 'searchFallback', limit: 30, windowMs: 60_000 }),
  searchFallbackTotal: createRateLimiter({ name: 'searchFallbackTotal', limit: 300, windowMs: 60_000, maxKeys: 1 }),
  searchFallbackUser: createRateLimiter({ name: 'searchFallbackUser', limit: 60, windowMs: 60_000 }),
  // Configure page: creating install links and testing keys
  // The setup page searches as a person types and asks for poster previews
  configure: createRateLimiter({ name: 'configure', limit: 60, windowMs: 60_000 }),
  // The shared ones below are counted in the database, the same for every copy of the server
  // (shared-limits.js); the others count in each copy's memory.
  // New saved links, each a row in the database: plenty for a family trying things out
  newSavedLink: createSharedRateLimiter({ name: 'newSavedLink', limit: 20, windowMs: 60 * 60_000 }),
  // Wrong edit codes, per saved link (not per client): a code cannot be guessed by trying
  editCode: createSharedRateLimiter({ name: 'editCode', limit: 10, windowMs: 60 * 60_000 }),
  // Edit codes given alone that find no link, per client
  findCode: createSharedRateLimiter({ name: 'findCode', limit: 20, windowMs: 60 * 60_000 }),
  // "Check my link" on the status page: each may ask TMDB about the link's key
  linkCheck: createRateLimiter({ name: 'linkCheck', limit: 30, windowMs: 60 * 60_000 }),
  // "Is this wrong?" on the page "Is it in Tamil?", per client: each is a count in the database
  dubReport: createSharedRateLimiter({ name: 'dubReport', limit: 10, windowMs: 60 * 60_000 }),
  // Wrong owner codes, per client: always counted, like wrong edit codes
  ownerCode: createSharedRateLimiter({ name: 'ownerCode', limit: 10, windowMs: 60 * 60_000 }),
}

// Required by the TMDB API terms (paragraph 3) wherever TMDB data is shown, in their wording,
// with TMDB's logo on the pages (docs/provider-register.md)
const TMDB_ATTRIBUTION = 'This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.'
// The credits shown with the addon: TMDB's, and JustWatch's for where titles stream (TMDB's
// streaming data is JustWatch's and must be credited to it; src/catalog/streaming.js)
export const DATA_ATTRIBUTION = `${TMDB_ATTRIBUTION} ${JUSTWATCH_ATTRIBUTION}`

// REQUIRE_USER_KEYS=true (a server with many users may want it): every user installs from
// /configure with their own TMDB key, and the plain manifest asks for configuration.
export function requireUserKeys() {
  return process.env.REQUIRE_USER_KEYS === 'true'
}

// SEARCH_INDEXING=on: search engines may list the pages for everyone (INDEXED_PAGES in
// pages-routes.js), and /sitemap.xml names them. A server stays out of search unless its owner
// turns it on. A page opened from an install link, /status and /owner are never listed. Not
// a lock: an install link stays private because it is secret.
export function searchIndexing() {
  return String(process.env.SEARCH_INDEXING || '').trim().toLowerCase() === 'on'
}

// The server's origin, as this request reached it: PUBLIC_URL when set; else the forwarded origin behind a
// trusted proxy; else the request's own origin
export function publicBaseUrl(c) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '')
  if (trustedProxies() > 0) {
    const proto = c.req.header('x-forwarded-proto')?.split(',')[0].trim()
    const host = c.req.header('x-forwarded-host')?.split(',')[0].trim() || c.req.header('host')
    if (proto && host) return `${proto}://${host}`
  }
  return new URL(c.req.url).origin
}

// An address that only the computer itself can open
export const isLocalHost = (hostname) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname)

// Origin used in install links: the server's own, but when the page was opened at localhost,
// this computer's address on the home network, so phones and TVs there can open the link.
// Where that address is not known (in a container), localhost stays, and the page says so.
export async function linkBaseUrl(c) {
  const base = publicBaseUrl(c)
  const url = new URL(base)
  if (process.env.PUBLIC_URL || !isLocalHost(url.hostname)) return base
  const address = await networkAddress()
  if (address) url.hostname = address
  return url.origin
}

// The page's own files, with a version taken from their content, so a new release is fetched
// at once though the files are cached for a day
export function versionedAsset(path) {
  const file = publicFile(path)
  return file ? `${path}?v=${file.etag.slice(1, 11)}` : path
}

// The page handles API keys. It runs only the script and styles this server sends as files,
// talks to this server only, shows pictures from here and TMDB's posters only, uses only its
// own font file, and may not be shown inside another site's frame.
const CONFIGURE_PAGE_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: https://image.tmdb.org; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

// shared: a page that is the same for everyone and holds nothing of anybody's (home, help,
// status). The browser asks for it anew each time, but may keep it for its Back button, which
// then opens it at once; a page with someone's settings or keys in it is never kept.
export function pageHeaders(c, { shared = false } = {}) {
  c.header('Cache-Control', shared ? 'private, no-cache' : 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('Content-Security-Policy', CONFIGURE_PAGE_POLICY)
  c.header('X-Frame-Options', 'DENY')
}

export async function readJsonObject(c) {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null
  } catch {
    return null
  }
}

// A limit on the size of a request body, answered in JSON
export const jsonBodyLimit = (maxSize) => bodyLimit({ maxSize, onError: (c) => c.json({ error: 'Request body too large' }, 413) })
