// PostgreSQL integration tests - full catalog pipeline
import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { generateCatalog } from './setup/fixtures.mjs'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'
import { CatalogEngine, ALL_CATALOGS } from '../src/catalog/engine.js'

// Helper: insert a test title with classification
async function insertTestTitle(tmdbId, mediaType, tamilAudio, genres = [], isVerified = false) {
  const id = `${mediaType}_tmdb_${tmdbId}`
  const [title] = await db.insert(titles).values({
    id,
    tmdb_id: tmdbId,
    title: `Test Title ${tmdbId}`,
    original_title: `Test Title ${tmdbId}`,
    overview: 'Test overview',
    release_date: '2026-01-01',
    vote_average: 7.5,
    vote_count: 100,
    popularity: 50.0,
    tmdb_language: tamilAudio === 'original' ? 'ta' : 'en',
    media_type: mediaType,
    status: 'Released',
    imdb_id: `tt${tmdbId}`,
    genres: JSON.stringify(genres),
    created_at: new Date(),
    updated_at: new Date(),
  }).returning()

  await db.insert(languageClassifications).values({
    id: `${id}-classification`,
    title_id: id,
    tamil_audio: tamilAudio,
    last_verified: new Date(),
    is_verified: isVerified,
  })

  return title
}

// Helper: clean up test data
async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

describe('Integration - catalog pipeline', () => {
  beforeEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    await cleanup()
  })

  it('ta_latest catalog returns only tamil_original titles', async () => {
    // Insert Tamil original
    await insertTestTitle(100, 'movie', 'original', ['action', 'thriller'], true)
    // Insert English fallback (should NOT appear)
    await insertTestTitle(200, 'movie', 'english_fallback', ['action'], false)
    // Insert unverified (should NOT appear)
    await insertTestTitle(300, 'movie', 'unverified', ['action'], false)

    const catalog = await generateCatalog('ta_latest')
    expect(catalog.results.length).toBe(1)
    expect(catalog.results[0].tamil_audio).toBe('original')
    expect(catalog.results[0].title).toBe('Test Title 100')
  })

  it('ta_dubbed catalog returns zero unverified titles', async () => {
    // Insert dubbed title
    await insertTestTitle(100, 'movie', 'dubbed', ['action'], true)
    // Insert unverified title (should NOT appear in dubbed catalog)
    await insertTestTitle(200, 'movie', 'unverified', ['action'], false)

    const catalog = await generateCatalog('ta_mixed_dubbed')
    expect(catalog.results.length).toBe(1)
    expect(catalog.results.every(r => r.tamil_audio !== 'unverified')).toBe(true)
    expect(catalog.results.every(r => r.tamil_audio === 'dubbed')).toBe(true)
  })

  it('en_popular catalog returns only english_fallback titles', async () => {
    await insertTestTitle(100, 'movie', 'english_fallback', ['action'], true)
    await insertTestTitle(200, 'movie', 'original', ['action'], true)

    const catalog = await generateCatalog('en_popular')
    expect(catalog.results.length).toBe(1)
    expect(catalog.results[0].tamil_audio).toBe('english_fallback')
  })

  it('catalog_results are persisted to database', async () => {
    await insertTestTitle(100, 'movie', 'original', ['action'], true)

    await generateCatalog('ta_latest')

    // Check catalog_results table
    const results = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(results.length).toBe(1)
    expect(results[0].id).toBe('catalog_ta_latest_movie_100')
    expect(results[0].position).toBe(1)
  })

  it('repeat runs do not create duplicate catalog_results', async () => {
    await insertTestTitle(100, 'movie', 'original', ['action'], true)

    await generateCatalog('ta_latest')
    await generateCatalog('ta_latest') // Second run

    const results = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(results.length).toBe(1) // Still only 1, not 2
  })

  it('movie and TV with same TMDB ID do not collide', async () => {
    await insertTestTitle(100, 'movie', 'original', ['action'], true)
    await insertTestTitle(100, 'tv', 'original', ['action'], true)

    const catalog = await generateCatalog('ta_latest')

    // ta_latest has media_type: 'movie' filter, so only movie should appear
    expect(catalog.results.length).toBe(1)
    expect(catalog.results[0].media_type).toBe('movie')
  })

  it('genre-specific catalog excludes titles without matching genre', async () => {
    await insertTestTitle(100, 'movie', 'original', ['action', 'thriller'], true)
    await insertTestTitle(200, 'movie', 'original', ['comedy', 'family'], true)

    const catalog = await generateCatalog('ta_mixed_action')

    expect(catalog.results.length).toBe(1)
    expect(catalog.results[0].tmdb_id).toBe(100)
  })

  it('every catalog can be generated without errors', async () => {
    await insertTestTitle(100, 'movie', 'original', ['action'], true)
    await insertTestTitle(200, 'movie', 'english_fallback', ['action'], false)

    expect(ALL_CATALOGS.length).toBeGreaterThan(20)
    for (const catalog of ALL_CATALOGS) {
      expect(await generateCatalog(catalog.id), catalog.id).not.toBeNull()
    }
  })

  it('replaceCatalogResults atomically writes candidates and removes obsolete results', async () => {
    // Insert two titles
    await insertTestTitle(100, 'movie', 'original', ['action'], true)
    await insertTestTitle(200, 'movie', 'original', ['comedy'], true)

    // Build candidates and replace
    const candidates = await CatalogEngine.buildCatalogCandidates('ta_latest')
    expect(candidates).not.toBeNull()
    expect(candidates.length).toBeGreaterThan(0)

    await CatalogEngine.replaceCatalogResults('ta_latest', candidates)

    // Verify results persisted with correct positions
    const results = await db.select({
      id: catalogResults.id,
      catalog_id: catalogResults.catalog_id,
      title_id: catalogResults.title_id,
      position: catalogResults.position,
      media_type: titles.media_type,
      tmdb_id: titles.tmdb_id,
    })
      .from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(eq(catalogResults.catalog_id, 'ta_latest'))
      .orderBy(catalogResults.position)
    expect(results.length).toBe(candidates.length)
    results.forEach((row, i) => {
      expect(row.position).toBe(i + 1)
      expect(row.id).toBe(`catalog_ta_latest_${row.media_type}_${row.tmdb_id}`)
    })
  })

  it('replaceCatalogResults with empty array produces valid empty catalog', async () => {
    // First, populate with one title
    await insertTestTitle(100, 'movie', 'original', ['action'], true)
    await CatalogEngine.buildCatalogCandidates('ta_latest')
    await CatalogEngine.replaceCatalogResults('ta_latest', [{ 
      id: 'movie_tmdb_100', tmdb_id: 100, title: 'Test 100', original_title: 'Test 100',
      overview: 'Test', release_date: '2026-01-01', vote_average: 7.5, vote_count: 100,
      popularity: 50, media_type: 'movie', status: 'Released', imdb_id: 'tt100',
      tmdb_language: 'ta', tamil_audio: 'original',
      is_verified: true, genres: '["action"]',
    }])

    // Verify one result exists
    const before = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(before.length).toBe(1)

    // Successful discovery with zero eligible candidates → replace with empty result set
    // Worker-level behavior: refreshCatalogs() calls replaceCatalogResults() when candidates === []
    await CatalogEngine.replaceCatalogResults('ta_latest', [])

    const after = await db.select().from(catalogResults).where(eq(catalogResults.catalog_id, 'ta_latest'))
    expect(after.length).toBe(0)
  })

  it('dubbed title with is_verified=false never appears in dubbed catalog', async () => {
    // Insert dubbed title with is_verified=false (should NOT appear)
    await insertTestTitle(100, 'movie', 'dubbed', ['action'], false)
    // Insert dubbed title with is_verified=true (SHOULD appear)
    await insertTestTitle(200, 'movie', 'dubbed', ['action'], true)

    const catalog = await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed')
    expect(catalog).not.toBeNull()
    expect(catalog.length).toBe(1)
    expect(catalog[0].tamil_audio).toBe('dubbed')
    expect(catalog[0].is_verified).toBe(true)
    expect(catalog.every(c => c.tamil_audio !== 'unverified')).toBe(true)
  })

  it('en_popular catalog returns only english_fallback titles (no Tamil contamination)', async () => {
    // Insert English fallback title
    await insertTestTitle(100, 'movie', 'english_fallback', ['action'], true)
    // Insert Tamil original (should NOT appear in en_popular)
    await insertTestTitle(200, 'movie', 'original', ['action'], true)
    // Insert unverified (should NOT appear)
    await insertTestTitle(300, 'movie', 'unverified', ['action'], false)

    const catalog = await CatalogEngine.buildCatalogCandidates('en_popular')

    expect(catalog).not.toBeNull()
    expect(catalog.length).toBe(1)
    expect(catalog[0].tamil_audio).toBe('english_fallback')
    expect(catalog.every(c => c.tamil_audio !== 'original')).toBe(true)
    expect(catalog.every(c => c.tamil_audio !== 'unverified')).toBe(true)
  })

  it('en_series catalog accepts series titles with english_fallback classification', async () => {
    // Insert English series title
    await insertTestTitle(100, 'tv', 'english_fallback', ['drama'], true)
    // Insert Tamil series title (should NOT appear in en_series if media_type filter is series)
    await insertTestTitle(200, 'tv', 'original', ['drama'], true)

    const catalog = await CatalogEngine.buildCatalogCandidates('en_series')

    expect(catalog).not.toBeNull()
    // en_series filter should include english_fallback series
    const englishFallbackSeries = catalog.filter(c => c.tamil_audio === 'english_fallback')
    expect(englishFallbackSeries.length).toBeGreaterThanOrEqual(1)
    expect(englishFallbackSeries[0].media_type).toBe('tv')
    expect(catalog.every(c => c.tamil_audio === 'english_fallback')).toBe(true)
  })

  it('Tamil discovery does not populate English catalogs', async () => {
    // Build Tamil-original candidates
    await insertTestTitle(100, 'movie', 'original', ['action'], true)
    await insertTestTitle(200, 'movie', 'original', ['comedy'], true)

    const tamilCatalog = await CatalogEngine.buildCatalogCandidates('ta_latest')
    const englishCatalog = await CatalogEngine.buildCatalogCandidates('en_popular')

    // Tamil catalog should have original titles
    expect(tamilCatalog.every(c => c.tamil_audio === 'original')).toBe(true)
    // English catalog should have NO titles (no english_fallback inserted in this test)
    // This confirms Tamil titles don't leak into English catalogs
    expect(englishCatalog.every(c => c.tamil_audio !== 'original')).toBe(true)
  })
})
