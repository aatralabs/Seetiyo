// Catalog rules: genre normalization, shared filters, sorting and language priority, catalog
// extras parsing, TMDB normalization and batch sync, and which rows the plain manifest has
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import app from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { CatalogEngine, normalizeGenreTokens, applyCatalogFilters } from '../src/catalog/engine.js'
import TMDBService from '../src/tmdb/service.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { clearClassifications, generateCatalog } from './setup/fixtures.mjs'

const thisYear = new Date().getFullYear()

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(titles)
}

async function insertTitle(tmdbId, mediaType, {
  title = `Title ${tmdbId}`, tamilAudio = 'original', verified = true, genres = ['Drama'],
  releaseDate = `${thisYear - 1}-06-01`, popularity = 10, voteAverage = 7, voteCount = 100,
  classification = true,
} = {}) {
  const id = `${mediaType}_tmdb_${tmdbId}`
  await db.insert(titles).values({
    id, tmdb_id: tmdbId, title, media_type: mediaType, release_date: releaseDate,
    popularity, vote_average: voteAverage, vote_count: voteCount, genres: JSON.stringify(genres),
  })
  if (classification) {
    await db.insert(languageClassifications).values({
      id: `${id}-classification`, title_id: id, tamil_audio: tamilAudio, is_verified: verified,
    })
  }
  return id
}

const json = async (path, init) => {
  const res = await app.request(path, init)
  return { status: res.status, body: await res.json() }
}

beforeEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
})

afterAll(cleanup)

describe('genre normalization', () => {
  it('maps TMDB movie and TV genre names to catalog tokens', () => {
    const tokens = normalizeGenreTokens(['Science Fiction', 'Action & Adventure', 'Sci-Fi & Fantasy', 'Kids', 'Drama'])
    for (const t of ['sci-fi', 'action', 'adventure', 'fantasy', 'family', 'drama']) {
      expect(tokens.has(t)).toBe(true)
    }
  })

  it('TV "Action & Adventure" titles reach action rows; "Science Fiction" matches a sci-fi filter', async () => {
    await insertTitle(5001, 'tv', { genres: ['Action & Adventure'] })
    await insertTitle(5002, 'movie', { tamilAudio: 'dubbed', genres: ['Science Fiction'] })
    await insertTitle(5003, 'tv', { genres: ['Animation'] })

    const mixedAction = await CatalogEngine.buildCatalogCandidates('ta_mixed_action')
    expect(mixedAction.map(t => t.id)).toContain('tv_tmdb_5001')

    const stored = await db.select().from(titles).where(eq(titles.id, 'movie_tmdb_5002'))
    expect(applyCatalogFilters(stored, { genre: ['sci-fi', 'fantasy'] }).map(t => t.id)).toEqual(['movie_tmdb_5002'])
    expect(applyCatalogFilters(stored, { genre: ['comedy'] })).toEqual([])

    const animationSeries = await CatalogEngine.buildCatalogCandidates('ta_mixed_animation')
    expect(animationSeries.map(t => t.id)).toEqual(['tv_tmdb_5003'])
  })
})

describe('shared catalog filters', () => {
  const today = new Date().toISOString().slice(0, 10)
  const future = `${thisYear + 1}-01-01`

  it('latest never includes future releases', () => {
    const rows = [{ release_date: today }, { release_date: future }, { release_date: `${thisYear - 5}-01-01` }]
    expect(applyCatalogFilters(rows, { latest: true }).map(r => r.release_date)).toEqual([today])
  })

  it('reads the year from the date string (no timezone shift)', () => {
    const rows = [{ release_date: `${thisYear - 1}-01-01` }]
    expect(applyCatalogFilters(rows, { latest: true })).toHaveLength(1)
  })

  it('short films stay out, but for one many people know; a search by name finds them', async () => {
    const film = (runtime, vote_count = 0, media_type = 'movie') => ({ runtime, vote_count, media_type })
    const stays = [film(60), film(142), film(null), film(0), film(40, 161), film(22, 0, 'tv')]
    expect(applyCatalogFilters([film(1), film(59), film(40, 9), film(12, null), ...stays])).toEqual(stays)
    expect(applyCatalogFilters([film(12)], { shorts: 'include' })).toHaveLength(1)

    await insertTitle(5101, 'movie', { title: 'Whole Evening' })
    await insertTitle(5102, 'movie', { title: 'Evening Tea', voteCount: 0 })
    await db.update(titles).set({ runtime: 12, poster_path: '/p.jpg' }).where(eq(titles.id, 'movie_tmdb_5102'))
    await db.update(titles).set({ runtime: 140, poster_path: '/p.jpg' }).where(eq(titles.id, 'movie_tmdb_5101'))
    expect((await CatalogEngine.buildCatalogCandidates('ta_latest')).map((t) => t.id)).toEqual(['movie_tmdb_5101'])
    expect((await CatalogEngine.buildCatalogCandidates('ta_search_movies')).map((t) => t.id)).toEqual(['movie_tmdb_5101'])
    const { matches } = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'evening')
    expect(matches.map((match) => match.titleId).sort()).toEqual(['movie_tmdb_5101', 'movie_tmdb_5102'])
  })

  it('min_vote_count excludes titles with too few votes', () => {
    const rows = [{ vote_count: 3 }, { vote_count: 10 }, {}]
    expect(applyCatalogFilters(rows, { min_vote_count: 10 })).toEqual([{ vote_count: 10 }])
  })

  it('top-rated catalogs ignore a perfect score with a handful of votes', async () => {
    await insertTitle(5101, 'movie', { voteAverage: 10, voteCount: 2 })
    await insertTitle(5102, 'movie', { voteAverage: 8, voteCount: 500 })
    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_top_rated')
    expect(result.map(t => t.tmdb_id)).toEqual([5102])
  })
})

describe('sorting and language priority', () => {
  it('sortTitles honours every sort key, in order', () => {
    const rows = [
      { title: 'a', vote_average: 8, vote_count: 10 },
      { title: 'b', vote_average: 8, vote_count: 900 },
      { title: 'c', vote_average: 9, vote_count: 1 },
    ]
    const sorted = CatalogEngine.sortTitles(rows, { vote_average: -1, vote_count: -1 })
    expect(sorted.map(r => r.title)).toEqual(['c', 'b', 'a'])
  })

  it('Tamil-original rows exclude verified dubbed titles (decision D2)', async () => {
    await insertTitle(5201, 'movie', { title: 'Dubbed Hit', tamilAudio: 'dubbed', genres: ['Animation'], popularity: 900 })
    await insertTitle(5202, 'movie', { title: 'Original Small', tamilAudio: 'original', genres: ['Animation'], popularity: 5 })
    await insertTitle(5203, 'movie', { title: 'Original Big', tamilAudio: 'original', genres: ['Animation'], popularity: 50 })

    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_animation')
    expect(result.map(t => t.title)).toEqual(['Original Big', 'Original Small'])
  })

  it('generateCatalog rewrites positions on every run and applies the verified rule', async () => {
    await insertTitle(5301, 'movie', { title: 'Low', popularity: 1 })
    await generateCatalog('ta_mixed_popular')
    await insertTitle(5302, 'movie', { title: 'High', popularity: 99 })
    await insertTitle(5303, 'movie', { title: 'Unverified', popularity: 500, verified: false })
    await generateCatalog('ta_mixed_popular')

    const rows = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_mixed_popular'))
    const byPosition = rows.sort((a, b) => a.position - b.position).map(r => r.title_id)
    expect(byPosition).toEqual(['movie_tmdb_5302', 'movie_tmdb_5301'])
  })
})

describe('catalog extras parsing', () => {
  it('a "." inside the search query is preserved', async () => {
    await insertTitle(5401, 'movie', { title: 'Mr. Local' })
    const { status, body } = await json('/catalog/movie/ta_search_movies/search=Mr.%20Local.json')
    expect(status).toBe(200)
    expect(body.metas.map(m => m.name)).toEqual(['Mr. Local'])
  })

  it('a malformed percent escape returns 200, not 500', async () => {
    const { status, body } = await json('/catalog/movie/ta_search_movies/search=%E0%A4%A.json')
    expect(status).toBe(200)
    expect(Array.isArray(body.metas)).toBe(true)
  })

  it('skip is an exact offset, even when not a multiple of the page size', async () => {
    for (let i = 0; i < 8; i++) {
      await insertTitle(5500 + i, 'movie', { title: `Skiptest ${i}`, popularity: 100 - i })
    }
    const { body } = await json('/catalog/movie/ta_search_movies/search=skiptest&skip=3.json?limit=2')
    expect(body.metas.map(m => m.name)).toEqual(['Skiptest 3', 'Skiptest 4'])
  })

  it('a skip or page far past any list gives an empty page, not an error', async () => {
    await insertTitle(5520, 'movie', { title: 'Far Page' })
    await generateCatalog('ta_classics')
    for (const path of [
      '/catalog/movie/ta_classics/skip=99999999999999999999.json',
      '/catalog/movie/ta_classics.json?page=99999999999999999999&limit=100',
      '/catalog/movie/ta_search_movies/search=far%20page&skip=99999999999999999999.json',
      '/catalog/movie/ta_browse_genre_movies/genre=Drama&skip=99999999999999999999.json',
    ]) {
      const { status, body } = await json(path)
      expect(status, path).toBe(200)
      expect(body.metas, path).toEqual([])
    }
  })

  it('catalog search results use the year as releaseInfo, like /catalog', async () => {
    await insertTitle(5601, 'movie', { title: 'Year Check', releaseDate: '2020-05-05' })
    const { body } = await json('/catalog/movie/ta_search_movies?search=year%20check')
    expect(body.metas[0].releaseInfo).toBe('2020')
  })
})

describe('TMDB normalization and batch sync', () => {
  it('series carry vote and popularity fields', () => {
    const normalized = new TMDBClient('k').normalizeSeriesData({ id: 1, name: 'S', vote_average: 8.1, vote_count: 42, popularity: 12.5 })
    expect(normalized).toMatchObject({ vote_average: 8.1, vote_count: 42, popularity: 12.5 })
  })

  it('genre names from ids and objects are de-duplicated', () => {
    const client = new TMDBClient('k')
    client.genreMap.set(28, 'Action')
    const normalized = client.normalizeMovieData({ id: 1, genre_ids: [28], genres: [{ id: 28, name: 'Action' }] })
    expect(normalized.genres).toEqual(['Action'])
  })

  it('an empty discover result is not reported as a total failure', async () => {
    const result = await TMDBService.syncDiscovered('test', Promise.resolve({ results: [] }), async () => {}, 20)
    expect(result).toEqual({ succeeded: 0, failed: 0, errors: [], total: 0, fetched: 0, deferred: 0 })
  })

  it('latest-release sync bounds the release date to today', async () => {
    const { tmdbClient } = await import('../src/tmdb/service.js')
    const spy = vi.spyOn(tmdbClient, 'discoverMovies').mockResolvedValue({ results: [] })
    await TMDBService.syncList('latest_movies')
    expect(spy.mock.calls[0][0]).toMatchObject({
      with_original_language: 'ta',
      sort_by: 'primary_release_date.desc',
      primary_release_date_lte: new Date().toISOString().slice(0, 10),
    })
  })
})

describe('the plain manifest', () => {
  const ids = async (path) => (await json(path)).body.catalogs.map(c => c.id)

  it('serves the mixed rows, not the movie-only or series-only rows', async () => {
    const mixed = await ids('/manifest.json')
    for (const id of ['ta_mixed_trending', 'ta_mixed_popular', 'ta_mixed_top_rated', 'ta_mixed_dubbed',
      'ta_mixed_dubbed_latest_indian', 'ta_mixed_dubbed_latest_global',
      'ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance', 'ta_mixed_animation', 'ta_mixed_dubbed_animation']) {
      expect(mixed).toContain(id)
    }
    for (const id of ['ta_action', 'ta_comedy', 'ta_romance', 'ta_animation_movies', 'ta_animation_series', 'ta_upcoming',
      'ta_dubbed_latest', 'ta_dubbed_animation', 'ta_dubbed_series']) {
      expect(mixed).not.toContain(id)
    }
  })

  it('mixed genre catalogs are reachable', async () => {
    for (const id of ['ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance', 'ta_mixed_animation']) {
      const { status } = await json(`/catalog/movie/${id}.json`)
      expect(status).toBe(200)
    }
  })
})
