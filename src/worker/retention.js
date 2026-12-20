// Keeps stored TMDB data younger than TMDB's six-month limit (src/tmdb/storage-limit.js).
// Runs once a day, after the dub run (tasks.js runDubDetection):
//   1. fetches again every stored title last fetched more than REFRESH_AFTER_DAYS ago, oldest
//      first; the batch grows with the number due, so a backlog clears in a few days;
//   2. deletes what is still older than DELETE_AFTER_DAYS, and each of a details page's stored
//      extras and episode list once out of date, the one without the other.
// What goes wrong is returned as problems, which mark the dub run "partly done" (tasks.js).

import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { titles } from '../db/schema.js'
import TMDBService from '../tmdb/service.js'
import { REFRESH_AFTER_DAYS, DELETE_AFTER_DAYS } from '../tmdb/storage-limit.js'
import { errorMessage } from '../db/health.js'

// At least this many titles a day, and enough that everything due is fetched within
// CATCH_UP_RUNS days: a whole archive stored on one day comes due on one day too
const MIN_REFRESH_PER_RUN = 500
const CATCH_UP_RUNS = 10

const olderThan = (column, days) => sql`${column} < now() - make_interval(days => ${days})`
const fetchedBefore = (days) => sql`(${olderThan(titles.updated_at, days)} OR ${olderThan(titles.extras_synced_at, days)})`

// Fetches again the stored titles last fetched more than REFRESH_AFTER_DAYS ago, oldest first.
// Returns { due, refreshed, gone, failed } (gone: TMDB no longer has the title; it is deleted
// once older than DELETE_AFTER_DAYS).
export async function refreshOldTitles({ limit, refresh = (mediaType, tmdbId) => TMDBService.refreshStored(mediaType, tmdbId), log = console } = {}) {
  const due = fetchedBefore(REFRESH_AFTER_DAYS)
  const [{ count }] = await db.select({ count: sql`count(*)::int` }).from(titles).where(due)
  const stats = { due: count, refreshed: 0, gone: 0, failed: 0 }
  if (count === 0) return stats
  const batch = limit ?? Math.max(MIN_REFRESH_PER_RUN, Math.ceil(count / CATCH_UP_RUNS))
  const rows = await db.select({ media_type: titles.media_type, tmdb_id: titles.tmdb_id }).from(titles)
    .where(due).orderBy(titles.updated_at, titles.id).limit(batch)
  // failures since TMDB last answered (a not-found is an answer)
  let failsInARow = 0
  for (const row of rows) {
    try {
      if (await refresh(row.media_type, row.tmdb_id)) stats.refreshed++
      else stats.gone++
      failsInARow = 0
    } catch (error) {
      stats.failed++
      log.warn?.(`[storage] ${row.media_type === 'tv' ? 'series' : 'movie'} ${row.tmdb_id} not fetched again: ${errorMessage(error)}`)
      // TMDB is refusing or cannot be reached: the rest would fail the same way
      if (++failsInARow >= 5) break
    }
  }
  return stats
}

// Deletes what came from TMDB and is older than DELETE_AFTER_DAYS, and the out-of-date
// stored extras of details pages. Returns the number of rows removed from each table.
export async function deleteExpiredTmdbData({ days = DELETE_AFTER_DAYS } = {}) {
  const old = (column) => sql`${sql.identifier(column)} < now() - make_interval(days => ${days})`
  const count = async (query) => (await db.execute(query)).rowCount ?? 0
  const removed = {}
  // With everything stored about them: cast list, streaming services, translations, language,
  // places in the rows and lists, details page extras
  removed.titles = await count(sql`DELETE FROM titles WHERE ${old('updated_at')} OR ${old('extras_synced_at')}`)
  removed.title_streaming = await count(sql`DELETE FROM title_streaming WHERE ${old('checked_at')}`)
  // A details page's extras and episode list are kept and go out of date separately: each is
  // cleared once out of date, and the row goes when neither is left
  removed.details_extras = await count(sql`UPDATE title_details SET extras = NULL, extras_fresh_until = NULL, extras_fetched_at = NULL
    WHERE (extras IS NOT NULL OR extras_fresh_until IS NOT NULL) AND coalesce(extras_fresh_until, '-infinity') < now()`)
  removed.details_videos = await count(sql`UPDATE title_details SET videos = NULL, videos_fresh_until = NULL, videos_fetched_at = NULL
    WHERE (videos IS NOT NULL OR videos_fresh_until IS NOT NULL) AND coalesce(videos_fresh_until, '-infinity') < now()`)
  removed.title_details = await count(sql`DELETE FROM title_details WHERE extras IS NULL AND videos IS NULL`)
  removed.dub_detections = await count(sql`DELETE FROM dub_detections WHERE ${old('checked_at')}`)
  removed.remake_links = await count(sql`DELETE FROM remake_links WHERE ${old('created_at')}`)
  removed.remake_checks = await count(sql`DELETE FROM remake_checks WHERE ${old('checked_at')}`)
  removed.streaming_providers = await count(sql`DELETE FROM streaming_providers WHERE ${old('updated_at')}`)
  // A birthday looked up before birthday_checked_at was kept has no date: it goes too (the
  // birthday list's people are looked up again at the next sync)
  removed.birthdays = await count(sql`UPDATE people SET birthday = NULL, birthday_checked_at = NULL
    WHERE birthday IS NOT NULL AND (birthday_checked_at IS NULL OR ${old('birthday_checked_at')})`)
  // A person is written again whenever a title naming them is fetched
  removed.people = await count(sql`DELETE FROM people p
    WHERE ${old('updated_at')} AND NOT EXISTS (SELECT 1 FROM title_people tp WHERE tp.person_id = p.id)`)
  // (the revision every process shares is kept: it says which stored values are current)
  removed.derived_values = await count(sql`DELETE FROM derived_values WHERE ${old('updated_at')} AND key <> '_revision'`)
  return removed
}

// The age in days of the oldest TMDB data stored (0 when there is none), for the owner page.
// A details page's extras or episode list without a fetch time is counted as fetched in 1970.
// Those kept before migration 0008 got an estimated fetch time on the old side (their
// fresh_until minus the longest they could then stay fresh); each is exact once fetched again.
export async function oldestTmdbDataDays() {
  const fetchedBy = (kind) => sql`(SELECT min(coalesce(${sql.identifier(`${kind}_fetched_at`)}, 'epoch')) FROM title_details WHERE ${sql.identifier(kind)} IS NOT NULL)`
  const result = await db.execute(sql`SELECT extract(epoch FROM now() - least(
      (SELECT min(least(updated_at::timestamptz, coalesce(extras_synced_at, updated_at::timestamptz))) FROM titles),
      (SELECT min(checked_at) FROM title_streaming),
      (SELECT min(checked_at) FROM dub_detections),
      (SELECT min(created_at) FROM remake_links),
      (SELECT min(checked_at) FROM remake_checks),
      (SELECT min(updated_at) FROM streaming_providers),
      (SELECT min(updated_at) FROM people),
      (SELECT min(birthday_checked_at) FROM people),
      ${fetchedBy('extras')},
      ${fetchedBy('videos')}
    )) / 86400 AS days`)
  const days = Number(result.rows[0]?.days)
  return Number.isFinite(days) ? Math.max(0, Math.floor(days)) : 0
}

// The daily step: refresh, then delete; a failed refresh does not stop the delete.
// Returns { refresh, removed, problems }: problems are short lines for the job's status.
export async function enforceStorageLimit({ log = console, refresh: refreshTitles = refreshOldTitles, deleteExpired = deleteExpiredTmdbData } = {}) {
  const problems = []
  let refresh = { due: 0, refreshed: 0, gone: 0, failed: 0 }
  try {
    refresh = await refreshTitles({ log })
  } catch (error) {
    problems.push(`titles older than ${REFRESH_AFTER_DAYS} days not fetched again: ${errorMessage(error)}`)
  }
  if (refresh.failed > 0) problems.push(`${refresh.failed} of ${refresh.due} titles older than ${REFRESH_AFTER_DAYS} days not fetched again`)
  let removed = {}
  try {
    removed = await deleteExpired()
  } catch (error) {
    problems.push(`TMDB data older than ${DELETE_AFTER_DAYS} days not deleted: ${errorMessage(error)}`)
  }
  for (const problem of problems) log.warn?.(`[storage] ${problem}`)
  const gone = Object.entries(removed).filter(([, n]) => n > 0).map(([table, n]) => `${n} ${table}`)
  if (refresh.due || gone.length) {
    log.log?.(`[storage] ${refresh.refreshed} of ${refresh.due} titles older than ${REFRESH_AFTER_DAYS} days fetched again` +
      `${refresh.gone ? `, ${refresh.gone} gone from TMDB` : ''}${refresh.failed ? `, ${refresh.failed} failed` : ''}` +
      ` | older than ${DELETE_AFTER_DAYS} days, deleted: ${gone.length ? gone.join(', ') : 'nothing'}`)
  }
  return { refresh, removed, problems }
}
