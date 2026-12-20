// One job at a time for the whole database, not just for this process.
//
// A sync or a dub run makes hundreds of TMDB requests and rewrites every row. Two at once (a
// second server on the same database, or `npm run worker` while the server's scheduler is
// busy) would double the requests and write over each other. The job holds a PostgreSQL
// advisory lock on a connection of its own; the lock goes when the job ends, and also when
// the process dies, because PostgreSQL releases it with the connection.

import { pool } from '../db/index.js'

// Any fixed number: it only has to be the same in every Seetiyo process
const JOB_LOCK_KEY = 7262001

// Whether some Seetiyo process holds the lock now: a sync, a dub run or an archive batch is
// at work (the status page). pg_try_advisory_lock(bigint) shows in pg_locks as classid (high
// 32 bits), objid (low 32 bits) and objsubid 1. Advisory locks belong to one database: another
// database on the same PostgreSQL (a copy, the test database) has locks of its own.
export async function jobRunning() {
  const { rows } = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    AND classid = 0 AND objid = $1 AND objsubid = 1) AS running`, [JOB_LOCK_KEY])
  return rows[0].running
}

// Runs `run` unless another process holds the lock. Returns { ran: true, value } or
// { ran: false }.
export async function withJobLock(run) {
  const client = await pool.connect()
  // A connection whose lock could not be given back is closed rather than returned to the pool
  // (closing it frees the lock), so no later job finds the lock held by this process
  let keepConnection = true
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [JOB_LOCK_KEY])
    if (!rows[0].locked) return { ran: false }
    try {
      return { ran: true, value: await run() }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [JOB_LOCK_KEY]).catch(() => {
        keepConnection = false
      })
    }
  } finally {
    client.release(keepConnection ? undefined : true)
  }
}
