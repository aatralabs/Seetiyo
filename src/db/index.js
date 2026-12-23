import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import * as schema from './schema.js'
import { shortErrorMessage, surviveLostConnections } from './health.js'
import { ON_CLOUDFLARE } from '../runtime.js'

// A Node server keeps one pool of connections for the whole process. On Cloudflare a connection
// belongs to the request that opened it, so cloudflare.js opens one per request and hands it in
// with setDatabase(); pool and db then stand for that request's.
let requestDatabase = null // () => { pool, db }

export function setDatabase(source) {
  requestDatabase = source
}

// The one database a request on Cloudflare has, the same object for as long as the request lasts
// (what is kept for that request alone hangs on it)
export const requestScope = () => requestDatabase()

export function databaseOver(pool) {
  return drizzle(pool, { schema })
}

function requestScoped(pick) {
  return new Proxy({}, {
    get(_, prop) {
      if (!requestDatabase) throw new Error('No database for this request')
      const target = pick(requestDatabase())
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function nodePool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required')
  }
  const pool = surviveLostConnections(new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    // a connection whose other end vanished (a router or a laptop asleep) is found out
    keepAlive: true,
    // Times without a zone are UTC: Drizzle writes and reads them so, and the database's own
    // clock (defaultNow, now()) must agree whatever time zone the server is set to
    options: '-c TimeZone=UTC',
  }))
  pool.on('error', (err) => {
    console.error('PostgreSQL connection error:', shortErrorMessage(err))
  })
  return pool
}

export const pool = ON_CLOUDFLARE ? requestScoped((d) => d.pool) : nodePool()
export const db = ON_CLOUDFLARE ? requestScoped((d) => d.db) : databaseOver(pool)

// A condition for a read that must see the latest writes (an edit code that was just changed).
// On Cloudflare, Hyperdrive answers a read it has seen in the last minute from its cache, but
// never one that calls now(): this does, and is true. Elsewhere it changes nothing.
export const latestOnly = sql`now() IS NOT NULL`

// No signal handlers here: the process entry point (server.js, worker) owns
// shutdown and calls pool.end(). Registering SIGINT here would stop Ctrl+C
// from terminating scripts that import this module.
