// Unit tests for Catalog Engine - strict eligibility and filtering
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { CatalogEngine, ALL_CATALOGS, applyCatalogFilters } from '../src/catalog/engine.js'
import { LanguageState } from '../src/language/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'

describe('Catalog filters - strict eligibility', () => {
  const baseTitle = (overrides = {}) => ({
    id: 'tmdb_1',
    tmdb_id: 1,
    title: 'Test',
    media_type: 'movie',
    tamil_audio: 'unknown',
    genres: [],
    release_date: '2026-01-01',
    ...overrides,
  })

  it('excludes unverified titles from original catalogs', () => {
    const filter = { tamil_audio: LanguageState.ORIGINAL, media_type: 'movie' }
    const titles = [
      baseTitle({ tamil_audio: 'original' }),
      baseTitle({ tamil_audio: 'unverified' }),
      baseTitle({ tamil_audio: 'english_fallback' }),
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(1)
    expect(result[0].tamil_audio).toBe('original')
  })

  it('excludes unverified titles from dubbed catalogs', () => {
    const filter = { tamil_audio: LanguageState.DUBBED, media_type: 'movie' }
    const titles = [
      baseTitle({ tamil_audio: 'dubbed' }),
      baseTitle({ tamil_audio: 'unverified' }),
      baseTitle({ tamil_audio: 'original' }),
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(1)
    expect(result[0].tamil_audio).toBe('dubbed')
  })

  it('excludes english_fallback from original catalogs', () => {
    const filter = { tamil_audio: LanguageState.ORIGINAL, media_type: 'movie' }
    const titles = [
      baseTitle({ tamil_audio: 'original' }),
      baseTitle({ tamil_audio: 'english_fallback' }),
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(1)
    expect(result[0].tamil_audio).toBe('original')
  })

  it('allows both original and dubbed in animation catalogs (array filter)', () => {
    const filter = {
      tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED],
      genre: ['animation'],
    }
    const titles = [
      baseTitle({ tamil_audio: 'original', genres: ['animation'] }),
      baseTitle({ tamil_audio: 'dubbed', genres: ['animation'] }),
      baseTitle({ tamil_audio: 'unverified', genres: ['animation'] }),
      baseTitle({ tamil_audio: 'english_fallback', genres: ['animation'] }),
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(2)
    expect(result.every(t => t.tamil_audio === 'original' || t.tamil_audio === 'dubbed')).toBe(true)
  })

  it('excludes titles missing required genre from genre-specific catalogs', () => {
    const filter = { tamil_audio: LanguageState.ORIGINAL, genre: ['action', 'thriller'] }
    const titles = [
      baseTitle({ tamil_audio: 'original', genres: ['action', 'thriller'] }),
      baseTitle({ tamil_audio: 'original', genres: ['comedy', 'family'] }),
      baseTitle({ tamil_audio: 'original', genres: [] }), // missing genre
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(1)
    expect(result[0].genres).toContain('action')
  })

  it('filters by media_type', () => {
    const filter = { tamil_audio: LanguageState.ORIGINAL, media_type: 'tv' }
    const titles = [
      baseTitle({ tamil_audio: 'original', media_type: 'movie' }),
      baseTitle({ tamil_audio: 'original', media_type: 'tv' }),
    ]
    const result = applyCatalogFilters(titles, filter)
    expect(result).toHaveLength(1)
    expect(result[0].media_type).toBe('tv')
  })
})

describe('Catalog Engine - applyLanguagePriority ranking', () => {
  it('ranks original > dubbed > english_fallback > unknown', () => {
    const titles = [
      { tamil_audio: 'unknown' },
      { tamil_audio: 'english_fallback' },
      { tamil_audio: 'original' },
      { tamil_audio: 'dubbed' },
    ]
    const result = CatalogEngine.applyLanguagePriority([...titles])
    expect(result.map(t => t.tamil_audio)).toEqual(['original', 'dubbed', 'english_fallback', 'unknown'])
  })
})

describe('Catalog Engine - parseGenres', () => {
  it('parses JSON string genres', () => {
    const result = CatalogEngine.parseGenres('["action", "thriller"]')
    expect(result).toEqual(['action', 'thriller'])
  })

  it('returns array as-is', () => {
    const result = CatalogEngine.parseGenres(['action', 'thriller'])
    expect(result).toEqual(['action', 'thriller'])
  })

  it('returns empty array for null/undefined', () => {
    expect(CatalogEngine.parseGenres(null)).toEqual([])
    expect(CatalogEngine.parseGenres(undefined)).toEqual([])
  })

  it('returns empty array for invalid JSON', () => {
    expect(CatalogEngine.parseGenres('not-json')).toEqual([])
  })
})

describe('Catalog Configs - every row has the correct structure', () => {
  // The ids and their order are checked in manifest.test.mjs
  it('every row has an id, name, type, filter and sort', () => {
    for (const catalog of ALL_CATALOGS) {
      expect(catalog.id).toBeTruthy()
      expect(catalog.name).toBeTruthy()
      expect(['movie', 'series']).toContain(catalog.type)
      expect(catalog.filter).toBeDefined()
      expect(catalog.sort).toBeDefined()
    }
  })

  describe('ta_latest chronological ordering', () => {
    const insertTestTitles = async (titlesArr) => {
      for (const t of titlesArr) {
        await db.insert(titles).values({
          id: t.id,
          tmdb_id: t.tmdb_id,
          title: t.title,
          original_title: t.title,
          overview: 'Test overview',
          release_date: t.release_date,
          vote_average: t.vote_average ?? 7.5,
          vote_count: t.vote_count ?? 100,
          popularity: t.popularity ?? 50.0,
          tmdb_language: 'ta',
          media_type: t.media_type ?? 'movie',
          status: 'Released',
          imdb_id: `tt${t.tmdb_id}`,
          genres: JSON.stringify(t.genres ?? []),
          created_at: new Date(),
          updated_at: new Date(),
        }).onConflictDoNothing()

        await db.insert(languageClassifications).values({
          id: `${t.id}-classification`,
          title_id: t.id,
          tamil_audio: 'original',
          last_verified: new Date(),
          is_verified: true,
        }).onConflictDoNothing()
      }
    }

    async function cleanup() {
      await db.delete(languageClassifications)
      await db.delete(titles)
    }

    beforeEach(async () => {
      await cleanup()
    })

    afterAll(async () => {
      await cleanup()
    })

    it('2026 release ranks above 2025', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_1', tmdb_id: 1, title: 'Old Movie', release_date: '2025-06-01', popularity: 100 },
        { id: 'movie_tmdb_2', tmdb_id: 2, title: 'New Movie', release_date: '2026-06-01', popularity: 10 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates).not.toBeNull()
      expect(candidates[0].title).toBe('New Movie')
      expect(candidates[1].title).toBe('Old Movie')
    })

    it('2025 ranks above 2024', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_3', tmdb_id: 3, title: 'Movie 2024', release_date: '2024-01-01', popularity: 99 },
        { id: 'movie_tmdb_4', tmdb_id: 4, title: 'Movie 2025', release_date: '2025-01-01', popularity: 1 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates[0].title).toBe('Movie 2025')
      expect(candidates[1].title).toBe('Movie 2024')
    })

    it('popularity does not override release-date ordering', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_5', tmdb_id: 5, title: 'Popular Old Movie', release_date: '2020-01-01', popularity: 999 },
        { id: 'movie_tmdb_6', tmdb_id: 6, title: 'Unpopular New Movie', release_date: '2026-01-01', popularity: 1 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates[0].title).toBe('Unpopular New Movie')
      expect(candidates[1].title).toBe('Popular Old Movie')
    })

    it('null release dates are excluded by released filter', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_7', tmdb_id: 7, title: 'No Date Movie', release_date: null, popularity: 90 },
        { id: 'movie_tmdb_8', tmdb_id: 8, title: 'Dated Movie', release_date: '2026-01-01', popularity: 10 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates.length).toBe(1)
      expect(candidates[0].title).toBe('Dated Movie')
    })

    it('equal dates use deterministic tie-breaking by title', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_9', tmdb_id: 9, title: 'Zebra Movie', release_date: '2026-01-01', popularity: 50 },
        { id: 'movie_tmdb_10', tmdb_id: 10, title: 'Alpha Movie', release_date: '2026-01-01', popularity: 50 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates[0].title).toBe('Alpha Movie')
      expect(candidates[1].title).toBe('Zebra Movie')
    })

    it('only verified Tamil-original movies appear', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_11', tmdb_id: 11, title: 'Original Movie', release_date: '2026-01-01', media_type: 'movie', popularity: 50 },
        { id: 'movie_tmdb_12', tmdb_id: 12, title: 'Series Movie', release_date: '2026-01-01', media_type: 'tv', popularity: 50 },
      ])

      // Override the series classification to be verified original too
      await db.insert(languageClassifications).values({
        id: 'movie_tmdb_12-classification',
        title_id: 'movie_tmdb_12',
        tamil_audio: 'original',
        last_verified: new Date(),
        is_verified: true,
      }).onConflictDoNothing()

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      expect(candidates.length).toBe(1)
      expect(candidates[0].title).toBe('Original Movie')
      expect(candidates[0].media_type).toBe('movie')
    })

    it('persisted position matches buildCatalogCandidates ordering', async () => {
      await insertTestTitles([
        { id: 'movie_tmdb_13', tmdb_id: 13, title: 'Position Movie 1', release_date: '2026-03-01', popularity: 10 },
        { id: 'movie_tmdb_14', tmdb_id: 14, title: 'Position Movie 2', release_date: '2026-02-01', popularity: 90 },
      ])

      const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')

      // Verify ordering in candidates
      expect(candidates[0].title).toBe('Position Movie 1')
      expect(candidates[1].title).toBe('Position Movie 2')

      // Replace catalog results and verify persisted order
      await CatalogEngine.replaceCatalogResults('ta_latest', candidates)

      const results = await db.select({
        catalog_id: catalogResults.catalog_id,
        title_id: catalogResults.title_id,
        position: catalogResults.position,
      })
        .from(catalogResults)
        .where(eq(catalogResults.catalog_id, 'ta_latest'))
        .orderBy(catalogResults.position)

      expect(results[0].title_id).toBe('movie_tmdb_13')
      expect(results[1].title_id).toBe('movie_tmdb_14')
    })
  })
})
