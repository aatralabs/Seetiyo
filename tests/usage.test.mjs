// Usage counts for the owner page (src/api/usage.js) and the job history (job_runs)
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { eq, inArray, like } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { usageCounts, jobRuns, refreshQueue } from '../src/db/schema.js'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { SYNC_TASKS, runSync } from '../src/worker/tasks.js'
import { requestCounts, isCrawler, rowKey, countUsage, pendingUsage, usageDue, writeUsage } from '../src/api/usage.js'

const DAY = '2000-01-02' // a day no other test writes
const KIND = 'test_job_history'

beforeEach(async () => {
  await writeUsage('1999-12-31') // what other requests counted so far is not this test's
  await db.delete(usageCounts).where(inArray(usageCounts.day, ['1999-12-31', DAY]))
})

afterEach(async () => {
  vi.restoreAllMocks()
  delete SYNC_TASKS[KIND]
  await db.delete(usageCounts).where(inArray(usageCounts.day, ['1999-12-31', DAY]))
  await db.delete(jobRuns).where(eq(jobRuns.kind, KIND))
  await db.delete(refreshQueue).where(eq(refreshQueue.kind, KIND))
})

describe('what a request counts as', () => {
  it('rows, searches, details, installs and the setup page, with or without an install link', () => {
    const link = '/s1.' + 'a'.repeat(22)
    expect(requestCounts('GET', '/catalog/movie/ta_latest.json', 200)).toEqual([['request', 'rows'], ['row', 'ta_latest']])
    // a broken escape is no row, and never an error that turns the answer into a 500
    expect(requestCounts('GET', '/catalog/movie/%ZZ.json', 200)).toEqual([['request', 'rows'], ['row', 'other']])
    expect(requestCounts('GET', `${link}/catalog/series/ta_latest_series/skip=20.json`, 200)).toEqual([['request', 'rows'], ['row', 'ta_latest_series']])
    expect(requestCounts('GET', '/catalog/movie/ta_search_movies/search=vijay.json', 200)).toEqual([['request', 'search'], ['search', 'movie']])
    expect(requestCounts('GET', '/meta/series/tt123.json', 200)).toEqual([['request', 'details'], ['details', 'series']])
    expect(requestCounts('GET', '/manifest.json', 200)).toEqual([['request', 'manifest'], ['manifest', 'plain']])
    expect(requestCounts('GET', `${link}/manifest.json`, 200)).toEqual([['request', 'manifest'], ['manifest', 'link']])
    expect(requestCounts('GET', `${link}/configure`, 200)).toEqual([['request', 'setup'], ['setup_page', '']])
    expect(requestCounts('POST', '/api/config', 200)).toEqual([['request', 'setup'], ['link_made', '']])
    expect(requestCounts('POST', '/api/config/saved/save', 200)).toEqual([['request', 'setup'], ['link_saved', '']])
    expect(requestCounts('POST', '/api/owner/status', 200)).toEqual([['request', 'owner']])
  })

  it('a robot reading a page is no visit', () => {
    expect(requestCounts('GET', '/dub-check/film/5', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_answer', '']])
    expect(requestCounts('GET', '/dub-check/film/5', 200, { crawler: true })).toEqual([['request', 'in_tamil'], ['crawled', 'in_tamil']])
    expect(requestCounts('GET', '/dub-check/korean-series', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_page', '']])
    expect(requestCounts('GET', '/dub-check/film/5', 404, { crawler: true })).toEqual([['request', 'in_tamil']])
    expect(requestCounts('GET', '/catalog/movie/ta_latest.json', 200, { crawler: true })).toEqual([['request', 'rows'], ['row', 'ta_latest']])
    for (const robot of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0)', 'WhatsApp/2.23.20.0', 'Baiduspider/2.0']) expect(isCrawler(robot), robot).toBe(true)
    for (const person of ['Mozilla/5.0 (Linux; Android 13; CUBOT X70) Chrome/120', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140', '', undefined]) expect(isCrawler(person), person).toBe(false)
  })

  it('failures count as errors or limits, not as views; files and health checks not at all', () => {
    expect(requestCounts('GET', '/catalog/movie/ta_latest.json', 500)).toEqual([['request', 'rows'], ['error', 'rows']])
    expect(requestCounts('GET', '/meta/movie/tt1.json', 429)).toEqual([['request', 'details'], ['rate_limited', 'details']])
    expect(requestCounts('GET', '/catalog/movie/nope.json', 404)).toEqual([['request', 'rows']])
    expect(requestCounts('GET', '/configure/page.js', 200)).toEqual([])
    expect(requestCounts('GET', '/health', 200)).toEqual([])
  })

  it('a row someone picked counts by its kind, an MDBList list as one, anything else as other', () => {
    expect(rowKey('ta_mixed_dubbed')).toBe('ta_mixed_dubbed')
    expect(rowKey('ta_browse_genre_movies')).toBe('ta_browse_genre_movies')
    expect(rowKey('ta_pick_cast_x_91555')).toBe('ta_pick_cast')
    expect(rowKey('mdbl_m_12345')).toBe('mdblist')
    expect(rowKey('ta_action')).toBe('other')
  })
})

describe('usage counts', () => {
  it('a request to the app is counted', async () => {
    await app.request('/manifest.json')
    expect(pendingUsage()).toContainEqual({ event: 'manifest', key: 'plain', count: 1 })
  })

  it('are written together, and added to what the day already has', async () => {
    countUsage('row', 'ta_latest')
    countUsage('row', 'ta_latest')
    countUsage('search', 'movie')
    expect(await writeUsage(DAY)).toBe(2)
    expect(pendingUsage()).toEqual([])
    countUsage('row', 'ta_latest')
    await writeUsage(DAY)
    const rows = await db.select().from(usageCounts).where(like(usageCounts.id, `${DAY}|%`))
    expect(rows.map((r) => [r.event, r.key, r.count]).sort()).toEqual([['row', 'ta_latest', 3], ['search', 'movie', 1]])
  })

  it('on Cloudflare they wait five minutes, and nothing is due when nothing was counted', async () => {
    await writeUsage(DAY)
    const later = Date.now() + 60 * 60_000
    expect(usageDue(later)).toBe(false)
    countUsage('row', 'ta_latest')
    expect(usageDue(Date.now() + 4 * 60_000)).toBe(false)
    expect(usageDue(Date.now() + 5 * 60_000)).toBe(true)
  })

  it('a failed write loses the counts without failing anything', async () => {
    countUsage('row', 'ta_latest')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(db, 'insert').mockImplementation(() => { throw new Error('database down') })
    expect(await writeUsage(DAY)).toBe(0)
    expect(warn).toHaveBeenCalled()
    expect(pendingUsage()).toEqual([])
  })
})

describe('job history', () => {
  it('keeps every run of a job, not only the latest', async () => {
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => ({ total: 1, succeeded: 1, failed: 0 }) }
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockResolvedValue([])
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    await runSync(KIND)
    SYNC_TASKS[KIND].run = async () => ({ total: 2, succeeded: 1, failed: 1 })
    await runSync(KIND)
    const runs = await db.select().from(jobRuns).where(eq(jobRuns.kind, KIND))
    expect(runs.map((run) => run.status).sort()).toEqual(['completed', 'partial'])
    expect(runs.every((run) => run.completed_at >= run.started_at)).toBe(true)
  })
})

describe('the owner page statistics', () => {
  const OWNER = 'a-long-owner-code-for-tests'
  const ask = (code) => app.request('/api/owner/stats', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })
  afterEach(() => { delete process.env.OWNER_CODE })

  it('need the owner code', async () => {
    process.env.OWNER_CODE = OWNER
    expect((await ask('not-the-code')).status).toBe(403)
  })

  it('give the library, rows, dubs, jobs, database and 30 days of usage', async () => {
    process.env.OWNER_CODE = OWNER
    const today = (await import('../src/helpers.js')).todayInIndia()
    await db.insert(usageCounts).values([
      { id: `${today}|request|rows`, day: today, event: 'request', key: 'rows', count: 5 },
      { id: `${today}|row|ta_latest`, day: today, event: 'row', key: 'ta_latest', count: 4 },
      { id: `${today}|tmdb_lookup|search`, day: today, event: 'tmdb_lookup', key: 'search', count: 2 },
    ]).onConflictDoNothing()
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => ({ total: 1, succeeded: 1, failed: 0 }) }
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockResolvedValue([])
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    await runSync(KIND)
    try {
      const res = await ask(OWNER)
      expect(res.status).toBe(200)
      const s = await res.json()
      expect(s.library.total).toBe(s.library.movie + s.library.tv)
      expect(s.rows.map((row) => row.id)).toContain('ta_latest')
      expect(s.rows.find((row) => row.id === 'ta_search_movies').kind).toBe('search')
      expect(s.dubs).toHaveProperty('balanced')
      expect(s.jobs.find((job) => job.kind === KIND)).toMatchObject({ runs: 1, failed: 0, last_status: 'completed' })
      expect(s.database.tables.map((table) => table.name)).toContain('titles')
      expect(s.database.limit_bytes).toBeNull() // not on Cloudflare: no free-plan limit to show
      expect(s.usage.days).toHaveLength(30)
      expect(s.usage.days.at(-1)).toMatchObject({ day: today })
      expect(s.usage.days.at(-1).requests).toBeGreaterThanOrEqual(5)
      expect(s.usage.rows[0]).toMatchObject({ id: 'ta_latest', name: expect.any(String) })
      expect(s.usage.tmdb.search).toBeGreaterThanOrEqual(2)
      expect(s.links).toHaveProperty('total')
    } finally {
      await db.delete(usageCounts).where(like(usageCounts.id, `${today}|%`))
    }
  })
})

describe('the owner page', () => {
  afterEach(() => { delete process.env.OWNER_CODE })
  it('has the statistics cards, filled in by status.js', async () => {
    process.env.OWNER_CODE = 'a-long-owner-code-for-tests'
    const html = await (await app.request('/owner')).text()
    for (const id of ['use', 'u-chart', 'u-days', 'u-top', 'library', 'b-audio', 'd-scored', 'rows', 'r-rows', 'jobs', 'db-meter', 'db-tables']) expect(html).toContain(`id="${id}"`)
  })
})
