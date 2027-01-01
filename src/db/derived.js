// Values worked out from the whole library that requests keep needing: the Discover
// drop-downs, the streaming services on offer, the stars whose birthday is known, the tiles of the
// collections. Working one out reads hundreds of KB, so each is kept in the derived_values table
// as well as in memory: a new server process (on Cloudflare, a new copy every few minutes) reads
// much less instead.
// The update jobs forget them when they rebuild the rows (forgetDerivedValues) and work them out
// again at the end of their run; one older than a day is worked out again when asked for.

// Every process (the Cloudflare Worker's copies, the GitHub job, a local server) shares one
// revision, stored in the table under REVISION_KEY and raised each time the rows are rebuilt:
// a value is stored with the revision it was worked out under and used only while that is still
// the revision, so a value another process worked out from the library as it was never comes
// back, from the table or from memory (a process looks at the revision again after CHECK_MS).

import { sql } from 'drizzle-orm'
import { db, latestOnly } from './index.js'
import { TtlCache } from '../helpers.js'

const MEMORY_MS = 10 * 60_000
const STORED_MS = 24 * 60 * 60_000
const CHECK_MS = 15_000
export const REVISION_KEY = '_revision'

const memory = new TtlCache(MEMORY_MS)
// key -> { work, revision }, so one process works a value out once at a time: a request joins
// a working out only under the revision it is being done for
const building = new Map()
// Values stored before this were made from a library that has changed since (forgetDerived)
let forgottenAt = 0
// How many times the library was forgotten: a value whose working out saw it change is not kept
let generation = 0
// The shared revision as this process last read it, and when the latest read of it began: a
// rebuild such a read missed came after that, so memory is trusted CHECK_MS from then at most
let knownRevision = null
let checkedAt = -Infinity
// The revision read under way, if any ({ seq, promise }), and how many have been begun
let checking = null
let readsBegun = 0
// A read asked for a moment ago and not begun yet, if any
let soon = null

const revisionSql = sql`COALESCE((SELECT (value #>> '{}')::bigint FROM derived_values WHERE key = ${REVISION_KEY}), 0)`

// The revision read from the table. A newer one forgets what was worked out under an older one:
// memory, the workings out no later request may join, and (generation) what those still
// running would keep. Revisions only go up: an older one is a read that was overtaken.
function seeRevision(revision, readAt) {
  checkedAt = readAt
  if (knownRevision !== null && revision <= knownRevision) return
  if (knownRevision !== null) {
    memory.clear()
    for (const [key, entry] of building) {
      if (entry.revision !== revision) building.delete(key)
    }
    generation += 1
  }
  knownRevision = revision
}

// A revision read (a failure leaves memory as it is: the table is out of reach, so nothing
// fresher can be had); requests at the same time share it
function readRevision() {
  const seq = ++readsBegun
  const readAt = Date.now()
  const promise = db.execute(sql`SELECT ${revisionSql} AS revision WHERE ${latestOnly}`)
    .then(({ rows }) => seeRevision(Number(rows[0].revision), readAt))
    .catch((error) => {
      checkedAt = Date.now()
      console.warn(`[derived] could not read the revision: ${error.message}`)
    })
    .finally(() => { if (checking?.seq === seq) checking = null })
  checking = { seq, readAt, promise }
  return promise
}

// A read begun after this call, shared by everyone who asks before it begins: a page that needs a
// value in a dozen places asks for all of them at once
function readRevisionSoon() {
  soon ??= Promise.resolve().then(() => {
    soon = null
    return readRevision()
  })
  return soon
}

// Reads the revision when it was last read more than CHECK_MS ago. A request relies only on a
// read begun at most CHECK_MS before it came: one under way since longer (a slow database) is
// not joined, a new one is begun. now: a read begun after this call, so it sees every rebuild
// made before it (one already under way may have begun before).
async function checkRevision({ now = false } = {}) {
  const askedAt = Date.now()
  if (!now) {
    if (knownRevision !== null && askedAt - checkedAt < CHECK_MS) return
    await (checking && askedAt - checking.readAt < CHECK_MS ? checking.promise : readRevision())
    return
  }
  await readRevisionSoon()
}

// Whether a stored value may be used: worked out under this revision, less than a day ago and
// after this process last forgot them (one from the future was stored before a clock was put
// back: not to be trusted)
function usable(updatedAt, madeUnder, revision) {
  if (!updatedAt || madeUnder !== revision) return false
  const at = new Date(updatedAt).getTime()
  const age = Date.now() - at
  return age >= 0 && age < STORED_MS && at > forgottenAt
}

// A part of the value kept under key, picked in the database, so that a long list of which a
// request needs a few entries is not sent whole: a hosted database counts what it sends.
// pick: SQL that makes the part from the stored row (value -> 'value' is the value itself).
// undefined when nothing that may be used is kept: derivedValue then works it out and keeps it.
export async function keptPart(key, pick) {
  const readAt = Date.now()
  const { rows: [row] } = await db.execute(sql`SELECT ${revisionSql} AS revision, (value ->> 'revision')::bigint AS made_under, updated_at, ${pick} AS part
    FROM (SELECT 1) one LEFT JOIN derived_values ON key = ${key} WHERE ${latestOnly}`)
  const revision = Number(row.revision)
  seeRevision(revision, readAt)
  return usable(row.updated_at, Number(row.made_under), revision) ? row.part : undefined
}

// The value kept under key, or build()'s, kept for next time. build must return plain JSON.
export async function derivedValue(key, build) {
  if (memory.get(key) !== undefined) {
    await checkRevision()
    const hit = memory.get(key)
    if (hit !== undefined) return hit
  }
  const running = building.get(key)
  if (running) {
    // another process may have rebuilt the rows since that working out began: joined only when
    // the revision it read is the one read now (waiting for its read, should it be under way)
    await checkRevision({ now: true })
    await running.read
    if (running.revision === knownRevision) return running.work
    const later = building.get(key)
    if (later && later !== running && later.revision === knownRevision) return later.work
  }
  // revision: the one its read found (null until then)
  const entry = { work: null, read: null, revision: null }
  let readDone
  entry.read = new Promise((resolve) => { readDone = resolve })
  const work = (async () => {
    const begun = generation
    const readAt = Date.now()
    // the revision and the stored value read together (never from Hyperdrive's cache)
    let rows
    try {
      ({ rows } = await db.execute(sql`SELECT ${revisionSql} AS revision, value, updated_at FROM (SELECT 1) one
        LEFT JOIN derived_values ON key = ${key} WHERE ${latestOnly}`))
      entry.revision = Number(rows[0].revision)
    } finally {
      readDone()
    }
    const revision = entry.revision
    // forgotten while the read was made: what it read may be from before, so nothing is kept
    const forgottenMeanwhile = generation !== begun
    seeRevision(revision, readAt)
    const startedIn = forgottenMeanwhile ? NaN : generation
    let value
    if (usable(rows[0].updated_at, rows[0].value?.revision, revision)) {
      value = rows[0].value.value
    } else {
      value = await build()
      // the library changed while this was worked out: give it, but do not keep it
      if (generation !== startedIn) return value
      // kept only while the revision is the one it was worked out under (and the revision
      // stored with it makes it unused should the rows be rebuilt as it is written)
      const stored = JSON.stringify({ revision, value })
      const kept = await db.execute(sql`INSERT INTO derived_values (key, value, updated_at)
        SELECT ${key}, ${stored}::jsonb, ${new Date()} WHERE ${revisionSql} = ${revision}
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
        .then((result) => result.rowCount > 0, (error) => {
          console.warn(`[derived] could not keep ${key}: ${error.message}`)
          return true
        })
      // another process raised the revision meanwhile: not kept in memory either, and the
      // revision is read again at the next request
      if (!kept) {
        checkedAt = -Infinity
        return value
      }
    }
    if (generation === startedIn && revision === knownRevision) memory.set(key, value)
    return value
  })()
  entry.work = work
  building.set(key, entry)
  try {
    return await work
  } finally {
    if (building.get(key) === entry) building.delete(key)
  }
}

// The library changed in this process: what is kept in memory or in the table is worked out
// again when next asked for
export function forgetDerived() {
  memory.clear()
  // a value being worked out from the library as it was is not shared with later requests
  building.clear()
  forgottenAt = Date.now()
  generation += 1
}

// The rows were rebuilt (src/worker/tasks.js): every value is forgotten, for every process. The
// revision is raised and the values deleted in one statement.
export async function forgetDerivedValues() {
  forgetDerived()
  const readAt = Date.now()
  const { rows } = await db.execute(sql`WITH raised AS (
      INSERT INTO derived_values (key, value, updated_at) VALUES (${REVISION_KEY}, '1'::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET value = to_jsonb(COALESCE((derived_values.value #>> '{}')::bigint, 0) + 1), updated_at = now()
      RETURNING (value #>> '{}')::bigint AS revision
    ), gone AS (
      DELETE FROM derived_values WHERE key <> ${REVISION_KEY}
    )
    SELECT revision FROM raised`)
  seeRevision(Number(rows[0].revision), readAt)
}
