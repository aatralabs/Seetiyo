// Automatic Tamil dub detection run (scheduled by src/worker/scheduler.js, or
// `npm run worker dubs`). Each run:
//   1. rescores stored detections whose model version changed (local, no TMDB calls);
//   2. discovers candidates on TMDB. Films: popular and recent Telugu, Kannada, Malayalam
//      and Hindi films, and foreign films released in Indian cinemas or with big box office.
//      Series: Indian-language series, streaming originals, anime and kids' shows;
//   3. fetches and scores candidates not checked in the last DUB_RECHECK_DAYS
//      (at most DUB_DETECT_MAX_CHECKS films and DUB_DETECT_MAX_SERIES_CHECKS series);
//   4. checks Indian films that would be shown for a Tamil remake (remake-check.js): a
//      film remade in Tamil is not shown as a dub. Films stored before this check existed
//      are checked a batch at a time (DUB_REMAKE_BACKFILL per run);
//   5. adds titles scoring at least the lowest level ('more') to the titles table, so the
//      dubbed rows can show them. Which titles are shown depends on DUB_DETECTION_LEVEL;
//   6. checks again the titles last checked more than REFRESH_AFTER_DAYS ago that no discovery
//      brought back: TMDB's data may be kept six months at most (src/tmdb/storage-limit.js), and
//      a check still older than DELETE_AFTER_DAYS is deleted (src/worker/retention.js);
//   7. reads the English Wikipedia articles of a batch of checked titles (wiki-dub.js,
//      DUB_WIKIPEDIA_PER_RUN per run, Indian titles first): a title whose article states a
//      Tamil dub scores at least WIKIPEDIA_DUB_SCORE. Articles that say nothing are read
//      again after WIKIPEDIA_RECHECK_DAYS; a stated dub is kept.
// Before its checks, the run reads a public list of titles with Tamil audio (dub-list.js): the
// titles it names are checked and shown as dubs, and a series from abroad it doesn't name needs
// a Tamil sign of its own. It also reads AniLumi's list of anime dubs, and knows the Indian films
// certified in Tamil and some titles checked one by one (stated-dubs.js). DUB_LIST=off turns all
// of these off. With a key for it, it also looks for Indian films and series with Tamil audio on a
// streaming service in India, and asks last which titles that rest on the estimate alone have it
// (streaming-audio.js).
// Scoring lives in dub-signals.js. DUB_REMAKE_CHECK=off turns the remake check off,
// DUB_WIKIPEDIA=off the Wikipedia check.
// When FAILS_BEFORE_STOP checks in a row fail (TMDB refusing or out of reach, or the database
// refusing writes), the run stops checking: the rest wait for the next run instead of each
// waiting out TMDB's retries. Discovery likewise stops after FAILS_BEFORE_STOP failed lists in a row.

import { and, eq, gte, inArray, ne, or, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { dubDetections, titles } from '../db/schema.js'
import TMDBService, { tmdbClient } from '../tmdb/service.js'
import { dubLevels, dubModelVersion, extractDubSignals, extractTvDubSignals, scoreDubSignals, INDIAN_LANGUAGES } from './dub-signals.js'
import { allCorrections, dubKey, remakeKey } from '../db/corrections.js'
import { dubListEnabled, listedColumn, listedSignal, storedListedSignal, updateDubList } from './dub-list.js'
import { statedColumn, statedSignal, storedStatedSignal, updateStatedDubs } from './stated-dubs.js'
import { AUDIO_SIGNALS, checkStreamingAudio, findStreamingDubs } from './streaming-audio.js'
import { findTamilRemake } from './remake-check.js'
import { wikipediaArticles, wikipediaTamilDub } from './wiki-dub.js'
import { busyRetries, WikimediaBusyError, wikimediaForOpening } from './remake-links.js'
import { wikimediaPauseMs } from './wikimedia-agent.js'
import { errorMessage } from '../db/health.js'
import { envInt, isoDate, isoDateInDays, titleId } from '../helpers.js'
import { REFRESH_AFTER_DAYS } from '../tmdb/storage-limit.js'

const DISCOVERY_LANGUAGES = ['te', 'kn', 'ml', 'hi']
// TMDB network ids: Netflix, Prime Video, Disney+, Disney+ Hotstar
const DUBBING_NETWORK_IDS = '213|1024|2739|3919'
const TMDB_ANIMATION = '16'
const TMDB_KIDS = '10762'
// Reality, News, Talk: unscripted formats get local editions, not dubs
const TMDB_UNSCRIPTED = '10764|10763|10767'
// Series need some reach before they are judged: TMDB knows too little about a show
// nobody has rated yet (it is picked up on a later run once it has votes)
const SERIES_MIN_VOTES = 10
const WIKIPEDIA_RECHECK_DAYS = 180
// Wikimedia asks for gentle use: a pause between articles (shorter with WIKIMEDIA_CONTACT
// set), a minute's wait after a 429, and the batch stops after three 429s in a row (busyRetries)
const WIKIPEDIA_PAUSE_MS = { withContact: 500, withoutContact: 3000 }
// Signals that don't come from TMDB: kept when a title's TMDB data is fetched again
const KEPT_SIGNALS = ['wikipedia_tamil_dub', 'wikipedia_checked', ...AUDIO_SIGNALS]
// Old checks made again per run: at least this many, and enough that every one due is made
// within RECHECK_CATCH_UP_RUNS runs (most checks were made in the same few days)
const MIN_OLD_RECHECKS = 200
const RECHECK_CATCH_UP_RUNS = 10
const FAILS_BEFORE_STOP = 5

// The TMDB ids of the checks of one kind made more than REFRESH_AFTER_DAYS ago, oldest first,
// as many as one run checks again
async function oldDetectionIds(mediaType) {
  const old = and(eq(dubDetections.media_type, mediaType), sql`${dubDetections.checked_at} < now() - make_interval(days => ${REFRESH_AFTER_DAYS})`)
  const [{ count }] = await db.select({ count: sql`count(*)::int` }).from(dubDetections).where(old)
  if (count === 0) return []
  const rows = await db.select({ tmdb_id: dubDetections.tmdb_id }).from(dubDetections).where(old)
    .orderBy(dubDetections.checked_at, dubDetections.id)
    .limit(Math.max(MIN_OLD_RECHECKS, Math.ceil(count / RECHECK_CATCH_UP_RUNS)))
  return rows.map((row) => row.tmdb_id)
}

// TMDB discover queries for film dub candidates (pages = how many 20-film pages to read)
export function discoveryQueries(today = new Date()) {
  const recent = isoDateInDays(-180)
  const todayIso = isoDate(today)
  const queries = []
  for (const lang of DISCOVERY_LANGUAGES) {
    queries.push({ with_original_language: lang, 'primary_release_date.gte': recent, 'primary_release_date.lte': todayIso, sort_by: 'popularity.desc', pages: 1 })
    queries.push({ with_original_language: lang, sort_by: 'popularity.desc', pages: 3 })
  }
  const inCinemas = { region: 'IN', with_release_type: '2|3' }
  queries.push({ ...inCinemas, 'primary_release_date.gte': recent, 'primary_release_date.lte': todayIso, sort_by: 'popularity.desc', pages: 2 })
  queries.push({ ...inCinemas, sort_by: 'popularity.desc', pages: 3 })
  queries.push({ sort_by: 'revenue.desc', pages: 5 })
  for (const lang of DISCOVERY_LANGUAGES) {
    queries.push({ with_original_language: lang, sort_by: 'vote_count.desc', pages: 2 })
  }
  return queries
}

// TMDB discover queries for series dub candidates: Indian-language series, originals of
// the streaming services that dub into Tamil, anime and kids' shows; recent and all-time
export function seriesDiscoveryQueries(today = new Date()) {
  const recent = isoDateInDays(-180)
  const todayIso = isoDate(today)
  const aired = { 'first_air_date.gte': recent, 'first_air_date.lte': todayIso, sort_by: 'popularity.desc' }
  const queries = []
  for (const lang of DISCOVERY_LANGUAGES) {
    queries.push({ with_original_language: lang, ...aired, pages: 1 })
    queries.push({ with_original_language: lang, sort_by: 'popularity.desc', pages: 2 })
  }
  queries.push({ with_networks: DUBBING_NETWORK_IDS, ...aired, pages: 2 })
  queries.push({ with_networks: DUBBING_NETWORK_IDS, sort_by: 'vote_count.desc', pages: 5 })
  // Only well-known anime: few of each season's new shows are dubbed into Tamil, and
  // the ones that are become well-known (and reach this query) soon after
  queries.push({ with_original_language: 'ja', with_genres: TMDB_ANIMATION, sort_by: 'vote_count.desc', pages: 3 })
  queries.push({ with_genres: TMDB_KIDS, sort_by: 'vote_count.desc', pages: 2 })
  for (const lang of DISCOVERY_LANGUAGES) {
    queries.push({ with_original_language: lang, sort_by: 'vote_count.desc', pages: 1 })
  }
  return queries.map((query) => ({ without_genres: TMDB_UNSCRIPTED, 'vote_count.gte': SERIES_MIN_VOTES, ...query }))
}

// Candidate TMDB ids, without repeats or Tamil originals. The queries' result lists are
// interleaved (one title from each in turn), so every run's check budget covers Indian
// and foreign titles, recent and older, instead of exhausting the first query.
// What discovery brought back: the candidates, and how its TMDB lists went (lists: read in
// part or whole; incomplete: of those, read in part, a later page having failed; failed: a list
// whose first page failed; unread: lists not asked for after failures in a row), so the run can
// say it was partly done or fail when nothing was read
async function discover(queries, fetchPage, log) {
  const lists = []
  const outcome = { lists: 0, incomplete: 0, failed: 0, unread: 0 }
  let failsInARow = 0
  for (const [index, { pages, ...params }] of queries.entries()) {
    if (failsInARow >= FAILS_BEFORE_STOP) {
      outcome.unread = queries.length - index
      log.warn?.(`[dubs] discovery stopped: ${FAILS_BEFORE_STOP} TMDB lists in a row failed, ${outcome.unread} not asked for`)
      break
    }
    const ids = []
    let read = false
    for (let page = 1; page <= pages; page++) {
      let data
      try {
        data = await fetchPage({ ...params, page })
        failsInARow = 0
        read = true
      } catch (error) {
        failsInARow++
        if (read) outcome.incomplete++
        log.warn?.(`[dubs] discovery query failed (page ${page}): ${error.message}`)
        break
      }
      for (const result of data.results) {
        if (result.original_language !== 'ta') ids.push(result.id)
      }
      if (page >= data.total_pages) break
    }
    if (read) outcome.lists++
    else outcome.failed++
    lists.push(ids)
  }
  return { ids: interleave(lists), ...outcome }
}

function discoverDubCandidates(client = tmdbClient, { log = console } = {}) {
  return discover(discoveryQueries(), (params) => client.discoverMoviesRaw(params), log)
}

function discoverSeriesDubCandidates(client = tmdbClient, { log = console } = {}) {
  return discover(seriesDiscoveryQueries(), (params) => client.discoverSeriesRaw(params), log)
}

// [[a1, a2], [b1], [c1, c2]] -> [a1, b1, c1, a2, c2], keeping the first of any repeat
export function interleave(lists) {
  const seen = new Set()
  const out = []
  const longest = Math.max(0, ...lists.map((list) => list.length))
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      if (i < list.length && !seen.has(list[i])) {
        seen.add(list[i])
        out.push(list[i])
      }
    }
  }
  return out
}


// The score of stored signals (a series' don't always say that they are one's)
const scoreOf = (mediaType, signals) => scoreDubSignals(mediaType === 'tv' ? { ...signals, media_type: 'tv' } : signals)

// The signals of a title with what the owner corrected: owner_dub (true or false; none when the
// owner said nothing), and no Tamil remake when the owner said that film is none
function correctedSignals(mediaType, tmdbId, signals, made) {
  const rest = { ...signals }
  delete rest.owner_dub
  const dub = made.get(dubKey(titleId(mediaType, tmdbId)))
  if (dub) rest.owner_dub = dub.value
  if (rest.tamil_remake && made.has(remakeKey(tmdbId, rest.tamil_remake.tmdb_id))) rest.tamil_remake = false
  return rest
}

// Writes the owner's corrections into the stored checks, and takes out those taken back. A title
// never checked gets a check that holds the correction alone (unchecked), until it is checked.
// Run after each correction, and at the end of a dub run: a check that began before a correction
// was made may have been stored after it. Returns how many checks changed.
export async function applyDubCorrections() {
  const made = await allCorrections()
  const dubs = [...made.values()].filter((row) => row.id.startsWith('dub:'))
  const originals = [...made.keys()].filter((id) => id.startsWith('remake:')).map((id) => `movie_tmdb_${id.split(':')[1]}`)
  const ids = [...dubs.map((row) => row.title_id), ...originals]
  const rows = await db.select().from(dubDetections)
    .where(or(sql`${dubDetections.signals} ? 'owner_dub'`, ids.length ? inArray(dubDetections.id, ids) : sql`false`))
  let changed = 0
  for (const row of rows) {
    const signals = correctedSignals(row.media_type, row.tmdb_id, row.signals, made)
    const score = scoreOf(row.media_type, signals)
    if (signals.owner_dub === row.signals.owner_dub && signals.tamil_remake === row.signals.tamil_remake && Math.abs(score - row.score) < 1e-6) continue
    changed++
    if (signals.unchecked && !('owner_dub' in signals)) await db.delete(dubDetections).where(eq(dubDetections.id, row.id))
    else await db.update(dubDetections).set({ signals, score }).where(eq(dubDetections.id, row.id))
  }
  const checked = new Set(rows.map((row) => row.id))
  const missing = dubs.filter((row) => !checked.has(row.title_id)).map((row) => row.title_id)
  const stored = missing.length ? await db.select({ id: titles.id, tmdb_id: titles.tmdb_id, media_type: titles.media_type, language: titles.tmdb_language, genres: titles.genres }).from(titles).where(inArray(titles.id, missing)) : []
  for (const title of stored) {
    const signals = { ...(title.media_type === 'tv' ? { media_type: 'tv', episode_count: 0 } : {}), original_language: title.language, genres: JSON.parse(title.genres || '[]'), unchecked: true }
    await saveDetection(title.media_type, title.tmdb_id, signals)
    changed++
  }
  return changed
}

// Stores a check, with the owner's corrections. Returns its score.
async function saveDetection(mediaType, tmdbId, found) {
  const signals = correctedSignals(mediaType, tmdbId, found, await allCorrections())
  const score = scoreOf(mediaType, signals)
  const model_version = dubModelVersion(mediaType)
  const values = { id: titleId(mediaType, tmdbId), tmdb_id: tmdbId, media_type: mediaType, score, signals, model_version, checked_at: new Date() }
  await db.insert(dubDetections).values(values).onConflictDoUpdate({
    target: dubDetections.id,
    set: { score, signals, model_version, checked_at: values.checked_at },
  })
  return score
}

// Rescores stored detections made by another model version, from their stored signals
export async function rescoreStaleDetections() {
  const updates = []
  for (const mediaType of ['movie', 'tv']) {
    const version = dubModelVersion(mediaType)
    const stale = await db.select({ id: dubDetections.id, signals: dubDetections.signals }).from(dubDetections)
      .where(and(eq(dubDetections.media_type, mediaType), ne(dubDetections.model_version, version)))
    for (const row of stale) {
      const signals = mediaType === 'tv' ? { ...row.signals, media_type: 'tv' } : row.signals
      updates.push({ id: row.id, score: scoreDubSignals(signals), model_version: version })
    }
  }
  await writeScores(updates)

  // Series stored before signals had episode_count (needed by the daily-soap rule):
  // rescore now with what is stored, and mark them due so this run fetches them again
  const outdated = await db.select({ id: dubDetections.id, signals: dubDetections.signals }).from(dubDetections)
    .where(and(eq(dubDetections.media_type, 'tv'), sql`NOT (${dubDetections.signals} ? 'episode_count')`))
  await writeScores(outdated.map((row) => ({ id: row.id, score: scoreDubSignals({ ...row.signals, media_type: 'tv' }), checked_at: new Date(0) })))
  return updates.length + outdated.length
}

// New scores for many detections, a thousand to a statement: the jobs may run far from the
// database, where each statement waits a fifth of a second. { id, score, model_version?,
// checked_at? }: a field left out keeps its stored value.
async function writeScores(rows) {
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = JSON.stringify(rows.slice(i, i + 1000))
    await db.execute(sql`UPDATE dub_detections AS d
      SET score = v.score, model_version = COALESCE(v.model_version, d.model_version), checked_at = COALESCE(v.checked_at, d.checked_at)
      FROM jsonb_to_recordset(${batch}::jsonb) AS v(id text, score real, model_version text, checked_at timestamptz)
      WHERE d.id = v.id`)
  }
}

// Fetches, scores and stores the due candidates of one media type. outage: { stopped }, shared
// by the run: set once FAILS_BEFORE_STOP checks in a row have failed, and then no more checks
// are made (stats.stopped: how many due checks were left)
async function checkCandidates({ mediaType, candidates, fetchDetails, extractSignals, refineSignals, syncTitle, maxChecks, recheckDays, log, outage = { stopped: false } }) {
  // (the signals are read for those to check alone: a run has thousands of candidates)
  const stored = (ids, columns) => (ids.length
    ? db.select({ tmdb_id: dubDetections.tmdb_id, ...columns }).from(dubDetections).where(inArray(dubDetections.id, ids.map((id) => titleId(mediaType, id))))
    : [])
  const known = await stored(candidates, { checked_at: dubDetections.checked_at })
  const cutoff = Date.now() - recheckDays * 86400000
  const fresh = new Set(known.filter((row) => row.checked_at && row.checked_at.getTime() >= cutoff).map((row) => row.tmdb_id))
  const due = candidates.filter((id) => !fresh.has(id)).slice(0, maxChecks)
  const previous = new Map((await stored(due, { signals: dubDetections.signals })).map((row) => [row.tmdb_id, row.signals || {}]))
  const keptSignals = (tmdbId) => Object.fromEntries(KEPT_SIGNALS.filter((key) => key in (previous.get(tmdbId) || {})).map((key) => [key, previous.get(tmdbId)[key]]))

  const levels = dubLevels(mediaType)
  const stats = { discovered: candidates.length, due: due.length, checked: 0, added_titles: 0, likely_dubs: 0, failed: 0, stopped: 0 }
  let failsInARow = 0
  for (const [index, tmdbId] of due.entries()) {
    if (outage.stopped) {
      stats.stopped = due.length - index
      break
    }
    try {
      const details = await fetchDetails(tmdbId)
      failsInARow = 0
      if (!details || details.original_language === 'ta') continue
      let signals = { ...extractSignals(details, tmdbId), ...keptSignals(tmdbId) }
      if (refineSignals) signals = await refineSignals(details, signals, scoreDubSignals(signals))
      const score = await saveDetection(mediaType, tmdbId, signals)
      stats.checked++
      if (score >= levels.balanced) stats.likely_dubs++
      if (score >= levels.more) {
        const existing = await db.select({ id: titles.id }).from(titles).where(eq(titles.id, titleId(mediaType, tmdbId))).limit(1)
        if (existing.length === 0 && await syncTitle(tmdbId)) stats.added_titles++
      }
    } catch (error) {
      stats.failed++
      log.warn?.(`[dubs] ${mediaType === 'tv' ? 'series' : 'movie'} ${tmdbId} failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP && !outage.stopped) {
        outage.stopped = true
        log.warn?.(`[dubs] ${FAILS_BEFORE_STOP} checks in a row failed: the rest wait for the next run`)
      }
    }
  }
  return stats
}

// Writes what the list of Tamil dubs and the named sources say into the stored checks, and
// their scores with it. listed and stated: (mediaType, tmdbId) → the signal of each, {} for
// nothing (what was said before is taken out); listed null: the list was never read, and what is
// stored of it stays. Returns how many changed.
async function applyDubSources({ listed, stated }) {
  // every check, but only what these sources said of it; the few that change are then read whole
  const { rows } = await db.execute(sql`SELECT tmdb_id, media_type, NULLIF(jsonb_strip_nulls(jsonb_build_object(
      'listed_dub', signals -> 'listed_dub', 'stated_dub', signals -> 'stated_dub', 'no_tamil_audio', signals -> 'no_tamil_audio')), '{}') AS said
    FROM dub_detections`)
  const changed = new Map() // id -> what they say now
  for (const row of rows) {
    const { listed_dub, stated_dub, no_tamil_audio } = row.said ?? {}
    const kept = listed_dub === undefined ? {} : { listed_dub }
    const said = { ...(listed ? listed(row.media_type, row.tmdb_id) : kept), ...stated(row.media_type, row.tmdb_id) }
    if (said.listed_dub === listed_dub && said.stated_dub === stated_dub && said.no_tamil_audio === no_tamil_audio) continue
    changed.set(titleId(row.media_type, row.tmdb_id), said)
  }
  const ids = [...changed.keys()]
  for (let i = 0; i < ids.length; i += 1000) {
    const whole = await db.select({ id: dubDetections.id, media_type: dubDetections.media_type, signals: dubDetections.signals }).from(dubDetections).where(inArray(dubDetections.id, ids.slice(i, i + 1000)))
    const batch = whole.map(({ id, media_type, signals }) => {
      for (const key of ['listed_dub', 'stated_dub', 'no_tamil_audio']) delete signals[key]
      const said = changed.get(id)
      return { id, said, score: scoreOf(media_type, { ...signals, ...said }) }
    })
    await db.execute(sql`UPDATE dub_detections AS d
      SET score = v.score, signals = (d.signals - 'listed_dub' - 'stated_dub' - 'no_tamil_audio') || v.said
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(id text, score real, said jsonb)
      WHERE d.id = v.id`)
  }
  return changed.size
}

// The titles of one kind that the list or a source names, or that have Tamil audio, whose check is
// stored but which are not in the library yet: they scored too low before that was known
async function addListedTitles({ mediaType, limit, syncTitle, log }) {
  const rows = await db.select({ id: dubDetections.id, tmdb_id: dubDetections.tmdb_id }).from(dubDetections)
    .where(and(
      eq(dubDetections.media_type, mediaType),
      gte(dubDetections.score, dubLevels(mediaType).more),
      sql`(${dubDetections.signals}->>'listed_dub' = 'true' OR ${dubDetections.signals} ?| ARRAY['stated_dub', 'audio_tamil'])`,
      sql`NOT EXISTS (SELECT 1 FROM titles t WHERE t.id = ${dubDetections.id})`,
    ))
    .limit(limit)
  let added = 0
  let failsInARow = 0
  for (const row of rows) {
    try {
      if (await syncTitle(row.tmdb_id)) added++
      failsInARow = 0
    } catch (error) {
      log.warn?.(`[dubs] adding ${row.id} failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP) break
    }
  }
  return added
}

function remakeCheckEnabled() {
  return String(process.env.DUB_REMAKE_CHECK || 'on').toLowerCase() !== 'off'
}

// Whether a film's signals call for a remake check: an Indian film that would be shown
function needsRemakeCheck(signals, score) {
  return INDIAN_LANGUAGES.has(signals.original_language) && score >= dubLevels('movie').more
}

// Adds tamil_remake ({ tmdb_id, title } or false) to a film's signals. On a failure the
// signals are returned unchanged, so the check is tried again on a later run. After
// FAILS_BEFORE_STOP failures in a row (Wikimedia or TMDB out of reach) the run makes no more
// remake checks (guard.stopped): the films left keep their signals and wait for a later run.
function remakeGuard() {
  return { inARow: 0, stopped: false }
}

async function withRemakeCheck(film, signals, findRemake, log, stats, guard = remakeGuard()) {
  if (guard.stopped) {
    stats.remake_skipped = (stats.remake_skipped ?? 0) + 1
    return signals
  }
  try {
    const remake = await findRemake({ id: film.id, title: film.title, original_title: film.original_title, release_date: film.release_date })
    guard.inARow = 0
    stats.remake_checks++
    if (remake) stats.remakes++
    return { ...signals, tamil_remake: remake || false }
  } catch (error) {
    stats.remake_failures++
    log.warn?.(`[dubs] remake check for movie ${film.id} failed: ${error.message}`)
    guard.inARow++
    if (guard.inARow >= FAILS_BEFORE_STOP) {
      guard.stopped = true
      log.warn?.(`[dubs] remake checks stopped: ${FAILS_BEFORE_STOP} in a row failed`)
    }
    return signals
  }
}

// Remake check for stored film detections made before it existed (or whose check failed)
async function backfillRemakeChecks({ findRemake, limit, log = console, stats, guard = remakeGuard() }) {
  if (limit <= 0) return
  const rows = await db.select({
    id: dubDetections.id, tmdb_id: dubDetections.tmdb_id, signals: dubDetections.signals,
    title: titles.title, original_title: titles.original_title, release_date: titles.release_date,
  })
    .from(dubDetections)
    .innerJoin(titles, eq(titles.id, dubDetections.id))
    .where(and(
      eq(dubDetections.media_type, 'movie'),
      gte(dubDetections.score, dubLevels('movie').more),
      inArray(sql`${dubDetections.signals}->>'original_language'`, [...INDIAN_LANGUAGES]),
      sql`NOT (${dubDetections.signals} ? 'tamil_remake')`,
    ))
    .orderBy(sql`${dubDetections.score} DESC`)
    .limit(limit)
  for (const [index, row] of rows.entries()) {
    if (guard.stopped) {
      stats.remake_skipped = (stats.remake_skipped ?? 0) + rows.length - index
      break
    }
    const signals = await withRemakeCheck({ ...row, id: row.tmdb_id }, row.signals, findRemake, log, stats, guard)
    if (!('tamil_remake' in signals)) continue
    await db.update(dubDetections).set({ signals, score: scoreDubSignals(signals) }).where(eq(dubDetections.id, row.id))
  }
}

// Scores one title outside the daily run: a foreign title opened for the first time (found
// through search, a recommendation or an MDBList list) is judged right away, so a dub gets its
// label and joins search as a dub without waiting for the next run. An Indian film that would
// be shown gets its remake check, and an Indian title has its Wikipedia article read (also one
// the daily run scored but hasn't read yet). Returns the score, or null when there was nothing
// to do: already checked, Tamil, or unknown to TMDB.
export async function detectTitleDub(mediaType, tmdbId, { client = tmdbClient, findRemake, findArticles = wikipediaArticles, findDub = wikipediaTamilDub, wikipedia = wikipediaCheckEnabled(), log = console } = {}) {
  const id = titleId(mediaType, tmdbId)
  // Adds what the title's Wikipedia article says; on a failure the daily run reads it later
  const readWikipedia = async (signals) => {
    if (!wikipedia || !INDIAN_LANGUAGES.has(signals.original_language) || signals.tamil_remake || signals.adult) return null
    try {
      // one at a time across everyone opening titles; null: skipped, the daily run reads it
      return await wikimediaForOpening(async () => {
        const article = (await findArticles([tmdbId], mediaType)).get(tmdbId)
        const sentence = article ? await findDub(article) : null
        return { wikipedia_tamil_dub: Boolean(sentence), wikipedia_checked: isoDate() }
      })
    } catch (error) {
      log.warn?.(`[dubs] Wikipedia check for ${mediaType === 'tv' ? 'series' : 'movie'} ${tmdbId} failed: ${error.message}`)
      return null
    }
  }
  const score = (signals) => scoreOf(mediaType, signals)

  // Its check, when there is one, and what the list and the named sources say, in one read
  const { rows: [known] } = await db.execute(sql`SELECT EXISTS (SELECT 1 FROM ${dubDetections} WHERE id = ${id}) AS checked,
    (SELECT signals FROM ${dubDetections} WHERE id = ${id}) AS signals, ${listedColumn(mediaType, tmdbId)} AS listed, ${statedColumn} AS stated`)
  if (known.checked) {
    if (!known.signals || 'wikipedia_checked' in known.signals) return null
    const read = await readWikipedia(known.signals)
    if (!read) return null
    const signals = { ...known.signals, ...read }
    await db.update(dubDetections).set({ signals, score: score(signals) }).where(eq(dubDetections.id, id))
    return score(signals)
  }

  const details = mediaType === 'tv' ? await client.getSeriesDubDetails(tmdbId) : await client.getMovieDubDetails(tmdbId)
  if (!details || details.original_language === 'ta') return null
  let signals = mediaType === 'tv' ? extractTvDubSignals(details) : extractDubSignals(details)
  signals = { ...signals, ...storedListedSignal(mediaType, known.listed), ...storedStatedSignal(mediaType, tmdbId, known.stated) }
  // Both checks at once: the page that opened the title is waiting
  const reading = readWikipedia(signals)
  const remake = findRemake === undefined ? (remakeCheckEnabled() ? (film) => findTamilRemake(film, { client }) : null) : findRemake
  if (mediaType === 'movie' && remake && needsRemakeCheck(signals, score(signals))) {
    signals = await withRemakeCheck({ ...details, id: tmdbId }, signals, remake, log, { remake_checks: 0, remakes: 0, remake_failures: 0 })
  }
  signals = { ...signals, ...(await reading) }
  return saveDetection(mediaType, tmdbId, signals)
}

function wikipediaCheckEnabled() {
  return String(process.env.DUB_WIKIPEDIA || 'on').toLowerCase() !== 'off'
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Reads the Wikipedia articles of checked titles not read yet (or read long ago without
// finding a dub), Indian titles first, then by score. Titles that aren't Tamil remakes or
// adult only. A title the check lifts to the lowest level is added to the titles table.
// Failures leave the title unread, so a later run tries again.
export async function checkWikipediaDubs({
  limit,
  findArticles = wikipediaArticles,
  findDub = wikipediaTamilDub,
  syncTitle,
  syncSeries,
  pauseMs = wikimediaPauseMs(WIKIPEDIA_PAUSE_MS),
  busyWaitMs,
  log = console,
}) {
  const stats = { wikipedia_checks: 0, wikipedia_dubs: 0, wikipedia_failures: 0 }
  if (limit <= 0) return stats
  const recheckBefore = isoDateInDays(-WIKIPEDIA_RECHECK_DAYS)
  const rows = await db.select({ id: dubDetections.id, tmdb_id: dubDetections.tmdb_id, media_type: dubDetections.media_type, signals: dubDetections.signals })
    .from(dubDetections)
    .where(and(
      sql`COALESCE(${dubDetections.signals}->>'tamil_remake', 'false') = 'false'`,
      sql`COALESCE(${dubDetections.signals}->>'adult', 'false') = 'false'`,
      sql`(NOT (${dubDetections.signals} ? 'wikipedia_checked') OR (${dubDetections.signals}->>'wikipedia_tamil_dub' = 'false' AND ${dubDetections.signals}->>'wikipedia_checked' < ${recheckBefore}))`,
    ))
    .orderBy(
      sql`CASE WHEN ${dubDetections.signals}->>'original_language' IN (${sql.join([...INDIAN_LANGUAGES].map((code) => sql`${code}`), sql`, `)}) THEN 0 ELSE 1 END`,
      sql`${dubDetections.score} DESC`,
    )
    .limit(limit)

  const ask = busyRetries({ busyWaitMs })
  for (const mediaType of ['movie', 'tv']) {
    const batch = rows.filter((row) => row.media_type === mediaType)
    if (batch.length === 0) continue
    let articles
    try {
      articles = await findArticles(batch.map((row) => row.tmdb_id), mediaType)
    } catch (error) {
      stats.wikipedia_failures += batch.length
      log.warn?.(`[dubs] Wikipedia articles for ${batch.length} ${mediaType === 'tv' ? 'series' : 'films'} unavailable: ${error.message}`)
      if (error instanceof WikimediaBusyError) break
      continue
    }
    for (const row of batch) {
      const article = articles.get(row.tmdb_id)
      let sentence = null
      if (article) {
        try {
          sentence = await ask(() => findDub(article))
          if (pauseMs) await sleep(pauseMs)
        } catch (error) {
          if (error.stopJob) {
            log.warn?.('[dubs] Wikipedia keeps asking us to slow down; the rest waits for the next run')
            stats.wikipedia_failures += rows.length - stats.wikipedia_checks - stats.wikipedia_failures
            return stats
          }
          stats.wikipedia_failures++
          log.warn?.(`[dubs] Wikipedia check for ${mediaType === 'tv' ? 'series' : 'movie'} ${row.tmdb_id} failed: ${error.message}`)
          continue
        }
      }
      const signals = { ...row.signals, wikipedia_tamil_dub: Boolean(sentence), wikipedia_checked: isoDate() }
      const score = scoreDubSignals(mediaType === 'tv' ? { ...signals, media_type: 'tv' } : signals)
      await db.update(dubDetections).set({ signals, score }).where(eq(dubDetections.id, row.id))
      stats.wikipedia_checks++
      if (!sentence) continue
      stats.wikipedia_dubs++
      if (score >= dubLevels(mediaType).more) {
        const existing = await db.select({ id: titles.id }).from(titles).where(eq(titles.id, row.id)).limit(1)
        if (existing.length === 0) {
          try {
            await (mediaType === 'tv' ? syncSeries : syncTitle)(row.tmdb_id)
          } catch (error) {
            log.warn?.(`[dubs] adding ${row.id} failed: ${errorMessage(error)}`)
          }
        }
      }
    }
  }
  return stats
}

export async function detectTamilDubs({
  client = tmdbClient,
  syncTitle = (tmdbId) => TMDBService.syncMovie(tmdbId),
  syncSeries = (tmdbId) => TMDBService.syncSeries(tmdbId),
  maxChecks = envInt('DUB_DETECT_MAX_CHECKS', 250, 1, 5000),
  maxSeriesChecks = envInt('DUB_DETECT_MAX_SERIES_CHECKS', 150, 0, 5000),
  recheckDays = envInt('DUB_RECHECK_DAYS', 30, 1, 365),
  remakeBackfill = envInt('DUB_REMAKE_BACKFILL', 100, 0, 5000),
  findRemake = remakeCheckEnabled() ? (film) => findTamilRemake(film, { client }) : null,
  wikipediaPerRun = wikipediaCheckEnabled() ? envInt('DUB_WIKIPEDIA_PER_RUN', 100, 0, 5000) : 0,
  wikipediaOptions = {},
  dubList = dubListEnabled(),
  listLookups = envInt('DUB_LIST_LOOKUPS', 1000, 0, 10000),
  readList,
  readAnime,
  checked,
  audio = {},
  audioPages = {},
  log = console,
} = {}) {
  const rescored = await rescoreStaleDetections()
  const outage = { stopped: false }
  const shared = { recheckDays, log, outage }
  // remake_skipped: checks not made after failures in a row (they wait for a later run)
  const remakeStats = { remake_checks: 0, remakes: 0, remake_failures: 0, remake_skipped: 0 }
  const guard = remakeGuard()
  const refineFilm = findRemake
    ? (details, signals, score) => (needsRemakeCheck(signals, score) ? withRemakeCheck(details, signals, findRemake, log, remakeStats, guard) : signals)
    : null
  const noDiscovery = { ids: [], lists: 0, incomplete: 0, failed: 0, unread: 0 }
  // The list of Tamil dubs comes first: the titles are scored with what it says. When it was
  // never read (list null, though it is on), what is stored stays as it is.
  const { list, stats: listStats } = dubList
    ? await updateDubList({ client, readList, limit: listLookups, log })
    : { list: null, stats: { list_problem: null } }
  const { stated, stats: statedStats } = dubList
    ? await updateStatedDubs({ client, readAnime, checked, log })
    : { stated: null, stats: { anime_problem: null } }
  const sourcesOf = (mediaType, tmdbId) => ({ ...listedSignal(list, mediaType, tmdbId), ...statedSignal(stated, mediaType, tmdbId) })
  listStats.list_changed = await applyDubSources({
    listed: list || !dubList ? (mediaType, tmdbId) => listedSignal(list, mediaType, tmdbId) : null,
    stated: (mediaType, tmdbId) => statedSignal(stated, mediaType, tmdbId),
  })
  const statedIds = (mediaType) => [...(stated ?? [])].filter(([id, signal]) => signal.stated_dub && id.startsWith(`${mediaType}_`)).map(([id]) => Number(id.split('_').at(-1)))
  // Indian films and series with Tamil audio on a streaming service in India: checked and added
  // like the titles the list names
  const { found: streaming, stats: streamingStats } = await findStreamingDubs({ series: maxSeriesChecks > 0, log, ...audioPages })
  const streamingSignal = (mediaType, tmdbId) => (streaming[mediaType].has(tmdbId) ? { audio_tamil: streaming[mediaType].get(tmdbId), audio_checked: isoDate() } : {})
  const film = {
    mediaType: 'movie',
    fetchDetails: (id) => client.getMovieDubDetails(id),
    extractSignals: (details, tmdbId) => ({ ...extractDubSignals(details), ...sourcesOf('movie', tmdbId), ...streamingSignal('movie', tmdbId) }),
    refineSignals: refineFilm,
    syncTitle,
  }
  const show = {
    mediaType: 'tv',
    fetchDetails: (id) => client.getSeriesDubDetails(id),
    extractSignals: (details, tmdbId) => ({ ...extractTvDubSignals(details), ...sourcesOf('tv', tmdbId), ...streamingSignal('tv', tmdbId) }),
    syncTitle: syncSeries,
  }
  // The titles of one kind that the list or a source names, with a budget of their own: those
  // never checked are checked, and those checked before are added to the library when they are
  // not in it
  const checkListed = async (kind, candidates, limit, stats) => {
    if (!candidates?.length) return
    const listed = await checkCandidates({ ...shared, ...kind, candidates, maxChecks: limit, recheckDays: REFRESH_AFTER_DAYS })
    for (const key of ['due', 'checked', 'added_titles', 'likely_dubs', 'failed', 'stopped']) stats[key] += listed[key]
    if (!outage.stopped) stats.added_titles += await addListedTitles({ mediaType: kind.mediaType, limit, syncTitle: kind.syncTitle, log })
  }

  const movieDiscovery = await discoverDubCandidates(client, { log })

  const movies = await checkCandidates({ ...shared, ...film, candidates: movieDiscovery.ids, maxChecks })
  await checkListed(film, [...new Set([...streaming.movie.keys(), ...statedIds('movie'), ...(list?.knownFilms ?? [])])], maxChecks, movies)
  if (findRemake) await backfillRemakeChecks({ findRemake, limit: remakeBackfill, log, stats: remakeStats, guard })
  const seriesDiscovery = maxSeriesChecks > 0 ? await discoverSeriesDubCandidates(client, { log }) : noDiscovery
  const series = maxSeriesChecks > 0
    ? await checkCandidates({ ...shared, ...show, candidates: seriesDiscovery.ids, maxChecks: maxSeriesChecks })
    : { discovered: 0, due: 0, checked: 0, added_titles: 0, likely_dubs: 0, failed: 0, stopped: 0 }
  if (maxSeriesChecks > 0) await checkListed(show, [...new Set([...streaming.tv.keys(), ...statedIds('tv'), ...(list?.series ?? [])])], maxSeriesChecks, series)

  // Checks no discovery brought back, made again before they get too old to keep
  const rechecks = { checked: 0, failed: 0, stopped: 0 }
  for (const kind of [film, show]) {
    const candidates = await oldDetectionIds(kind.mediaType)
    if (candidates.length === 0) continue
    const result = await checkCandidates({ ...kind, candidates, maxChecks: candidates.length, recheckDays: REFRESH_AFTER_DAYS, log, outage })
    rechecks.checked += result.checked
    rechecks.failed += result.failed
    rechecks.stopped += result.stopped
  }

  const wikipedia = await checkWikipediaDubs({ limit: wikipediaPerRun, syncTitle, syncSeries, log, ...wikipediaOptions })
  const streamingAudio = await checkStreamingAudio({ log, ...audio })
  await applyDubCorrections()

  const due = movies.due + series.due
  const sum = (key) => movies[key] + series[key]
  const stats = {
    rescored,
    discovered: sum('discovered'),
    checked: sum('checked') + rechecks.checked,
    added_titles: sum('added_titles'),
    likely_dubs: sum('likely_dubs'),
    failed: sum('failed') + rechecks.failed,
    // due checks not made because the run stopped after failures in a row
    stopped: sum('stopped') + rechecks.stopped,
    old_rechecked: rechecks.checked,
    // TMDB discovery lists read (incomplete: of those, read in part), failed and not asked for
    // after failures in a row
    discovery_lists: movieDiscovery.lists + seriesDiscovery.lists,
    discovery_incomplete: movieDiscovery.incomplete + seriesDiscovery.incomplete,
    discovery_failed: movieDiscovery.failed + seriesDiscovery.failed,
    discovery_unread: movieDiscovery.unread + seriesDiscovery.unread,
    ...remakeStats,
    remake_stopped: guard.stopped,
    ...listStats,
    ...statedStats,
    ...wikipedia,
    ...streamingStats,
    ...streamingAudio,
    movies,
    series,
  }
  if (due > 0 && stats.failed === due) throw new Error(`every dub check failed (${stats.failed})`)
  if (stats.discovery_lists === 0 && stats.discovery_failed > 0 && stats.checked === 0) {
    throw new Error(`dub discovery failed: no TMDB list could be read (${stats.discovery_failed} failed) and no check was made`)
  }
  if (outage.stopped && stats.checked === 0) throw new Error(`dub checks stopped: ${FAILS_BEFORE_STOP} in a row failed and none succeeded (${stats.failed} failed)`)
  const line = (label, s) => `${label}: ${s.discovered} candidates, ${s.checked} checked, ${s.likely_dubs} likely dubs, ${s.added_titles} added, ${s.failed} failed${s.stopped ? `, ${s.stopped} left after failures in a row` : ''}`
  log.log?.(`[dubs] ${line('films', movies)} | ${line('series', series)} | ${remakeStats.remake_checks} remake checks, ${remakeStats.remakes} Tamil remakes, ${remakeStats.remake_failures} failed${guard.stopped ? `, ${remakeStats.remake_skipped} left after failures in a row` : ''} | Wikipedia: ${wikipedia.wikipedia_checks} read, ${wikipedia.wikipedia_dubs} state a Tamil dub, ${wikipedia.wikipedia_failures} failed${list ? ` | list of Tamil dubs: ${list.films.size} films and ${list.series.size} series, ${listStats.list_lookups} titles looked up, ${listStats.list_left} left, ${listStats.list_changed} checks changed` : ''}${stated ? ` | ${statedIds('movie').length + statedIds('tv').length} dubs stated by other sources, ${statedStats.anime_found} of AniLumi's ${statedStats.anime_dubs} anime found` : ''}${streamingStats.audio_pages ? ` | streaming services: ${streamingStats.audio_pages} pages read, ${streamingStats.audio_films} films and ${streamingStats.audio_series} series with Tamil audio` : ''}${streamingAudio.audio_checks ? ` | streaming audio: ${streamingAudio.audio_checks} titles asked about, ${streamingAudio.audio_dubs} with Tamil` : ''} | ${rechecks.checked} old checks made again${rechecks.failed ? `, ${rechecks.failed} failed` : ''} | ${rescored} rescored`)
  return stats
}
