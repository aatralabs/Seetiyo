// The archive job: every Tamil film and series TMDB lists with a poster, read a year at a
// time, a batch of new titles each run
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, refreshQueue } from '../src/db/schema.js'
import TMDBService, { tmdbClient, archiveSlices } from '../src/tmdb/service.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { SYNC_TASKS, runArchive } from '../src/worker/tasks.js'

const TODAY = '2026-12-08'
const IDS = { thisYear: 998001, noPoster: 998002, lastYear: 998003, old: 998004, series: 998005 }
const rowIds = [...Object.values(IDS).map((id) => `movie_tmdb_${id}`), `tv_tmdb_${IDS.series}`]
const cleanup = () => db.delete(titles).where(inArray(titles.id, rowIds))

// A title as a finished sync leaves it: nothing left to look up
const stored = (tmdbId, extra = {}) => ({
  id: `movie_tmdb_${tmdbId}`, tmdb_id: tmdbId, title: `Film ${tmdbId}`, media_type: 'movie', tmdb_language: 'ta',
  imdb_id: '', logo_path: '', is_adult: false, extras_synced_at: sql`now()`, ...extra,
})

// TMDB's lists, by the first day of the year asked for (undefined: the years before 1950)
function listsOf(byYear) {
  const asked = []
  const answer = async (from) => {
    asked.push(from)
    return { results: byYear[from] || [], page: 1, total_pages: 1 }
  }
  vi.spyOn(tmdbClient, 'discoverMovies').mockImplementation((options) => answer(options.primary_release_date_gte))
  vi.spyOn(tmdbClient, 'discoverSeries').mockImplementation((options) => answer(options.first_air_date_gte))
  return asked
}

beforeEach(cleanup)
afterEach(() => vi.restoreAllMocks())
afterAll(cleanup)

describe('the years the archive is read in', () => {
  it('newest first, this year up to today, and one list for everything before 1950', () => {
    const slices = archiveSlices(TODAY)
    expect(slices[0]).toEqual(['2026-01-01', '2026-12-08'])
    expect(slices[1]).toEqual(['2025-01-01', '2025-12-31'])
    expect(slices.at(-2)).toEqual(['1950-01-01', '1950-12-31'])
    expect(slices.at(-1)).toEqual([undefined, '1949-12-31'])
    expect(slices).toHaveLength(2026 - 1950 + 2)
  })
})

describe('the archive task', () => {
  const FILMS = {
    '2026-01-01': [{ id: IDS.thisYear, poster_path: '/a.jpg', popularity: 9 }, { id: IDS.noPoster, poster_path: null }],
    '2025-01-01': [{ id: IDS.lastYear, poster_path: '/b.jpg', popularity: 4 }],
    [undefined]: [{ id: IDS.old, poster_path: '/c.jpg', popularity: 1 }],
  }

  it('fetches every title with a poster, and none without', async () => {
    listsOf(FILMS)
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const result = await TMDBService.syncTamilArchive('movie', { budget: 50, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.thisYear, IDS.lastYear, IDS.old])
    // it reached the last year: nothing is left for another batch
    expect(result).toMatchObject({ succeeded: 3, failed: 0, total: 3, fetched: 3, complete: true })
  })

  it('stops when the run\'s budget is used, and the next run carries on from there', async () => {
    const asked = listsOf(FILMS)
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const first = await TMDBService.syncTamilArchive('movie', { budget: 1, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.thisYear])
    // the walk ended with the budget: older years were not even listed, and it says so
    expect(asked).toEqual(['2026-01-01'])
    expect(first).toMatchObject({ fetched: 1, complete: false })

    // the first title is stored now: the next run passes it without a request and goes on
    await db.insert(titles).values(stored(IDS.thisYear))
    sync.mockClear()
    await TMDBService.syncTamilArchive('movie', { budget: 1, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.lastYear])
    // the list still brought its popularity up to date
    expect((await db.select({ popularity: titles.popularity }).from(titles).where(inArray(titles.id, [`movie_tmdb_${IDS.thisYear}`])))[0].popularity).toBe(9)
  })

  it('a stored title is fetched again only after a month', async () => {
    listsOf(FILMS)
    await db.insert(titles).values([
      stored(IDS.thisYear, { updated_at: sql`now() - interval '20 days'` }),
      stored(IDS.lastYear, { updated_at: sql`now() - interval '40 days'` }),
      stored(IDS.old, { updated_at: sql`now() - interval '2 days'` }),
    ])
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    await TMDBService.syncTamilArchive('movie', { budget: 50, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.lastYear])
  })

  it('series are read the same way', async () => {
    listsOf({ '2024-01-01': [{ id: IDS.series, poster_path: '/s.jpg' }] })
    const sync = vi.spyOn(TMDBService, 'syncSeries').mockResolvedValue({})
    await TMDBService.syncTamilArchive('tv', { budget: 50, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.series])
  })

  it('one year that fails does not stop the walk; TMDB being down does', async () => {
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    vi.spyOn(tmdbClient, 'discoverMovies').mockImplementation(async (options) => {
      if (options.primary_release_date_gte === '2026-01-01') throw new Error('TMDB 500')
      return { results: FILMS[options.primary_release_date_gte] || [], page: 1, total_pages: 1 }
    })
    const result = await TMDBService.syncTamilArchive('movie', { budget: 50, today: TODAY })
    expect(sync.mock.calls.map(([id]) => id)).toEqual([IDS.lastYear, IDS.old])
    expect(result.failed).toBe(1)

    vi.spyOn(tmdbClient, 'discoverMovies').mockRejectedValue(new Error('TMDB down'))
    await expect(TMDBService.syncTamilArchive('movie', { budget: 50, today: TODAY })).rejects.toThrow('TMDB keeps failing')
  })

  it('a year of many pages: every page up to the last, kept in page order, a repeat once', async () => {
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const asked = []
    vi.spyOn(tmdbClient, 'discoverMovies').mockImplementation(async (options) => {
      if (options.primary_release_date_gte !== '2026-01-01') return { results: [], page: 1, total_pages: 1 }
      asked.push(options.page)
      // later pages answer first: the order must still be the list's own
      await new Promise((resolve) => setTimeout(resolve, 30 - options.page * 2))
      const film = (n) => ({ id: 998100 + n, poster_path: '/p.jpg' })
      return { results: options.page === 3 ? [film(2), film(3)] : [film(options.page)], page: options.page, total_pages: 12 }
    })
    await TMDBService.syncTamilArchive('movie', { budget: 50, today: TODAY })
    expect(asked.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(sync.mock.calls.map(([id]) => id - 998100)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('a budget of 0 turns it off', async () => {
    const asked = listsOf(FILMS)
    expect(await TMDBService.syncTamilArchive('movie', { budget: 0, today: TODAY })).toMatchObject({ succeeded: 0, total: 0, complete: true })
    expect(asked).toEqual([])
  })
})

// The job around it: a batch of films and one of series, then the rows are rebuilt
describe('an archive batch', () => {
  const batch = (films, series) => {
    const answer = (result) => (result instanceof Error ? Promise.reject(result) : Promise.resolve({ succeeded: 0, failed: 0, errors: [], total: 0, fetched: 0, complete: true, ...result }))
    vi.spyOn(TMDBService, 'syncTamilArchive').mockImplementation((mediaType) => answer(mediaType === 'movie' ? films : series))
  }
  const record = async () => (await db.select().from(refreshQueue).where(eq(refreshQueue.kind, 'archive')))[0]
  let rebuilt

  beforeEach(() => {
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockResolvedValue([])
    rebuilt = vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
  })
  afterEach(() => db.delete(refreshQueue).where(eq(refreshQueue.kind, 'archive')))

  it('is no longer a step of the sync: it is a job of its own', () => {
    expect(Object.keys(SYNC_TASKS)).not.toContain('archive')
  })

  it('with years left to fetch asks for the next batch, and records that work is pending', async () => {
    batch({ succeeded: 1000, total: 1000, fetched: 1000, complete: false }, { succeeded: 220, total: 220, fetched: 220 })
    expect(await runArchive()).toBe('more')
    expect(await record()).toMatchObject({ status: 'pending', error_message: 'older years still to fetch' })
    // the titles it brought are in the rows straight away
    expect(rebuilt).toHaveBeenCalled()
  })

  it('that reached the last year is done', async () => {
    batch({ succeeded: 500, total: 500, fetched: 12 }, { succeeded: 220, total: 220 })
    expect(await runArchive()).toBe('done')
    expect(await record()).toMatchObject({ status: 'completed', error_message: null })
  })

  it('with failures does not go straight on: it is tried again later', async () => {
    // stopped at its batch size with some titles failing: more to fetch, but not at once
    batch({ succeeded: 990, failed: 10, total: 1000, fetched: 1000, complete: false }, {})
    expect(await runArchive()).toBe('retry')
    expect(await record()).toMatchObject({ status: 'pending', error_message: 'older years still to fetch; 10/1000 titles failed' })

    // every year read, a few titles failed: done, and the record says what failed
    batch({ succeeded: 498, failed: 2, total: 500, fetched: 30 }, {})
    expect(await runArchive()).toBe('done')
    expect(await record()).toMatchObject({ status: 'partial', error_message: '2/500 titles failed' })

    // TMDB down for films, series fine: the films are tried again with the next run
    batch(new Error('Tamil archive movies: TMDB keeps failing'), { succeeded: 220, total: 220 })
    expect(await runArchive()).toBe('done')
    expect(await record()).toMatchObject({ status: 'partial' })

    // nothing worked at all
    batch(new Error('TMDB down'), new Error('TMDB down'))
    expect(await runArchive()).toBe('retry')
    expect(await record()).toMatchObject({ status: 'failed', error_message: 'TMDB down; TMDB down' })
  })
})
