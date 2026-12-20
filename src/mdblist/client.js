// MDBList API client (https://api.mdblist.com, schema at /schema/?format=json).
// Used for MDBList lists shown as rows; ratings are left to the app (Nuvio fetches them
// itself). Every call takes the key to use: always a user's own key from their install
// link (there is no server-wide MDBList key).
//
// Free accounts get 1,000 requests a day per account (all keys together), plus a short-term
// limit of 1,000 reads per 5 minutes.

const MDBLIST_BASE_URL = 'https://api.mdblist.com'
const MDBLIST_TIMEOUT_MS = 10000
const KEY_REGEX = /^[A-Za-z0-9]{8,64}$/

export class MdblistError extends Error {
  constructor(message, { status = null, retryAfterSec = null } = {}) {
    super(message)
    this.name = 'MdblistError'
    this.status = status
    this.retryAfterSec = retryAfterSec
    this.isKeyRejected = status === 401 || status === 403
    this.isRateLimited = status === 429
  }
}

export function isMdblistKeyFormat(key) {
  return typeof key === 'string' && KEY_REGEX.test(key)
}

async function mdblistFetch(path, key, { method = 'GET', query = {}, body } = {}) {
  if (!isMdblistKeyFormat(key)) throw new MdblistError('No valid MDBList key', { status: 401 })
  const url = new URL(path, MDBLIST_BASE_URL)
  for (const [name, value] of Object.entries({ ...query, apikey: key })) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value))
  }
  let response
  try {
    response = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(MDBLIST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new MdblistError(`MDBList request failed: ${error.name === 'TimeoutError' ? 'timed out' : error.message}`)
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers?.get?.('retry-after'))
    // Never include the URL: it carries the key
    throw new MdblistError(`MDBList answered ${response.status}`, {
      status: response.status,
      retryAfterSec: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    })
  }
  try {
    return await response.json()
  } catch (error) {
    // not JSON (a page saying it is down), or cut off
    throw new MdblistError(`MDBList's answer could not be read: ${error.name}`)
  }
}

// The account behind a key: { username, limit, remaining } (throws MdblistError when rejected)
export async function verifyMdblistKey(key) {
  const user = await mdblistFetch('/user', key)
  return {
    username: user?.username || user?.name || null,
    limit: user?.rate_limit ?? user?.api_requests ?? null,
    remaining: user?.rate_limit_remaining ?? null,
  }
}

// ---------- Lists ----------

// A list link as pasted: https://mdblist.com/lists/{username}/{slug}[/...], or a list id
export function parseListReference(input) {
  const text = typeof input === 'string' ? input.trim() : ''
  if (/^\d{1,10}$/.test(text)) return { id: Number(text) }
  let url
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return null
  }
  if (!/(^|\.)mdblist\.com$/i.test(url.hostname)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'lists' || parts.length < 3) return null
  let username, slug
  try {
    [username, slug] = [decodeURIComponent(parts[1]), decodeURIComponent(parts[2])]
  } catch {
    return null // a broken % in the link
  }
  if (!/^[\w.-]{1,80}$/.test(username) || !/^[\w.-]{1,120}$/.test(slug)) return null
  return { username, slug }
}

// List details for a reference from parseListReference: { id, name, kind, items }.
// kind: 'movie' | 'series' | 'mixed', from the list's media type.
export async function getListInfo(reference, key) {
  const path = reference.id
    ? `/lists/${reference.id}`
    : `/lists/${encodeURIComponent(reference.username)}/${encodeURIComponent(reference.slug)}`
  const raw = await mdblistFetch(path, key)
  const info = Array.isArray(raw) ? raw[0] : raw
  const id = Number(info?.id)
  if (!Number.isInteger(id) || id <= 0) throw new MdblistError('MDBList returned no list', { status: 404 })
  return { id, name: typeof info.name === 'string' ? info.name : `MDBList list ${id}`, kind: listKind(info.mediatype), items: Number(info.items) || null }
}

// 'movie' | 'series' | 'mixed', from a list's media type
function listKind(mediatype) {
  const type = String(mediatype || '').toLowerCase()
  return type === 'movie' ? 'movie' : type === 'show' ? 'series' : 'mixed'
}

// Public lists whose name matches the text, most popular first (one MDBList request):
// [{ id, name, kind, items, user, likes, description }]
export async function searchLists(query, key, { limit = 20 } = {}) {
  const result = await mdblistFetch('/lists/search', key, { query: { query, limit } })
  const lists = Array.isArray(result) ? result : Array.isArray(result?.lists) ? result.lists : []
  return lists.map((list) => {
    const id = Number(list?.id)
    if (!Number.isInteger(id) || id <= 0 || typeof list.name !== 'string' || list.private === true) return null
    return {
      id,
      name: list.name,
      kind: listKind(list.mediatype),
      items: Number(list.items) || null,
      user: typeof list.user_name === 'string' ? list.user_name : null,
      likes: Number(list.likes) || 0,
      description: typeof list.description === 'string' && list.description.trim() ? list.description.trim() : null,
    }
  }).filter(Boolean)
}

// The tmdb id of an MDBList title, wherever this response shape keeps it
function tmdbIdOf(item) {
  const id = item?.ids?.tmdb ?? item?.tmdb_id ?? item?.tmdbid ?? null
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500'

// One page of a list's items, in the list's order:
// { items: [{ tmdbId, type: 'movie' | 'series', title, year, poster, description, genres }], received }
// received: how many entries MDBList sent, before the ones we can't use (no TMDB id, not a
// film or a series) were dropped. A page that came back full has
// another page after it.
export async function getListPage(listId, key, { offset = 0, limit = 100 } = {}) {
  const result = await mdblistFetch(`/lists/${listId}/items`, key, {
    query: { limit, offset, unified: 'true', append_to_response: 'poster,description,genres' },
  })
  const items = Array.isArray(result)
    ? result
    : Array.isArray(result?.items) ? result.items : [...(result?.movies || []), ...(result?.shows || [])]
  return { received: items.length, items: usableItems(items) }
}

function usableItems(items) {
  return items.map((item) => {
    const tmdbId = tmdbIdOf(item) ?? (Number.isInteger(item?.id) ? item.id : null)
    const mediatype = String(item?.mediatype || '').toLowerCase()
    if (!tmdbId || (mediatype !== 'movie' && mediatype !== 'show')) return null
    // MDBList hands out small TMDB posters (w200); TVs need the larger size the rows use
    const poster = typeof item.poster === 'string' && item.poster
      ? (/^https?:\/\//.test(item.poster) ? item.poster.replace('image.tmdb.org/t/p/w200/', 'image.tmdb.org/t/p/w500/') : item.poster.startsWith('/') ? `${TMDB_POSTER_BASE}${item.poster}` : null)
      : null
    return {
      tmdbId,
      type: mediatype === 'show' ? 'series' : 'movie',
      title: typeof item.title === 'string' ? item.title : null,
      year: Number.isInteger(item.release_year) ? item.release_year : null,
      poster,
      description: typeof item.description === 'string' ? item.description : null,
      // MDBList genre slugs are lowercase ("action", "sci-fi")
      genres: Array.isArray(item.genres)
        ? item.genres.map((g) => (typeof g === 'string' ? g : g?.name || g?.title)).filter(Boolean).map((g) => g.charAt(0).toUpperCase() + g.slice(1))
        : [],
    }
  }).filter(Boolean)
}
