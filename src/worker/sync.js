// Background worker for Seetiyo catalog synchronization
// Updates metadata and catalog data on a schedule
//
// Usage: node src/worker/sync.js <task>
//   trending | latest | upcoming | popular | top_rated | genres | library |
//   english_popular | english_series   → sync titles from TMDB, then regenerate every catalog
//     (Tamil tasks cover both movies and series; trending scans TMDB's weekly trending lists)
//   sync                               → every sync task above (what the server's scheduler runs at 00:00 and 12:00 UTC)
//   catalogs                           → regenerate every catalog from titles already in the DB
//   all                                → every sync task above, dub detection, remakes and the archive
//   dubs                               → automatic Tamil dub detection, then regenerate every catalog
//   archive                            → every Tamil film and series with a poster, batch after batch until it has them all
//   remakes                            → look up film remakes for a batch of films (details pages)

import { pool } from '../db/index.js'
import TMDBService from '../tmdb/service.js'
import { SYNC_TASKS, runSync, refreshCatalogs, runDubDetection, runRemakeLinks, runArchive, worstOutcome } from './tasks.js'
import { withJobLock } from './job-lock.js'
import { workOutDiscoverValues } from '../catalog/browse.js'
import { workOutTiles } from '../catalog/collections.js'
import { forgetDerivedValues } from '../db/derived.js'

// Tasks that fetch from TMDB or rewrite rows: one at a time for the whole database
const JOB_TASKS = new Set([...Object.keys(SYNC_TASKS), 'sync', 'all', 'catalogs', 'dubs', 'remakes', 'archive'])

// The archive comes in batches: keep going while there is more to fetch, then rebuild the rows
// once (see runEverySync). failed when a batch or the rebuild failed, else completed
async function runWholeArchive() {
  let result
  do result = await runArchive({ regenerate: false })
  while (result === 'more')
  const failedCatalogs = await refreshCatalogs()
  if (failedCatalogs.length) console.error(`[sync] Rows not rebuilt: ${failedCatalogs.join(', ')}`)
  return result !== 'retry' && failedCatalogs.length === 0 ? 'completed' : 'failed'
}

// Every sync task, then the rows rebuilt once. (The server's scheduler rebuilds them after each
// task, so that they fill as it goes; each rebuild reads the whole library, about 4 MB, which
// counts when the database is far away and its traffic is metered, as from GitHub Actions.)
async function runEverySync() {
  const outcomes = []
  for (const kind of Object.keys(SYNC_TASKS)) outcomes.push(await runSync(kind, { regenerate: false }))
  const failedCatalogs = await refreshCatalogs()
  if (failedCatalogs.length) {
    console.error(`[sync] Rows not rebuilt: ${failedCatalogs.join(', ')}`)
    outcomes.push('failed')
  }
  return worstOutcome(...outcomes)
}

// The task's outcome, the worst of its steps': completed, partial or failed (tasks.js OUTCOMES)
async function runTask(task) {
  if (task in SYNC_TASKS) {
    await TMDBService.initialize()
    return runSync(task)
  }

  switch (task) {
    case 'sync':
      await TMDBService.initialize()
      return runEverySync()
    case 'all': {
      await TMDBService.initialize()
      return worstOutcome(await runEverySync(), await runDubDetection(), await runRemakeLinks(), await runWholeArchive())
    }
    case 'archive':
      await TMDBService.initialize()
      return runWholeArchive()
    case 'remakes':
      return runRemakeLinks()
    case 'catalogs':
      return (await refreshCatalogs()).length === 0 ? 'completed' : 'failed'
    case 'dubs':
      await TMDBService.initialize()
      return runDubDetection()
    default:
      console.log(`Available tasks: ${[...Object.keys(SYNC_TASKS), 'sync', 'all', 'catalogs', 'dubs', 'archive', 'remakes'].join(', ')}`)
      return 'completed'
  }
}

// The exit code is 1 when a step failed or another process holds the job lock, so that a
// scheduled run (GitHub Actions, cron) shows as failed; what failed is in refresh_queue and on
// the owner page. A step that was partly done (some titles or checks failed, tried again at the
// next run) leaves the exit code 0 and says so: on GitHub Actions as a warning on the run.
async function main() {
  const task = process.argv[2]
  if (!JOB_TASKS.has(task)) return runTask(task)
  const job = await withJobLock(() => runTask(task))
  if (!job.ran) {
    console.error('Another Seetiyo process (the server\'s scheduler or another worker) is running a job on this database. Run this again when it has finished.')
    process.exitCode = 1
    return
  }
  if (job.value === 'failed') {
    console.error(`[sync] ${task}: a step failed (the owner page shows which)`)
    process.exitCode = 1
  } else if (job.value === 'partial') {
    const note = `${task}: a step was partly done (the owner page shows what went wrong)`
    console.warn(process.env.GITHUB_ACTIONS === 'true' ? `::warning title=Seetiyo update::${note}` : `[sync] ${note}`)
  }
  // The Discover drop-downs, the services and the collections' tiles, forgotten when the rows
  // were rebuilt, are worked out here, so no visitor's request has to (on Cloudflare, one may
  // not take that long). They are forgotten once more first: a visitor's request may have worked
  // one out, and kept it, while the job was still changing the library.
  // Not forgotten, a value worked out from the library as it was could be given for up to a
  // day: the job fails (red on GitHub). Not worked out, the first visitor's request does it: a
  // warning on GitHub.
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  try {
    await forgetDerivedValues()
  } catch (error) {
    const note = `could not forget the Discover lists: ${error.message}`
    console.error(inActions ? `::error title=Seetiyo update::${note}` : `[sync] ${note}`)
    process.exitCode = 1
    return
  }
  try {
    await workOutDiscoverValues()
    await workOutTiles()
  } catch (error) {
    const note = `could not work out the Discover lists: ${error.message}`
    console.warn(inActions ? `::warning title=Seetiyo update::${note}` : `[sync] ${note}`)
  }
}

// The time limits of web requests are timers that don't keep Node running, and with no other
// timer around, Node 24 was seen to let them pass unnoticed: a job waited many minutes for one
// answer that had 10 seconds (2026-12-21). A timer of the job's own keeps the clock going.
const clock = setInterval(() => {}, 5000)

main()
  .catch((err) => {
    console.error('Fatal worker error:', err)
    process.exitCode = 1
  })
  .finally(() => {
    clearInterval(clock)
    return pool.end()
  })
