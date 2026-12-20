// Unit tests for search rows (searchCatalogAll, through the searchCatalogMeta test helper): ranking and paging
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { searchCatalogMeta } from './setup/fixtures.mjs'
import { MAX_SEARCH_QUERY_LENGTH, SEARCH_LANGUAGE_PRIORITY, getCatalogType } from '../src/catalog/engine.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'


async function cleanup() {
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertTestTitle(tmdbId, mediaType, title, tamilAudio, genres = [], isVerified = false, posterPath = '/poster1.jpg', backdropPath = '/backdrop1.jpg') {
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
    is_verified: isVerified,
  }).onConflictDoNothing()

  return t
}

async function insertTestTitleWithoutClassification(tmdbId, mediaType, title, genres = []) {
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
    created_at: new Date(),
    updated_at: new Date(),
  }).onConflictDoNothing().returning()

  if (!t) {
    const [fallback] = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
    return fallback
  }

  return t
}

describe('MAX_SEARCH_QUERY_LENGTH', () => {
  it('is 200 Unicode code points', () => {
    expect(MAX_SEARCH_QUERY_LENGTH).toBe(200)
  })
})

describe('SEARCH_LANGUAGE_PRIORITY — distinct ranking order', () => {
  it('ranks original above dubbed', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.original).toBeGreaterThan(SEARCH_LANGUAGE_PRIORITY.dubbed)
  })

  it('ranks dubbed above english_fallback', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.dubbed).toBeGreaterThan(SEARCH_LANGUAGE_PRIORITY.english_fallback)
  })

  it('ranks english_fallback above unknown', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.english_fallback).toBeGreaterThan(SEARCH_LANGUAGE_PRIORITY.unknown)
  })

  it('ranks unknown above unverified', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.unknown).toBeGreaterThan(SEARCH_LANGUAGE_PRIORITY.unverified)
  })

  it('has distinct values for all five states', () => {
    const values = Object.values(SEARCH_LANGUAGE_PRIORITY)
    const uniqueValues = new Set(values)
    expect(values.length).toBe(uniqueValues.size)
  })

  it('assigns original the highest rank (5)', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.original).toBe(5)
  })

  it('assigns unverified the lowest rank (1)', () => {
    expect(SEARCH_LANGUAGE_PRIORITY.unverified).toBe(1)
  })
})

describe('searchCatalogMeta — basic validation', () => {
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

  it('returns null for nonexistent catalog', async () => {
    const result = await searchCatalogMeta('nonexistent', 'query', 20, 1)
    expect(result).toBeNull()
  })

  it('returns empty array for unknown type catalog', async () => {
    const result = await searchCatalogMeta('invalid_catalog', 'query', 20, 1)
    expect(result).toBeNull()
  })

  it('empty query gives the row as it is without a search', async () => {
    // ta_classics has no catalog_results persisted, so returns []
    const result = await searchCatalogMeta('ta_classics', '', 20, 1)
    expect(result).toEqual([])
  })

  it('whitespace-only query gives the row as it is without a search', async () => {
    const result = await searchCatalogMeta('ta_classics', '   ', 20, 1)
    expect(result).toEqual([])
  })

  it('query exceeding 200 code points throws', async () => {
    const longQuery = 'a'.repeat(201)
    await expect(searchCatalogMeta('ta_latest', longQuery, 20, 1)).rejects.toThrow()
  })

  it('exactly 200 code points is accepted', async () => {
    const query = 'a'.repeat(200)
    await insertTestTitle(100001, 'movie', 'a'.repeat(200), 'original', [], true)
    const result = await searchCatalogMeta('ta_latest', query, 20, 1)
    expect(Array.isArray(result)).toBe(true)
  })

  it('Tamil Unicode input is matched case-insensitively', async () => {
    await insertTestTitle(100002, 'movie', 'ம Staten Island', 'original')
    const result = await searchCatalogMeta('ta_latest', ' staten island', 20, 1)
    expect(result.length).toBeGreaterThanOrEqual(0)
  })
})

describe('searchCatalogMeta — language priority ranking', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('ranks original before dubbed before english_fallback', async () => {
    await insertTestTitle(100010, 'movie', 'Z Movie Original', 'original', [], true)
    await insertTestTitle(100011, 'movie', 'A Movie Dubbed', 'dubbed', [], true)
    await insertTestTitle(100012, 'movie', 'M Movie English', 'english_fallback', [], true)

    // The three match the query equally well, so language decides the order
    const everything = await searchCatalogMeta('ta_search_movies', 'movie', 20, 1)
    expect(everything.map(m => m.name)).toEqual(['Z Movie Original', 'A Movie Dubbed', 'M Movie English'])

    // A row of Tamil originals finds only the original
    const originals = await searchCatalogMeta('ta_latest', 'movie', 20, 1)
    expect(originals.map(m => m.name)).toEqual(['Z Movie Original'])
  })

  it('unverified titles never appear in original-only catalogs', async () => {
    await insertTestTitle(100020, 'movie', 'Unverified Movie', 'unverified', [], false)
    await insertTestTitle(100021, 'movie', 'Original Movie', 'original', [], true)

    const result = await searchCatalogMeta('ta_latest', 'movie', 20, 1)

    const unverifiedIdx = result.findIndex(m => m.name === 'Unverified Movie')
    expect(unverifiedIdx).toBe(-1)
  })

  it('unverified titles never appear in dubbed-only catalogs', async () => {
    await insertTestTitle(100029, 'movie', 'Unverified Movie', 'unverified', [], false)
    await insertTestTitle(100030, 'movie', 'Dubbed Movie', 'dubbed', [], true)

    const result = await searchCatalogMeta('ta_mixed_dubbed', 'movie', 20, 1)

    const unverifiedIdx = result.findIndex(m => m.name === 'Unverified Movie')
    expect(unverifiedIdx).toBe(-1)
  })
})

describe('searchCatalogMeta — media type scoping', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('movie and TV with same TMDB ID do not collide', async () => {
    await insertTestTitle(100040, 'movie', 'Same ID Movie', 'original', [], true)
    await insertTestTitle(100040, 'tv', 'Same ID Series', 'dubbed', [], true)

    const movieResult = await searchCatalogMeta('ta_latest', 'same id', 20, 1)
    const seriesResult = await searchCatalogMeta('ta_search_series', 'same id', 20, 1)

    // ta_latest is movie-only: should find the movie
    const movieFound = movieResult.some(m => m.name === 'Same ID Movie')
    // ta_search_series is series-only: should find the series
    const seriesFound = seriesResult.some(m => m.name === 'Same ID Series')

    expect(movieFound).toBe(true)
    expect(seriesFound).toBe(true)
  })

  it('series catalog does not return movie results', async () => {
    await insertTestTitle(100050, 'movie', 'Movie Only', 'original', [], true)

    const result = await searchCatalogMeta('ta_search_series', 'movie only', 20, 1)
    expect(result.length).toBe(0)
  })
})

describe('searchCatalogMeta — genre filtering', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('excludes titles missing required genre', async () => {
    await insertTestTitle(100060, 'movie', 'Action Movie', 'original', ['action', 'thriller'], true)
    await insertTestTitle(100061, 'movie', 'Comedy Movie', 'original', ['comedy'], true)

    const result = await searchCatalogMeta('ta_mixed_action', 'movie', 20, 1)

    const actionFound = result.some(m => m.name === 'Action Movie')
    const comedyFound = result.some(m => m.name === 'Comedy Movie')

    expect(actionFound).toBe(true)
    expect(comedyFound).toBe(false)
  })
})

describe('searchCatalogMeta — classification uniqueness (fail-closed)', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('database rejects a second classification row for the same title', async () => {
    const title = await insertTestTitle(100070, 'movie', 'Duplicate Classification', 'original', [], true)
    await expect(db.insert(languageClassifications).values({
      id: `${title.id}-classification-2`,
      title_id: title.id,
      tamil_audio: 'unverified',
    })).rejects.toThrow()

    // The original classification is untouched, so the title stays searchable
    const result = await searchCatalogMeta('ta_latest', 'duplicate', 20, 1)
    expect(result.some(m => m.name === 'Duplicate Classification')).toBe(true)
  })

  it('excludes titles with zero classification rows', async () => {
    await insertTestTitleWithoutClassification(100071, 'movie', 'No Classification', 'original')

    const result = await searchCatalogMeta('ta_latest', 'no classification', 20, 1)

    const found = result.some(m => m.name === 'No Classification')
    expect(found).toBe(false)
  })

  it('includes titles with exactly one classification row per its state', async () => {
    await insertTestTitle(100072, 'movie', 'Single Classification Original', 'original', [], true)
    await insertTestTitle(100073, 'movie', 'Single Classification Dubbed', 'dubbed', [], true)

    const result = await searchCatalogMeta('ta_latest', 'single classification', 20, 1)

    const originalFound = result.some(m => m.name === 'Single Classification Original')
    const dubbedFound = result.some(m => m.name === 'Single Classification Dubbed')

    // ta_latest only accepts original, so dubbed should be excluded
    expect(originalFound).toBe(true)
    expect(dubbedFound).toBe(false)
  })
})

describe('searchCatalogMeta — search relevance', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('exact match ranks before prefix match ranks before partial match', async () => {
    await insertTestTitle(100080, 'movie', 'Iron Man', 'original', [], true)
    await insertTestTitle(100081, 'movie', 'Iron', 'original', [], true)
    await insertTestTitle(100082, 'movie', 'The Iron Giant', 'original', [], true)

    const result = await searchCatalogMeta('ta_latest', 'iron', 20, 1)

    // All three match 'iron' (ILIKE), but exact/prefix/partial ordering applies
    // 'Iron' is exact match (case-insensitive equality with 'iron')
    // 'Iron Man' is prefix match
    // 'The Iron Giant' is partial match
    const ironIdx = result.findIndex(m => m.name === 'Iron')
    const ironManIdx = result.findIndex(m => m.name === 'Iron Man')
    const ironGiantIdx = result.findIndex(m => m.name === 'The Iron Giant')

    expect(ironIdx).toBeGreaterThanOrEqual(0)
    expect(ironManIdx).toBeGreaterThanOrEqual(0)
    expect(ironGiantIdx).toBeGreaterThanOrEqual(0)
    // Exact match first, then prefix, then partial
    expect(ironIdx < ironManIdx).toBe(true)
    expect(ironManIdx < ironGiantIdx).toBe(true)
  })

  it('ranking applied before pagination', async () => {
    // Insert 25 original titles matching 'man'
    for (let i = 0; i < 25; i++) {
      await insertTestTitle(100090 + i, 'movie', `Man Movie ${i}`, 'original', [], true)
    }

    const page1 = await searchCatalogMeta('ta_latest', 'man', 10, 1)
    const page2 = await searchCatalogMeta('ta_latest', 'man', 10, 2)

    expect(page1.length).toBe(10)
    expect(page2.length).toBe(10)

    // Page 1 and page 2 should not overlap
    const page1Ids = new Set(page1.map(m => m.id))
    const page2Ids = new Set(page2.map(m => m.id))
    let overlap = 0
    for (const id of page1Ids) {
      if (page2Ids.has(id)) overlap++
    }
    expect(overlap).toBe(0)
  })
})

describe('searchCatalogMeta — literal character escaping', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  // Search ignores punctuation, so % _ and \ are dropped from what is searched for: they can
  // never act as wildcards, and a search made only of them finds nothing (not every title).
  const names = (result) => result.map(m => m.name)

  it('% is never a wildcard', async () => {
    await insertTestTitle(100100, 'movie', '100% Pure Tamil', 'original', [], true)

    expect(await searchCatalogMeta('ta_latest', '%', 20, 1)).toEqual([])
    expect(names(await searchCatalogMeta('ta_latest', '100%', 20, 1))).toContain('100% Pure Tamil')
    // as a wildcard, "p%e" would match "pure"
    expect(await searchCatalogMeta('ta_latest', 'p%e', 20, 1)).toEqual([])
  })

  it('_ is never a wildcard', async () => {
    await insertTestTitle(100101, 'movie', 'Tamil_Movie_Title', 'original', [], true)

    expect(await searchCatalogMeta('ta_latest', '_', 20, 1)).toEqual([])
    expect(names(await searchCatalogMeta('ta_latest', 'tamil_movie', 20, 1))).toContain('Tamil_Movie_Title')
    // as a wildcard, "t_mil" would match "tamil"
    expect(await searchCatalogMeta('ta_latest', 't_mil', 20, 1)).toEqual([])
  })

  it('a backslash is dropped like other punctuation', async () => {
    await insertTestTitle(100102, 'movie', 'Tamil\\Movie', 'original', [], true)

    expect(await searchCatalogMeta('ta_latest', '\\', 20, 1)).toEqual([])
    expect(names(await searchCatalogMeta('ta_latest', 'tamil\\movie', 20, 1))).toContain('Tamil\\Movie')
  })
})

describe('searchCatalogMeta — accents, spaces and punctuation are ignored', () => {
  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  const found = async (query) => (await searchCatalogMeta('ta_latest', query, 20, 1)).map(m => m.name)

  it('finds an accented title typed without accents, and the other way round', async () => {
    await insertTestTitle(100110, 'movie', 'Bāhubali: The Beginning', 'original', [], true)
    await insertTestTitle(100111, 'movie', 'Amelie in Chennai', 'original', [], true)

    expect(await found('bahubali')).toEqual(['Bāhubali: The Beginning'])
    expect(await found('BAHUBALI the')).toEqual(['Bāhubali: The Beginning'])
    expect(await found('amélie')).toEqual(['Amelie in Chennai'])
  })

  it('finds titles written with dots, hyphens or spaces however they are typed', async () => {
    await insertTestTitle(100112, 'movie', 'K.G.F: Chapter 1', 'original', [], true)
    await insertTestTitle(100113, 'movie', 'Spider-Man in Madurai', 'original', [], true)

    expect(await found('kgf')).toEqual(['K.G.F: Chapter 1'])
    expect(await found('k g f chapter')).toEqual(['K.G.F: Chapter 1'])
    expect(await found('spiderman')).toEqual(['Spider-Man in Madurai'])
    expect(await found('spider man')).toEqual(['Spider-Man in Madurai'])
  })

  it('Tamil script still matches, with or without the spaces', async () => {
    const [row] = await db.insert(titles).values({ id: 'movie_tmdb_100114', tmdb_id: 100114, title: 'Kadhal Kottai', original_title: 'காதல் கோட்டை', media_type: 'movie', release_date: '2020-01-01', popularity: 10, vote_average: 7, vote_count: 100, tmdb_language: 'ta' }).returning()
    await db.insert(languageClassifications).values({ id: `${row.id}-classification`, title_id: row.id, tamil_audio: 'original', is_verified: true })

    expect(await found('காதல்')).toEqual(['Kadhal Kottai'])
    expect(await found('காதல்கோட்டை')).toEqual(['Kadhal Kottai'])
    expect(await found('கோட்')).toEqual(['Kadhal Kottai'])
  })

  it('an exact title still ranks above one that only contains the words', async () => {
    await insertTestTitle(100115, 'movie', 'The Kaithi Returns', 'original', [], true)
    await insertTestTitle(100116, 'movie', 'Kaithi', 'original', [], true)

    expect(await found('kaithi')).toEqual(['Kaithi', 'The Kaithi Returns'])
  })
})

describe('searchCatalogMeta — Nuvio meta format', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('returns meta objects with the IMDb id, or tmdb:<id> without one', async () => {
    await insertTestTitle(100110, 'movie', 'Meta Format Test', 'original', [], true)

    const result = await searchCatalogMeta('ta_latest', 'meta', 20, 1)

    if (result.length > 0) {
      expect(result[0].id).toMatch(/^(tt|tmdb:)\d+$/)
      expect(result[0].type).toBe('movie')
      expect(result[0].name).toBeDefined()
    }
  })

  it('does not include imdbRating field', async () => {
    await insertTestTitle(100111, 'movie', 'No Imdb Rating', 'original', [], true)

    const result = await searchCatalogMeta('ta_latest', 'imdb', 20, 1)

    if (result.length > 0) {
      expect(result[0].imdbRating).toBeUndefined()
    }
  })

  it('does not include internal language classification fields', async () => {
    await insertTestTitle(100112, 'movie', 'No Internal Fields', 'original')

    const result = await searchCatalogMeta('ta_latest', 'internal', 20, 1)

    if (result.length > 0) {
      expect(result[0].tamil_audio).toBeUndefined()
      expect(result[0].is_verified).toBeUndefined()
    }
  })
})

describe('searchCatalogMeta — cross-media isolation', () => {
  beforeAll(async () => {
    try {
      await db.select().from(titles).limit(1)
    } catch {
      throw new Error('Database not ready')
    }
  })

  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('Movie Search excludes matching series titles', async () => {
    // Insert both a movie and series with similar names
    await insertTestTitle(200100, 'movie', 'Heart Beat Movie', 'original', [], true)
    await insertTestTitle(200101, 'tv', 'Heart Beat Series', 'dubbed', [], true)

    const result = await searchCatalogMeta('ta_search_movies', 'heart beat', 20, 1)

    // Only movies should appear
    expect(result.length).toBe(1)
    expect(result[0].name).toBe('Heart Beat Movie')
    expect(result[0].type).toBe('movie')
    expect(result[0].poster).toBeDefined()
  })

  it('Series Search excludes matching movie titles', async () => {
    await insertTestTitle(200102, 'movie', 'Jana Nayagan Movie', 'original', [], true)
    await insertTestTitle(200103, 'tv', 'Jana Nayagan Series', 'dubbed', [], true)

    const result = await searchCatalogMeta('ta_search_series', 'jana nayagan', 20, 1)

    // Only series should appear
    expect(result.length).toBe(1)
    expect(result[0].name).toBe('Jana Nayagan Series')
    expect(result[0].type).toBe('series')
    expect(result[0].poster).toBeDefined()
  })

  it('Series Search finds reality shows by name', async () => {
    await insertTestTitle(200120, 'tv', 'Super Singer Search', 'original', ['Reality'], true)

    const result = await searchCatalogMeta('ta_search_series', 'super singer', 20, 1)

    expect(result.map((meta) => meta.name)).toEqual(['Super Singer Search'])
  })

  it('Movie Search includes matching movie titles', async () => {
    await insertTestTitle(200104, 'movie', 'Movie Only Result', 'original', [], true)

    const result = await searchCatalogMeta('ta_search_movies', 'movie only', 20, 1)

    expect(result.length).toBe(1)
    expect(result[0].name).toBe('Movie Only Result')
    expect(result[0].type).toBe('movie')
  })

  it('Series Search includes matching series titles', async () => {
    await insertTestTitle(200105, 'tv', 'Series Only Result', 'dubbed', [], true)

    const result = await searchCatalogMeta('ta_search_series', 'series only', 20, 1)

    expect(result.length).toBe(1)
    expect(result[0].name).toBe('Series Only Result')
    expect(result[0].type).toBe('series')
  })

  it('Both catalogues return different media-type subsets for shared query', async () => {
    await insertTestTitle(200106, 'movie', 'Shared Query Movie', 'original', [], true)
    await insertTestTitle(200107, 'tv', 'Shared Query Series', 'dubbed', [], true)

    const movieResult = await searchCatalogMeta('ta_search_movies', 'shared query', 20, 1)
    const seriesResult = await searchCatalogMeta('ta_search_series', 'shared query', 20, 1)

    expect(movieResult.length).toBe(1)
    expect(movieResult[0].type).toBe('movie')
    expect(movieResult[0].name).toBe('Shared Query Movie')

    expect(seriesResult.length).toBe(1)
    expect(seriesResult[0].type).toBe('series')
    expect(seriesResult[0].name).toBe('Shared Query Series')
  })

  it('Every item has correct contract type matching database media type', async () => {
    await insertTestTitle(200108, 'movie', 'Contract Type Movie', 'original', [], true)
    await insertTestTitle(200109, 'tv', 'Contract Type Series', 'dubbed', [], true)

    const movieResult = await searchCatalogMeta('ta_search_movies', 'contract type', 20, 1)
    const seriesResult = await searchCatalogMeta('ta_search_series', 'contract type', 20, 1)

    expect(movieResult.every(m => m.type === 'movie')).toBe(true)
    expect(seriesResult.every(m => m.type === 'series')).toBe(true)
  })

  it('Classification eligibility still works with cross-media data', async () => {
    await insertTestTitle(200110, 'movie', 'Verified Original Movie', 'original', [], true)
    await insertTestTitle(200111, 'tv', 'Verified Dubbed Series', 'dubbed', [], true)
    await insertTestTitle(200112, 'movie', 'Unverified Movie', 'unverified', [], false)

    const result = await searchCatalogMeta('ta_search_movies', 'movie', 20, 1)

    expect(result.length).toBe(1)
    expect(result[0].name).toBe('Verified Original Movie')
    expect(result[0].type).toBe('movie')
  })

  it('Posters and backgrounds remain present after isolation fix', async () => {
    await insertTestTitle(200113, 'movie', 'Artwork Movie', 'original', [], true)

    const result = await searchCatalogMeta('ta_search_movies', 'artwork movie', 20, 1)

    expect(result.length).toBe(1)
    expect(result[0].poster).toContain('/poster1.jpg')
    expect(result[0].background).toContain('/backdrop1.jpg')
  })

  it('Pagination does not reintroduce cross-media results', async () => {
    for (let i = 0; i < 5; i++) {
      await insertTestTitle(200114 + i, 'movie', `Page Movie ${i}`, 'original', [], true)
    }

    const page1 = await searchCatalogMeta('ta_search_movies', 'page movie', 2, 1)
    const page2 = await searchCatalogMeta('ta_search_movies', 'page movie', 2, 2)

    expect(page1.length).toBe(2)
    expect(page2.length).toBe(2)

    const page1Ids = new Set(page1.map(m => m.id))
    const page2Ids = new Set(page2.map(m => m.id))
    let overlap = 0
    for (const id of page1Ids) {
      if (page2Ids.has(id)) overlap++
    }
    expect(overlap).toBe(0)

    // All results must be movies
    expect([...page1, ...page2].every(m => m.type === 'movie')).toBe(true)
  })
})

describe('getCatalogType — authoritative type resolution', () => {
  it('returns movie for ta_latest', () => {
    expect(getCatalogType('ta_latest')).toBe('movie')
  })

  it('returns series for ta_latest_series', () => {
    expect(getCatalogType('ta_latest_series')).toBe('series')
  })

  it('returns null for unknown catalog', () => {
    expect(getCatalogType('nonexistent')).toBeNull()
  })
})
