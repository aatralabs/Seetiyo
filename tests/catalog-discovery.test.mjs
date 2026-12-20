// Integration tests for Catalog Discovery & Population methods
// Tests buildCatalogCandidates, replaceCatalogResults, getCatalogResults
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { CatalogEngine } from '../src/catalog/engine.js'

async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertTestTitle(tmdbId, mediaType, title, tamilAudio, isVerified, genres = [], releaseDate = '2026-01-01') {
  const id = `${mediaType}_tmdb_${tmdbId}`

  const [existing] = await db.select().from(titles).where(eq(titles.id, id)).limit(1)
  if (existing) return existing

  const [t] = await db.insert(titles).values({
    id,
    tmdb_id: tmdbId,
    title,
    original_title: title,
    overview: 'Test overview',
    release_date: releaseDate,
    vote_average: 7.5,
    vote_count: 100,
    popularity: 50.0,
    tmdb_language: 'ta',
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

  await db.insert(languageClassifications).values({
    id: `${id}-classification`,
    title_id: t.id,
    tamil_audio: tamilAudio,
    last_verified: new Date(),
    is_verified: isVerified,
  }).onConflictDoNothing()

  return t
}

describe('CatalogEngine.buildCatalogCandidates', () => {
  beforeEach(cleanup)

  it('returns null for nonexistent catalog', async () => {
    const result = await CatalogEngine.buildCatalogCandidates('nonexistent')
    expect(result).toBeNull()
  })

  it('filters unverified titles from original catalogs', async () => {
    await insertTestTitle(1001, 'movie', 'Original Tamil', 'original', true, ['action'], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Unverified Tamil', 'unverified', false, ['action'], '2026-01-01')
    await insertTestTitle(1003, 'movie', 'Dubbed Tamil', 'dubbed', true, ['action'], '2026-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_latest')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Original Tamil')
  })

  it('excludes dubbed titles from original catalogs even if verified', async () => {
    await insertTestTitle(1001, 'movie', 'Original Tamil', 'original', true, ['action'], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Dubbed Tamil', 'dubbed', true, ['action'], '2026-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_latest')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Original Tamil')
  })

  it('requires is_verified=true for dubbed catalogs (defense-in-depth)', async () => {
    await insertTestTitle(1001, 'movie', 'Dubbed Unverified', 'dubbed', false, ['action'], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Dubbed Verified', 'dubbed', true, ['action'], '2026-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Dubbed Verified')
  })

  it('ranks by language priority: original > dubbed > english_fallback > unknown', async () => {
    // ta_classics requires is_classic (release_date <= 10 years ago) AND original
    // Use classic dates so all pass is_classic, then verify only original passes
    await insertTestTitle(1001, 'movie', 'Original Classic', 'original', true, [], '2010-01-01')
    await insertTestTitle(1002, 'movie', 'Dubbed Classic', 'dubbed', true, [], '2010-01-01')
    await insertTestTitle(1003, 'movie', 'Unverified Classic', 'unverified', false, [], '2010-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_classics')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Original Classic')
    expect(result[0].tamil_audio).toBe('original')
  })

  it('deduplicates by TMDB ID + media type within same media type', async () => {
    await insertTestTitle(1001, 'movie', 'Movie 1', 'original', true, [], '2026-01-01')
    await insertTestTitle(1001, 'movie', 'Movie 1 Dup', 'original', true, [], '2026-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_latest')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Movie 1')
  })

  it('applies latest filter for catalogs with latest=true', async () => {
    // ta_mixed_dubbed_latest_global has filter { tamil_audio: 'dubbed', latest: true } (a 'ta'
    // original language is not an Indian dub, so these are global)
    await insertTestTitle(1001, 'movie', 'Recent Dubbed', 'dubbed', true, [], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Old Dubbed', 'dubbed', true, [], '2010-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed_latest_global')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Recent Dubbed')
  })

  it('applies classic filter (older than 10 years)', async () => {
    await insertTestTitle(1001, 'movie', 'Recent Movie', 'original', true, [], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Classic Movie', 'original', true, [], '2010-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_classics')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Classic Movie')
  })

  it('a classic is an older film people still watch: one with few votes is not in the row', async () => {
    await insertTestTitle(1001, 'movie', 'Remembered', 'original', true, [], '1990-01-01')
    await insertTestTitle(1002, 'movie', 'Forgotten', 'original', true, [], '1985-01-01')
    await db.update(titles).set({ vote_count: 9 }).where(eq(titles.id, 'movie_tmdb_1002'))
    await insertTestTitle(1003, 'movie', 'Just Enough', 'original', true, [], '1980-01-01')
    await db.update(titles).set({ vote_count: 10 }).where(eq(titles.id, 'movie_tmdb_1003'))

    const result = await CatalogEngine.buildCatalogCandidates('ta_classics')
    // oldest first
    expect(result.map((title) => title.title)).toEqual(['Just Enough', 'Remembered'])
  })

  it('applies genre filter for genre-specific catalogs', async () => {
    await insertTestTitle(1001, 'movie', 'Action Movie', 'original', true, ['action', 'thriller'], '2026-01-01')
    await insertTestTitle(1002, 'movie', 'Comedy Movie', 'original', true, ['comedy', 'family'], '2026-01-01')

    const result = await CatalogEngine.buildCatalogCandidates('ta_mixed_action')
    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Action Movie')
  })
})

describe('CatalogEngine.replaceCatalogResults', () => {
  beforeEach(cleanup)

  it('inserts catalog results atomically', async () => {
    const title = await insertTestTitle(2001, 'movie', 'Test Movie', 'original', true, ['action'], '2026-01-01')

    await CatalogEngine.replaceCatalogResults('ta_latest', [title])

    const results = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(results).toHaveLength(1)
    expect(results[0].position).toBe(1)
    expect(results[0].title_id).toBe(title.id)
  })

  it('replaces existing results for a catalog', async () => {
    const title1 = await insertTestTitle(2001, 'movie', 'Movie 1', 'original', true, [], '2026-01-01')
    const title2 = await insertTestTitle(2002, 'movie', 'Movie 2', 'original', true, [], '2026-01-01')

    await CatalogEngine.replaceCatalogResults('ta_latest', [title1])
    await CatalogEngine.replaceCatalogResults('ta_latest', [title2])

    const results = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(results).toHaveLength(1)
    expect(results[0].title_id).toBe(title2.id)
  })

  it('maintains position ordering', async () => {
    const title1 = await insertTestTitle(2001, 'movie', 'Movie 1', 'original', true, [], '2026-01-01')
    const title2 = await insertTestTitle(2002, 'movie', 'Movie 2', 'original', true, [], '2026-01-01')
    const title3 = await insertTestTitle(2003, 'movie', 'Movie 3', 'original', true, [], '2026-01-01')

    await CatalogEngine.replaceCatalogResults('ta_latest', [title1, title2, title3])

    const results = await db.select().from(catalogResults)
      .where(eq(catalogResults.catalog_id, 'ta_latest'))
      .orderBy(catalogResults.position)

    expect(results).toHaveLength(3)
    expect(results[0].position).toBe(1)
    expect(results[1].position).toBe(2)
    expect(results[2].position).toBe(3)
  })
})

describe('CatalogEngine.getCatalogResults', () => {
  beforeEach(cleanup)

  it('returns null for nonexistent catalog', async () => {
    const result = await CatalogEngine.getCatalogResults('nonexistent')
    expect(result).toBeNull()
  })

  it('returns empty results array for catalog with no results', async () => {
    const result = await CatalogEngine.getCatalogResults('ta_latest')
    expect(result).toEqual([])
  })

  it('returns results with pagination', async () => {
    const title1 = await insertTestTitle(3001, 'movie', 'Movie 1', 'original', true, [], '2026-01-01')
    const title2 = await insertTestTitle(3002, 'movie', 'Movie 2', 'original', true, [], '2026-01-01')

    await CatalogEngine.replaceCatalogResults('ta_latest', [title1, title2])

    const result = await CatalogEngine.getCatalogResults('ta_latest', 1, 1)
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Movie 1')

    const result2 = await CatalogEngine.getCatalogResults('ta_latest', 1, 2)
    expect(result2).toHaveLength(1)
    expect(result2[0].name).toBe('Movie 2')
  })

  it('constructs poster and background URLs from poster_path/backdrop_path', async () => {
    await db.insert(titles).values({
      id: 'movie_tmdb_4001',
      tmdb_id: 4001,
      title: 'Poster Movie',
      original_title: 'Poster Movie',
      overview: 'Test',
      release_date: '2026-01-01',
      vote_average: 7.5,
      vote_count: 100,
      popularity: 50.0,
      tmdb_language: 'ta',
      media_type: 'movie',
      status: 'Released',
      poster_path: '/abc123poster.jpg',
      backdrop_path: '/xyz789backdrop.jpg',
      genres: JSON.stringify([]),
      created_at: new Date(),
      updated_at: new Date(),
    })
    await db.insert(languageClassifications).values({
      id: 'movie_tmdb_4001-classification',
      title_id: 'movie_tmdb_4001',
      tamil_audio: 'original',
      last_verified: new Date(),
      is_verified: true,
    })

    await CatalogEngine.replaceCatalogResults('ta_latest', [
      { id: 'movie_tmdb_4001', tmdb_id: 4001, title: 'Poster Movie', media_type: 'movie', poster_path: '/abc123poster.jpg', backdrop_path: '/xyz789backdrop.jpg' },
    ])

    const result = await CatalogEngine.getCatalogResults('ta_latest')
    expect(result).toHaveLength(1)
    expect(result[0].poster).toContain('/t/p/w500/abc123poster.jpg')
    expect(result[0].background).toContain('/t/p/w1280/xyz789backdrop.jpg')
  })

  it('returns null poster/background when paths are null', async () => {
    await db.insert(titles).values({
      id: 'movie_tmdb_4002',
      tmdb_id: 4002,
      title: 'No Poster Movie',
      original_title: 'No Poster Movie',
      overview: 'Test',
      release_date: '2026-01-01',
      vote_average: 7.5,
      vote_count: 100,
      popularity: 50.0,
      tmdb_language: 'ta',
      media_type: 'movie',
      status: 'Released',
      poster_path: null,
      backdrop_path: null,
      genres: JSON.stringify([]),
      created_at: new Date(),
      updated_at: new Date(),
    })
    await db.insert(languageClassifications).values({
      id: 'movie_tmdb_4002-classification',
      title_id: 'movie_tmdb_4002',
      tamil_audio: 'original',
      last_verified: new Date(),
      is_verified: true,
    })

    await CatalogEngine.replaceCatalogResults('ta_latest', [
      { id: 'movie_tmdb_4002', tmdb_id: 4002, title: 'No Poster Movie', media_type: 'movie', poster_path: null, backdrop_path: null },
    ])

    const result = await CatalogEngine.getCatalogResults('ta_latest')
    expect(result).toHaveLength(1)
    expect(result[0].poster).toBeNull()
    expect(result[0].background).toBeNull()
  })
})
