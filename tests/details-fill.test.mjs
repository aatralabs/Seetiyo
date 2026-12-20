// A details page's cast, trailers and episode list are kept long for settled titles and filled
// ahead by the daily fill, so that opening a page seldom waits for TMDB
// (src/tmdb/details-store.js, src/tmdb/details-fill.js)
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, titleDetails, detailsFills } from '../src/db/schema.js'
import { settledTitle, extrasFreshMs, videosFreshMs, keepExtras, SETTLED_MS, OPENED_EXTRAS_MS, RUNNING_VIDEOS_MS } from '../src/tmdb/details-store.js'
import { fillDetails, titlesToFill, outcomeOf } from '../src/tmdb/details-fill.js'
import { clearOpenings } from '../src/tmdb/client.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-13T12:00:00Z')
const daysAgo = (days) => new Date(NOW - days * DAY).toISOString().slice(0, 10)

describe('which titles are settled', () => {
  it('a film TMDB marks Released, out 90 days or more', () => {
    expect(settledTitle('movie', { status: 'Released', releaseDate: daysAgo(90) }, NOW)).toBe(true)
    expect(settledTitle('movie', { status: 'Released', releaseDate: '1994-04-14' }, NOW)).toBe(true)
  })

  it('not a film out for less, not out yet, delayed or not marked Released', () => {
    expect(settledTitle('movie', { status: 'Released', releaseDate: daysAgo(89) }, NOW)).toBe(false)
    expect(settledTitle('movie', { status: 'Released', releaseDate: daysAgo(-30) }, NOW)).toBe(false)
    // a film whose date passed but which TMDB still holds back (delayed)
    expect(settledTitle('movie', { status: 'Post Production', releaseDate: daysAgo(200) }, NOW)).toBe(false)
    expect(settledTitle('movie', { status: null, releaseDate: daysAgo(200) }, NOW)).toBe(false)
  })

  it('not a film whose release date is missing or not a real date', () => {
    for (const releaseDate of [null, undefined, '', '2020', '2020-06', '2021-02-30', '2021-13-01', 'not a date', '2020-6-3', 20200603]) {
      expect(settledTitle('movie', { status: 'Released', releaseDate }, NOW), String(releaseDate)).toBe(false)
    }
  })

  it('a series TMDB marks Ended or Canceled, not one still running', () => {
    for (const status of ['Ended', 'Canceled']) expect(settledTitle('tv', { status }, NOW)).toBe(true)
    for (const status of ['Returning Series', 'In Production', 'Planned', 'Pilot', null]) expect(settledTitle('tv', { status }, NOW)).toBe(false)
  })

  it('a settled title keeps what was fetched until the six-month step, anything else the short time', () => {
    expect(SETTLED_MS).toBe(150 * DAY)
    expect(extrasFreshMs('movie', { status: 'Released' }, '2001-01-01', OPENED_EXTRAS_MS, NOW)).toBe(SETTLED_MS)
    expect(extrasFreshMs('movie', { status: 'Released' }, daysAgo(10), OPENED_EXTRAS_MS, NOW)).toBe(OPENED_EXTRAS_MS)
    expect(extrasFreshMs('movie', null, '2001-01-01', OPENED_EXTRAS_MS, NOW)).toBe(OPENED_EXTRAS_MS)
    expect(extrasFreshMs('tv', { status: 'Ended' }, null, OPENED_EXTRAS_MS, NOW)).toBe(SETTLED_MS)
    expect(videosFreshMs('Canceled')).toBe(SETTLED_MS)
    expect(videosFreshMs('Returning Series')).toBe(RUNNING_VIDEOS_MS)
    // never past TMDB's six months (the delete comes at 175 days)
    expect(SETTLED_MS).toBeLessThan(175 * DAY)
  })
})

const IDS = { popular: 998101, quiet: 998102, fresh: 998103, ended: 998104, running: 998105, gone: 998106 }
const ID = (type, tmdbId) => `${type}_tmdb_${tmdbId}`
const allIds = [ID('movie', IDS.popular), ID('movie', IDS.quiet), ID('movie', IDS.fresh), ID('tv', IDS.ended), ID('tv', IDS.running), ID('movie', IDS.gone)]
const cleanup = async () => {
  await db.delete(titles).where(inArray(titles.id, allIds))
  titleCache.clear()
  clearOpenings()
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('the daily fill', () => {
  beforeEach(async () => {
    await cleanup()
    // above everything else in the test database, in this order of popularity
    await db.insert(titles).values([
      { id: ID('movie', IDS.popular), tmdb_id: IDS.popular, title: 'Popular', media_type: 'movie', tmdb_language: 'ta', popularity: 100003, release_date: '2010-05-01', status: 'Released' },
      { id: ID('tv', IDS.ended), tmdb_id: IDS.ended, title: 'Ended', media_type: 'tv', tmdb_language: 'ta', popularity: 100002, status: 'Ended' },
      { id: ID('movie', IDS.fresh), tmdb_id: IDS.fresh, title: 'Fresh', media_type: 'movie', tmdb_language: 'ta', popularity: 100001 },
      { id: ID('tv', IDS.running), tmdb_id: IDS.running, title: 'Running', media_type: 'tv', tmdb_language: 'ta', popularity: 100000, status: 'Returning Series' },
      { id: ID('movie', IDS.quiet), tmdb_id: IDS.quiet, title: 'Quiet', media_type: 'movie', tmdb_language: 'ta', popularity: 99999, release_date: 'soon' },
    ])
    await db.insert(titleDetails).values([
      { title_id: ID('movie', IDS.fresh), extras: { a: 1 }, extras_fresh_until: sql`now() + interval '10 days'`, extras_fetched_at: sql`now()` },
      // extras still fresh, episode list out of date: only the episodes are due
      { title_id: ID('tv', IDS.running), extras: { a: 1 }, extras_fresh_until: sql`now() + interval '1 day'`, videos: [], videos_fresh_until: sql`now() - interval '1 hour'` },
    ])
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(cleanup)

  // the titles of this test among all that are due, in the fill's order
  const ours = async () => (await titlesToFill(20000)).filter((row) => allIds.includes(ID(row.media_type, row.tmdb_id)))
    .map((row) => [row.media_type, row.tmdb_id, row.extras, row.videos, row.rank])
  const tried = (tmdbId, type, values) => db.insert(detailsFills).values({ title_id: ID(type, tmdbId), tried_at: sql`now()`, ...values })

  it('takes those never filled first, a running series\u2019 episodes alone last, the most popular first in each', async () => {
    expect(await ours()).toEqual([
      ['movie', IDS.popular, true, false, 1],
      ['tv', IDS.ended, true, true, 1],
      ['movie', IDS.quiet, true, false, 1],
      ['tv', IDS.running, false, true, 4],
    ])
  })

  it('takes a failed one after those never filled, and one filled before that went out of date after that', async () => {
    await tried(IDS.popular, 'movie', { failures: 2 })
    await tried(IDS.quiet, 'movie', { filled_at: sql`now() - interval '200 days'` })
    expect((await ours()).map((row) => [row[1], row[4]])).toEqual([[IDS.ended, 1], [IDS.popular, 2], [IDS.quiet, 3], [IDS.running, 4]])
  })

  it('leaves a title TMDB does not have alone for 30 days', async () => {
    await tried(IDS.popular, 'movie', { missing: true })
    expect((await ours()).map((row) => row[1])).not.toContain(IDS.popular)
    await db.update(detailsFills).set({ tried_at: sql`now() - interval '31 days'` }).where(eq(detailsFills.title_id, ID('movie', IDS.popular)))
    expect((await ours()).map((row) => row[1])).toContain(IDS.popular)
  })

  it('records each try: a fill, a title TMDB lacks, a failure counted until the next fill', async () => {
    const outcome = { [IDS.popular]: 'filled', [IDS.ended]: 'missing', [IDS.quiet]: 'boom' }
    const fill = async (row) => {
      if (outcome[row.tmdb_id] === 'boom') throw new Error('timeout')
      return outcome[row.tmdb_id] ?? 'filled'
    }
    const select = async () => (await titlesToFill(20000)).filter((row) => allIds.includes(ID(row.media_type, row.tmdb_id)))
    await fillDetails({ select, fill, log: {} })
    await fillDetails({ select, fill, log: {} })
    const rows = Object.fromEntries((await db.select().from(detailsFills).where(inArray(detailsFills.title_id, allIds)))
      .map((row) => [row.title_id, [row.filled_at !== null, row.failures, row.missing]]))
    expect(rows[ID('movie', IDS.popular)]).toEqual([true, 0, false])
    expect(rows[ID('tv', IDS.ended)]).toEqual([false, 0, true])
    expect(rows[ID('movie', IDS.quiet)]).toEqual([false, 2, false])
    outcome[IDS.quiet] = 'filled'
    await fillDetails({ select, fill, log: {} })
    expect((await db.select().from(detailsFills).where(eq(detailsFills.title_id, ID('movie', IDS.quiet))))[0]).toMatchObject({ failures: 0 })
  })

  it('does no more than its budget, each title once, and counts what TMDB no longer has', async () => {
    const seen = []
    const stats = await fillDetails({ limit: 3, log: {}, record: async () => {}, fill: async (row) => { seen.push(row.tmdb_id); return row.tmdb_id === IDS.ended ? 'missing' : 'filled' } })
    expect(seen.sort()).toEqual([IDS.popular, IDS.ended, IDS.quiet].sort())
    expect(stats).toMatchObject({ due: 3, filled: 2, gone: 1, failed: 0, problems: [] })
  })

  it('does nothing with a budget of 0', async () => {
    const fill = vi.fn()
    expect(await fillDetails({ limit: 0, fill })).toMatchObject({ due: 0, problems: [] })
    expect(fill).not.toHaveBeenCalled()
  })

  it('reports failures as a problem, and stops when TMDB refuses from the start', async () => {
    const warn = vi.fn()
    let stats = await fillDetails({ limit: 4, log: { warn }, record: async () => {}, fill: async (row) => { if (row.tmdb_id === IDS.ended) throw new Error('timeout'); return 'filled' } })
    expect(stats).toMatchObject({ due: 4, filled: 3, failed: 1, stopped: null, problems: ['1 of 4 details pages not filled: TMDB failed'] })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`series ${IDS.ended} not filled: timeout`))

    const fill = vi.fn(async () => { throw new Error('429') })
    const select = async (limit) => Array.from({ length: limit }, (_, i) => ({ media_type: 'movie', tmdb_id: i + 1, extras: true, videos: false }))
    stats = await fillDetails({ limit: 40, log: { warn() {} }, select, fill, record: async () => {} })
    expect(fill.mock.calls.length).toBeLessThan(10)
    expect(stats.stopped).toBe('tmdb')
    expect(stats.problems[0]).toMatch(/details pages not filled: TMDB failed \(5 in a row: stopped/)
  })

  // one title at a time, in order, so that the sequence of outcomes is the one written
  const many = (n) => async () => Array.from({ length: n }, (_, i) => ({ media_type: 'movie', tmdb_id: i + 1, extras: true, videos: false }))

  it('stops when TMDB goes down after some titles were filled, not only when it refuses from the start', async () => {
    let calls = 0
    const fill = vi.fn(async () => {
      calls++
      if (calls <= 6) return calls === 3 ? 'missing' : 'filled'
      throw new Error('503')
    })
    const stats = await fillDetails({ limit: 200, log: { warn() {} }, select: many(200), fill, record: async () => {} })
    // six answered, then the outage: stopped after five failures in a row (and the few already
    // being fetched alongside), not after trying all 200
    expect(fill.mock.calls.length).toBeLessThan(15)
    expect(stats).toMatchObject({ due: 200, filled: 5, gone: 1, stopped: 'tmdb' })
    expect(stats.failed).toBeGreaterThanOrEqual(5)
  })

  it('starts counting again whenever TMDB answers, a not-found too', async () => {
    let calls = 0
    // four failures, an answer, four failures, a not-found, and so on: never five in a row
    const fill = vi.fn(async () => {
      calls++
      if (calls % 5 === 0) return calls % 10 === 0 ? 'missing' : 'filled'
      throw new Error('timeout')
    })
    const stats = await fillDetails({ limit: 40, log: { warn() {} }, select: many(40), fill, record: async () => {} })
    expect(fill).toHaveBeenCalledTimes(40)
    expect(stats.stopped).toBeNull()
  })

  it('does not count failed writes as TMDB failures, and reports them on their own', async () => {
    // four in a row at most, then one stored: never stopped
    const fill = vi.fn(async (row) => (row.tmdb_id % 5 === 0 ? 'filled' : 'not-stored'))
    const stats = await fillDetails({ limit: 20, log: { warn() {} }, select: many(20), fill, record: async () => {} })
    expect(fill).toHaveBeenCalledTimes(20)
    expect(stats).toMatchObject({ filled: 4, notStored: 16, failed: 0, stopped: null, problems: ['16 of 20 details pages fetched but not stored (database writes failed)'] })
  })

  it('stops when the database refuses writes, rather than fetch the whole budget it cannot keep', async () => {
    let calls = 0
    // TMDB answers every time; after three stored, every write fails
    const fill = vi.fn(async () => (++calls <= 3 ? 'filled' : 'not-stored'))
    const stats = await fillDetails({ limit: 200, log: { warn() {} }, select: many(200), fill, record: async () => {} })
    expect(fill.mock.calls.length).toBeLessThan(15)
    expect(stats).toMatchObject({ due: 200, filled: 3, failed: 0, stopped: 'database' })
    expect(stats.problems).toEqual([expect.stringMatching(/fetched but not stored \(database writes failed\) \(5 in a row: stopped, the rest wait for the next run\)$/)])
  })

  it('stops too when the tries cannot be recorded, and a try whose writes went through starts the count again', async () => {
    // every record fails: stopped
    let stats = await fillDetails({ limit: 200, log: { warn() {} }, select: many(200), fill: async () => 'filled', record: async () => { throw new Error('read-only') } })
    expect(stats.stopped).toBe('database')
    expect(stats.unrecorded).toBeLessThan(15)
    expect(stats.problems).toContain(`${stats.unrecorded} details-page tries not recorded (database writes failed)`)
    // four failed records, then one that goes through, and so on: never stopped
    let records = 0
    const record = vi.fn(async () => { if (++records % 5) throw new Error('read-only') })
    stats = await fillDetails({ limit: 40, log: { warn() {} }, select: many(40), fill: async () => 'filled', record })
    expect(record).toHaveBeenCalledTimes(40)
    expect(stats).toMatchObject({ stopped: null, unrecorded: 32 })
  })

  it('reports tries that could not be recorded as a problem of the run', async () => {
    const warn = vi.fn()
    const record = vi.fn(async (row) => { if (row.tmdb_id % 2) throw new Error('connection lost') })
    const stats = await fillDetails({ limit: 4, log: { warn }, select: many(4), fill: async () => 'filled', record })
    expect(record).toHaveBeenCalledTimes(4)
    expect(stats).toMatchObject({ filled: 4, unrecorded: 2, problems: ['2 details-page tries not recorded (database writes failed)'] })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the try of movie 1 was not recorded: connection lost'))
  })

  it('takes a title as filled only when every due part was fetched and stored', () => {
    const got = { found: true, stored: true }
    const none = { found: false, stored: false }
    const lost = { found: true, stored: false }
    expect(outcomeOf([got])).toBe('filled')
    expect(outcomeOf([got, got])).toBe('filled')
    expect(outcomeOf([none])).toBe('missing')
    expect(outcomeOf([none, none])).toBe('missing')
    // a series whose page extras came but whose episodes did not, or the other way round
    expect(outcomeOf([got, none])).toBe('incomplete')
    expect(outcomeOf([none, got])).toBe('incomplete')
    expect(outcomeOf([lost])).toBe('not-stored')
    expect(outcomeOf([got, lost])).toBe('not-stored')
    expect(outcomeOf([lost, none])).toBe('not-stored')
  })

  it('stores what came of a partly filled series, and tries it again next run', async () => {
    vi.spyOn(TMDBService, 'fetchExtras').mockResolvedValue({ extras: { runtime: '1 min' }, written: Promise.resolve(true) })
    vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: null, written: Promise.resolve(false) })
    const select = async () => [{ media_type: 'tv', tmdb_id: IDS.ended, release_date: null, extras: true, videos: true, rank: 1 }]
    const stats = await fillDetails({ select, log: { warn() {} } })
    expect(stats).toMatchObject({ filled: 0, incomplete: 1, failed: 0, problems: ['1 of 1 details pages only partly filled (TMDB gave some parts only)'] })
    expect((await db.select().from(detailsFills).where(eq(detailsFills.title_id, ID('tv', IDS.ended))))[0]).toMatchObject({ failures: 1, missing: false, filled_at: null })
    expect((await ours()).find((row) => row[1] === IDS.ended)?.[4]).toBe(2)
  })

  it('counts a title whose details were fetched but not stored as not stored, not filled', async () => {
    vi.spyOn(TMDBService, 'fetchExtras').mockResolvedValue({ extras: { runtime: '1 min' }, written: Promise.resolve(false) })
    const warn = vi.fn()
    const select = async () => [{ media_type: 'movie', tmdb_id: IDS.popular, release_date: null, extras: true, videos: false, rank: 1 }]
    const stats = await fillDetails({ select, log: { warn } })
    expect(stats).toMatchObject({ filled: 0, notStored: 1, failed: 0, problems: ['1 of 1 details pages fetched but not stored (database writes failed)'] })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fetched from TMDB but not stored'))
    expect((await db.select().from(detailsFills).where(eq(detailsFills.title_id, ID('movie', IDS.popular))))[0]).toMatchObject({ failures: 1, missing: false, filled_at: null })
  })

  it('fetches and keeps a settled film’s extras and an ended series’ episodes, one request each', async () => {
    const urls = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname
      urls.push(path)
      if (path.endsWith(`/movie/${IDS.popular}`)) return json({ id: IDS.popular, status: 'Released', runtime: 120, credits: { cast: [], crew: [] }, videos: { results: [] }, release_dates: { results: [] } })
      if (path.endsWith(`/tv/${IDS.ended}`)) {
        return json({ id: IDS.ended, name: 'Ended', status: 'Ended', external_ids: { imdb_id: 'tt0000001' }, seasons: [{ season_number: 1 }],
          aggregate_credits: { cast: [], crew: [] }, videos: { results: [] }, content_ratings: { results: [] },
          'season/1': { season_number: 1, episodes: [{ episode_number: 1, name: 'One', air_date: '2001-01-01' }] } })
      }
      return json({ status_code: 34 }, 404)
    })
    const original = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    try {
      const stats = await fillDetails({ limit: 2, log: {} })
      expect(stats).toMatchObject({ due: 2, filled: 2, failed: 0 })
      expect(urls.sort()).toEqual([`/3/movie/${IDS.popular}`, `/3/tv/${IDS.ended}`])
      const kept = Object.fromEntries((await db.select().from(titleDetails).where(inArray(titleDetails.title_id, [ID('movie', IDS.popular), ID('tv', IDS.ended)])))
        .map((row) => [row.title_id, row]))
      const days = (date) => Math.round((date.getTime() - Date.now()) / DAY)
      expect(kept[ID('movie', IDS.popular)].extras.runtime).toBe('120 min')
      expect(days(kept[ID('movie', IDS.popular)].extras_fresh_until)).toBe(150)
      expect(kept[ID('tv', IDS.ended)].videos).toEqual([expect.objectContaining({ id: 'tt0000001:1:1', season: 1, episode: 1 })])
      expect(days(kept[ID('tv', IDS.ended)].extras_fresh_until)).toBe(150)
      expect(days(kept[ID('tv', IDS.ended)].videos_fresh_until)).toBe(150)
      // and nothing is due for them any more
      const due = (await titlesToFill(10)).map((row) => row.tmdb_id)
      expect(due).not.toContain(IDS.popular)
      expect(due).not.toContain(IDS.ended)
    } finally {
      tmdbClient.serverApiKey = original
    }
  })
})

describe('keeping fetched extras', () => {
  const id = ID('movie', IDS.gone)
  beforeEach(async () => {
    await cleanup()
    await db.insert(titles).values({ id, tmdb_id: IDS.gone, title: 'Kept', media_type: 'movie', tmdb_language: 'ta' })
  })
  afterAll(cleanup)

  it('writes when they were fetched, and never replaces extras fetched later', async () => {
    await keepExtras('movie', IDS.gone, { runtime: 'first' }, OPENED_EXTRAS_MS)
    let [row] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, id))
    expect(row.extras.runtime).toBe('first')
    expect(Math.abs(row.extras_fetched_at.getTime() - Date.now())).toBeLessThan(60_000)

    // another process kept extras it fetched after these
    await db.update(titleDetails).set({ extras: { runtime: 'later' }, extras_fetched_at: sql`now() + interval '1 hour'` }).where(eq(titleDetails.title_id, id))
    await keepExtras('movie', IDS.gone, { runtime: 'older' }, OPENED_EXTRAS_MS)
    ;[row] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, id))
    expect(row.extras.runtime).toBe('later')

    // without a fetch time (kept before they had one), newer ones replace them
    await db.update(titleDetails).set({ extras_fetched_at: null }).where(eq(titleDetails.title_id, id))
    await keepExtras('movie', IDS.gone, { runtime: 'newer' }, OPENED_EXTRAS_MS)
    ;[row] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, id))
    expect(row.extras.runtime).toBe('newer')
  })
})
