// The tasks of an update run, one after another (src/worker/sync.js starts them from the command
// line, as GitHub Actions does for the public server).
//
// The sync and the archive only fetch titles: the rows are rebuilt once, after the last of them.
// Each rebuild reads the whole library, some MB, which counts when the database is far away and its
// traffic is metered. (The server's own scheduler rebuilds them after each task, so that they fill
// as it goes: src/worker/scheduler.js.)

import TMDBService from '../tmdb/service.js'
import { errorMessage } from '../db/health.js'
import { SYNC_TASKS, runSync, refreshCatalogs, runDubDetection, runRemakeLinks, runArchive, worstOutcome } from './tasks.js'

// Everything in the order of the nightly run
const EVERYTHING = ['sync', 'archive', 'dubs', 'remakes']

// The tasks that only fetch titles
const FETCH = {
  async sync() {
    await TMDBService.initialize()
    const outcomes = []
    for (const kind of Object.keys(SYNC_TASKS)) outcomes.push(await runSync(kind, { regenerate: false }))
    return worstOutcome(...outcomes)
  },
  // The archive comes in batches: on while there is more to fetch
  async archive() {
    await TMDBService.initialize()
    let result
    do result = await runArchive({ regenerate: false })
    while (result === 'more')
    return result === 'retry' ? 'failed' : 'completed'
  },
}
// The others
const RUN = {
  async dubs() {
    await TMDBService.initialize()
    return runDubDetection()
  },
  remakes: () => runRemakeLinks(),
  catalogs: () => rebuildRows(),
}

export const isTask = (name) => name === 'all' || [FETCH, RUN, SYNC_TASKS].some((tasks) => Object.hasOwn(tasks, name ?? ''))

async function rebuildRows() {
  const failed = await refreshCatalogs()
  if (failed.length) console.error(`[sync] Rows not rebuilt: ${failed.join(', ')}`)
  return failed.length ? 'failed' : 'completed'
}

async function runTask(task) {
  if (FETCH[task]) return FETCH[task]()
  if (RUN[task]) return RUN[task]()
  await TMDBService.initialize()
  return runSync(task)
}

// Runs them in order, each whatever became of the one before. Returns the worst of their outcomes:
// completed, partial or failed (tasks.js OUTCOMES)
export async function runTasks(tasks) {
  const steps = tasks.flatMap((task) => (task === 'all' ? EVERYTHING : [task]))
  const outcomes = []
  for (const [at, step] of steps.entries()) {
    try {
      outcomes.push(await runTask(step))
    } catch (error) {
      console.error(`[sync] ${step} stopped: ${errorMessage(error)}`)
      outcomes.push('failed')
    }
    if (FETCH[step] && !FETCH[steps[at + 1]]) outcomes.push(await rebuildRows())
  }
  return worstOutcome(...outcomes)
}
