// A dub run whose six-month step or details fill goes wrong is recorded as "partly done", with
// the reason, on the owner page and in the job history, and returns what it recorded
// (src/worker/tasks.js runDubDetection)
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'

const state = vi.hoisted(() => ({ storage: { problems: [] }, checks: { checked: 3, failed: 0 }, storageRuns: 0, fill: { problems: [] }, fillRuns: 0 }))
vi.mock('../src/language/dub-detector.js', () => ({
  detectTamilDubs: vi.fn(async () => {
    if (state.checks instanceof Error) throw state.checks
    return state.checks
  }),
  rescoreStaleDetections: vi.fn(async () => 0),
}))
vi.mock('../src/worker/retention.js', () => ({
  enforceStorageLimit: vi.fn(async () => ({ runs: ++state.storageRuns, refresh: { due: 0, refreshed: 0, gone: 0, failed: 0 }, removed: {}, ...state.storage })),
}))

vi.mock('../src/tmdb/details-fill.js', () => ({
  fillDetails: vi.fn(async () => ({ runs: ++state.fillRuns, ...state.fill })),
}))

const { runDubDetection } = await import('../src/worker/tasks.js')
const { db } = await import('../src/db/index.js')
const { refreshQueue, jobRuns } = await import('../src/db/schema.js')

const lastRun = async () => (await db.select({ status: refreshQueue.status, error: refreshQueue.error_message }).from(refreshQueue).where(eq(refreshQueue.kind, 'dubs')))[0]
const cleanup = async () => {
  await db.delete(refreshQueue).where(eq(refreshQueue.kind, 'dubs'))
  await db.delete(jobRuns).where(eq(jobRuns.kind, 'dubs'))
}

describe('the dub run’s status', () => {
  beforeEach(async () => {
    await cleanup()
    state.storage = { problems: [] }
    state.checks = { checked: 3, failed: 0 }
    state.storageRuns = 0
    state.fill = { problems: [] }
    state.fillRuns = 0
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await cleanup()
  })

  it('is done when the six-month step and the details fill went well', async () => {
    expect(await runDubDetection()).toBe('completed')
    expect(await lastRun()).toEqual({ status: 'completed', error: null })
    expect(state.fillRuns).toBe(1)
  })

  it('is partly done, with the reason, when the details fill reports a problem', async () => {
    state.fill = { problems: ['3 of 1500 details pages not filled'] }
    expect(await runDubDetection()).toBe('partial')
    expect(await lastRun()).toEqual({ status: 'partial', error: '3 of 1500 details pages not filled' })
  })

  it('runs neither the six-month step nor the fill when rows are left to the caller', async () => {
    expect(await runDubDetection({ regenerate: false })).toBe('completed')
    expect([state.storageRuns, state.fillRuns]).toEqual([0, 0])
  })

  it('is partly done, with the reason, when the six-month step reports a problem', async () => {
    state.storage = { problems: ['TMDB data older than 175 days not deleted: connection lost'] }
    expect(await runDubDetection()).toBe('partial')
    expect(await lastRun()).toEqual({ status: 'partial', error: 'TMDB data older than 175 days not deleted: connection lost' })
    const [history] = await db.select({ status: jobRuns.status, error: jobRuns.error_message }).from(jobRuns).where(eq(jobRuns.kind, 'dubs'))
    expect(history).toEqual({ status: 'partial', error: 'TMDB data older than 175 days not deleted: connection lost' })
  })

  it('is partly done when discovery lists failed or remake checks stopped after failures in a row', async () => {
    state.checks = { checked: 3, failed: 0, discovery_lists: 20, discovery_incomplete: 2, discovery_failed: 5, discovery_unread: 3, remake_failures: 5, remake_stopped: true, remake_skipped: 40 }
    expect(await runDubDetection({ regenerate: false })).toBe('partial')
    expect(await lastRun()).toEqual({
      status: 'partial',
      error: 'TMDB discovery lists (28): 5 failed, 2 read in part (a later page failed), 3 not asked for after failures in a row; 5 remake checks failed, stopped after failures in a row: 40 wait for the next run',
    })
  })

  it('is partly done when a discovery list was read only in part', async () => {
    state.checks = { checked: 3, failed: 0, discovery_lists: 28, discovery_incomplete: 1, discovery_failed: 0, discovery_unread: 0 }
    expect(await runDubDetection({ regenerate: false })).toBe('partial')
    expect((await lastRun()).error).toBe('TMDB discovery lists (28): 1 read in part (a later page failed)')
  })

  it('is failed when the dub checks throw (discovery read nothing)', async () => {
    state.checks = new Error('dub discovery failed: no TMDB list could be read (5 failed) and no check was made')
    expect(await runDubDetection({ regenerate: false })).toBe('failed')
    expect((await lastRun()).status).toBe('failed')
  })

  it('lists failed checks and the six-month problem together', async () => {
    state.checks = { checked: 3, failed: 1 }
    state.storage = { problems: ['2 of 40 titles older than 150 days not fetched again'] }
    expect(await runDubDetection()).toBe('partial')
    expect(await lastRun()).toEqual({ status: 'partial', error: '1/4 checks failed; 2 of 40 titles older than 150 days not fetched again' })
  })

  it('still deletes what is too old when the dub step fails', async () => {
    state.checks = new Error('every dub check failed: TMDB down')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    state.storage = { problems: ['2 of 40 titles older than 150 days not fetched again'] }
    expect(await runDubDetection()).toBe('failed')
    expect(state.storageRuns).toBe(1)
    expect(await lastRun()).toEqual({ status: 'failed', error: 'every dub check failed: TMDB down; 2 of 40 titles older than 150 days not fetched again' })
  })
})
