// Speed: answers are compressed, a rebuild of all rows reads the titles once, a title that
// simply has no IMDb id is not fetched again at every sync, and the first opening of a title
// costs one TMDB request
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { Buffer } from 'node:buffer'
import { inArray, sql } from 'drizzle-orm'
import app from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { refreshCatalogs } from '../src/worker/tasks.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { clearOpenings } from '../src/tmdb/client.js'

const IDS = Array.from({ length: 30 }, (_, i) => 995000 + i)
const titleIds = IDS.map((id) => `movie_tmdb_${id}`)

async function cleanup() {
  await db.delete(catalogResults).where(inArray(catalogResults.title_id, titleIds))
  await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, titleIds))
  await db.delete(titles).where(inArray(titles.id, titleIds))
}

async function insertTamilFilms(count) {
  await db.insert(titles).values(IDS.slice(0, count).map((id, i) => ({
    id: `movie_tmdb_${id}`, tmdb_id: id, title: `Speed Film ${i}`, media_type: 'movie', tmdb_language: 'ta',
    release_date: '2020-01-01', popularity: 100 - i, vote_average: 7, vote_count: 500, genres: '["Action"]',
    overview: 'A long enough description to make the answer worth compressing. '.repeat(4),
    imdb_id: i === 0 ? '' : `tt${id}`, is_adult: false, logo_path: '', poster_path: '/p.jpg', extras_synced_at: sql`now()`,
  })))
  await db.insert(languageClassifications).values(IDS.slice(0, count).map((id) => ({
    id: `movie_tmdb_${id}-c`, title_id: `movie_tmdb_${id}`, tamil_audio: 'original', is_verified: true,
  })))
}

beforeEach(cleanup)
afterEach(() => vi.restoreAllMocks())
afterAll(cleanup)

describe('compressed answers', () => {
  it('a row is sent gzipped to an app that accepts it, and plain to one that does not', async () => {
    await insertTamilFilms(30)
    await refreshCatalogs(['ta_mixed_popular'])

    const plain = await app.request('/catalog/movie/ta_mixed_popular.json?limit=100')
    expect(plain.headers.get('content-encoding')).toBeNull()
    const plainBody = Buffer.from(await plain.arrayBuffer())

    const zipped = await app.request('/catalog/movie/ta_mixed_popular.json?limit=100', { headers: { 'accept-encoding': 'gzip' } })
    expect(zipped.headers.get('content-encoding')).toBe('gzip')
    const zippedBody = Buffer.from(await zipped.arrayBuffer())
    expect(zippedBody.length).toBeLessThan(plainBody.length / 2)
    expect(gunzipSync(zippedBody).toString()).toBe(plainBody.toString())
    expect(JSON.parse(plainBody.toString()).metas.length).toBeGreaterThanOrEqual(30)
  })
})

describe('paging through a row', () => {
  it('every home row tells the app it can be paged, so "See all" goes past the first page', async () => {
    await insertTamilFilms(30)
    await refreshCatalogs(['ta_mixed_popular'])
    const manifest = await (await app.request('/manifest.json')).json()
    const rows = manifest.catalogs.filter((row) => row.showInHome)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) expect(row.extra, row.id).toEqual([{ name: 'skip', isRequired: false }])
  })

  it('the pages follow each other without repeats, and an empty page ends the row', async () => {
    await insertTamilFilms(30)
    await refreshCatalogs(['ta_mixed_popular'])
    const page = async (skip) => (await (await app.request(`/catalog/movie/ta_mixed_popular/skip=${skip}.json`)).json()).metas.map((meta) => meta.id)
    const seen = []
    // the way the apps do it: ask again from the number of titles received so far
    for (let i = 0; i < 20; i++) {
      const ids = await page(seen.length)
      if (ids.length === 0) break
      seen.push(...ids)
    }
    expect(seen.length).toBeGreaterThanOrEqual(30)
    expect(new Set(seen).size).toBe(seen.length)
    expect(await page(seen.length)).toEqual([])
    // the first page is the same with or without skip
    const first = (await (await app.request('/catalog/movie/ta_mixed_popular.json')).json()).metas.map((meta) => meta.id)
    expect(first).toEqual(seen.slice(0, first.length))
  })
})

describe('rebuilding rows', () => {
  it('all rows are built from one read of the titles, with the same result as one by one', async () => {
    await insertTamilFilms(12)
    const rows = ['ta_mixed_popular', 'ta_mixed_top_rated', 'ta_mixed_action', 'ta_classics']
    const single = {}
    for (const id of rows) single[id] = (await CatalogEngine.buildCatalogCandidates(id)).map((title) => [title.id, title.sort_score])

    const read = vi.spyOn(CatalogEngine, 'loadCatalogTitles')
    expect(await refreshCatalogs(rows)).toEqual([])
    expect(read).toHaveBeenCalledTimes(1)

    const loaded = await CatalogEngine.loadCatalogTitles()
    for (const id of rows) {
      const shared = (await CatalogEngine.buildCatalogCandidates(id, loaded)).map((title) => [title.id, title.sort_score])
      expect(shared, id).toEqual(single[id])
    }
    // building a row never changes the shared list (each row works on copies)
    expect(loaded.every((row) => row.sort_score === undefined)).toBe(true)
  })

  it('a row that does not exist is not found, without a database read per request', async () => {
    expect((await app.request('/catalog/movie/no_such_row.json')).status).toBe(404)
    expect((await app.request('/catalog/series/ta_mixed_popular.json')).status).toBe(404) // wrong type
    expect((await app.request('/catalog/movie/ta_mixed_popular.json')).status).toBe(200)
  })
})

describe('sync', () => {
  it('a recently stored title with no IMDb id on TMDB gets list updates only', async () => {
    await insertTamilFilms(2) // the first has imdb_id '' (TMDB has none)
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const list = Promise.resolve({ results: [{ id: IDS[0], popularity: 5, vote_average: 7.5, vote_count: 120 }, { id: IDS[1], popularity: 6 }] })
    const result = await TMDBService.syncDiscovered('test films', list, TMDBService.syncMovie, 10)
    expect(result).toMatchObject({ succeeded: 2, failed: 0 })
    expect(sync).not.toHaveBeenCalled()
    // written in one statement for both
    const written = await db.select({ id: titles.id, popularity: titles.popularity, vote_average: titles.vote_average, vote_count: titles.vote_count })
      .from(titles).where(inArray(titles.id, titleIds.slice(0, 2))).orderBy(titles.id)
    expect(written).toEqual(expect.arrayContaining([
      { id: titleIds[0], popularity: 5, vote_average: 7.5, vote_count: 120 },
      { id: titleIds[1], popularity: 6, vote_average: null, vote_count: null },
    ]))

    // never looked up (null): fetched in full
    await db.update(titles).set({ imdb_id: null }).where(inArray(titles.id, [titleIds[1]]))
    await TMDBService.syncDiscovered('test films', Promise.resolve({ results: [{ id: IDS[1], popularity: 6 }] }), TMDBService.syncMovie, 10)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith(IDS[1])
  })

  it('a film TMDB has no IMDb id for is stored with an empty id, not an unknown one', async () => {
    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue({
      tmdb_id: IDS[5], title: 'No IMDb Yet', original_title: 'No IMDb Yet', media_type: 'movie', original_language: 'ta',
      imdb_id: null, genres: [], logo_path: '', is_adult: false, poster_path: null, backdrop_path: null,
    })
    const stored = await TMDBService.syncMovie(IDS[5])
    expect(stored.imdb_id).toBe('')
    titleCache.clear()
  })
})

describe('first opening of a title', () => {
  const originalFetch = global.fetch
  const originalKey = tmdbClient.serverApiKey
  afterEach(() => {
    global.fetch = originalFetch
    tmdbClient.serverApiKey = originalKey
    clearOpenings()
    titleCache.clear()
  })

  it('a film new to the database is opened with one TMDB request', async () => {
    const id = IDS[9]
    const urls = []
    global.fetch = vi.fn(async (url) => {
      urls.push(String(url))
      return {
        ok: true, status: 200,
        json: async () => ({
          id, title: 'Opened Once', original_title: 'Opened Once', original_language: 'ta', release_date: '2021-05-05', runtime: 150,
          genres: [{ id: 28, name: 'Action' }], overview: 'A story.', status: 'Released',
          images: { logos: [] }, keywords: { keywords: [] }, release_dates: { results: [] },
          credits: { cast: [{ id: 1, name: 'Lead Actor', character: 'Hero', order: 0 }], crew: [] },
          videos: { results: [] }, translations: { translations: [] }, alternative_titles: { titles: [] },
        }),
      }
    })
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    clearOpenings()
    titleCache.clear()

    const res = await app.request(`/meta/movie/tmdb:${id}.json`)
    expect(res.status).toBe(200)
    const { meta } = await res.json()
    expect(meta.name).toBe('Opened Once')
    expect(meta.runtime).toBe('150 min')
    expect(JSON.stringify(meta)).toContain('Lead Actor')
    expect(urls.filter((url) => url.includes('api.themoviedb.org'))).toHaveLength(1)
  })
})
