// Built-in scheduler: keeps catalogs fresh without cron or manual worker runs.
// Started by src/server.js. Three jobs, never run at the same time:
//   sync    - every TMDB sync task, then regenerate every catalog     (00:00 and 12:00 UTC)
//   dubs    - automatic Tamil dub detection, then regenerate         (00:00 UTC),
//             then film remake links for a batch of films (details pages)
//   archive - the whole Tamil catalogue, a batch at a time: while years are left to fetch the
//             next batch follows a minute later; once it has everything, at the sync's times
// The times are in src/worker/update-times.js; jobs due together run sync,
// dubs, archive. SYNC_INTERVAL_HOURS or DUB_INTERVAL_HOURS instead runs that job every so many
// hours from its last run (the archive follows the sync).
// The last run of each job is read from refresh_queue, so restarting the server does not
// rerun a job that ran recently; one whose time passed while the server was off runs a minute
// after the start. A job with a failed step is retried after an hour
// (RETRY_MS) instead of waiting for its next time. SCHEDULER=off disables it (e.g. when cron runs the worker).
// Jobs hold a database lock (job-lock.js), so two servers on one database never sync at once.
// The scheduler running in this process says when each job runs next and which one is at work,
// and runs one sooner when the server's owner asks (currentScheduler; the owner page).

import { inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { refreshQueue } from '../db/schema.js'
import TMDBService from '../tmdb/service.js'
import { serverTmdbKey } from '../tmdb/client.js'
import { withJobLock } from './job-lock.js'
import { shortErrorMessage } from '../db/health.js'
import { SYNC_TASKS, runSync, runDubDetection, runRemakeLinks, runArchive } from './tasks.js'
import { UPDATE_TIMES, nextUpdateTime, lastUpdateTime, updateTimesText } from './update-times.js'

const HOUR_MS = 3600000
const RETRY_MS = HOUR_MS
// The archive has more to fetch: its next batch starts this soon (jobs that became due
// meanwhile are already waiting in line and go first)
const NEXT_BATCH_MS = 60000
// Another process holds the job lock: look again this soon
const BUSY_RETRY_MS = 10 * 60000
// The order of jobs due at the same time: new titles, then their dubs, then the back catalogue.
// On the timetable each starts a second after the one before, so they queue in this order
const JOB_ORDER = ['sync', 'dubs', 'archive']
const STAGGER_MS = 1000
const staggerOf = (job) => JOB_ORDER.indexOf(job) * STAGGER_MS

// A number of hours set (1 to 30 days), or null
// The longest wait setTimeout takes (about 24.8 days)
const MAX_TIMER_MS = 2 ** 31 - 1

function hoursEnv(env, name) {
  const value = Number(env[name])
  return env[name] && Number.isFinite(value) && value >= 1 ? Math.min(value, 24 * 30) : null
}

// fixedTimes: whether each job keeps the timetable (true) or runs every so many hours (false)
export function schedulerConfig(env = process.env) {
  const syncHours = hoursEnv(env, 'SYNC_INTERVAL_HOURS')
  const dubHours = hoursEnv(env, 'DUB_INTERVAL_HOURS')
  return {
    enabled: String(env.SCHEDULER || 'on').toLowerCase() !== 'off' && Boolean(serverTmdbKey(env.TMDB_API_KEY)),
    syncIntervalMs: syncHours ? syncHours * HOUR_MS : UPDATE_TIMES.sync.everyMs,
    dubIntervalMs: dubHours ? dubHours * HOUR_MS : UPDATE_TIMES.dubs.everyMs,
    fixedTimes: { sync: !syncHours, archive: !syncHours, dubs: !dubHours },
    firstRunDelayMs: 60000,
  }
}

// Milliseconds until a job runs every intervalMs is due, given when it last finished (null = never ran)
export function msUntilDue(lastRunAt, intervalMs, now = Date.now(), minimumMs = 0) {
  if (!lastRunAt) return minimumMs
  return Math.max(minimumMs, lastRunAt.getTime() + intervalMs - now)
}

// The same for a job that keeps the timetable: its next time, or soon when it has not run
// since its last time
export function msUntilTime(job, lastRunAt, now = Date.now(), minimumMs = 0) {
  const at = new Date(now)
  if (!lastRunAt || lastRunAt < lastUpdateTime(job, at)) return minimumMs
  return Math.max(minimumMs, nextUpdateTime(job, at).getTime() + staggerOf(job) - now)
}

// The times each job runs at, for the status pages ({} when none keeps the timetable)
function timesOf(config) {
  return Object.fromEntries(JOB_ORDER.filter((job) => config.fixedTimes[job]).map((job) => [job, updateTimesText(job)]))
}

// The scheduler started in this process, or null (a test, a worker run from cron)
let current = null
export function currentScheduler() {
  return current
}

// startupWork: a promise (the start-up row rebuild) the first job waits for, so the two never overlap
// Returns { stop, status, runNow }:
//   status() -> { enabled, off (why not, when not), running (a job's name or null), next: { job: Date },
//                 every: { job: its interval in ms } }
//   runNow(name) -> { started: true } or { started: false, reason: 'off' | 'running' | 'queued' }
export function startScheduler({ onCatalogsChanged = () => {}, env = process.env, log = console, startupWork = Promise.resolve() } = {}) {
  const config = schedulerConfig(env)
  if (!config.enabled) {
    const off = serverTmdbKey(env.TMDB_API_KEY) ? 'SCHEDULER=off' : 'no usable TMDB_API_KEY'
    log.log(serverTmdbKey(env.TMDB_API_KEY) ? '[scheduler] off (SCHEDULER=off)' : '[scheduler] off: no usable TMDB_API_KEY, so rows are not synced')
    const every = { sync: config.syncIntervalMs, dubs: config.dubIntervalMs, archive: config.syncIntervalMs }
    const handle = {
      stop() { if (current === handle) current = null },
      status: () => ({ enabled: false, off, running: null, next: {}, every, times: timesOf(config) }),
      runNow: () => ({ started: false, reason: 'off' }),
    }
    current = handle
    return handle
  }

  let stopped = false
  let queue = Promise.resolve(startupWork).catch(() => {})
  // each job's timer and when it fires; the job waiting its turn in the queue, and the one at work
  const timers = new Map()
  const nextAt = {}
  const queued = new Set()
  let running = null
  let initialized = false

  const jobs = {
    sync: {
      kinds: Object.keys(SYNC_TASKS),
      intervalMs: config.syncIntervalMs,
      fixed: config.fixedTimes.sync,
      // true when every task ran (a partial task counts); false when one failed
      async run() {
        // Rows are rebuilt after each task (a few seconds), so they fill as the sync goes
        let ok = true
        for (const kind of Object.keys(SYNC_TASKS)) {
          if (stopped) return ok
          if ((await runSync(kind)) === 'failed') ok = false
        }
        return ok
      },
    },
    dubs: {
      kinds: ['dubs'],
      intervalMs: config.dubIntervalMs,
      fixed: config.fixedTimes.dubs,
      // A remake lookup problem is not retried within the hour: it waits for the next run
      async run() {
        const outcome = await runDubDetection()
        if (!stopped) await runRemakeLinks()
        return outcome !== 'failed'
      },
    },
    archive: {
      kinds: ['archive'],
      intervalMs: config.syncIntervalMs,
      fixed: config.fixedTimes.archive,
      // false = try again in an hour; { nextMs } = more to fetch, carry on soon
      async run() {
        const next = await runArchive()
        if (next === 'more') return { nextMs: NEXT_BATCH_MS }
        return next !== 'retry'
      },
    },
  }

  // How long a job waits after a run: until its next time, or a full interval
  const waitAfterRun = (name) => (jobs[name].fixed ? nextUpdateTime(name).getTime() + staggerOf(name) - Date.now() : jobs[name].intervalMs)

  function schedule(name, delayMs) {
    arm(name, Date.now() + delayMs)
  }
  // A timer waits at most MAX_TIMER_MS (longer, and Node fires it at once): a longer wait (up to
  // 720 hours) is armed again when that is up
  function arm(name, at) {
    if (stopped) return
    clearTimeout(timers.get(name))
    nextAt[name] = new Date(at)
    const timer = setTimeout(() => {
      timers.delete(name)
      if (at - Date.now() > 1000) return arm(name, at)
      queued.add(name)
      // Jobs run one after another: a sync and a dub run never overlap
      queue = queue.then(runNext)
    }, Math.min(Math.max(at - Date.now(), 0), MAX_TIMER_MS))
    timer.unref?.()
    timers.set(name, timer)
  }

  // Runs the first job waiting, in JOB_ORDER: at 00:00 the sync goes first
  async function runNext() {
    const name = JOB_ORDER.find((job) => queued.has(job))
    if (!name) return
    queued.delete(name)
    if (stopped) return
    running = name
    let soonerMs = null
    let why = null
    try {
      if (!initialized) {
        await TMDBService.initialize()
        initialized = true
      }
      // Another Seetiyo process on this database (a second server, `npm run worker`)
      // may be at work: two syncs at once would double the TMDB requests
      const job = await withJobLock(() => {
        log.log(`[scheduler] running ${name}`)
        return jobs[name].run()
      })
      if (!job.ran) {
        log.log(`[scheduler] ${name} waits: another Seetiyo process is running a job`)
        soonerMs = BUSY_RETRY_MS
        return
      }
      onCatalogsChanged()
      if (job.value === false) [soonerMs, why] = [RETRY_MS, 'failed']
      else if (job.value?.nextMs) [soonerMs, why] = [job.value.nextMs, 'more']
    } catch (error) {
      log.error(`[scheduler] ${name} failed: ${shortErrorMessage(error)}`)
      ;[soonerMs, why] = [RETRY_MS, 'failed']
    } finally {
      running = null
      const waitMs = waitAfterRun(name)
      const nextMs = soonerMs ? Math.min(soonerMs, waitMs) : waitMs
      if (nextMs < waitMs && why === 'more') log.log(`[scheduler] ${name} has more to fetch; next batch in ${Math.round(nextMs / 60000)} min`)
      else if (nextMs < waitMs && why === 'failed') log.log(`[scheduler] ${name} had a failed step; retrying in ${Math.round(nextMs / 60000)} min`)
      schedule(name, nextMs)
    }
  }

  // First run of each job: when it is due, judged from its last recorded run
  ;(async () => {
    for (const [name, job] of Object.entries(jobs)) {
      let lastRunAt = null
      try {
        const rows = await db.select({ status: refreshQueue.status, completed_at: refreshQueue.completed_at }).from(refreshQueue).where(inArray(refreshQueue.kind, job.kinds))
        // A failed step counts as not run, so the job runs again soon after a restart; so
        // does one with work left over ('pending': the archive between two batches)
        const times = rows.filter((row) => row.status !== 'failed' && row.status !== 'pending').map((row) => row.completed_at).filter(Boolean).map((date) => date.getTime())
        // A job counts as run when its oldest step finished (all steps must be fresh)
        if (times.length === job.kinds.length) lastRunAt = new Date(Math.min(...times))
      } catch (error) {
        log.error(`[scheduler] could not read last ${name} run: ${shortErrorMessage(error)}`)
      }
      const delay = job.fixed
        ? msUntilTime(name, lastRunAt, Date.now(), config.firstRunDelayMs)
        : msUntilDue(lastRunAt, job.intervalMs, Date.now(), config.firstRunDelayMs)
      const when = job.fixed ? `at ${updateTimesText(name)}` : `every ${job.intervalMs / HOUR_MS}h`
      log.log(`[scheduler] ${name} ${when}; next run in ${Math.round(delay / 60000)} min`)
      schedule(name, delay)
    }
  })()

  const handle = {
    stop() {
      stopped = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      if (current === handle) current = null
    },
    status: () => ({
      enabled: true,
      off: null,
      running,
      next: Object.fromEntries(Object.keys(jobs).filter((name) => timers.has(name)).map((name) => [name, nextAt[name]])),
      every: Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.intervalMs])),
      times: timesOf(config),
    }),
    // The job waits for the one at work, if any; it is then due again at its next time (or a
    // full interval later)
    runNow(name) {
      if (!jobs[name] || stopped) return { started: false, reason: 'off' }
      if (running === name) return { started: false, reason: 'running' }
      if (queued.has(name)) return { started: false, reason: 'queued' }
      log.log(`[scheduler] ${name} asked for now`)
      schedule(name, 0)
      return { started: true }
    },
  }
  current = handle
  return handle
}
