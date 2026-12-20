// Latest Tamil Series counts new episodes, not only premieres: an old show that aired an
// episode yesterday ranks above a show that premiered last month.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { generateCatalog } from './setup/fixtures.mjs'
import { eq, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { CatalogEngine, latestActivityDate } from '../src/catalog/engine.js'
import { lastAiredDate } from '../src/tmdb/client.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertSeries(tmdbId, { premiere, lastAired = null, popularity = 10, seriesType = 'Scripted' }) {
  const id = `tv_tmdb_${tmdbId}`
  await db.insert(titles).values({
    id, tmdb_id: tmdbId, title: `Series ${tmdbId}`, media_type: 'tv', release_date: premiere, last_aired: lastAired, logo_path: '',
    popularity, vote_average: 7, vote_count: 10, genres: JSON.stringify(['Drama']), imdb_id: `tt${tmdbId}`, series_type: seriesType, is_adult: false,
    extras_synced_at: sql`now()`,
  })
  await db.insert(languageClassifications).values({
    id: `${id}-classification`, title_id: id, tamil_audio: 'original', is_verified: true,
  })
  return id
}

beforeEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
})
afterAll(cleanup)

describe('latest episode date', () => {
  it('takes the last aired episode, falls back to last_air_date, never a future date', () => {
    expect(lastAiredDate({ last_episode_to_air: { air_date: '2026-12-01' }, last_air_date: '2026-11-20' }, '2026-12-05')).toBe('2026-12-01')
    expect(lastAiredDate({ last_episode_to_air: null, last_air_date: '2026-11-20' }, '2026-12-05')).toBe('2026-11-20')
    expect(lastAiredDate({ last_episode_to_air: { air_date: '2026-12-09' }, last_air_date: '2026-12-09' }, '2026-12-05')).toBe(null)
    expect(lastAiredDate({}, '2026-12-05')).toBe(null)
  })

  it('a series is active on its newest past date: episode or premiere', () => {
    expect(latestActivityDate({ release_date: '2015-01-01', last_aired: '2026-12-04' }, '2026-12-05')).toBe('2026-12-04')
    expect(latestActivityDate({ release_date: '2026-11-01', last_aired: null }, '2026-12-05')).toBe('2026-11-01')
    expect(latestActivityDate({ release_date: '2026-12-20', last_aired: null }, '2026-12-05')).toBe(null)
  })
})

describe('Latest Tamil Series', () => {
  it('ranks by newest episode; old shows still airing are in, finished shows are out', async () => {
    const longRunning = await insertSeries(1, { premiere: '2015-06-01', lastAired: daysAgo(1) })
    const newShow = await insertSeries(2, { premiere: daysAgo(30), lastAired: daysAgo(9) })
    const notYetSynced = await insertSeries(3, { premiere: daysAgo(5) }) // no episode date stored yet
    await insertSeries(4, { premiere: '2012-01-01', lastAired: '2019-03-01' }) // ended long ago
    await insertSeries(5, { premiere: daysAgo(-10) }) // premieres next week
    const rows = await CatalogEngine.buildCatalogCandidates('ta_latest_series')
    expect(rows.map((row) => row.id)).toEqual([longRunning, notYetSynced, newShow])
  })
})

describe('series sync', () => {
  it('stores the latest episode date', async () => {
    vi.spyOn(tmdbClient, 'getSeriesDetails').mockResolvedValue(tmdbClient.normalizeSeriesData({
      id: 77, name: 'Serial', original_language: 'ta', first_air_date: '2020-01-01',
      last_episode_to_air: { air_date: daysAgo(2) }, last_air_date: daysAgo(2), external_ids: { imdb_id: 'tt77' },
    }))
    await TMDBService.syncSeries(77)
    const [row] = await db.select().from(titles).where(eq(titles.id, 'tv_tmdb_77'))
    expect(row.last_aired).toBe(daysAgo(2))
  })

  it('finds series with an episode in the last 30 days and refetches their details every run', async () => {
    await insertSeries(88, { premiere: '2018-01-01', lastAired: daysAgo(8) })
    // stored 7 hours ago: fresh for every other sync, but this one refetches after 6 hours
    await db.update(titles).set({ updated_at: sql`now() - interval '7 hours'` }).where(eq(titles.id, 'tv_tmdb_88'))
    const discover = vi.spyOn(tmdbClient, 'discoverSeries').mockResolvedValue({ results: [{ id: 88, popularity: 5 }], page: 1, total_pages: 1 })
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncList('airing_series', 10)
    expect(discover).toHaveBeenCalledWith(expect.objectContaining({
      with_original_language: 'ta', air_date_gte: daysAgo(30), air_date_lte: daysAgo(0),
    }))
    expect(sync).toHaveBeenCalledWith(88)
  })

  it('refetches a recently stored series that has no latest-episode date yet', async () => {
    await insertSeries(91, { premiere: '2018-01-01' }) // stored just now, last_aired unknown
    await insertSeries(92, { premiere: '2018-01-01', lastAired: daysAgo(3) })
    vi.spyOn(tmdbClient, 'discoverSeries').mockResolvedValue({ results: [{ id: 91 }, { id: 92 }], page: 1, total_pages: 1 })
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncList('popular_series', 10)
    expect(sync.mock.calls.map(([id]) => id)).toEqual([91])
  })
})

describe('year shown under a poster', () => {
  const thisYear = String(new Date().getFullYear())
  it('series: "start - Present" while running, "start - end" once ended', async () => {
    const { formatReleaseInfo } = await import('../src/catalog/engine.js')
    expect(formatReleaseInfo({ media_type: 'tv', release_date: '2011-03-01', status: 'Returning Series', last_aired: daysAgo(2) })).toBe('2011 - Present')
    expect(formatReleaseInfo({ media_type: 'tv', release_date: '2011-03-01', status: 'Ended', last_aired: '2015-06-01' })).toBe('2011 - 2015')
    expect(formatReleaseInfo({ media_type: 'tv', release_date: '2011-03-01', status: 'Canceled', last_aired: '2011-09-01' })).toBe('2011')
    expect(formatReleaseInfo({ media_type: 'tv', release_date: '2011-03-01', status: 'Ended', last_aired: null })).toBe('2011')
    expect(formatReleaseInfo({ media_type: 'tv', release_date: `${Number(thisYear) + 1}-01-01`, status: 'Planned' })).toBe(String(Number(thisYear) + 1))
    expect(formatReleaseInfo({ media_type: 'tv', release_date: null, status: 'Returning Series' })).toBe(undefined)
    expect(formatReleaseInfo({ media_type: 'movie', release_date: '2024-05-01', status: 'Released' })).toBe('2024')
  })

  it('catalog rows carry the range', async () => {
    const id = await insertSeries(95, { premiere: '2011-03-01', lastAired: daysAgo(1) })
    await db.update(titles).set({ status: 'Returning Series' }).where(eq(titles.id, id))
    await generateCatalog('ta_latest_series')
    const metas = await CatalogEngine.getCatalogResults('ta_latest_series', 20)
    expect(metas.find((meta) => meta.id === 'tt95').releaseInfo).toBe('2011 - Present')
  })
})

describe('filling in episode dates', () => {
  it('refetches only aired series that have no episode date yet', async () => {
    await insertSeries(96, { premiere: '2011-03-01' })
    await insertSeries(97, { premiere: '2011-03-01', lastAired: '2015-06-01' })
    await insertSeries(98, { premiere: daysAgo(-30) }) // not aired yet: nothing to fill
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncIncompleteTitles(10)
    expect(sync.mock.calls.map(([id]) => id)).toEqual([96])
  })

  it('refetches series whose show type was never stored', async () => {
    await insertSeries(100, { premiere: '2011-03-01', lastAired: '2015-06-01', seriesType: null })
    await insertSeries(101, { premiere: '2011-03-01', lastAired: '2015-06-01', seriesType: '' }) // TMDB has none: not again
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncIncompleteTitles(10)
    expect(sync.mock.calls.map(([id]) => id)).toContain(100)
    expect(sync.mock.calls.map(([id]) => id)).not.toContain(101)
  })

  it('refetches titles whose adult check was never stored', async () => {
    const id = await insertSeries(102, { premiere: '2011-03-01', lastAired: '2015-06-01' })
    await insertSeries(103, { premiere: '2011-03-01', lastAired: '2015-06-01' })
    await db.update(titles).set({ is_adult: null }).where(eq(titles.id, id))
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncIncompleteTitles(10)
    expect(sync.mock.calls.map(([tmdbId]) => tmdbId)).toEqual([102])
  })

  it('a due refetch asks TMDB again even when the series is in the in-memory cache', async () => {
    const details = vi.spyOn(tmdbClient, 'getSeriesDetails').mockImplementation(async (id) => tmdbClient.normalizeSeriesData({
      id, name: 'Serial', original_language: 'ta', first_air_date: '2020-01-01',
      last_episode_to_air: { air_date: daysAgo(details.mock.calls.length) }, external_ids: { imdb_id: `tt${id}` },
    }))
    await TMDBService.syncSeries(99) // cached now
    await db.update(titles).set({ updated_at: sql`now() - interval '7 hours'` }).where(eq(titles.id, 'tv_tmdb_99'))
    vi.spyOn(tmdbClient, 'discoverSeries').mockResolvedValue({ results: [{ id: 99 }], page: 1, total_pages: 1 })
    await TMDBService.syncList('airing_series', 10)
    expect(details).toHaveBeenCalledTimes(2)
  })
})
