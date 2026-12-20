// TMDB's six-month limit: stored titles fetched again after 150 days, and TMDB data older than
// 175 days deleted (src/tmdb/storage-limit.js, src/worker/retention.js)
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import app from '../src/api/index.js'
import { db } from '../src/db/index.js'
import {
  titles, people, titlePeople, titleStreaming, titleDetails, streamingProviders,
  dubDetections, remakeLinks, remakeChecks, derivedValues,
} from '../src/db/schema.js'
import { refreshOldTitles, deleteExpiredTmdbData, oldestTmdbDataDays, enforceStorageLimit } from '../src/worker/retention.js'
import { REFRESH_AFTER_DAYS, DELETE_AFTER_DAYS } from '../src/tmdb/storage-limit.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { clearStatusCache } from '../src/api/status.js'

const ago = (days) => sql`now() - make_interval(days => ${days})`
const ids = { expired: 'movie_tmdb_997001', due: 'tv_tmdb_997002', fresh: 'movie_tmdb_997003', oldExtras: 'movie_tmdb_997004' }
const allIds = Object.values(ids)
const tmdbIds = allIds.map((id) => Number(id.split('_').pop()))
const PERSON = { oldOrphan: 997101, freshOrphan: 997102, onFresh: 997103, oldBirthday: 997104, undatedBirthday: 997105, freshBirthday: 997106 }
const personIds = Object.values(PERSON)
const PROVIDER = { old: 997201, fresh: 997202 }
const DETECTION = { old: 'movie_tmdb_997301', fresh: 'movie_tmdb_997302' }

async function cleanup() {
  await db.delete(titlePeople).where(inArray(titlePeople.title_id, allIds))
  await db.delete(titles).where(inArray(titles.id, allIds))
  await db.delete(people).where(inArray(people.id, personIds))
  await db.delete(streamingProviders).where(inArray(streamingProviders.id, Object.values(PROVIDER)))
  await db.delete(dubDetections).where(inArray(dubDetections.id, Object.values(DETECTION)))
  await db.delete(remakeLinks).where(inArray(remakeLinks.source_tmdb_id, tmdbIds))
  await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, tmdbIds))
  await db.delete(derivedValues).where(inArray(derivedValues.key, ['test:old', 'test:fresh']))
}

async function seed() {
  const title = (id, days, extra = {}) => ({ id, tmdb_id: Number(id.split('_').pop()), title: id, media_type: id.startsWith('tv') ? 'tv' : 'movie', tmdb_language: 'ko', updated_at: ago(days), ...extra })
  await db.insert(titles).values([
    title(ids.expired, 200),
    title(ids.due, 160),
    title(ids.fresh, 10, { extras_synced_at: ago(10) }),
    // its row is new but its cast and services were fetched long ago
    title(ids.oldExtras, 10, { extras_synced_at: ago(180) }),
  ])
  await db.insert(people).values([
    { id: PERSON.oldOrphan, name: 'Old Orphan', updated_at: ago(180) },
    { id: PERSON.freshOrphan, name: 'Fresh Orphan', updated_at: ago(10) },
    { id: PERSON.onFresh, name: 'On Fresh', updated_at: ago(180) },
    { id: PERSON.oldBirthday, name: 'Old Birthday', birthday: '1970-01-01', birthday_checked_at: ago(180) },
    { id: PERSON.undatedBirthday, name: 'Undated Birthday', birthday: '1971-01-01' },
    { id: PERSON.freshBirthday, name: 'Fresh Birthday', birthday: '1972-01-01', birthday_checked_at: ago(10) },
  ])
  await db.insert(titlePeople).values([
    { id: `${ids.expired}:cast:${PERSON.oldOrphan}`, title_id: ids.expired, person_id: PERSON.oldOrphan, role: 'cast', position: 0 },
    { id: `${ids.fresh}:cast:${PERSON.onFresh}`, title_id: ids.fresh, person_id: PERSON.onFresh, role: 'cast', position: 0 },
  ])
  await db.insert(titleStreaming).values([
    { title_id: ids.expired, providers: {}, digital_dates: {}, checked_at: ago(200) },
    { title_id: ids.due, providers: {}, digital_dates: {}, checked_at: ago(180) },
    { title_id: ids.fresh, providers: {}, digital_dates: {}, checked_at: ago(10) },
  ])
  await db.insert(titleDetails).values([
    { title_id: ids.fresh, extras: {}, extras_fresh_until: sql`now() + interval '1 day'`, extras_fetched_at: ago(2) },
    { title_id: ids.due, extras: {}, extras_fresh_until: sql`now() - interval '1 day'`, extras_fetched_at: ago(4), videos: [], videos_fresh_until: sql`now() - interval '1 hour'`, videos_fetched_at: ago(1) },
  ])
  await db.insert(streamingProviders).values([
    { id: PROVIDER.old, name: 'Old Service', updated_at: ago(180) },
    { id: PROVIDER.fresh, name: 'Fresh Service', updated_at: ago(10) },
  ])
  const detection = (id, days) => ({ id, tmdb_id: Number(id.split('_').pop()), media_type: 'movie', score: 0.5, signals: {}, model_version: 'test', checked_at: ago(days) })
  await db.insert(dubDetections).values([detection(DETECTION.old, 180), detection(DETECTION.fresh, 160)])
  const pair = (original, remake, days) => ({ original_tmdb_id: original, remake_tmdb_id: remake, original_title: 'A', remake_title: 'B', source_tmdb_id: original, created_at: ago(days) })
  await db.insert(remakeLinks).values([pair(997001, 997901, 180), pair(997003, 997902, 10)])
  await db.insert(remakeChecks).values([
    { tmdb_id: 997001, links_found: 1, checked_at: ago(180) },
    { tmdb_id: 997003, links_found: 1, checked_at: ago(10) },
  ])
  await db.insert(derivedValues).values([
    { key: 'test:old', value: {}, updated_at: ago(180) },
    { key: 'test:fresh', value: {}, updated_at: ago(10) },
  ])
}

const left = async (table, column, values) => (await db.select({ id: column }).from(table).where(inArray(column, values))).map((row) => row.id).sort()

describe('TMDB six-month limit', () => {
  beforeEach(async () => {
    await cleanup()
    await seed()
  })
  afterAll(cleanup)

  it('refreshes after 150 days and deletes after 175, five days inside the six months', () => {
    expect(REFRESH_AFTER_DAYS).toBe(150)
    expect(DELETE_AFTER_DAYS).toBe(175)
    expect(DELETE_AFTER_DAYS).toBeLessThan(180)
  })

  it('fetches again the titles older than 150 days, oldest first, and counts the ones TMDB no longer has', async () => {
    const asked = []
    const refresh = async (mediaType, tmdbId) => {
      asked.push(`${mediaType}:${tmdbId}`)
      return tmdbId === 997001 ? null : { id: tmdbId }
    }
    const stats = await refreshOldTitles({ refresh, log: { warn() {} } })
    // the fresh title is not asked about; the one with old extras is
    expect(asked).toEqual(['movie:997001', 'tv:997002', 'movie:997004'])
    expect(stats).toMatchObject({ due: 3, refreshed: 2, gone: 1, failed: 0 })
  })

  it('stops after five failures in a row when TMDB is down, and keeps the titles for the next run', async () => {
    await db.update(titles).set({ updated_at: ago(160) }).where(eq(titles.id, ids.fresh))
    await db.insert(titles).values([997005, 997006].map((n) => ({ id: `movie_tmdb_${n}`, tmdb_id: n, title: 'x', media_type: 'movie', updated_at: ago(160) })))
    try {
      const refresh = vi.fn(async () => { throw new Error('TMDB down') })
      const stats = await refreshOldTitles({ refresh, log: { warn() {} } })
      expect(refresh).toHaveBeenCalledTimes(5)
      expect(stats).toMatchObject({ due: 6, refreshed: 0, failed: 5 })
      expect(await left(titles, titles.id, allIds)).toEqual([...allIds].sort())
    } finally {
      await db.delete(titles).where(inArray(titles.id, ['movie_tmdb_997005', 'movie_tmdb_997006']))
    }
  })

  it('stops after five failures in a row also when TMDB goes down partway through the run', async () => {
    const extra = [997005, 997006, 997007, 997008, 997009, 997010]
    await db.insert(titles).values(extra.map((n) => ({ id: `movie_tmdb_${n}`, tmdb_id: n, title: 'x', media_type: 'movie', updated_at: ago(160) })))
    try {
      let calls = 0
      // TMDB answers the first two (one of them a not-found), then goes down
      const refresh = vi.fn(async (mediaType, tmdbId) => {
        calls++
        if (calls === 1) return { id: tmdbId }
        if (calls === 2) return null
        throw new Error('TMDB down')
      })
      const stats = await refreshOldTitles({ refresh, log: { warn() {} } })
      expect(stats.due).toBe(9)
      expect(refresh).toHaveBeenCalledTimes(7)
      expect(stats).toMatchObject({ refreshed: 1, gone: 1, failed: 5 })
    } finally {
      await db.delete(titles).where(inArray(titles.id, extra.map((n) => `movie_tmdb_${n}`)))
    }
  })

  it('a refresh brings a title back under the limit', async () => {
    const real = await import('../src/tmdb/service.js')
    const spy = vi.spyOn(real.tmdbClient, 'getSeriesDetails').mockResolvedValue({ tmdb_id: 997002, name: 'Due Series', original_language: 'ko', media_type: 'tv', genres: [] })
    vi.spyOn(real.tmdbClient, 'getMovieDetails').mockResolvedValue(null)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await refreshOldTitles({ log: { warn() {} } })
      expect(spy).toHaveBeenCalledWith(997002, { extras: true })
      const [row] = await db.select({ fresh: sql`${titles.updated_at} > now() - interval '1 day'` }).from(titles).where(eq(titles.id, ids.due))
      expect(row.fresh).toBe(true)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('deletes what is older than 175 days, and the details pages’ out-of-date extras', async () => {
    const removed = await deleteExpiredTmdbData()
    // the expired title and the one with old extras go, with what is stored about them
    expect(await left(titles, titles.id, allIds)).toEqual([ids.due, ids.fresh].sort())
    expect(await left(titleStreaming, titleStreaming.title_id, allIds)).toEqual([ids.fresh])
    expect(await left(titleDetails, titleDetails.title_id, allIds)).toEqual([ids.fresh])
    expect(await left(dubDetections, dubDetections.id, Object.values(DETECTION))).toEqual([DETECTION.fresh])
    expect(await left(remakeLinks, remakeLinks.source_tmdb_id, tmdbIds)).toEqual([997003])
    expect(await left(remakeChecks, remakeChecks.tmdb_id, tmdbIds)).toEqual([997003])
    expect(await left(streamingProviders, streamingProviders.id, Object.values(PROVIDER))).toEqual([PROVIDER.fresh])
    expect(await left(derivedValues, derivedValues.key, ['test:old', 'test:fresh'])).toEqual(['test:fresh'])
    // an old person still named by a stored title stays (fetching that title writes them again)
    expect(await left(people, people.id, personIds)).toEqual(personIds.filter((id) => id !== PERSON.oldOrphan).sort((a, b) => a - b))
    const birthdays = Object.fromEntries((await db.select({ id: people.id, birthday: people.birthday }).from(people).where(inArray(people.id, personIds))).map((row) => [row.id, row.birthday]))
    expect(birthdays[PERSON.oldBirthday]).toBe(null)
    expect(birthdays[PERSON.undatedBirthday]).toBe(null)
    expect(birthdays[PERSON.freshBirthday]).toBe('1972-01-01')
    expect(removed).toMatchObject({ titles: 2, dub_detections: 1, remake_links: 1, remake_checks: 1, streaming_providers: 1, birthdays: 2, people: 1, derived_values: 1 })
  })

  // Fetching a title writes its people again: the seed's old person named by a fresh title is
  // there only to show the delete never breaks a cast list
  const asFetched = () => db.update(people).set({ updated_at: ago(10) }).where(eq(people.id, PERSON.onFresh))

  it('clears a details page\u2019s extras and episode list each once out of date, and the row once neither is left', async () => {
    const DETAIL = { bothFresh: 'tv_tmdb_997011', bothOld: 'tv_tmdb_997012', extrasOld: 'tv_tmdb_997013', videosOld: 'tv_tmdb_997014', noDate: 'tv_tmdb_997015' }
    const detailIds = Object.values(DETAIL)
    const later = sql`now() + interval '1 day'`
    const earlier = sql`now() - interval '1 hour'`
    await db.insert(titles).values(detailIds.map((id) => ({ id, tmdb_id: Number(id.split('_').pop()), title: id, media_type: 'tv', tmdb_language: 'ta' })))
    try {
      await db.insert(titleDetails).values([
        { title_id: DETAIL.bothFresh, extras: { a: 1 }, extras_fresh_until: later, extras_fetched_at: ago(1), videos: [1], videos_fresh_until: later, videos_fetched_at: ago(1) },
        { title_id: DETAIL.bothOld, extras: { a: 1 }, extras_fresh_until: earlier, extras_fetched_at: ago(3), videos: [1], videos_fresh_until: earlier, videos_fetched_at: ago(3) },
        { title_id: DETAIL.extrasOld, extras: { a: 1 }, extras_fresh_until: earlier, extras_fetched_at: ago(3), videos: [1], videos_fresh_until: later, videos_fetched_at: ago(1) },
        { title_id: DETAIL.videosOld, extras: { a: 1 }, extras_fresh_until: later, extras_fetched_at: ago(1), videos: [1], videos_fresh_until: earlier, videos_fetched_at: ago(3) },
        // kept with no fresh_until (nothing writes one like this): out of date
        { title_id: DETAIL.noDate, extras: { a: 1 } },
      ])
      const removed = await deleteExpiredTmdbData()
      const rows = Object.fromEntries((await db.select().from(titleDetails).where(inArray(titleDetails.title_id, detailIds)))
        .map((row) => [row.title_id, { extras: row.extras !== null, extrasUntil: row.extras_fresh_until !== null, videos: row.videos !== null, videosUntil: row.videos_fresh_until !== null }]))
      expect(rows).toEqual({
        [DETAIL.bothFresh]: { extras: true, extrasUntil: true, videos: true, videosUntil: true },
        [DETAIL.extrasOld]: { extras: false, extrasUntil: false, videos: true, videosUntil: true },
        [DETAIL.videosOld]: { extras: true, extrasUntil: true, videos: false, videosUntil: false },
      })
      // the fetch time goes with what was cleared, and stays with what was kept
      const fetched = Object.fromEntries((await db.select().from(titleDetails).where(inArray(titleDetails.title_id, [DETAIL.extrasOld, DETAIL.videosOld])))
        .map((row) => [row.title_id, [row.extras_fetched_at !== null, row.videos_fetched_at !== null]]))
      expect(fetched).toEqual({ [DETAIL.extrasOld]: [false, true], [DETAIL.videosOld]: [true, false] })
      // bothOld and noDate are gone, and so is the seed's row of the due title (both out of date)
      expect(removed).toMatchObject({ details_extras: 4, details_videos: 3, title_details: 3 })
    } finally {
      await db.delete(titles).where(inArray(titles.id, detailIds))
    }
  })

  it('counts a details page\u2019s stored extras and episodes in the age of the oldest TMDB data', async () => {
    await asFetched()
    await deleteExpiredTmdbData()
    await db.delete(titles).where(eq(titles.id, ids.due))
    const base = await oldestTmdbDataDays()
    expect(base).toBeLessThanOrEqual(DELETE_AFTER_DAYS)
    // an episode list fetched 300 days ago and never deleted
    await db.insert(titleDetails).values({ title_id: ids.fresh, videos: [1], videos_fresh_until: ago(280), videos_fetched_at: ago(300) })
      .onConflictDoUpdate({ target: titleDetails.title_id, set: { videos: [1], videos_fresh_until: ago(280), videos_fetched_at: ago(300) } })
    expect(await oldestTmdbDataDays()).toBe(300)
    // extras fetched 140 days ago and fresh for ten more: counted by when they were fetched
    await db.update(titleDetails).set({ videos: null, videos_fresh_until: null, videos_fetched_at: null, extras: {}, extras_fresh_until: sql`now() + interval '10 days'`, extras_fetched_at: ago(140) }).where(eq(titleDetails.title_id, ids.fresh))
    expect(await oldestTmdbDataDays()).toBe(Math.max(base, 140))
    // kept with no fetch time: as old as can be
    await db.update(titleDetails).set({ extras_fetched_at: null }).where(eq(titleDetails.title_id, ids.fresh))
    expect(await oldestTmdbDataDays()).toBeGreaterThan(20000)
  })

  it('reports what went wrong, and deletes even when the refresh fails', async () => {
    const deleteExpired = vi.fn(async () => ({ titles: 0 }))
    let result = await enforceStorageLimit({ log: { log() {}, warn() {} }, refresh: async () => { throw new Error('TMDB down') }, deleteExpired })
    expect(deleteExpired).toHaveBeenCalledTimes(1)
    expect(result.problems).toEqual(['titles older than 150 days not fetched again: TMDB down'])
    result = await enforceStorageLimit({ log: { log() {}, warn() {} }, refresh: async () => ({ due: 40, refreshed: 38, gone: 0, failed: 2 }), deleteExpired: async () => { throw new Error('connection lost') } })
    expect(result.problems).toEqual(['2 of 40 titles older than 150 days not fetched again', 'TMDB data older than 175 days not deleted: connection lost'])
    result = await enforceStorageLimit({ log: { log() {}, warn() {} }, refresh: async () => ({ due: 0, refreshed: 0, gone: 0, failed: 0 }), deleteExpired })
    expect(result.problems).toEqual([])
  })

  it('tells the owner page how old the oldest TMDB data is', async () => {
    await asFetched()
    expect(await oldestTmdbDataDays()).toBeGreaterThanOrEqual(199)
    // TMDB has none of the titles any more (the test asks no real TMDB)
    await enforceStorageLimit({ log: { log() {}, warn() {} }, refresh: () => refreshOldTitles({ refresh: async () => null, log: { warn() {} } }) })
    // what was due was asked for again, and what was too old deleted
    expect(await oldestTmdbDataDays()).toBeLessThanOrEqual(DELETE_AFTER_DAYS)
  })

  it('the owner page warns when TMDB data is older than the limit', async () => {
    const owner = process.env.OWNER_CODE
    process.env.OWNER_CODE = 'a-long-owner-code-for-retention-tests'
    vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    try {
      const page = async () => {
        clearStatusCache()
        const res = await app.request('/api/owner/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: process.env.OWNER_CODE }) })
        expect(res.status).toBe(200)
        return (await res.json()).checks
      }
      const warning = (await page()).find((check) => /TMDB data stored/.test(check.title))
      expect(warning).toMatchObject({ level: 'warn', title: 'Some TMDB data stored is 200 days old' })
      await asFetched()
      await deleteExpiredTmdbData()
      await db.delete(titles).where(eq(titles.id, ids.due))
      const ok = (await page()).find((check) => /TMDB data stored/.test(check.title))
      expect(ok.level).toBe('ok')
    } finally {
      vi.restoreAllMocks()
      if (owner === undefined) delete process.env.OWNER_CODE
      else process.env.OWNER_CODE = owner
    }
  })
})
