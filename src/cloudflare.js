// Seetiyo on Cloudflare Workers: the same app as server.js, with the few things a Worker does
// differently filled in (src/runtime.js). Cloudflare serves public/ itself; the update jobs run
// on GitHub, and the Worker's Cron Triggers start them there (scheduled, below). Settings come from the Worker's variables and secrets, which Cloudflare puts in
// process.env; the database is reached through Hyperdrive (the HYPERDRIVE binding). Workers
// Cache, in front of the Worker, answers what it has kept without running it ("cache" in
// the Worker's settings).
import { AsyncLocalStorage } from 'node:async_hooks'
import { WorkerEntrypoint } from 'cloudflare:workers'
import pg from 'pg'
import app from './api/index.js'
import { setDatabase, databaseOver } from './db/index.js'
import { setPublicFiles } from './api/public-files.js'
import { tellSearchEngines } from './api/search-engines.js'
import { shortErrorMessage, surviveLostConnections } from './db/health.js'
import { setRuntime } from './runtime.js'
import { startScheduledUpdate } from './worker/github-updates.js'
import { clearEdgeCacheIfDue, EDGE_CHECK_CRON, isEdgeCheck, answerEdgeCheck, checkEdgeCacheThroughSelf } from './worker/edge-cache.js'
import { answerEpisodes, askEpisodes } from './worker/episode-cache.js'
import { answerShared, askShared } from './worker/shared-answers.js'
import publicEtags from './generated/public-files.json' with { type: 'json' }

// Each request's own database connection, late work and Cloudflare context
const requests = new AsyncLocalStorage()

async function purge(what) {
  const cache = requests.getStore()?.ctx.cache
  if (!cache) return
  const result = await cache.purge(what)
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join('; ') || 'the cache was not cleared')
}

setPublicFiles(new Map(Object.entries(publicEtags).map(([path, etag]) => [path, { etag }])))
setRuntime({
  remoteAddress: (c) => c.req.header('cf-connecting-ip') || null,
  background(promise) {
    requests.getStore()?.later.push(promise)
    return promise
  },
  edgeCache: true,
  purgeCached: (pathPrefixes) => purge({ pathPrefixes }),
  purgeTags: (tags) => purge({ tags }),
  keptEpisodes: (...asked) => askEpisodes(requests.getStore()?.ctx.exports?.EpisodeLists, ...asked),
  sharedAnswers: (...asked) => askShared(requests.getStore()?.ctx.exports?.SharedAnswers, ...asked),
})
setDatabase(() => requests.getStore().database())

// Runs work (a request, a Cron Trigger) with its own database connection, opened at its first
// query and closed once its late work is done
async function withDatabase(env, ctx, work) {
  let opened = null // { pool, db }, at the first query
  const scope = {
    ctx,
    later: [],
    database() {
      if (!opened) {
        // One connection: each new one costs a few milliseconds of computing to open, more
        // than waiting for queries one after another next to the database takes
        const pool = surviveLostConnections(new pg.Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 }))
        opened = { pool, db: databaseOver(pool), closing: false }
        pool.on('error', (err) => {
          if (!opened.closing) console.error('PostgreSQL connection error:', shortErrorMessage(err))
        })
      }
      return opened
    },
  }
  try {
    return await requests.run(scope, work)
  } finally {
    ctx.waitUntil(Promise.allSettled(scope.later).then(() => {
      if (!opened) return
      opened.closing = true
      return opened.pool.end()
    }))
  }
}

// Inner parts of the Worker, which only the Worker itself can ask (ctx.exports): the episode lists
// (src/worker/episode-cache.js), and the rows, searches and details pages that many links show alike
// (src/worker/shared-answers.js). The cache in front of each keeps its answers for everyone.
// They are classes because Cloudflare describes that cache for these (WorkerEntrypoint).
export class EpisodeLists extends WorkerEntrypoint {
  fetch(request) {
    return withDatabase(this.env, this.ctx, () => answerEpisodes(request))
  }
}
export class SharedAnswers extends WorkerEntrypoint {
  fetch(request) {
    return withDatabase(this.env, this.ctx, () => answerShared(request))
  }
}

export default {
  fetch(request, env, ctx) {
    // the hourly cache check, sent by the Cron Trigger below (with a header only the Worker can make)
    if (isEdgeCheck(request, env.TMDB_API_KEY)) {
      return withDatabase(env, ctx, () => answerEdgeCheck(() => clearEdgeCacheIfDue({ purge: (options) => ctx.cache.purge(options) })))
    }
    return withDatabase(env, ctx, () => app.fetch(request, env, ctx))
  },

  // A Cron Trigger: every hour, clear the cache in front of the Worker when the
  // rows changed, through a request to the Worker itself (a clear made here clears nothing:
  // src/worker/edge-cache.js), and tell search engines of changed pages when it is time
  // (src/api/search-engines.js); at the update times, start the update on GitHub
  async scheduled(controller, env, ctx) {
    if (controller.cron === EDGE_CHECK_CRON) {
      ctx.waitUntil(withDatabase(env, ctx, () => tellSearchEngines()))
      await checkEdgeCacheThroughSelf(ctx, env.TMDB_API_KEY)
      return
    }
    const job = await startScheduledUpdate(controller.cron, { env })
    console.log(`The ${job} update started on GitHub`)
  },
}
