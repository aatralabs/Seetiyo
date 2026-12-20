// PostgreSQL integration tests: the manifest and catalog endpoints
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'

async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertTestTitle(tmdbId, mediaType, title, genres = []) {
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

  await db.insert(languageClassifications).values({
    id: `${id}-classification`,
    title_id: t.id,
    tamil_audio: 'english_fallback',
    last_verified: new Date(),
    is_verified: false,
  }).onConflictDoNothing()

  return t
}

async function insertCatalogResult(catalogId, titleId, position, tmdbId, mediaType) {
  await db.insert(catalogResults).values({
    id: `catalog_${catalogId}_${mediaType}_${tmdbId}`,
    catalog_id: catalogId,
    title_id: titleId,
    position,
    sort_score: 50.0,
  }).onConflictDoNothing()
}

describe('Integration — manifest and catalog endpoints', () => {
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

  it('catalog_results can be queried by catalog_id and media_type', async () => {
    const title = await insertTestTitle(99999, 'movie', 'Test Movie 1', ['action'])
    await insertCatalogResult('ta_latest', title.id, 1, 99999, 'movie')

    const results = await db.select({
      id: titles.id,
      tmdb_id: titles.tmdb_id,
      title: titles.title,
      media_type: titles.media_type,
    })
      .from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(
        and(
          eq(catalogResults.catalog_id, 'ta_latest'),
          eq(titles.media_type, 'movie')
        )
      )

    expect(results.length).toBe(1)
    expect(results[0].title).toBe('Test Movie 1')
    expect(results[0].media_type).toBe('movie')
  })

  it('movie and TV with same TMDB ID do not collide in catalog_results', async () => {
    const movieTitle = await insertTestTitle(99998, 'movie', 'Movie 99998', ['action'])
    const tvTitle = await insertTestTitle(99998, 'tv', 'TV 99998', ['drama'])
    await insertCatalogResult('ta_latest', movieTitle.id, 1, 99998, 'movie')
    await insertCatalogResult('ta_latest_series', tvTitle.id, 1, 99998, 'tv')

    const movieResults = await db.select()
      .from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(
        and(
          eq(catalogResults.catalog_id, 'ta_latest'),
          eq(titles.media_type, 'movie')
        )
      )

    const tvResults = await db.select()
      .from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(
        and(
          eq(catalogResults.catalog_id, 'ta_latest_series'),
          eq(titles.media_type, 'tv')
        )
      )

    expect(movieResults.length).toBe(1)
    expect(tvResults.length).toBe(1)
    expect(movieResults[0].titles.media_type).toBe('movie')
    expect(tvResults[0].titles.media_type).toBe('tv')
  })

  it('pagination limit and offset work on catalog_results', async () => {
    const t1 = await insertTestTitle(99995, 'movie', 'Movie 99995', ['action'])
    const t2 = await insertTestTitle(99996, 'movie', 'Movie 99996', ['comedy'])
    const t3 = await insertTestTitle(99997, 'movie', 'Movie 99997', ['drama'])
    await insertCatalogResult('ta_latest', t1.id, 1, 99995, 'movie')
    await insertCatalogResult('ta_latest', t2.id, 2, 99996, 'movie')
    await insertCatalogResult('ta_latest', t3.id, 3, 99997, 'movie')

    const page1 = await db.select()
      .from(catalogResults)
      .where(
        and(eq(catalogResults.catalog_id, 'ta_latest'))
      )
      .orderBy(catalogResults.position)
      .limit(2)
      .offset(0)

    const page2 = await db.select()
      .from(catalogResults)
      .where(
        and(eq(catalogResults.catalog_id, 'ta_latest'))
      )
      .orderBy(catalogResults.position)
      .limit(2)
      .offset(2)

    expect(page1.length).toBe(2)
    expect(page2.length).toBe(1)
    expect(page1[0].position).toBe(1)
    expect(page2[0].position).toBe(3)
  })
})
