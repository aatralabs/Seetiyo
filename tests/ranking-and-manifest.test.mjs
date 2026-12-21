// How rows rank and fill: percentile ranking, trending, popularity thresholds, which titles a
// row takes and in what order, the verified English fallback, search by original title, TMDB
// attribution, and the plain manifest
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { generateCatalog } from './setup/fixtures.mjs'
import { eq } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, titleSourceRankings } from '../src/db/schema.js'
import { CatalogEngine, percentileScores, rankByPercentile, applyCatalogFilters } from '../src/catalog/engine.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'
import { TRENDING_SOURCES } from '../src/db/source-ids.js'
import { classifyFromPrimaryLanguage } from '../src/language/classification-service.js'

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles) // cascades to title_source_rankings
}

async function insertTitle(tmdbId, mediaType, {
  title = `Title ${tmdbId}`, originalTitle = null, tamilAudio = 'original', verified = true,
  genres = ['Drama'], releaseDate = daysAgo(30), popularity = 10, voteAverage = 7, voteCount = 100,
} = {}) {
  const id = `${mediaType}_tmdb_${tmdbId}`
  await db.insert(titles).values({
    id, tmdb_id: tmdbId, title, original_title: originalTitle, media_type: mediaType, release_date: releaseDate,
    popularity, vote_average: voteAverage, vote_count: voteCount, genres: JSON.stringify(genres),
  })
  await db.insert(languageClassifications).values({
    id: `${id}-classification`, title_id: id, tamil_audio: tamilAudio, is_verified: verified,
  })
  return id
}

async function addTrending(mediaType, titleId, rank) {
  const source = TRENDING_SOURCES[mediaType]
  await db.insert(titleSourceRankings).values({ id: `${source}:${titleId}`, source, title_id: titleId, rank })
}

const ids = (rows) => rows.map((row) => row.id)

beforeEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
})

afterAll(cleanup)

describe('percentile ranking', () => {
  it('a worked example: per-media-type percentiles, combined order', () => {
    const rows = [
      { title: 'Movie A', media_type: 'movie', popularity: 95, vote_average: 8, tmdb_id: 1 },
      { title: 'Movie B', media_type: 'movie', popularity: 90, vote_average: 8, tmdb_id: 2 },
      { title: 'Movie C', media_type: 'movie', popularity: 85, vote_average: 8, tmdb_id: 3 },
      { title: 'Series X', media_type: 'tv', popularity: 72, vote_average: 7, tmdb_id: 4 },
      { title: 'Series Y', media_type: 'tv', popularity: 55, vote_average: 7, tmdb_id: 5 },
      { title: 'Series Z', media_type: 'tv', popularity: 20, vote_average: 7, tmdb_id: 6 },
    ]
    const scores = percentileScores(rows, (row) => row.popularity)
    expect(rows.map((row) => Number(scores.get(row).toFixed(4)))).toEqual([0.8333, 0.5, 0.1667, 0.8333, 0.5, 0.1667])
    expect(rankByPercentile(rows, (row) => row.popularity).map((row) => row.title))
      .toEqual(['Movie A', 'Series X', 'Movie B', 'Series Y', 'Movie C', 'Series Z'])
  })

  it('equal values share a score; zero is valid; missing values rank last', () => {
    const rows = [
      { media_type: 'movie', popularity: 10, tmdb_id: 1 },
      { media_type: 'movie', popularity: 10, tmdb_id: 2 },
      { media_type: 'movie', popularity: 0, tmdb_id: 3 },
      { media_type: 'movie', popularity: null, tmdb_id: 4 },
    ]
    const scores = percentileScores(rows, (row) => row.popularity)
    expect(scores.get(rows[0])).toBe(scores.get(rows[1]))
    expect(scores.get(rows[2])).toBeCloseTo(1 / 6)
    expect(scores.get(rows[3])).toBe(-1)
    expect(rankByPercentile(rows, (row) => row.popularity).map((row) => row.tmdb_id)).toEqual([1, 2, 3, 4])
  })

  it('mixed popular rows rank by percentile, not by strict movie/series alternation', async () => {
    for (const [id, pop] of [[1, 95], [2, 90], [3, 85], [4, 80]]) await insertTitle(id, 'movie', { popularity: pop })
    await insertTitle(5, 'tv', { popularity: 50 })
    await insertTitle(6, 'tv', { popularity: 10 })
    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_popular')
    // percentiles: movies .875 .625 .375 .125; series .75 .25
    expect(ids(result)).toEqual(['movie_tmdb_1', 'tv_tmdb_5', 'movie_tmdb_2', 'movie_tmdb_3', 'tv_tmdb_6', 'movie_tmdb_4'])
  })

  it('mixed top-rated rows compare ratings within each media type', async () => {
    await insertTitle(1, 'movie', { voteAverage: 9 })
    await insertTitle(2, 'movie', { voteAverage: 8 })
    await insertTitle(3, 'tv', { voteAverage: 7 })
    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_top_rated')
    expect(ids(result)).toEqual(['movie_tmdb_1', 'tv_tmdb_3', 'movie_tmdb_2'])
  })

  it('persists the percentile as sort_score', async () => {
    await insertTitle(1, 'movie', { popularity: 50 })
    await generateCatalog('ta_mixed_popular')
    const [row] = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_mixed_popular'))
    expect(row.sort_score).toBe(0.5)
  })
})

describe('trending', () => {
  it('lists trending titles first by trending rank, then recent popular titles', async () => {
    const a = await insertTitle(1, 'movie', { popularity: 1 })
    const b = await insertTitle(2, 'movie', { popularity: 500 })
    const s = await insertTitle(3, 'tv', { popularity: 1, releaseDate: '2015-01-01' }) // old series, still trending
    const recent = await insertTitle(4, 'movie', { popularity: 99, releaseDate: daysAgo(20) })
    await insertTitle(5, 'movie', { popularity: 999, releaseDate: daysAgo(3 * 365) }) // old, not trending: excluded
    const unverified = await insertTitle(6, 'movie', { verified: false })
    const dubbed = await insertTitle(7, 'movie', { tamilAudio: 'dubbed' })
    await addTrending('movie', a, 5)
    await addTrending('movie', b, 50)
    await addTrending('tv', s, 30)
    await addTrending('movie', unverified, 1)
    await addTrending('movie', dubbed, 2)

    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_trending')
    // movie cohort by rank: a .75, b .25; tv cohort: s .5
    expect(ids(result)).toEqual([a, s, b, recent])
    expect(result.at(-1).sort_score).toBeLessThan(result[2].sort_score)
  })

  it('Trending and Popular are different rows', async () => {
    const trending = await insertTitle(1, 'movie', { popularity: 1, voteCount: 0 })
    const popular = await insertTitle(2, 'movie', { popularity: 900, releaseDate: daysAgo(2000) })
    await addTrending('movie', trending, 1)
    expect(ids(await CatalogEngine.buildCatalogCandidates('ta_mixed_trending'))).toEqual([trending])
    expect(ids(await CatalogEngine.buildCatalogCandidates('ta_mixed_popular'))).toEqual([popular]) // needs votes
  })
})

describe('popular vote thresholds per media type', () => {
  it('a number applies to every row; an object sets one threshold per media type', () => {
    const rows = [
      { media_type: 'movie', vote_count: 49 },
      { media_type: 'movie', vote_count: 50 },
      { media_type: 'tv', vote_count: 4 },
      { media_type: 'tv', vote_count: 5 },
    ]
    expect(applyCatalogFilters(rows, { min_vote_count: 10 })).toEqual([rows[0], rows[1]])
    expect(applyCatalogFilters(rows, { min_vote_count: { movie: 50, tv: 5 } })).toEqual([rows[1], rows[3]])
    expect(applyCatalogFilters(rows, { min_vote_count: { movie: 50 } })).toEqual([rows[1], rows[2], rows[3]])
  })

  it('Popular Tamil Movies & Series needs 50 votes for movies and 5 for series', async () => {
    const movie = await insertTitle(1, 'movie', { voteCount: 50 })
    await insertTitle(2, 'movie', { voteCount: 49, popularity: 900 })
    const series = await insertTitle(3, 'tv', { voteCount: 5 })
    await insertTitle(4, 'tv', { voteCount: 4, popularity: 900 })
    expect(ids(await CatalogEngine.buildCatalogCandidates('ta_mixed_popular')).sort()).toEqual([movie, series].sort())
  })
})

describe('trending sync', () => {
  function mockSyncMovie() {
    return vi.spyOn(TMDBService, 'syncMovie').mockImplementation(async (tmdbId) => {
      const id = `movie_tmdb_${tmdbId}`
      await db.insert(titles).values({ id, tmdb_id: tmdbId, title: `T${tmdbId}`, media_type: 'movie' }).onConflictDoNothing()
      return { id }
    })
  }
  const snapshot = () => db.select().from(titleSourceRankings).where(eq(titleSourceRankings.source, TRENDING_SOURCES.movie))

  it('scans pages until it has enough Tamil titles, keeping global rank and skipping repeats', async () => {
    mockSyncMovie()
    const pages = {
      1: [{ id: 1, original_language: 'en' }, { id: 11, original_language: 'ta' }],
      2: [{ id: 11, original_language: 'ta' }, { id: 12, original_language: 'ta' }],
      3: [{ id: 13, original_language: 'ta' }],
    }
    const spy = vi.spyOn(tmdbClient, 'getTrending').mockImplementation(async (mediaType, { page }) =>
      ({ results: pages[page], page, total_pages: 3 }))

    const result = await TMDBService.syncTrendingTamil('movie', { target: 2 })
    expect(result).toMatchObject({ succeeded: 2, failed: 0, total: 2 })
    // page 1, then pages 2 and 3 together; page 3 is not read once page 2 has enough
    expect(spy).toHaveBeenCalledTimes(3)
    const rows = (await snapshot()).sort((x, y) => x.rank - y.rank)
    expect(rows.map((row) => [row.title_id, row.rank])).toEqual([['movie_tmdb_11', 2], ['movie_tmdb_12', 4]])
  })

  it('asks for further pages five at a time, and no more once it has enough', async () => {
    mockSyncMovie()
    const spy = vi.spyOn(tmdbClient, 'getTrending').mockImplementation(async (mediaType, { page }) =>
      ({ results: page === 4 ? [{ id: 40, original_language: 'ta' }] : [{ id: page, original_language: 'en' }], page, total_pages: 50 }))

    await TMDBService.syncTrendingTamil('movie', { target: 1 })
    expect(spy.mock.calls.map(([, { page }]) => page)).toEqual([1, 2, 3, 4, 5, 6])
    expect((await snapshot()).map((row) => [row.title_id, row.rank])).toEqual([['movie_tmdb_40', 4]])
  })

  it('reads every page up to the last when there are too few Tamil titles', async () => {
    mockSyncMovie()
    const spy = vi.spyOn(tmdbClient, 'getTrending').mockImplementation(async (mediaType, { page }) =>
      ({ results: page === 7 ? [{ id: 70, original_language: 'ta' }] : [{ id: page, original_language: 'en' }], page, total_pages: 8 }))

    const result = await TMDBService.syncTrendingTamil('movie', { target: 5, maxPages: 7 })
    expect(spy.mock.calls.map(([, { page }]) => page)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(result).toMatchObject({ succeeded: 1, total: 1 })
  })

  it('keeps the previous snapshot when the scan fails; an empty scan publishes an empty snapshot', async () => {
    mockSyncMovie()
    vi.spyOn(tmdbClient, 'getTrending').mockResolvedValueOnce({ results: [{ id: 21, original_language: 'ta' }], page: 1, total_pages: 1 })
    await TMDBService.syncTrendingTamil('movie')
    expect(await snapshot()).toHaveLength(1)

    vi.spyOn(tmdbClient, 'getTrending').mockRejectedValueOnce(new Error('TMDB down'))
    await expect(TMDBService.syncTrendingTamil('movie')).rejects.toThrow('TMDB down')
    expect(await snapshot()).toHaveLength(1)

    vi.spyOn(tmdbClient, 'getTrending').mockResolvedValueOnce({ results: [{ id: 1, original_language: 'en' }], page: 1, total_pages: 1 })
    await TMDBService.syncTrendingTamil('movie')
    expect(await snapshot()).toHaveLength(0)
  })
})

describe('eligibility and ordering', () => {
  it('Latest Tamil Series excludes dubbed series', async () => {
    const original = await insertTitle(1, 'tv')
    await insertTitle(2, 'tv', { tamilAudio: 'dubbed' })
    expect(ids(await CatalogEngine.buildCatalogCandidates('ta_latest_series'))).toEqual([original])
  })

  it('Latest Tamil Dubbed (Global) is ordered by release date, not popularity', async () => {
    const older = await insertTitle(1, 'movie', { tamilAudio: 'dubbed', releaseDate: daysAgo(100), popularity: 900 })
    const newer = await insertTitle(2, 'movie', { tamilAudio: 'dubbed', releaseDate: daysAgo(10), popularity: 1 })
    expect(ids(await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed_latest_global'))).toEqual([newer, older])
  })
})

describe('English fallback verification', () => {
  async function insertBare(tmdbId, mediaType = 'movie') {
    const id = `${mediaType}_tmdb_${tmdbId}`
    await db.insert(titles).values({ id, tmdb_id: tmdbId, title: `T${tmdbId}`, media_type: mediaType })
    return id
  }
  const classificationOf = async (titleId) =>
    (await db.select().from(languageClassifications).where(eq(languageClassifications.title_id, titleId)))[0]

  it('TMDB English-original titles are verified English fallback; other languages stay unverified', async () => {
    const en = await insertBare(1)
    const ko = await insertBare(2)
    await classifyFromPrimaryLanguage(en, 'en')
    await classifyFromPrimaryLanguage(ko, 'ko')
    expect(await classificationOf(en)).toMatchObject({ tamil_audio: 'english_fallback', is_verified: true })
    expect(await classificationOf(ko)).toMatchObject({ tamil_audio: 'unverified', is_verified: false })
  })

  it('re-sync verifies an unverified English row', async () => {
    const plain = await insertBare(1)
    await db.insert(languageClassifications).values({ id: `${plain}-c`, title_id: plain, tamil_audio: 'english_fallback', is_verified: false })
    await classifyFromPrimaryLanguage(plain, 'en')
    expect((await classificationOf(plain)).is_verified).toBe(true)
  })

  it('English rows exclude unverified English titles', async () => {
    const verified = await insertTitle(1, 'movie', { tamilAudio: 'english_fallback' })
    await insertTitle(2, 'movie', { tamilAudio: 'english_fallback', verified: false })
    expect(ids(await CatalogEngine.buildCatalogCandidates('en_popular'))).toEqual([verified])
  })
})

describe('search matches the original title', () => {
  it('finds a Tamil film by its Tamil-script title in catalog search', async () => {
    await insertTitle(1, 'movie', { title: 'Jailer', originalTitle: 'ஜெயிலர்' })
    await insertTitle(2, 'movie', { title: 'Other', originalTitle: 'வேறு' })
    const query = encodeURIComponent('ஜெயிலர்')

    const catalog = await (await app.request(`/catalog/movie/ta_search_movies/search=${query}.json`)).json()
    expect(catalog.metas.map((m) => m.name)).toEqual(['Jailer'])
  })
})

describe('TMDB attribution', () => {
  it('the manifest description and the root endpoint carry the TMDB notice and the JustWatch credit', async () => {
    const notice = 'This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.'
    // TMDB's streaming data is JustWatch's, to be credited wherever it is shown
    const credit = 'Streaming availability data: JustWatch.'
    for (const profile of ['mixed', 'separate']) {
      clearManifestCache()
      const manifest = await (await app.request(`/manifest.json?profile=${profile}`)).json()
      expect(manifest.description).toContain('Tamil films, series and dubs as catalogs') // what it is, for lists of addons
      expect(manifest.description).toContain(notice)
      expect(manifest.description).toContain(credit)
    }
    expect((await (await app.request('/', { headers: { accept: 'application/json' } })).json()).attribution).toBe(`${notice} ${credit}`)
  })
})

describe('the claim of the page on stremio-addons.net', () => {
  afterEach(() => {
    delete process.env.STREMIO_ADDONS_SIGNATURE
    clearManifestCache()
  })

  it('is in the plain manifest alone, and only when set', async () => {
    const manifest = async (path = '/manifest.json') => {
      clearManifestCache()
      return (await app.request(path)).json()
    }
    expect(await manifest()).not.toHaveProperty('stremioAddonsConfig')
    process.env.STREMIO_ADDONS_SIGNATURE = ' eyJhbGciOiJkaXIifQ..iv_1.text-2.tag3 '
    expect((await manifest()).stremioAddonsConfig).toEqual({ issuer: 'https://stremio-addons.net', signature: 'eyJhbGciOiJkaXIifQ..iv_1.text-2.tag3' })
    // a personal link is no listing
    const made = await (await app.request('/api/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { rows: ['ta_latest'] } }) })).json()
    expect(await manifest(new URL(made.manifest_url).pathname)).not.toHaveProperty('stremioAddonsConfig')
    process.env.STREMIO_ADDONS_SIGNATURE = 'not a signature'
    expect(await manifest()).not.toHaveProperty('stremioAddonsConfig')
  })
})

describe('manifest', () => {
  it('the plain manifest: id community.seetiyo, the 17 default rows and the 2 search rows', async () => {
    clearManifestCache()
    const manifest = await (await app.request('/manifest.json')).json()
    expect(manifest.id).toBe('community.seetiyo')
    expect(manifest.catalogs).toHaveLength(19)
    expect(manifest.catalogs.filter((c) => c.showInHome)).toHaveLength(17)
    // Home order: Tamil, Tamil dubbed, genres, animation, English, then search
    expect(manifest.catalogs.map((c) => c.id)).toEqual([
      'ta_latest', 'ta_latest_series', 'ta_mixed_trending', 'ta_mixed_popular', 'ta_mixed_top_rated',
      'ta_mixed_dubbed_latest_indian', 'ta_mixed_dubbed_latest_global', 'ta_mixed_dubbed',
      'ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance', 'ta_classics',
      'ta_mixed_animation', 'ta_mixed_dubbed_animation',
      'en_popular', 'en_series', 'en_animation',
      'ta_search_movies', 'ta_search_series',
    ])
  })

  it('hides discovery rows with no items, keeps search, and shows a row once it is filled', async () => {
    process.env.HIDE_EMPTY_CATALOGS = 'true'
    try {
      const manifestIds = async () => {
        clearManifestCache()
        return (await (await app.request('/manifest.json')).json()).catalogs.map((c) => c.id)
      }
      const before = await manifestIds()
      expect(before).toEqual(['ta_search_movies', 'ta_search_series'])

      await insertTitle(1, 'movie', { releaseDate: daysAgo(5) })
      await generateCatalog('ta_latest')
      const after = await manifestIds()
      expect(after).toContain('ta_latest')
      expect(after).not.toContain('ta_mixed_dubbed')
      expect(after).toContain('ta_search_movies')
    } finally {
      process.env.HIDE_EMPTY_CATALOGS = 'false'
      clearManifestCache()
    }
  })

  it('the reality row is opt-in only: not in the plain manifest', async () => {
    clearManifestCache()
    const ids = (await (await app.request('/manifest.json')).json()).catalogs.map((c) => c.id)
    expect(ids).not.toContain('ta_reality')
  })
})
