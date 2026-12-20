// An answer that lacks something for a passing reason (TMDB or MDBList did not answer, a lookup
// limit was reached) is given, and never kept by the app or at the edge: the next try may well
// have it all (src/api/index.js)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import app, { rateLimiters, clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles } from '../src/db/schema.js'
import { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { clearListRowCache } from '../src/mdblist/list-rows.js'
import { parseListReference } from '../src/mdblist/client.js'
import { encryptConfig, normalizeConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { setRuntime } from '../src/runtime.js'

const EDGE = 'cloudflare-cdn-cache-control'
const MDB_KEY = 'abc123def456ghi789'
const FILM = 'movie_tmdb_998501'
const serverKey = tmdbClient.serverApiKey
const found = (id) => ({ id, title: `Found ${id}`, original_language: 'en', poster_path: `/${id}.jpg`, release_date: '2001-05-01', vote_average: 6, genre_ids: [] })

const expectKept = (res) => {
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('max-age=')
  expect(res.headers.has(EDGE)).toBe(true)
  expect(res.headers.has('cache-tag')).toBe(true)
}
const expectNotKept = (res) => {
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.has(EDGE)).toBe(false)
  expect(res.headers.has('cache-tag')).toBe(false)
}

describe('an answer that lacks something for a passing reason', () => {
  beforeAll(async () => {
    process.env.CONFIG_SECRET = process.env.CONFIG_SECRET || 'a-test-secret-that-is-long-enough-123'
    await db.insert(titles).values({ id: FILM, tmdb_id: 998501, title: 'Opened', media_type: 'movie', tmdb_language: 'ta', release_date: '2001-05-01', poster_path: '/o.jpg' })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    setRuntime({ edgeCache: false })
    tmdbClient.serverApiKey = serverKey
    clearSearchFallbackCache()
    clearListRowCache()
    clearManifestCache()
    titleCache.clear()
    await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
  })
  afterAll(() => db.delete(titles).where(eq(titles.id, FILM)))

  const start = () => {
    setRuntime({ edgeCache: true })
    tmdbClient.serverApiKey = 'server-key'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  }

  it('a search TMDB could not answer, or only in part', async () => {
    start()
    const spy = vi.spyOn(tmdbClient, 'searchMovie').mockRejectedValue(new Error('TMDB down'))
    expectNotKept(await app.request('/catalog/movie/ta_search_movies/search=zzqa.json'))
    spy.mockImplementation(async (query, { page }) => {
      if (page === 1) return Array.from({ length: 20 }, (_, i) => found(998600 + i))
      throw new Error('TMDB down')
    })
    expectNotKept(await app.request('/catalog/movie/ta_search_movies/search=zzqa.json'))
    spy.mockResolvedValue([found(998600)])
    expectKept(await app.request('/catalog/movie/ta_search_movies/search=zzqa.json'))
  })

  it('a search past the lookup limit', async () => {
    start()
    vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([])
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false')
    vi.spyOn(rateLimiters.searchFallback, 'take').mockReturnValue({ allowed: false, retryAfterSec: 30 })
    expectNotKept(await app.request('/catalog/movie/ta_search_movies/search=zzqb.json'))
  })

  it('a search where the server never asks TMDB is complete', async () => {
    start()
    tmdbClient.serverApiKey = null
    expectKept(await app.request('/catalog/movie/ta_search_movies/search=zzqc.json'))
  })

  it('a details page whose cast TMDB did not give', async () => {
    start()
    const spy = vi.spyOn(tmdbClient, 'getDetailsExtras').mockRejectedValue(new Error('TMDB down'))
    expectNotKept(await app.request('/meta/movie/tmdb:998501.json'))
    spy.mockResolvedValue({ cast: [], directors: [], writers: [], trailers: [], status: 'Released' })
    expectKept(await app.request('/meta/movie/tmdb:998501.json'))
  })

  it('an MDBList row: the list down, an unreadable answer, a title not checked', async () => {
    start()
    const link = encryptConfig(normalizeConfig({ rows: [{ id: 'mdbl_m_95', name: 'Picks' }], keys: { mdblist: MDB_KEY }, prefs: { hide_adult: true } }), await getConfigSecret())
    const path = `/${link}/catalog/movie/mdbl_m_95.json`
    let answer = () => new Response('down', { status: 503 })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer())
    expectNotKept(await app.request(path))
    answer = () => new Response('<html>Back soon</html>', { status: 200 })
    const unreadable = await app.request(path)
    expectNotKept(unreadable)
    expect(await unreadable.json()).toEqual({ metas: [] })
    answer = () => Response.json([{ id: 998700, ids: { tmdb: 998700 }, mediatype: 'movie', title: 'Unstored', release_year: 2001 }])
    const details = vi.spyOn(tmdbClient, 'getMovieDetails').mockRejectedValue(new Error('TMDB down'))
    expectNotKept(await app.request(path))
    details.mockResolvedValue({ id: 998700, is_adult: false })
    const whole = await app.request(path)
    expectKept(whole)
    expect((await whole.json()).metas.map((meta) => meta.name)).toEqual(['Unstored'])
  })

  it('a list link with a broken % is simply not a list link', () => {
    expect(parseListReference('https://mdblist.com/lists/%E0%A4%A/best')).toBe(null)
  })
})
