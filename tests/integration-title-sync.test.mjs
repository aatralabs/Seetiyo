// PostgreSQL integration tests: title sync with the canonical id
// Tests that titles are inserted with canonical IDs and classifications persist
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { db } from '../src/db/index.js'
import { titles, languageClassifications } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'

async function cleanup() {
  await db.delete(languageClassifications)
  await db.delete(titles)
}

function movieData(tmdbId, overrides = {}) {
  return {
    tmdb_id: tmdbId,
    imdb_id: `tt${tmdbId}`,
    title: overrides.title ?? `Test Movie ${tmdbId}`,
    original_title: overrides.original_title ?? `Test Movie ${tmdbId}`,
    overview: 'Test overview',
    release_date: '2026-01-01',
    vote_average: 7.5,
    vote_count: 100,
    popularity: 50.0,
    media_type: 'movie',
    status: 'Released',
    original_language: 'ta',
    tamil_audio: 'original',
    genres: ['drama'],
    genre_ids: [18],
    poster_path: `/${tmdbId}poster.jpg`,
    backdrop_path: `/${tmdbId}backdrop.jpg`,
    poster_url: `https://image.tmdb.org/t/pw500/${tmdbId}poster.jpg`,
    backdrop_url: `https://image.tmdb.org/t/poriginal/${tmdbId}backdrop.jpg`,
    ...overrides,
  }
}

function seriesData(tmdbId, overrides = {}) {
  return {
    tmdb_id: tmdbId,
    imdb_id: `tt${tmdbId}-series`,
    name: overrides.name ?? `Test Series ${tmdbId}`,
    original_name: overrides.original_name ?? `Test Series ${tmdbId}`,
    overview: 'Test series overview',
    first_air_date: '2026-01-01',
    last_air_date: '2026-12-01',
    number_of_seasons: 1,
    number_of_episodes: 10,
    media_type: 'tv',
    status: 'Released',
    original_language: 'ta',
    tamil_audio: 'original',
    genres: ['drama'],
    genre_ids: [18],
    poster_path: `/${tmdbId}sposter.jpg`,
    backdrop_path: `/${tmdbId}sbackdrop.jpg`,
    poster_url: `https://image.tmdb.org/t/pw500/${tmdbId}sposter.jpg`,
    backdrop_url: `https://image.tmdb.org/t/poriginal/${tmdbId}sbackdrop.jpg`,
    ...overrides,
  }
}

describe('Integration — Title sync with canonical ID', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready: titles table missing')
    }
  })

  beforeEach(async () => {
    await cleanup()
    vi.spyOn(tmdbClient, 'getMovieDetails').mockReset()
    vi.spyOn(tmdbClient, 'getSeriesDetails').mockReset()
  })

  afterAll(async () => {
    await cleanup()
    vi.restoreAllMocks()
  })

  it('syncMovie persists title with explicit canonical ID', async () => {
    const tmdbId = 1300968
    const id = `movie_tmdb_${tmdbId}`
    const data = movieData(tmdbId)

    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue(data)

    const result = await TMDBService.syncMovie(tmdbId)

    expect(result).toBeDefined()
    expect(result.id).toBe(id)
    expect(result.tmdb_id).toBe(tmdbId)
    expect(result.title).toBe('Test Movie 1300968')
    expect(result.media_type).toBe('movie')

    // Verify row in database
    const rows = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(id)
    expect(rows[0].tmdb_id).toBe(tmdbId)
    expect(rows[0].title).toBe('Test Movie 1300968')
    expect(rows[0].media_type).toBe('movie')
    expect(rows[0].poster_path).toBe('/1300968poster.jpg')
    expect(rows[0].backdrop_path).toBe('/1300968backdrop.jpg')
  })

  it('syncMovie persists language classification', async () => {
    const tmdbId = 987654
    const id = `movie_tmdb_${tmdbId}`
    const data = movieData(tmdbId)

    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue(data)

    await TMDBService.syncMovie(tmdbId)

    const classifications = await db
      .select()
      .from(languageClassifications)
      .where(eq(languageClassifications.title_id, id))
      .limit(1)

    expect(classifications).toHaveLength(1)
    expect(classifications[0].title_id).toBe(id)
    expect(classifications[0].tamil_audio).toBe('original')
    expect(classifications[0].is_verified).toBe(true)
  })

  it('re-syncing same movie does not create duplicate', async () => {
    const tmdbId = 111111
    const id = `movie_tmdb_${tmdbId}`
    const data = movieData(tmdbId)

    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue(data)

    const first = await TMDBService.syncMovie(tmdbId)
    const second = await TMDBService.syncMovie(tmdbId)

    expect(first.id).toBe(id)
    expect(second.id).toBe(id)

    const rows = await db.select().from(titles).where(eq(titles.id, id))
    expect(rows).toHaveLength(1)
  })

  it('series with same TMDB ID uses different canonical ID', async () => {
    const tmdbId = 222222
    const movieId = `movie_tmdb_${tmdbId}`
    const seriesId = `tv_tmdb_${tmdbId}`

    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue(movieData(tmdbId))
    vi.spyOn(tmdbClient, 'getSeriesDetails').mockResolvedValue(seriesData(tmdbId))

    const movie = await TMDBService.syncMovie(tmdbId)
    const series = await TMDBService.syncSeries(tmdbId)

    expect(movie.id).toBe(movieId)
    expect(series.id).toBe(seriesId)
    expect(movie.id).not.toBe(series.id)

    const movieRows = await db.select().from(titles).where(eq(titles.id, movieId))
    const seriesRows = await db.select().from(titles).where(eq(titles.id, seriesId))
    expect(movieRows).toHaveLength(1)
    expect(seriesRows).toHaveLength(1)

    expect(movieRows[0].tmdb_id).toBe(tmdbId)
    expect(seriesRows[0].tmdb_id).toBe(tmdbId)
    expect(movieRows[0].media_type).toBe('movie')
    expect(seriesRows[0].media_type).toBe('tv')
  })

  it('one failed title does not prevent subsequent titles from syncing', async () => {
    const failedTmdbId = 999999
    const successTmdbId = 555666
    const successId = `movie_tmdb_${successTmdbId}`
    const successMovieData = movieData(successTmdbId, { title: 'Success Movie' })

    // First call fails (getMovieDetails returns null), second succeeds
    vi.spyOn(tmdbClient, 'getMovieDetails')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(successMovieData)

    const first = await TMDBService.syncMovie(failedTmdbId)
    expect(first).toBeNull()

    const second = await TMDBService.syncMovie(successTmdbId)
    expect(second).toBeDefined()
    expect(second.id).toBe(successId)

    // Verify the successful title was persisted
    const rows = await db.select().from(titles).where(eq(titles.id, successId))
    expect(rows).toHaveLength(1)
  })
})
