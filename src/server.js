import { serve } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { setRuntime } from './runtime.js'
import { homeNetworkAddress } from './network-address.js'
import app, { clearManifestCache } from './api/index.js'
import { startScheduler } from './worker/scheduler.js'
import { refreshRowsFromDatabase } from './worker/tasks.js'
import { pool } from './db/index.js'
import { runMigrations } from './db/migrate.js'
import { databaseLocation, shortErrorMessage, waitForDatabase } from './db/health.js'
import { wikimediaContact } from './language/wikimedia-agent.js'
import { statusPageUrl } from './api/status.js'
import { startUsageWrites } from './api/usage.js'
import { tellSearchEngines } from './api/search-engines.js'

setRuntime({ remoteAddress: (c) => getConnInfo(c).remote.address, networkAddress: homeNetworkAddress })

const port = Number(process.env.PORT || 3000)

let server = null
let scheduler = null
let stopUsageWrites = null
let shuttingDown = false

async function start() {
  // 1. The database must be reachable: until it is, say why once and keep retrying
  //    (e.g. Docker Desktop still starting). Wrong password / missing database: stop.
  await waitForDatabase(pool)

  // 2. Bring the schema up to date, so `npm start` after pulling new code just works.
  //    MIGRATE_ON_START=off skips it (when migrations are run separately).
  if (String(process.env.MIGRATE_ON_START || 'on').toLowerCase() !== 'off') {
    await runMigrations(process.env.DATABASE_URL)
  }

  server = serve({ fetch: app.fetch, port })
  stopUsageWrites = startUsageWrites()
  console.log(`Seetiyo API listening on port ${port} (database ${databaseLocation()})`)
  if (!wikimediaContact()) {
    console.warn('[wikipedia] WIKIMEDIA_CONTACT is not set: Wikipedia and Wikidata allow about 10 requests a minute without it and 200 with it, so confirmed dubs and remakes fill in slowly. Set it in .env to a web or email address of yours.')
  }
  if (String(process.env.STATUS_PAGE_URL || '').trim() && !statusPageUrl()) {
    console.warn('[status] STATUS_PAGE_URL is not a web address (it must start with https:// or http://), so nothing points to it.')
  }

  // 3. Rebuild every row from the database, so an update shows in the apps right away
  //    (new rows, changed filters, a new dub model). REFRESH_ON_START=off skips it.
  const startupWork = String(process.env.REFRESH_ON_START || 'on').toLowerCase() === 'off'
    ? Promise.resolve()
    : refreshRowsFromDatabase()
      .then(() => clearManifestCache())
      .catch((error) => console.error(`Row rebuild at start failed: ${shortErrorMessage(error)}`))

  // 4. Keeps catalogs and Tamil dub detection fresh (SCHEDULER=off to disable)
  scheduler = startScheduler({ onCatalogsChanged: clearManifestCache, startupWork })

  // 5. Tells search engines which pages changed, on a server they may list (SEARCH_INDEXING);
  //    asked every hour, it knows itself when it is time
  setInterval(() => tellSearchEngines(), 60 * 60_000).unref()
}

// Docker kills the process 10 seconds after asking it to stop. A background job keeps a
// database connection until it ends (job-lock.js), maybe many minutes later, so closing the
// pool gets a few seconds and is then left. Stopping mid-job is safe: each title is saved in
// its own transaction, the database drops the job's lock with its connection, and a job that
// did not finish is not recorded as run, so it runs again after the restart.
const POOL_CLOSE_WAIT_MS = 3000
const FORCE_EXIT_MS = 8000

function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  scheduler?.stop()
  console.log(`Seetiyo API shutting down (${signal})`)

  // Force exit if open connections keep the server from closing
  setTimeout(() => process.exit(1), FORCE_EXIT_MS).unref()

  const closePool = async () => {
    try {
      // the last usage counts, then the database
      await Promise.race([stopUsageWrites?.(), new Promise((resolve) => setTimeout(resolve, POOL_CLOSE_WAIT_MS).unref())])
      await Promise.race([pool.end(), new Promise((resolve) => setTimeout(resolve, POOL_CLOSE_WAIT_MS).unref())])
    } catch (error) {
      console.error('Error closing PostgreSQL pool:', shortErrorMessage(error))
    }
    process.exit(0)
  }
  if (server) server.close(closePool)
  else closePool()
}

// Log instead of dying silently on a stray rejected promise
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', shortErrorMessage(reason))
})

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

start().catch((error) => {
  console.error(`Seetiyo could not start: ${shortErrorMessage(error)}`)
  process.exit(1)
})
