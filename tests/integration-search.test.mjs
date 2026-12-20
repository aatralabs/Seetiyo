// PostgreSQL integration tests: search in the search rows
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import app from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'

const SEARCH_ENABLED_IDS = new Set(['ta_search_movies', 'ta_search_series'])

async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertTestTitle(tmdbId, mediaType, title, tamilAudio, genres = [], posterPath = null, backdropPath = null) {
  const id = `${mediaType}_tmdb_${tmdbId}`

  const [existing] = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
  if (existing) return existing

  const [t] = await db.insert(titles).values({
    id,
    tmdb_id: tmdbId,
    title,
    original_title: title,
    overview: 'Test overview',
    release_date: '2026-01-01',
    vote_average: 7.5,
    vote_count: 100,
    popularity: 50.0,
    tmdb_language: 'en',
    media_type: mediaType,
    status: 'Released',
    imdb_id: `tt${tmdbId}`,
    genres: JSON.stringify(genres),
    poster_path: posterPath,
    backdrop_path: backdropPath,
    created_at: new Date(),
    updated_at: new Date(),
  }).onConflictDoNothing().returning()

  if (!t) {
    const [fallback] = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
    return fallback
  }

  await db.insert(languageClassifications).values({
    id: `${id}-classification`,
    title_id: t.id,
    tamil_audio: tamilAudio,
    last_verified: new Date(),
    is_verified: true,
  }).onConflictDoNothing()

  return t
}

describe('Integration — catalog-context search', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready: titles table missing')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  async function fetchCatalog(path) {
    const res = await app.fetch(new Request('http://localhost' + path))
    let body
    try {
      body = await res.json()
    } catch {
      body = null
    }
    return { status: res.status, body }
  }

  it('manifest includes search extra only on search catalogues', async () => {
    const { status, body } = await fetchCatalog('/manifest.json')
    expect(status).toBe(200)
    expect(body.catalogs.length).toBe(19)

    const searchCatalogues = body.catalogs.filter(c => SEARCH_ENABLED_IDS.has(c.id))
    const discoveryCatalogues = body.catalogs.filter(c => !SEARCH_ENABLED_IDS.has(c.id))

    // Search catalogues: showInHome: false, with search+skip extras
    expect(searchCatalogues).toHaveLength(2)
    for (const c of searchCatalogues) {
      expect(c.showInHome).toBe(false)
      expect(c.extra).toEqual([
        { name: 'search', isRequired: true },
        { name: 'skip', isRequired: false },
      ])
    }

    // Discovery catalogues: showInHome: true, no search extra, paging declared
    expect(discoveryCatalogues).toHaveLength(17)
    for (const c of discoveryCatalogues) {
      expect(c.showInHome).toBe(true)
      expect(c.extra).toEqual([{ name: 'skip', isRequired: false }])
    }
  })

  it('search works on ta_search_movies', async () => {
    await insertTestTitle(200001, 'movie', 'Iron Man', 'english_fallback')
    await insertTestTitle(200002, 'movie', 'Iron Giant', 'english_fallback')
    await insertTestTitle(200003, 'movie', 'Batman', 'english_fallback')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=iron')
    expect(status).toBe(200)
    expect(body.metas).toBeDefined()
    const ironTitles = body.metas.filter(m => m.name.toLowerCase().includes('iron'))
    expect(ironTitles.length).toBe(2)
    // All results should be movies
    expect(ironTitles.every(m => m.type === 'movie')).toBe(true)
  })

  it('search works on ta_search_series', async () => {
    await insertTestTitle(200010, 'tv', 'Breaking Bad', 'dubbed')
    await insertTestTitle(200011, 'tv', 'Better Call Saul', 'dubbed')

    const { status, body } = await fetchCatalog('/catalog/series/ta_search_series?search=breaking')
    expect(status).toBe(200)
    const breakingTitles = body.metas.filter(m => m.name.toLowerCase().includes('breaking'))
    expect(breakingTitles.length).toBe(1)
    expect(breakingTitles[0].name).toBe('Breaking Bad')
    // All results should be series
    expect(breakingTitles.every(m => m.type === 'series')).toBe(true)
  })

  it('discovery catalogues return empty for search extra', async () => {
    await insertTestTitle(200020, 'movie', 'Search Test Movie', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_latest?search=search')
    expect(status).toBe(200)
    expect(body.metas).toEqual([])
  })

  it('GET /catalog/movie/nonexistent?search=x returns 404', async () => {
    const { status } = await fetchCatalog('/catalog/movie/nonexistent?search=x')
    expect(status).toBe(404)
  })

  it('GET /catalog/invalid/ta_latest?search=x returns 404', async () => {
    const { status } = await fetchCatalog('/catalog/invalid/ta_latest?search=x')
    expect(status).toBe(404)
  })

  it('pagination works with search on ta_search_movies', async () => {
    for (let i = 0; i < 15; i++) {
      await insertTestTitle(200030 + i, 'movie', `Pagination Movie ${i}`, 'original')
    }

    const page1 = await fetchCatalog('/catalog/movie/ta_search_movies?search=pagination&limit=5&page=1')
    const page2 = await fetchCatalog('/catalog/movie/ta_search_movies?search=pagination&limit=5&page=2')

    expect(page1.body.metas.length).toBe(5)
    expect(page2.body.metas.length).toBe(5)

    const page1Ids = new Set(page1.body.metas.map(m => m.id))
    const page2Ids = new Set(page2.body.metas.map(m => m.id))
    let overlap = 0
    for (const id of page1Ids) {
      if (page2Ids.has(id)) overlap++
    }
    expect(overlap).toBe(0)
  })

  it('skip parameter works on ta_search_movies', async () => {
    for (let i = 0; i < 10; i++) {
      await insertTestTitle(200040 + i, 'movie', `Skip Movie ${i}`, 'original')
    }

    const page1 = await fetchCatalog('/catalog/movie/ta_search_movies/search=skip&skip=0.json?limit=5')
    const page2 = await fetchCatalog('/catalog/movie/ta_search_movies/search=skip&skip=5.json?limit=5')

    expect(page1.body.metas.length).toBeGreaterThan(0)
    expect(page2.body.metas.length).toBeGreaterThan(0)

    const page1Ids = new Set(page1.body.metas.map(m => m.id))
    const page2Ids = new Set(page2.body.metas.map(m => m.id))
    let overlap = 0
    for (const id of page1Ids) {
      if (page2Ids.has(id)) overlap++
    }
    expect(overlap).toBe(0)
  })

  it('invalid limit falls back to default', async () => {
    await insertTestTitle(200050, 'movie', 'Limit Test', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=limit&limit=abc')
    expect(status).toBe(200)
    expect(body.metas.length).toBeLessThanOrEqual(20)
  })

  it('invalid page falls back to default', async () => {
    await insertTestTitle(200051, 'movie', 'Page Test', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=page&page=abc')
    expect(status).toBe(200)
    expect(body.metas.length).toBeLessThanOrEqual(20)
  })

  // Search ignores punctuation: % _ and \ never act as wildcards, and a search made only of
  // them finds nothing rather than every title
  it('percent character is never a wildcard (URL-encoded %25)', async () => {
    await insertTestTitle(200060, 'movie', '100% Tamil', 'original')

    const alone = await fetchCatalog('/catalog/movie/ta_search_movies?search=%25')
    expect(alone.status).toBe(200)
    expect(alone.body.metas).toEqual([])
    const withText = await fetchCatalog('/catalog/movie/ta_search_movies?search=100%25')
    expect(withText.body.metas.map(m => m.name)).toContain('100% Tamil')
    // as a wildcard, "t%l" would match "tamil"
    expect((await fetchCatalog('/catalog/movie/ta_search_movies?search=t%25l')).body.metas).toEqual([])
  })

  it('underscore character is never a wildcard (URL-encoded %5F)', async () => {
    await insertTestTitle(200061, 'movie', 'Tamil_Movie', 'original')

    const alone = await fetchCatalog('/catalog/movie/ta_search_movies?search=%5F')
    expect(alone.status).toBe(200)
    expect(alone.body.metas).toEqual([])
    expect((await fetchCatalog('/catalog/movie/ta_search_movies?search=tamil%5Fmovie')).body.metas.map(m => m.name)).toContain('Tamil_Movie')
    // as a wildcard, "t_mil" would match "tamil"
    expect((await fetchCatalog('/catalog/movie/ta_search_movies?search=t%5Fmil')).body.metas).toEqual([])
  })

  it('backslash character is dropped like other punctuation (URL-encoded %5C)', async () => {
    await insertTestTitle(200062, 'movie', 'Tamil\\Movie', 'original')

    const alone = await fetchCatalog('/catalog/movie/ta_search_movies?search=%5C')
    expect(alone.status).toBe(200)
    expect(alone.body.metas).toEqual([])
    expect((await fetchCatalog('/catalog/movie/ta_search_movies?search=tamil%5Cmovie')).body.metas.map(m => m.name)).toContain('Tamil\\Movie')
  })

  it('exactly 200 code point query is accepted', async () => {
    const query = 'a'.repeat(200)
    await insertTestTitle(200070, 'movie', query, 'original')

    const { status } = await fetchCatalog(`/catalog/movie/ta_search_movies?search=${encodeURIComponent(query)}`)
    expect(status).toBe(200)
  })

  it('201+ code point query returns HTTP 400', async () => {
    const query = 'a'.repeat(201)

    const { status } = await fetchCatalog(`/catalog/movie/ta_search_movies?search=${encodeURIComponent(query)}`)
    expect(status).toBe(400)
  })

  it('meta objects have the IMDb id, or tmdb:<id> without one', async () => {
    await insertTestTitle(200080, 'movie', 'Meta ID Test', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=meta')
    expect(status).toBe(200)
    if (body.metas.length > 0) {
      expect(body.metas[0].id).toMatch(/^(tt|tmdb:)\d+$/)
    }
  })

  it('meta objects do not include imdbRating', async () => {
    await insertTestTitle(200081, 'movie', 'No Imdb', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=imdb')
    expect(status).toBe(200)
    if (body.metas.length > 0) {
      expect(body.metas[0].imdbRating).toBeUndefined()
    }
  })

  it('meta objects do not include internal language fields', async () => {
    await insertTestTitle(200082, 'movie', 'No Internal', 'original')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=internal')
    expect(status).toBe(200)
    if (body.metas.length > 0) {
      expect(body.metas[0].tamil_audio).toBeUndefined()
    }
  })

  it('search results include poster and background artwork', async () => {
    await insertTestTitle(200090, 'movie', 'Artwork Test Movie', 'original', ['action'], '/poster1.jpg', '/backdrop1.jpg')

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=artwork')
    expect(status).toBe(200)
    if (body.metas.length > 0) {
      expect(body.metas[0].poster).toContain('/poster1.jpg')
      expect(body.metas[0].background).toContain('/backdrop1.jpg')
    }
  })

  it('search results with null poster_path return poster: null', async () => {
    await insertTestTitle(200091, 'movie', 'No Poster Movie', 'original', [], null, null)

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=no poster')
    expect(status).toBe(200)
    if (body.metas.length > 0) {
      expect(body.metas[0].poster).toBeNull()
      expect(body.metas[0].background).toBeNull()
    }
  })

  it('unverified titles excluded from search', async () => {
    // Insert title with unverified classification (is_verified: false)
    await db.insert(titles).values({
      id: 'movie_tmdb_200100',
      tmdb_id: 200100,
      title: 'Unverified Search',
      original_title: 'Unverified Search',
      overview: 'Test overview',
      release_date: '2026-01-01',
      vote_average: 7.5,
      vote_count: 100,
      popularity: 50.0,
      tmdb_language: 'en',
      media_type: 'movie',
      status: 'Released',
      imdb_id: 'tt200100',
      genres: JSON.stringify([]),
      created_at: new Date(),
      updated_at: new Date(),
    }).onConflictDoNothing()

    await db.insert(languageClassifications).values({
      id: 'movie_tmdb_200100-classification',
      title_id: 'movie_tmdb_200100',
      tamil_audio: 'unverified',
      last_verified: new Date(),
      is_verified: false,
    }).onConflictDoNothing()

    const { status, body } = await fetchCatalog('/catalog/movie/ta_search_movies?search=unverified')
    expect(status).toBe(200)
    const unverifiedFound = body.metas.some(m => m.name === 'Unverified Search')
    expect(unverifiedFound).toBe(false)
  })

  it('a second classification row for the same title is rejected', async () => {
    const title = await insertTestTitle(200110, 'movie', 'Duplicate Fail Closed', 'original')
    await expect(db.insert(languageClassifications).values({
      id: `${title.id}-classification-2`,
      title_id: title.id,
      tamil_audio: 'unverified',
    })).rejects.toThrow()

    const rows = await db.select().from(languageClassifications).where(eq(languageClassifications.title_id, title.id))
    expect(rows).toHaveLength(1)
  })
})
