// Worker tasks shared by the command-line worker (sync.js) and the scheduler (scheduler.js)

import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { forgetDerivedValues } from '../db/derived.js'
import { refreshQueue } from '../db/schema.js'
import { dubLevels } from '../language/dub-signals.js'
import TMDBService, { tmdbClient } from '../tmdb/service.js'
import { CatalogEngine, ALL_CATALOGS } from '../catalog/engine.js'
import { detectTamilDubs, rescoreStaleDetections } from '../language/dub-detector.js'
import { recordDubChanges } from '../language/dub-changes.js'
import { checkRemakeBatch, remakeLinksEnabled } from '../language/remake-job.js'
import { syncBirthdays } from '../catalog/birthday-sync.js'
import { enforceStorageLimit } from './retention.js'
import { fillDetails } from '../tmdb/details-fill.js'
import { fillImdbIds, imdbIdsEnabled } from '../tmdb/imdb-ids.js'
import { errorMessage } from '../db/health.js'

// Run several sync steps as one task. One failed step does not stop the others;
// the task fails only if every step failed.
async function runSteps(steps) {
  const total = { succeeded: 0, failed: 0, total: 0, errors: [] }
  const stepErrors = []
  for (const step of steps) {
    try {
      const result = await step()
      total.succeeded += result.succeeded
      total.failed += result.failed
      total.total += result.total
      total.errors.push(...(result.errors || []))
    } catch (error) {
      console.error('[sync] Sync step failed:', errorMessage(error))
      stepErrors.push(error.message)
    }
  }
  if (stepErrors.length === steps.length) throw new Error(stepErrors.join('; '))
  if (stepErrors.length > 0) {
    total.failed += stepErrors.length
    total.errors.push(...stepErrors)
  }
  return total
}

// Sync tasks: refresh kind → TMDB sync steps, run in this order (rows are rebuilt after
// each one, so a new install shows rows within a couple of minutes)
// Tamil workflows use Tamil-specific discovery (with_original_language=ta), movies and series
export const SYNC_TASKS = {
  latest: {
    label: 'latest releases',
    run: () => runSteps([
      () => TMDBService.syncList('latest_movies'),
      () => TMDBService.syncList('latest_series'),
      () => TMDBService.syncList('airing_series'),
      // the daily check of recent releases for new streaming services (what is new on OTT)
      () => TMDBService.syncRecentTamilReleases('movie'),
      () => TMDBService.syncRecentTamilReleases('tv'),
      () => TMDBService.syncFilmsInCinemas(),
    ]),
  },
  upcoming: { label: 'upcoming', run: () => runSteps([() => TMDBService.syncList('upcoming_movies')]) },
  popular: {
    label: 'popular',
    run: () => runSteps([() => TMDBService.syncList('popular_movies'), () => TMDBService.syncList('popular_series')]),
  },
  top_rated: {
    label: 'top rated',
    run: () => runSteps([() => TMDBService.syncList('top_rated_movies'), () => TMDBService.syncList('top_rated_series')]),
  },
  // Genre rows (action, comedy, romance, animation; movies and series), classics,
  // and English animation & family
  genres: {
    label: 'genres',
    run: () => runSteps([
      ...['action', 'comedy', 'romance', 'animation'].flatMap((group) => [
        () => TMDBService.syncTamilGenre(group, 'movie'),
        () => TMDBService.syncTamilGenre(group, 'tv'),
      ]),
      () => TMDBService.syncList('classics'),
      () => TMDBService.syncList('english_animation'),
    ]),
  },
  // Tamil back catalogue: best-known movies and series (feeds genre, classics and search),
  // then the birthdays of the best-known people (the birthday stars lists), and the IMDb ids:
  // TMDB again for the films it had none for, then Wikidata
  library: {
    label: 'Tamil library',
    run: () => runSteps([() => TMDBService.syncList('library_movies'), () => TMDBService.syncList('library_series'), () => TMDBService.syncIncompleteTitles(), () => syncBirthdays(), () => TMDBService.syncTitlesWithoutImdbId(), () => findImdbIds()]),
  },
  english_popular: { label: 'English popular', run: () => runSteps([() => TMDBService.syncList('english_movies')]) },
  english_series: { label: 'English series', run: () => runSteps([() => TMDBService.syncList('english_series')]) },
  // Last: it scans deep into TMDB's trending lists (minutes), so on a new install every
  // other row fills first
  trending: {
    label: 'trending',
    run: () => runSteps([
      () => TMDBService.syncTrendingTamil('movie'),
      () => TMDBService.syncTrendingTamil('tv'),
      // Top-up pool for the Trending row
      () => TMDBService.syncList('recent_popular_movies'),
    ]),
  },
}

// Counts as nothing in the step's figures: a film Wikidata does not know is no failure
async function findImdbIds() {
  if (imdbIdsEnabled()) await fillImdbIds({ findByImdbId: (id) => tmdbClient.findByImdbId(id) })
  return { succeeded: 0, failed: 0, total: 0 }
}

// Every catalog is regenerated after a sync. Catalogs are computed from the
// whole titles table, so any new title can affect any catalog (mixed, dubbed,
// animation, series...). Generation is a local computation: one read of the titles, then
// one write per row.
const ALL_CATALOG_IDS = ALL_CATALOGS.map((catalog) => catalog.id)

// Regenerate catalog results
// buildCatalogCandidates() computes candidates (read-only)
// replaceCatalogResults() persists atomically within a transaction
// Returns the ids of catalogs that failed (they keep their previous results)
export async function refreshCatalogs(catalogIds = ALL_CATALOG_IDS) {
  let refreshed = 0
  const failed = []
  // one read of the titles for all rows; if it fails, each row reads for itself
  const loaded = catalogIds.length > 1 ? await CatalogEngine.loadCatalogTitles().catch(() => null) : null
  for (const catalogId of catalogIds) {
    try {
      const candidates = await CatalogEngine.buildCatalogCandidates(catalogId, loaded)
      // null = catalog not found → preserve previous results
      // []   = zero eligible candidates → valid empty catalog
      if (candidates === null) {
        console.warn(`[sync] Catalog ${catalogId}: not found, preserving previous results`)
        continue
      }
      await CatalogEngine.replaceCatalogResults(catalogId, candidates)
      refreshed++
    } catch (error) {
      console.error(`[sync] Failed to refresh catalog ${catalogId}:`, errorMessage(error))
      failed.push(catalogId)
    }
  }
  console.log(`[sync] Regenerated ${refreshed}/${catalogIds.length} catalogs`)
  // The Discover drop-downs and the services on offer follow the library: worked out again.
  // Not forgotten, the old ones could be given for up to a day: the run says so.
  try {
    await forgetDerivedValues()
  } catch (error) {
    console.error(`[sync] Could not forget the derived values: ${errorMessage(error)}`)
    failed.push(DISCOVER_LISTS_NOT_FORGOTTEN)
  }
  return failed
}
// Among the rows refreshCatalogs could not rebuild: the Discover drop-downs, kept as they were
export const DISCOVER_LISTS_NOT_FORGOTTEN = 'the Discover lists (the old ones could not be forgotten)'

// What a run returns is what it records on the owner page and in the job history:
//   'completed' - everything went well
//   'partial'   - it ran to the end, but some of it went wrong (the message says what): not
//                 tried again until its next time
//   'failed'    - it stopped: the scheduler tries again within the hour
export const OUTCOMES = ['completed', 'partial', 'failed']
// The worst of several outcomes (a step's true/false counts as completed/failed)
export function worstOutcome(...outcomes) {
  const ranks = outcomes.map((outcome) => OUTCOMES.indexOf(outcome === true ? 'completed' : outcome === false ? 'failed' : outcome))
  return OUTCOMES[Math.max(0, ...ranks.map((rank) => (rank < 0 ? 2 : rank)))]
}

// A run's status and message, counting rows that could not be rebuilt as a partial run
function runOutcome(problem, failedCatalogs) {
  const parts = []
  if (problem) parts.push(problem)
  if (failedCatalogs.length) parts.push(`rows not rebuilt: ${failedCatalogs.join(', ')}`)
  return parts.length ? { status: 'partial', message: parts.join('; ') } : { status: 'completed', message: null }
}

// Run at every server start: rows are otherwise rebuilt only by a scheduled job, so
// after an update (new rows, new filters, a new dub model) the app would keep showing
// old rows, and new rows would stay empty and hidden, until the next sync or dub run.
// Rescores stored dub detections, then rebuilds every row. Database only, no TMDB requests.
// Rows that could not be rebuilt keep their previous results and are named in the log (the
// server starts all the same); returns them.
export async function refreshRowsFromDatabase() {
  const startedAt = Date.now()
  const rescored = await rescoreStaleDetections()
  const failed = await refreshCatalogs()
  const took = `${Math.round((Date.now() - startedAt) / 1000)} s (${rescored} dub scores updated)`
  if (failed.length) console.error(`[sync] Rows rebuilt at start in ${took}, except: ${failed.join(', ')} (kept as they were)`)
  else console.log(`[sync] Rows rebuilt at start in ${took}`)
  return failed
}

// Log refresh to queue (one row per kind, updated in place)
// Records a job's run: its kind's latest run (refresh_queue) and the 30-day history the owner
// page shows (job_runs); old history and usage counts past 180 days go at the same time
async function logRefresh(kind, status, errorMessage, startedAt = new Date()) {
  const completedAt = new Date()
  // one statement: jobs far from the database wait about 0.2 s for each
  await db.execute(sql`WITH old_runs AS (DELETE FROM job_runs WHERE completed_at < now() - interval '30 days'),
    old_counts AS (DELETE FROM usage_counts WHERE day < current_date - 180)
    INSERT INTO job_runs (id, kind, status, error_message, started_at, completed_at)
    VALUES (${randomUUID()}, ${kind}, ${status}, ${errorMessage ?? null}, ${startedAt}, ${completedAt})`)
  await db.insert(refreshQueue).values({
    id: kind,
    kind,
    status,
    error_message: errorMessage,
    started_at: startedAt,
    completed_at: completedAt,
  }).onConflictDoUpdate({
    target: refreshQueue.kind,
    set: { status, error_message: errorMessage, started_at: startedAt, completed_at: completedAt, updated_at: completedAt },
  })
}

// Run one TMDB sync task. Returns its outcome (see OUTCOMES)
export async function runSync(kind, { regenerate = true } = {}) {
  const task = SYNC_TASKS[kind]
  const startedAt = new Date()
  console.log(`[sync] Starting ${task.label} refresh...`)
  try {
    const result = await task.run()
    console.log(`[sync] ${task.label} refresh ${result.failed > 0 ? 'partial' : 'completed'}: ${result.succeeded}/${result.total} succeeded`)
    const failedCatalogs = regenerate ? await refreshCatalogs() : []
    const { status, message } = runOutcome(result.failed > 0 ? `${result.failed}/${result.total} titles failed` : null, failedCatalogs)
    await logRefresh(kind, status, message, startedAt)
    return status
  } catch (error) {
    console.error(`[sync] ${task.label} refresh failed:`, error)
    await logRefresh(kind, 'failed', error.message, startedAt)
    return 'failed'
  }
}

// The whole Tamil catalogue: every film and series TMDB lists with a poster, for search and
// for browsing by genre, year and person (TMDBService.syncTamilArchive). It comes a batch
// at a time, newest years first, and the rows are rebuilt after each batch.
// Returns what should happen next:
//   'more'  - the batch ended before the last year: the next one can follow at once
//   'done'  - every year has been read
//   'retry' - it failed, or stopped early with failures: try again later, not at once
// regenerate: false leaves the rows to the caller (the command line rebuilds them once, after
// the last batch)
export async function runArchive({ regenerate = true } = {}) {
  const startedAt = new Date()
  console.log('[sync] Starting Tamil archive batch...')
  const results = []
  const stepErrors = []
  for (const mediaType of ['movie', 'tv']) {
    try {
      results.push(await TMDBService.syncTamilArchive(mediaType))
    } catch (error) {
      console.error('[sync] Archive step failed:', errorMessage(error))
      stepErrors.push(error.message)
    }
  }
  if (results.length === 0) {
    await logRefresh('archive', 'failed', stepErrors.join('; '), startedAt)
    return 'retry'
  }
  const failed = results.reduce((sum, result) => sum + result.failed, 0) + stepErrors.length
  const total = results.reduce((sum, result) => sum + result.total, 0) + stepErrors.length
  const unfinished = results.some((result) => !result.complete)
  const failedCatalogs = regenerate ? await refreshCatalogs() : []
  const { status, message } = runOutcome(failed > 0 ? `${failed}/${total} titles failed` : null, failedCatalogs)
  // 'pending' = older years are still to fetch. The scheduler takes it as not yet run, so
  // the job carries on after a restart too.
  if (unfinished) await logRefresh('archive', 'pending', ['older years still to fetch', message].filter(Boolean).join('; '), startedAt)
  else await logRefresh('archive', status, message, startedAt)
  if (!unfinished) return 'done'
  return failed > 0 ? 'retry' : 'more'
}

// Remake links for a batch of films (details pages only: rows are not rebuilt).
// Returns its outcome (see OUTCOMES); completed when remake links are turned off
export async function runRemakeLinks(options = {}) {
  if (!remakeLinksEnabled()) return 'completed'
  const startedAt = new Date()
  console.log('[sync] Looking up film remakes...')
  try {
    const stats = await checkRemakeBatch(options)
    const why = { busy: 'Wikimedia asked us to slow down', failures: `${stats.failed} checks failed, the last ones in a row` }[stats.stopped]
    console.log(`[remakes] ${stats.checked} films checked, ${stats.found} with remakes, ${stats.failed} failed${why ? ` (stopped early: ${why})` : ''}`)
    const problem = why ? `stopped early: ${why}` : (stats.failed > 0 ? `${stats.failed} checks failed` : null)
    const status = problem ? 'partial' : 'completed'
    await logRefresh('remakes', status, problem, startedAt)
    return status
  } catch (error) {
    console.error('[sync] Remake lookup failed:', error)
    await logRefresh('remakes', 'failed', error.message, startedAt)
    return 'failed'
  }
}

// Days a stored title may go unused before it is removed (PRUNE_UNUSED_DAYS, default 14: people
// open hundreds of titles a day on a busy server; 0 or off keeps everything)
const PRUNE_AFTER_DAYS = 14
export function pruneAfterDays(env = process.env) {
  const text = String(env.PRUNE_UNUSED_DAYS ?? '').trim().toLowerCase()
  if (text === 'off') return 0
  const days = Number(text === '' ? PRUNE_AFTER_DAYS : text)
  return Number.isFinite(days) && days >= 0 ? Math.min(Math.floor(days), 3650) : PRUNE_AFTER_DAYS
}

// Removes stored titles nothing uses. Every title someone opens from search, a list or a cast
// page is stored, so on a busy server the table would grow without end, and every row
// rebuild reads all of it. A title goes when it is in no row, is not Tamil, is not a likely
// Tamil dub, is not in a trending list, and has not been
// fetched for `days` days. Nothing is lost: opening it again fetches it again (one TMDB
// request), and its dub check is kept (dub_detections is a separate table).
// Returns the number of titles removed.
export async function pruneUnusedTitles({ days = pruneAfterDays() } = {}) {
  if (!(days > 0)) return 0
  const likelyDub = Math.min(dubLevels('movie').more, dubLevels('tv').more)
  const result = await db.execute(sql`
    DELETE FROM titles t
    WHERE t.tmdb_language IS DISTINCT FROM 'ta'
      AND t.updated_at < now() - make_interval(days => ${days})
      AND NOT EXISTS (SELECT 1 FROM catalog_results r WHERE r.title_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM title_source_rankings s WHERE s.title_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM dub_detections d WHERE d.id = t.id AND d.score >= ${likelyDub})
  `)
  // People left on no title go too: a removed title takes its cast list with it, and a title
  // synced again can come back with a different cast
  await db.execute(sql`DELETE FROM people p WHERE NOT EXISTS (SELECT 1 FROM title_people tp WHERE tp.person_id = p.id)`)
  return result.rowCount ?? 0
}

// Writes down which dubs came and went, for the owner page. It must never stop the run: what went
// wrong comes back as a reason, and the next record has the changes this one missed.
async function noteDubChanges() {
  try {
    const { added, removed } = await recordDubChanges()
    if (added || removed) console.log(`[dubs] shown as Tamil dubs: ${added} came, ${removed} went`)
    return []
  } catch (error) {
    console.warn(`[dubs] writing down what changed failed: ${errorMessage(error)}`)
    return [`what changed not written down: ${errorMessage(error)}`]
  }
}

// Automatic Tamil dub detection, then regenerate every catalog; once a day also the six-month
// step and the details fill. Returns its outcome (see OUTCOMES)
export async function runDubDetection({ regenerate = true } = {}) {
  const startedAt = new Date()
  console.log('[sync] Starting Tamil dub detection...')
  try {
    // First what changed since the last run (titles people opened), then what this run changes
    const unwritten = await noteDubChanges()
    const stats = await detectTamilDubs()
    const failedCatalogs = regenerate ? await refreshCatalogs() : []
    // What went wrong in the steps after the checks: the run is then "partly done", with the
    // reason on the owner page and in its history (the next daily run tries again)
    const problems = stats.failed > 0 ? [`${stats.failed}/${stats.checked + stats.failed} checks failed`] : []
    if (stats.stopped > 0) problems.push(`dub checks stopped after failures in a row: ${stats.stopped} wait for the next run`)
    if (stats.discovery_failed > 0 || stats.discovery_unread > 0 || stats.discovery_incomplete > 0) {
      const all = stats.discovery_lists + stats.discovery_failed + stats.discovery_unread
      const parts = [
        stats.discovery_failed && `${stats.discovery_failed} failed`,
        stats.discovery_incomplete && `${stats.discovery_incomplete} read in part (a later page failed)`,
        stats.discovery_unread && `${stats.discovery_unread} not asked for after failures in a row`,
      ].filter(Boolean)
      problems.push(`TMDB discovery lists (${all}): ${parts.join(', ')}`)
    }
    if (stats.remake_failures > 0) {
      const left = stats.remake_stopped ? `, stopped after failures in a row: ${stats.remake_skipped} wait for the next run` : ''
      problems.push(`${stats.remake_failures} remake checks failed${left}`)
    }
    if (stats.list_problem) problems.push(stats.list_problem)
    if (stats.anime_problem) problems.push(stats.anime_problem)
    if (stats.audio_pages_problem) problems.push(stats.audio_pages_problem)
    if (stats.audio_problem) problems.push(stats.audio_problem)
    problems.push(...(unwritten.length ? unwritten : await noteDubChanges()))
    // Once a day, after the rows are rebuilt (a title in a row is never removed)
    if (regenerate && failedCatalogs.length === 0) {
      try {
        const removed = await pruneUnusedTitles()
        if (removed > 0) console.log(`[sync] Removed ${removed} stored titles nothing has used for ${pruneAfterDays()} days`)
      } catch (error) {
        console.warn(`[sync] Removing unused titles failed: ${errorMessage(error)}`)
        problems.push(`unused titles not removed: ${errorMessage(error)}`)
      }
    }
    // Once a day too: TMDB's data may be kept six months at most (src/tmdb/storage-limit.js)
    if (regenerate) problems.push(...(await enforceStorageLimit()).problems)
    // Then the details pages' cast, trailers and episode lists that are missing (details-fill.js)
    if (regenerate) problems.push(...(await fillDetails()).problems)
    const { status, message } = runOutcome(problems.join('; ') || null, failedCatalogs)
    await logRefresh('dubs', status, message, startedAt)
    return status
  } catch (error) {
    console.error('[sync] Tamil dub detection failed:', error)
    // The six-month limit needs no dub check (and the refresh it starts manages without TMDB):
    // a day the dub step fails, TMDB being down, still deletes what is too old
    const storage = regenerate ? await storageLimitAfterFailure() : []
    await logRefresh('dubs', 'failed', [error.message, ...storage].join('; '), startedAt)
    return 'failed'
  }
}

async function storageLimitAfterFailure() {
  try {
    return (await enforceStorageLimit()).problems
  } catch (error) {
    console.warn(`[sync] The six-month limit failed: ${errorMessage(error)}`)
    return [`six-month limit: ${errorMessage(error)}`]
  }
}
