// Unit tests for CatalogEngine.getTitleMeta: the details page of a title
import { vi, describe, it, expect, afterAll, beforeEach } from 'vitest'

vi.mock('../src/tmdb/service.js', () => ({
  default: {
    getTitleByTmdbId: vi.fn(),
  },
}))

import { CatalogEngine } from '../src/catalog/engine.js'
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

describe('CatalogEngine.getTitleMeta', () => {
  beforeEach(async () => {
    await cleanup()
    vi.mocked(TMDBService.getTitleByTmdbId).mockReset()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('returns Stremio Meta Object for movie from database', async () => {
    await insertTestTitle(100, 'movie', {
      title: 'Test Movie',
      overview: 'A test movie',
      release_date: '2026-01-15',
      genres: ['action', 'thriller'],
    })

    const meta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')

    expect(meta).toBeDefined()
    expect(meta.id).toBe('tt100')
    expect(meta.type).toBe('movie')
    expect(meta.name).toBe('Test Movie')
    expect(meta.description).toBe('A test movie')
    expect(meta.releaseInfo).toBe('2026-01-15')
    expect(meta.genres).toEqual(['action', 'thriller'])
  })

  it('returns Stremio Meta Object for series from database', async () => {
    await insertTestTitle(200, 'series', {
      title: 'Test Series',
      overview: 'A test series',
      release_date: '2025-06-01',
      genres: ['drama'],
    })

    const meta = await CatalogEngine.getTitleMeta('tmdb:200', 'series')

    expect(meta).toBeDefined()
    expect(meta.id).toBe('tt200')
    expect(meta.type).toBe('series')
    expect(meta.name).toBe('Test Series')
    expect(meta.description).toBe('A test series')
    expect(meta.releaseInfo).toBe('2025-06-01')
    expect(meta.genres).toEqual(['drama'])
  })

  it('uses release_date fallback for cached series without first_air_date', async () => {
    // Cached series record with release_date but no first_air_date
    await insertTestTitle(300, 'series', {
      title: 'Cached Series',
      overview: 'A cached series',
      release_date: '2024-03-10',
      genres: ['comedy'],
    })

    const meta = await CatalogEngine.getTitleMeta('tmdb:300', 'series')

    expect(meta).toBeDefined()
    expect(meta.releaseInfo).toBe('2024-03-10')
  })

  it('returns null for non-existent title', async () => {
    const meta = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie')
    expect(meta).toBeNull()
  })

  it('returns null for invalid canonical ID format', async () => {
    const meta = await CatalogEngine.getTitleMeta('invalid-format', 'movie')
    expect(meta).toBeNull()
  })

  it('returns null for numeric-only ID without tmdb: prefix', async () => {
    const meta = await CatalogEngine.getTitleMeta('12345', 'movie')
    expect(meta).toBeNull()
  })

  it('isolates movie and TV with same TMDB ID', async () => {
    await insertTestTitle(100, 'movie', { title: 'Movie Version', genres: ['action'] })
    await insertTestTitle(100, 'series', { title: 'Series Version', genres: ['drama'] })

    const movieMeta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')
    const seriesMeta = await CatalogEngine.getTitleMeta('tmdb:100', 'series')

    expect(movieMeta.name).toBe('Movie Version')
    expect(movieMeta.genres).toEqual(['action'])
    expect(seriesMeta.name).toBe('Series Version')
    expect(seriesMeta.genres).toEqual(['drama'])
  })

  // TMDB numbers films and series separately: film 1416 and series 1416 are different titles
  it('fetches a film whose TMDB number a stored series also has, and the other way round', async () => {
    await insertTestTitle(1416, 'series', { title: 'A Stored Series' })
    vi.mocked(TMDBService.getTitleByTmdbId).mockResolvedValueOnce({ id: 'movie_tmdb_1416', tmdb_id: 1416, title: 'A Film', media_type: 'movie', tmdb_language: 'ta', genres: '[]' })
    const film = await CatalogEngine.getTitleMeta('tmdb:1416', 'movie')
    expect(TMDBService.getTitleByTmdbId).toHaveBeenCalledWith(1416, 'movie')
    expect(film.name).toBe('A Film')
    expect(film.type).toBe('movie')

    await insertTestTitle(278, 'movie', { title: 'A Stored Film' })
    vi.mocked(TMDBService.getTitleByTmdbId).mockResolvedValueOnce({ id: 'tv_tmdb_278', tmdb_id: 278, title: 'A Series', media_type: 'tv', tmdb_language: 'ta', genres: '[]' })
    const series = await CatalogEngine.getTitleMeta('tmdb:278', 'series')
    expect(TMDBService.getTitleByTmdbId).toHaveBeenLastCalledWith(278, 'tv')
    expect(series.name).toBe('A Series')
    expect(series.type).toBe('series')
  })

  it('omits imdbRating field', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie', imdb_id: 'tt100' })

    const meta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')
    expect(meta.imdbRating).toBeUndefined()
  })

  it('omits internal language classification fields', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie' })

    const meta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')
    expect(meta.tamil_audio).toBeUndefined()
    expect(meta.is_verified).toBeUndefined()
  })

  it('omits optional fields when unavailable', async () => {
    await insertTestTitle(100, 'movie', {
      title: 'Minimal Movie',
      overview: undefined,
      genres: [],
    })

    const meta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')

    expect(meta.id).toBe('tt100')
    expect(meta.type).toBe('movie')
    expect(meta.name).toBe('Minimal Movie')
    expect(meta.description).toBeUndefined()
    expect(meta.genres).toBeUndefined()
  })

  it('does not expose vote_average as imdbRating', async () => {
    await insertTestTitle(100, 'movie', { title: 'Test Movie', vote_average: 8.5 })

    const meta = await CatalogEngine.getTitleMeta('tmdb:100', 'movie')
    expect(meta.vote_average).toBeUndefined()
    expect(meta.imdbRating).toBeUndefined()
  })

  it('tags PostgreSQL ECONNREFUSED as DB error', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    })

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isDB).toBe(true)
    expect(error.isTMDB).toBeUndefined()
    vi.restoreAllMocks()
  })

  it('tags PostgreSQL SQLSTATE failure as DB error', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      const err = new Error('duplicate key violates unique constraint')
      err.code = '23505'
      throw err
    })

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isDB).toBe(true)
    expect(error.isTMDB).toBeUndefined()
    vi.restoreAllMocks()
  })

  it('tags TMDB ECONNREFUSED as TMDB error', async () => {
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    )

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isTMDB).toBe(true)
    expect(error.isDB).toBeUndefined()
  })

  it('tags TMDB network failure as upstream error', async () => {
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(new Error('TMDB API error: connection refused'))

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isTMDB).toBe(true)
    expect(error.isDB).toBeUndefined()
  })

  it('preserves isDB when cache-fill write fails during TMDB sync', async () => {
    const dbError = new Error('PG::Error: cache-fill write failed')
    dbError.code = 'ECONNREFUSED'
    dbError.isDB = true
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(dbError)

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isDB).toBe(true)
    expect(error.isTMDB).toBeUndefined()
  })

  it('preserves isDB when cache-fill SQLSTATE failure occurs during TMDB sync', async () => {
    const dbError = new Error('duplicate key violates unique constraint')
    dbError.code = '23505'
    dbError.isDB = true
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(dbError)

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isDB).toBe(true)
    expect(error.isTMDB).toBeUndefined()
  })

  it('tags PostgreSQL ECONNRESET on DB lookup as DB error', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })
    })

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isDB).toBe(true)
    expect(error.isTMDB).toBeUndefined()
    vi.restoreAllMocks()
  })

  it('tags TMDB ECONNRESET on sync call as TMDB error', async () => {
    vi.mocked(TMDBService.getTitleByTmdbId).mockRejectedValue(
      Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })
    )

    const error = await CatalogEngine.getTitleMeta('tmdb:999999', 'movie').catch((e) => e)
    expect(error).toBeDefined()
    expect(error.isTMDB).toBe(true)
    expect(error.isDB).toBeUndefined()
  })
})
