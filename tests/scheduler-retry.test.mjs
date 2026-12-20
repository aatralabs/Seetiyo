// The scheduler retries a job with a failed step after an hour, not a full interval,
// and treats a failed step recorded before a restart as not run. The archive job goes on
// batch after batch while it has more to fetch. It says when each job runs next, and runs one
// at once when the server's owner asks (the owner page).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// lastRuns: the refresh_queue rows every job's look finds; byJob: instead, the rows of each
// look in turn (sync, dubs, archive)
const state = vi.hoisted(() => ({ syncOk: true, dubsOk: true, lockFree: true, calls: [], lastRuns: [], byJob: null, archive: ['done'] }))

vi.mock('../src/worker/tasks.js', () => ({
  SYNC_TASKS: { latest: {}, popular: {} },
  runSync: vi.fn(async (kind) => { state.calls.push(kind); return state.syncOk === true ? 'completed' : state.syncOk || 'failed' }),
  runDubDetection: vi.fn(async () => { state.calls.push('dubs'); return state.dubsOk === true ? 'completed' : state.dubsOk || 'failed' }),
  runRemakeLinks: vi.fn(async () => { state.calls.push('remakes'); return 'completed' }),
  // what each archive batch answers, in turn (the last answer repeats)
  runArchive: vi.fn(async () => { state.calls.push('archive'); return state.archive.length > 1 ? state.archive.shift() : state.archive[0] }),
}))
vi.mock('../src/tmdb/service.js', () => ({ default: { initialize: vi.fn(async () => {}) } }))
// The job lock (a PostgreSQL advisory lock): free unless a test says another process holds it
vi.mock('../src/worker/job-lock.js', () => ({
  withJobLock: vi.fn(async (run) => (state.lockFree ? { ran: true, value: await run() } : { ran: false })),
}))
vi.mock('../src/db/index.js', () => ({
  db: { select: () => ({ from: () => ({ where: async () => (state.byJob ? state.byJob.shift() : state.lastRuns) }) }) },
}))

const { startScheduler, currentScheduler } = await import('../src/worker/scheduler.js')
const HOUR = 3600000
const quiet = { log() {}, error() {} }
const env = { TMDB_API_KEY: '0123456789abcdef0123456789abcdef', SYNC_INTERVAL_HOURS: '12', DUB_INTERVAL_HOURS: '24' }

describe('scheduler retry', () => {
  let scheduler
  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(state, { syncOk: true, dubsOk: true, lockFree: true, calls: [], lastRuns: [], byJob: null, archive: ['done'] })
  })
  afterEach(() => {
    scheduler?.stop()
    vi.useRealTimers()
  })

  const count = (name) => state.calls.filter((c) => c === name).length

  it('runs a failed sync again after an hour, a good one after its interval', async () => {
    state.syncOk = false
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000) // first run after a minute
    expect(count('latest')).toBe(1)
    state.syncOk = true
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(count('latest')).toBe(2) // retried
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(count('latest')).toBe(2) // now waits the 12 h interval
    await vi.advanceTimersByTimeAsync(10 * HOUR)
    expect(count('latest')).toBe(3)
  })

  it('does not run a partly done sync or dub run again within the hour: it waits its interval', async () => {
    state.syncOk = 'partial'
    state.dubsOk = 'partial'
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    await vi.advanceTimersByTimeAsync(60000)
    const [syncs, dubs] = [count('latest'), count('dubs')]
    expect(syncs).toBe(1)
    expect(dubs).toBe(1)
    await vi.advanceTimersByTimeAsync(3 * HOUR)
    expect([count('latest'), count('dubs')]).toEqual([1, 1])
  })

  // setTimeout takes at most about 596 hours: a longer wait is armed again, never fired at once
  it('keeps a wait of 700 hours', async () => {
    scheduler = startScheduler({ env: { ...env, SYNC_INTERVAL_HOURS: '700' }, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('latest')).toBe(1)
    await vi.advanceTimersByTimeAsync(699 * HOUR)
    expect(count('latest')).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(count('latest')).toBe(2)
  })

  it('waits while another process is running a job, and looks again ten minutes later', async () => {
    state.lockFree = false
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(state.calls).toEqual([]) // neither job ran
    await vi.advanceTimersByTimeAsync(9 * 60000)
    expect(state.calls).toEqual([])
    state.lockFree = true
    await vi.advanceTimersByTimeAsync(2 * 60000)
    expect(count('latest')).toBe(1)
    expect(count('dubs')).toBe(1)
  })

  it('counts a failed step from before a restart as not run', async () => {
    const recent = new Date()
    state.lastRuns = [{ status: 'completed', completed_at: recent }, { status: 'failed', completed_at: recent }]
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('latest')).toBe(1) // sync reran at once

    scheduler.stop()
    state.calls = []
    state.lastRuns = [{ status: 'completed', completed_at: recent }, { status: 'partial', completed_at: recent }]
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('latest')).toBe(0) // a partial run counts as run
  })

  it('runs the archive after the sync and the dub run, batch after batch until it has everything', async () => {
    state.archive = ['more', 'more', 'done']
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    // a new server: rows first, then dubs, then the first batch of the back catalogue
    expect(state.calls).toEqual(['latest', 'popular', 'dubs', 'remakes', 'archive'])
    await vi.advanceTimersByTimeAsync(60000)
    expect(count('archive')).toBe(2) // more to fetch: the next batch a minute later
    await vi.advanceTimersByTimeAsync(60000)
    expect(count('archive')).toBe(3)
    // it has everything: no fourth batch until the sync interval has passed
    await vi.advanceTimersByTimeAsync(11 * HOUR)
    expect(count('archive')).toBe(3)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(count('archive')).toBe(4)
  })

  it('waits an hour when an archive batch had failures, even with more to fetch', async () => {
    state.archive = ['retry', 'done']
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('archive')).toBe(1)
    await vi.advanceTimersByTimeAsync(30 * 60000)
    expect(count('archive')).toBe(1)
    await vi.advanceTimersByTimeAsync(31 * 60000)
    expect(count('archive')).toBe(2)
  })

  it('says when each job runs next, and runs the sync at once when asked', async () => {
    scheduler = startScheduler({ env, log: quiet })
    expect(currentScheduler()).toBe(scheduler)
    await vi.advanceTimersByTimeAsync(10)
    const status = scheduler.status()
    expect(status).toMatchObject({ enabled: true, off: null, running: null, every: { sync: 12 * HOUR, dubs: 24 * HOUR, archive: 12 * HOUR } })
    expect(status.next.sync.getTime() - Date.now()).toBeGreaterThan(55000) // a new server: the first run after a minute
    expect(Object.keys(status.next).sort()).toEqual(['archive', 'dubs', 'sync'])

    expect(scheduler.runNow('sync')).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(10)
    expect(count('latest')).toBe(1)
    // due again a full interval later; the first-run timer it replaced does not fire
    expect(scheduler.status().next.sync.getTime() - Date.now()).toBeGreaterThan(11 * HOUR)
    await vi.advanceTimersByTimeAsync(60000)
    expect(count('latest')).toBe(1)
    expect(count('dubs')).toBe(1)
    expect(scheduler.runNow('nonsense')).toEqual({ started: false, reason: 'off' })

    scheduler.stop()
    expect(currentScheduler()).toBeNull()
  })

  it('refuses to run a job asked for again while it runs or waits its turn', async () => {
    let finish
    state.syncOk = new Promise((resolve) => { finish = resolve })
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(scheduler.status().running).toBe('sync')
    expect(scheduler.runNow('sync')).toEqual({ started: false, reason: 'running' })
    // the dub run is waiting for the sync: asked for again, it stays where it is in the line
    expect(scheduler.runNow('dubs')).toEqual({ started: false, reason: 'queued' })
    finish(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(count('dubs')).toBe(1)
    expect(scheduler.status().running).toBeNull()
  })

  it('reports a scheduler that is off, and never runs anything for it', async () => {
    scheduler = startScheduler({ env: { ...env, SCHEDULER: 'off' }, log: quiet })
    expect(currentScheduler()).toBe(scheduler)
    expect(scheduler.status()).toMatchObject({ enabled: false, off: 'SCHEDULER=off', running: null, next: {}, every: { sync: 12 * HOUR } })
    expect(scheduler.runNow('sync')).toEqual({ started: false, reason: 'off' })
    const noKey = startScheduler({ env: { SCHEDULER: 'on' }, log: quiet })
    expect(noKey.status().off).toBe('no usable TMDB_API_KEY')
    // stopping the older one leaves the newer in place
    scheduler.stop()
    expect(currentScheduler()).toBe(noKey)
    noKey.stop()
    await vi.advanceTimersByTimeAsync(2 * 60000)
    expect(state.calls).toEqual([])
  })

  it('keeps the UTC timetable by default: syncs at 00:00 and 12:00, dubs at 00:00, sync first', async () => {
    vi.setSystemTime(new Date('2026-12-12T11:00:00Z'))
    // everything ran this morning, after 00:00
    const done = { status: 'completed', completed_at: new Date('2026-12-12T00:30:00Z') }
    state.byJob = [[done, done], [done], [done]]
    scheduler = startScheduler({ env: { TMDB_API_KEY: env.TMDB_API_KEY }, log: quiet })
    await vi.advanceTimersByTimeAsync(10)
    const status = scheduler.status()
    expect(status.next.sync.toISOString()).toBe('2026-12-12T12:00:00.000Z')
    expect(status.next.archive.toISOString()).toBe('2026-12-12T12:00:02.000Z')
    // jobs due together start a second apart, in turn: sync, dubs, archive
    expect(status.next.dubs.toISOString()).toBe('2026-12-13T00:00:01.000Z')
    expect(status.times).toEqual({ sync: '00:00 and 12:00 UTC', dubs: '00:00 UTC', archive: '00:00 and 12:00 UTC' })
    expect(status.every).toEqual({ sync: 12 * HOUR, dubs: 24 * HOUR, archive: 12 * HOUR })

    await vi.advanceTimersByTimeAsync(HOUR + 5000) // 12:00
    expect(state.calls).toEqual(['latest', 'popular', 'archive'])
    expect(scheduler.status().next.sync.toISOString()).toBe('2026-12-13T00:00:00.000Z')
    state.calls = []
    await vi.advanceTimersByTimeAsync(12 * HOUR) // 00:00: every job, the sync first
    expect(state.calls).toEqual(['latest', 'popular', 'dubs', 'remakes', 'archive'])
    expect(scheduler.status().next.dubs.toISOString()).toBe('2026-12-14T00:00:01.000Z')
    expect(scheduler.status().next.sync.toISOString()).toBe('2026-12-13T12:00:00.000Z')
  })

  it('runs a job whose time passed while the server was off a minute after the start', async () => {
    vi.setSystemTime(new Date('2026-12-12T14:00:00Z'))
    const done = { status: 'completed', completed_at: new Date('2026-12-12T06:08:00Z') } // before 12:00, after 00:00
    state.byJob = [[done, done], [done], [done]]
    scheduler = startScheduler({ env: { TMDB_API_KEY: env.TMDB_API_KEY }, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(state.calls).toEqual(['latest', 'popular', 'archive']) // the dubs ran after 00:00
    expect(scheduler.status().next.sync.toISOString()).toBe('2026-12-13T00:00:00.000Z')
  })

  it('retries a failed step after an hour on the timetable too, never later than the next time', async () => {
    vi.setSystemTime(new Date('2026-12-12T11:30:00Z'))
    state.syncOk = false
    scheduler = startScheduler({ env: { TMDB_API_KEY: env.TMDB_API_KEY }, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000) // a new server: runs after a minute, and fails
    expect(count('latest')).toBe(1)
    // an hour would be 12:31; 12:00 comes first
    expect(scheduler.status().next.sync.toISOString()).toBe('2026-12-12T12:00:00.000Z')
  })

  it('carries on with the archive after a restart when work was left over', async () => {
    const recent = new Date()
    // the last batch before the restart stopped with older years still to fetch
    state.lastRuns = [{ status: 'pending', completed_at: recent }]
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('archive')).toBe(1)

    scheduler.stop()
    state.calls = []
    state.lastRuns = [{ status: 'completed', completed_at: recent }]
    scheduler = startScheduler({ env, log: quiet })
    await vi.advanceTimersByTimeAsync(60000 + 1000)
    expect(count('archive')).toBe(0) // it had everything: nothing to do until it is due
  })
})
