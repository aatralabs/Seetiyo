// The daily fill of details pages (run after the six-month step, tasks.js runDubDetection): a
// details page reads its cast, trailers and certificate, and a series its episode list, from
// title_details (src/tmdb/details-store.js). What is missing or out of date there is asked of
// TMDB when someone opens the page, and they wait for it. This fetches those ahead, up to
// DETAILS_FILL_PER_RUN titles a run (titles, not requests: a series with more than 11 seasons
// takes one more request for every 20 seasons after that). A settled title keeps what it gets
// until the six-month step fetches it again, so after a few runs mostly new and running titles
// are fetched each day.
//
// Which titles come first (details_fills keeps each title's last fill and try):
//   1. those never filled and with nothing stored;
//   2. those whose last try failed (TMDB slow or down, or the write failed);
//   3. those filled before whose details went out of date;
//   4. running series whose episode list alone went out of date (it lasts hours: they would
//      otherwise come back every day ahead of titles never filled).
// Within each, the most popular first. A title TMDB says it does not have is left alone for
// MISSING_WAIT_DAYS (it is deleted by the six-month step if TMDB still lacks it then).
//
// FILL_AT_ONCE titles are fetched at a time; the TMDB client waits and tries again when TMDB
// asks it to slow down. When FAILS_BEFORE_STOP fetches in a row fail, TMDB is refusing or cannot
// be reached, and the run stops (any answer from TMDB, a not-found too, starts the count again;
// a failed write is not TMDB's and does not count). The database has its own count: when
// FAILS_BEFORE_STOP tries in a row could not store what they fetched or could not be recorded,
// the database is refusing writes, and the run stops too rather than fetch what it cannot keep
// (any try whose writes all went through starts that count again). Either way the run is
// reported partly done and the rest wait for the next run.
//
// A title counts as filled only once every part it was due (the page's extras; a series' episode
// list) was fetched and stored. Each try ends as one of:
//   filled      every part fetched and stored;
//   missing     TMDB has none of them (waits MISSING_WAIT_DAYS);
//   incomplete  TMDB gave some parts and not others: what came is stored, the title is tried
//               again next run like a failure;
//   not-stored  fetched, but a write failed (the database, not TMDB): tried again next run;
//   failed      TMDB failed or could not be reached.
// A try that cannot be recorded is reported too: the title may then be fetched again sooner.

import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { detailsFills } from '../db/schema.js'
import TMDBService from './service.js'
import { envInt, titleId } from '../helpers.js'
import { errorMessage } from '../db/health.js'

export const FILL_PER_RUN = envInt('DETAILS_FILL_PER_RUN', 1500, 0, 20000)
export const MISSING_WAIT_DAYS = 30
const FILL_AT_ONCE = 4
const FAILS_BEFORE_STOP = 5

const stale = (column) => sql`coalesce(${sql.raw(column)}, '-infinity') <= now()`

// The titles to fetch, in the order above: { media_type, tmdb_id, release_date, extras, videos,
// rank } (extras, videos: whether each is missing or out of date; rank: the group, 1 to 4)
export async function titlesToFill(limit) {
  const result = await db.execute(sql`
    SELECT t.media_type, t.tmdb_id, t.release_date, due.extras, due.videos,
      CASE
        WHEN f.title_id IS NULL AND d.extras IS NULL AND d.videos IS NULL THEN 1
        WHEN f.failures > 0 THEN 2
        WHEN NOT due.extras AND t.status IS DISTINCT FROM 'Ended' AND t.status IS DISTINCT FROM 'Canceled' THEN 4
        ELSE 3
      END AS rank
    FROM titles t
    LEFT JOIN title_details d ON d.title_id = t.id
    LEFT JOIN details_fills f ON f.title_id = t.id
    CROSS JOIN LATERAL (SELECT ${stale('d.extras_fresh_until')} AS extras,
      t.media_type = 'tv' AND ${stale('d.videos_fresh_until')} AS videos) due
    WHERE (due.extras OR due.videos)
      AND NOT (coalesce(f.missing, false) AND f.tried_at > now() - make_interval(days => ${MISSING_WAIT_DAYS}))
    ORDER BY rank, t.popularity DESC NULLS LAST, t.id
    LIMIT ${limit}`)
  return result.rows.map((row) => ({ ...row, rank: Number(row.rank) }))
}

// The outcomes of a try (above); all but these two count as a failure in details_fills
export const OUTCOMES = ['filled', 'missing', 'incomplete', 'not-stored', 'failed']
const RETRIED = new Set(['incomplete', 'not-stored', 'failed'])

// Records a try's outcome in details_fills
async function recordTry(row, outcome) {
  const id = titleId(row.media_type, row.tmdb_id)
  const filled = outcome === 'filled'
  const failed = RETRIED.has(outcome)
  await db.insert(detailsFills).values({
    title_id: id,
    tried_at: sql`now()`,
    filled_at: filled ? sql`now()` : null,
    failures: failed ? 1 : 0,
    missing: outcome === 'missing',
  }).onConflictDoUpdate({
    target: detailsFills.title_id,
    set: {
      tried_at: sql`now()`,
      filled_at: filled ? sql`now()` : sql`${detailsFills.filled_at}`,
      failures: failed ? sql`${detailsFills.failures} + 1` : 0,
      missing: outcome === 'missing',
    },
  })
}

// Fetches and keeps one title's due parts, each on its own, and returns the outcome (above).
// Throws only when TMDB failed or could not be reached.
async function fillTitle(row) {
  const parts = []
  if (row.extras) parts.push(async () => {
    const { extras, written } = await TMDBService.fetchExtras(row.tmdb_id, row.media_type, row.release_date)
    return { found: Boolean(extras), stored: await written }
  })
  if (row.videos) parts.push(async () => {
    const { videos, written } = await TMDBService.fetchSeriesVideos(row.tmdb_id)
    return { found: Boolean(videos), stored: await written }
  })
  const results = []
  for (const part of parts) results.push(await part())
  return outcomeOf(results)
}

// The outcome of a try from each due part's { found, stored }
export function outcomeOf(results) {
  if (results.some((result) => result.found && !result.stored)) return 'not-stored'
  if (results.every((result) => !result.found)) return 'missing'
  if (results.some((result) => !result.found)) return 'incomplete'
  return 'filled'
}

// Returns { due, filled, gone, incomplete, notStored, failed, unrecorded, stopped, problems }
// (due: the titles taken this run; gone: TMDB no longer has them; failed: TMDB failed;
// unrecorded: tries that could not be recorded; stopped: null, or 'tmdb' or 'database' when the
// run stopped early for that; problems: short lines for the job's status)
export async function fillDetails({ limit = FILL_PER_RUN, select = titlesToFill, fill = fillTitle, record = recordTry, log = console } = {}) {
  const stats = { due: 0, filled: 0, gone: 0, incomplete: 0, notStored: 0, failed: 0, unrecorded: 0, stopped: null, problems: [] }
  if (limit <= 0) return stats
  let rows
  try {
    rows = await select(limit)
  } catch (error) {
    stats.problems.push(`details pages not filled: ${errorMessage(error)}`)
    return stats
  }
  stats.due = rows.length
  let next = 0
  // TMDB failures since its last answer, and tries with a failed write since the last whose
  // writes all went through
  let failsInARow = 0
  let writeFailsInARow = 0
  const worker = async () => {
    while (!stats.stopped && next < rows.length) {
      const row = rows[next++]
      const name = `${row.media_type === 'tv' ? 'series' : 'movie'} ${row.tmdb_id}`
      let outcome
      try {
        outcome = await fill(row)
        if (!OUTCOMES.includes(outcome)) throw new Error(`unknown outcome ${outcome}`)
      } catch (error) {
        outcome = 'failed'
        log.warn?.(`[details] ${name} not filled: ${errorMessage(error)}`)
      }
      if (outcome === 'failed') {
        if (++failsInARow >= FAILS_BEFORE_STOP) stats.stopped ??= 'tmdb'
      } else {
        failsInARow = 0
      }
      if (outcome === 'filled') stats.filled++
      else if (outcome === 'missing') stats.gone++
      else if (outcome === 'incomplete') stats.incomplete++
      else if (outcome === 'not-stored') stats.notStored++
      else stats.failed++
      if (outcome === 'incomplete') log.warn?.(`[details] ${name}: TMDB gave only some of its details, tried again next run`)
      if (outcome === 'not-stored') log.warn?.(`[details] ${name}: fetched from TMDB but not stored, tried again next run`)
      let recorded = true
      try {
        await record(row, outcome)
      } catch (error) {
        recorded = false
        stats.unrecorded++
        log.warn?.(`[details] the try of ${name} was not recorded: ${errorMessage(error)}`)
      }
      if (outcome === 'not-stored' || !recorded) {
        if (++writeFailsInARow >= FAILS_BEFORE_STOP) stats.stopped ??= 'database'
      } else {
        writeFailsInARow = 0
      }
    }
  }
  await Promise.all(Array.from({ length: FILL_AT_ONCE }, worker))
  const of = `of ${stats.due} details pages`
  const stoppedFor = (why) => (stats.stopped === why ? ` (${FAILS_BEFORE_STOP} in a row: stopped, the rest wait for the next run)` : '')
  if (stats.failed > 0) stats.problems.push(`${stats.failed} ${of} not filled: TMDB failed${stoppedFor('tmdb')}`)
  if (stats.notStored > 0 || stats.stopped === 'database') {
    stats.problems.push(`${stats.notStored} ${of} fetched but not stored (database writes failed)${stoppedFor('database')}`)
  }
  if (stats.incomplete > 0) stats.problems.push(`${stats.incomplete} ${of} only partly filled (TMDB gave some parts only)`)
  if (stats.unrecorded > 0) stats.problems.push(`${stats.unrecorded} details-page tries not recorded (database writes failed)`)
  if (stats.due) {
    const counts = [[stats.gone, 'gone from TMDB'], [stats.incomplete, 'partly filled'], [stats.notStored, 'not stored'], [stats.failed, 'failed'], [stats.unrecorded, 'not recorded']]
      .filter(([n]) => n > 0).map(([n, what]) => `, ${n} ${what}`).join('')
    log.log?.(`[details] ${stats.filled} of ${stats.due} details pages filled${counts}`)
  }
  return stats
}
