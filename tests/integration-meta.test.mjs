// PostgreSQL integration tests: the metadata (details page) endpoints
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('../src/tmdb/service.js', () => ({
  default: {
    getTitleByTmdbId: vi.fn(),
    getDetailsExtras: async () => null,
    getSeriesVideos: async () => [],
  },
}))

import app from '../src/api/index.js'
import TMDBService from '../src/tmdb/service.js'
import { db } from '../src/db/index.js'
import { titles } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'

async function cleanup() {
  await db.delete(titles)
}

async function insertTestTitle(tmdbId, mediaType, data = {}) {
  const id = `${mediaType === 'series' ? 'tv' : 'movie'}_tmdb_${tmdbId}`

  const [existing] = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
  if (existing) return existing

  const [t] = await db.insert(titles).values({
    id,
    tmdb_id: tmdbId,
    title: data.title ?? `Test ${mediaType} ${tmdbId}`,
    original_title: data.original_title ?? `Test ${mediaType} ${tmdbId}`,
    overview: data.overview,
    release_date: data.release_date,
    first_air_date: data.first_air_date,
    vote_average: data.vote_average ?? 7.5,
    vote_count: data.vote_count ?? 100,
    popularity: data.popularity ?? 50.0,
    media_type: mediaType,
    status: data.status ?? 'Released',
    imdb_id: data.imdb_id ?? `tt${tmdbId}`,
    tmdb_language: data.tmdb_language ?? 'en',
    genres: JSON.stringify(data.genres ?? []),
    created_at: new Date(),
    updated_at: new Date(),
  }).returning()

  return t
}

async function fetchMeta(path) {
  const res = await app.fetch(new Request('http://localhost' + path))
  let body
  try {
    body = await res.json()
  } catch {
    body = null
  }
  return { status: res.status, body }
}

describe('Integration — metadata endpoints', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready: titles table missing')
    }
  })

  beforeEach(async () => {
    await cleanup()
    vi.mocked(TMDBService.getTitleByTmdbId).mockReset()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('GET /meta/movie/tmdb:100.json returns movie metadata', async () => {
    await insertTestTitle(100, 'movie', {
      title: 'Test Movie',
      overview: 'A test movie',
      release_date: '2026-01-15',
      genres: ['action', 'thriller'],
    })

    const { status, body } = await fetchMeta('/meta/movie/tmdb:100.json')
    expect(status).toBe(200)
    expect(body.meta).toBeDefined()
    expect(body.meta.id).toBe('tt100')
    expect(body.meta.type).toBe('movie')
    expect(body.meta.name).toBe('Test Movie')
    expect(body.meta.description).toBe('A test movie')
    expect(body.meta.releaseInfo).toBe('2026-01-15')
    expect(body.meta.genres).toEqual(['action', 'thriller'])
  })

  it('GET /meta/series/tmdb:200.json returns series metadata', async () => {
    await insertTestTitle(200, 'series', {
      title: 'Test Series',
      overview: 'A test series',
      release_date: '2025-06-01',
      genres: ['drama'],
    })

    const { status, body } = await fetchMeta('/meta/series/tmdb:200.json')
    expect(status).toBe(200)
    expect(body.meta).toBeDefined()
    expect(body.meta.id).toBe('tt200')
    expect(body.meta.type).toBe('series')
    expect(body.meta.name).toBe('Test Series')
    expect(body.meta.description).toBe('A test series')
    expect(body.meta.releaseInfo).toBe('2025-06-01')
    expect(body.meta.genres).toEqual(['drama'])
  })

  it('GET /meta/series/tmdb:300.json uses release_date fallback for cached series', async () => {
    await insertTestTitle(300, 'series', {
      title: 'Cached Series',
      overview: 'A cached series',
      release_date: '2024-03-10',
      genres: ['comedy'],
    })

    const { status, body } = await fetchMeta('/meta/series/tmdb:300.json')
    expect(status).toBe(200)
    expect(body.meta).toBeDefined()
    expect(body.meta.id).toBe('tt300')
    expect(body.meta.type).toBe('series')
    expect(body.meta.releaseInfo).toBe('2024-03-10')
  })

  it('GET /meta/movie/tmdb:999999.json answers 404 with meta null for a missing title', async () => {
    const { status, body } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(404)
    expect(body.meta).toBeNull()
  })

  it('only good answers may be cached: not found, a bad request and a TMDB failure are not', async () => {
    await insertTestTitle(310, 'movie', { title: 'Cache Me' })
    const cacheControl = async (path) => (await app.fetch(new Request('http://localhost' + path))).headers.get('cache-control')

    expect(await cacheControl('/meta/movie/tmdb:310.json')).toBe('public, max-age=300')
    expect(await cacheControl('/catalog/movie/ta_latest.json')).toBe('public, max-age=120')
    expect(await cacheControl('/manifest.json')).toBe('public, max-age=300')

    expect(await cacheControl('/meta/movie/tmdb:999999.json')).toBe('no-store')
    expect(await cacheControl('/meta/movie/not-an-id.json')).toBe('no-store')
    expect(await cacheControl('/catalog/movie/no_such_row.json')).toBe('no-store')
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValueOnce(Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }))
    expect(await cacheControl('/meta/movie/tmdb:999998.json')).toBe('no-store')
  })

  it('GET /meta/invalid/tmdb:100.json returns 400 for invalid type', async () => {
    const { status } = await fetchMeta('/meta/invalid/tmdb:100.json')
    expect(status).toBe(400)
  })

  it('GET /meta/movie/invalid.json returns 400 for malformed ID', async () => {
    const { status } = await fetchMeta('/meta/movie/invalid.json')
    expect(status).toBe(400)
  })

  it('GET /meta/movie/12345.json returns 400 for numeric-only ID', async () => {
    const { status } = await fetchMeta('/meta/movie/12345.json')
    expect(status).toBe(400)
  })

  it('GET /meta/movie/tmdb:100 (no .json) internal alias works', async () => {
    await insertTestTitle(100, 'movie', { title: 'Alias Movie' })

    const { status, body } = await fetchMeta('/meta/movie/tmdb:100')
    expect(status).toBe(200)
    expect(body.meta).toBeDefined()
    expect(body.meta.id).toBe('tt100')
    expect(body.meta.name).toBe('Alias Movie')
  })

  it('isolates movie and TV with same TMDB ID via HTTP', async () => {
    await insertTestTitle(100, 'movie', { title: 'Movie Version', genres: ['action'] })
    await insertTestTitle(100, 'series', { title: 'Series Version', genres: ['drama'] })

    const movieRes = await fetchMeta('/meta/movie/tmdb:100.json')
    const seriesRes = await fetchMeta('/meta/series/tmdb:100.json')

    expect(movieRes.body.meta.name).toBe('Movie Version')
    expect(movieRes.body.meta.genres).toEqual(['action'])
    expect(seriesRes.body.meta.name).toBe('Series Version')
    expect(seriesRes.body.meta.genres).toEqual(['drama'])
  })

  it('meta object omits imdbRating field', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie', imdb_id: 'tt100' })

    const { body } = await fetchMeta('/meta/movie/tmdb:100.json')
    expect(body.meta.imdbRating).toBeUndefined()
  })

  it('meta object omits internal language classification fields', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie' })

    const { body } = await fetchMeta('/meta/movie/tmdb:100.json')
    expect(body.meta.tamil_audio).toBeUndefined()
    expect(body.meta.is_verified).toBeUndefined()
  })

  it('meta object does not expose vote_average as imdbRating', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie', vote_average: 8.5 })

    const { body } = await fetchMeta('/meta/movie/tmdb:100.json')
    expect(body.meta.vote_average).toBeUndefined()
    expect(body.meta.imdbRating).toBeUndefined()
  })

  it('omits optional fields when unavailable', async () => {
    await insertTestTitle(100, 'movie', {
      title: 'Minimal Movie',
      overview: undefined,
      genres: [],
    })

    const { body } = await fetchMeta('/meta/movie/tmdb:100.json')
    expect(body.meta.id).toBe('tt100')
    expect(body.meta.type).toBe('movie')
    expect(body.meta.name).toBe('Minimal Movie')
    expect(body.meta.description).toBeUndefined()
    expect(body.meta.genres).toBeUndefined()
  })

  it('returns 502 for TMDB network failure on cache miss', async () => {
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(new Error('TMDB API error: connection refused'))

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(502)
  })

  it('returns 500 for PostgreSQL ECONNREFUSED on DB lookup', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    })

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(500)
    vi.restoreAllMocks()
  })

  it('returns 500 for PostgreSQL SQLSTATE failure on DB lookup', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      const err = new Error('duplicate key violates unique constraint')
      err.code = '23505'
      throw err
    })

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(500)
    vi.restoreAllMocks()
  })

  it('returns 500 for PostgreSQL cache-fill write failure during TMDB sync', async () => {
    const dbError = new Error('PG::Error: cache-fill write failed')
    dbError.code = 'ECONNREFUSED'
    dbError.isDB = true
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(dbError)

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(500)
  })

  it('returns 500 for PostgreSQL SQLSTATE failure during TMDB cache-fill sync', async () => {
    const dbError = new Error('duplicate key violates unique constraint')
    dbError.code = '23505'
    dbError.isDB = true
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(dbError)

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(500)
  })

  it('returns 500 for PostgreSQL ECONNRESET on DB lookup', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })
    })

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(500)
    vi.restoreAllMocks()
  })

  it('returns 502 for TMDB ECONNRESET on cache miss', async () => {
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(
      Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })
    )

    const { status } = await fetchMeta('/meta/movie/tmdb:999999.json')
    expect(status).toBe(502)
  })
})
