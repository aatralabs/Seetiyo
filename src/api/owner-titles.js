// The library as the owner page shows it: every stored title, found by name, kind, language and
// year (ownerTitles); everything stored about one of them (ownerTitle); what visitors said of the
// answers on the page "Dub check" (ownerReports); and the owner's corrections to it
// (correctTitle; src/db/corrections.js says how they are kept).
import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { allCorrections, deleteCorrection, dubKey, hideKey, remakeKey, saveCorrection } from '../db/corrections.js'
import { catalogResults, titles } from '../db/schema.js'
import { forgetDubReports } from '../catalog/dub-check.js'
import { ALL_CATALOGS, dubLabel } from '../catalog/engine.js'
import { titleStreamingLine } from '../catalog/streaming.js'
import { explainDub, recordDubChanges, shownSql } from '../language/dub-changes.js'
import { applyDubCorrections } from '../language/dub-detector.js'
import { languageName } from '../language/remake-links.js'
import { dubEstimate, dubThresholds, INDIAN_LANGUAGES } from '../language/dub-signals.js'
import { errorMessage } from '../db/health.js'
import { renewSharedVersion } from '../db/shared-version.js'
import { isoDate } from '../helpers.js'
import { edgeCaching, purgeTags } from '../runtime.js'
import { EDGE_TAGS } from '../worker/edge-tags.js'
import TMDBService from '../tmdb/service.js'

const PAGE_SIZE = 40
const TITLE_ID = /^(movie|tv)_tmdb_(\d{1,10})$/
const rowsOf = async (query) => (await db.execute(query)).rows
const yearOf = (date) => Number((date || '').slice(0, 4)) || null

const REMADE = sql`(t.media_type = 'movie' AND EXISTS (SELECT 1 FROM remake_links r WHERE r.original_tmdb_id = t.tmdb_id OR r.remake_tmdb_id = t.tmdb_id))`
// 'Remake' of another film, 'Remade' as one, or null
const REMAKE_KIND = sql`(CASE WHEN t.media_type <> 'movie' THEN NULL
  WHEN EXISTS (SELECT 1 FROM remake_links r WHERE r.remake_tmdb_id = t.tmdb_id) THEN 'Remake'
  WHEN EXISTS (SELECT 1 FROM remake_links r WHERE r.original_tmdb_id = t.tmdb_id) THEN 'Remade' END)`
// The evidence a dub can rest on, strongest first (scoreWithWeights in dub-signals.js)
const said = (key) => sql`d.signals->>${key} = 'true'`
const tmdbSign = sql`(${sql.join(['tamil_release', 'spoken_tamil', 'tamil_overview'].map(said), sql` OR `)})`
const EVIDENCE = [said('owner_dub'), said('listed_dub'), sql`d.signals ?| ARRAY['stated_dub', 'audio_tamil']`, said('wikipedia_tamil_dub'), tmdbSign]
// Shown, on this evidence and none stronger (none at all for the estimate alone)
const restsOn = (shown, n) => sql`(${shown} AND ${sql.join([...EVIDENCE.slice(0, n).map((one) => sql`(${one}) IS NOT TRUE`), ...(n < EVIDENCE.length ? [EVIDENCE[n]] : [])], sql` AND `)})`
// The kinds of titles the list can show. A dub counts under the strongest thing that says so.
const KINDS = {
  all: () => sql`true`,
  tamil: () => sql`t.tmdb_language = 'ta'`,
  dubs: (shown) => shown,
  mine: (shown) => restsOn(shown, 0),
  listed: (shown) => restsOn(shown, 1),
  stated: (shown) => restsOn(shown, 2),
  wikipedia: (shown) => restsOn(shown, 3),
  tmdb: (shown) => restsOn(shown, 4),
  estimated: (shown) => restsOn(shown, 5),
  remakes: () => REMADE,
  other: (shown) => sql`(t.tmdb_language IS DISTINCT FROM 'ta' AND ${shown} IS NOT TRUE)`,
}
const SORTS = {
  added: sql`t.created_at DESC NULLS LAST`,
  updated: sql`t.updated_at DESC NULLS LAST`,
  popular: sql`t.popularity DESC NULLS LAST`,
  released: sql`NULLIF(t.release_date, '') DESC NULLS LAST`,
  name: sql`t.title ASC`,
}

// In a few words, what a title is here: the same as its details page says, only shorter
function inShort(row, answer) {
  if (row.tmdb_language === 'ta') return 'Tamil original'
  if (answer.unreleased) return 'A dub once it is out'
  if (!answer.shown) return row.signals ? 'Not a dub' : 'Not checked'
  const estimate = () => Math.round(dubEstimate(row.media_type === 'tv' ? { ...row.signals, media_type: 'tv' } : row.signals).estimate * 100)
  const named = { [row.signals.audio_tamil]: `Dub, on ${row.signals.audio_tamil}`, [row.signals.stated_dub]: `Dub, by ${row.signals.stated_dub}` }
  return { ...named, You: 'Dub, by you', 'Public list': 'Dub, in the list', Wikipedia: 'Dub, on Wikipedia', TMDB: 'Dub, Tamil on TMDB' }[answer.source] || `Dub, estimated ${estimate()}%`
}

// { titles: [{ id, title, year, media_type, language, poster, kind, remake, added }], total, more,
// languages: [{ code, titles }] (with the first page only) }
export async function ownerTitles({ q, type, kind, language, year, sort, offset } = {}) {
  const text = String(q ?? '').trim().slice(0, 100)
  const shown = shownSql(dubThresholds())
  const where = [(Object.hasOwn(KINDS, kind) ? KINDS[kind] : KINDS.all)(shown)]
  if (/^tt\d{5,12}$/.test(text)) where.push(sql`t.imdb_id = ${text}`)
  else if (text) where.push(sql`t.search_key LIKE '%' || search_fold(${text}) || '%' AND search_fold(${text}) <> ''`)
  if (type === 'movie' || type === 'tv') where.push(sql`t.media_type = ${type}`)
  if (/^[a-z]{2}$/.test(language ?? '')) where.push(sql`t.tmdb_language = ${language}`)
  if (/^\d{4}$/.test(year ?? '')) where.push(sql`t.release_date LIKE ${`${year}-%`}`)
  const from = Number.isInteger(offset) && offset > 0 ? Math.min(offset, 100_000) : 0
  const matching = sql`FROM titles t LEFT JOIN dub_detections d ON d.id = t.id WHERE ${sql.join(where, sql` AND `)}`
  const [rows, [{ total }], languages] = await Promise.all([
    rowsOf(sql`SELECT t.id, t.tmdb_id, t.title, t.release_date, t.media_type, t.tmdb_language, t.is_adult, t.poster_path,
        (t.created_at AT TIME ZONE 'UTC') AS added, d.score, d.signals, ${REMAKE_KIND} AS remake
      ${matching} ORDER BY ${Object.hasOwn(SORTS, sort) ? SORTS[sort] : SORTS.added}, t.id LIMIT ${PAGE_SIZE} OFFSET ${from}`),
    rowsOf(sql`SELECT count(*)::int AS total ${matching}`),
    from ? null : rowsOf(sql`SELECT tmdb_language AS code, count(*)::int AS titles FROM titles WHERE tmdb_language IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`),
  ])
  return {
    titles: rows.map((row) => ({
      id: row.id, title: row.title, year: yearOf(row.release_date), media_type: row.media_type, language: row.tmdb_language, poster: row.poster_path,
      kind: inShort(row, explainDub(row.media_type, row, row.signals ? row : null)), remake: row.remake, added: row.added,
    })),
    total,
    more: from + rows.length < total,
    ...(languages ? { languages } : {}),
  }
}

// Everything stored about one title, or null when it is not in the library. stored: the rows of
// each table as they are (a series' episodes: how many, and the last three).
export async function ownerTitle(id) {
  if (!TITLE_ID.test(String(id))) return null
  const [title] = await rowsOf(sql`SELECT * FROM titles WHERE id = ${id}`)
  if (!title) return null
  const film = title.media_type === 'movie'
  const [people, streaming, streamingText, translations, [language], rows, lists, [check], remakes, [remakeCheck], [details], [fill], changes, made] = await Promise.all([
    rowsOf(sql`SELECT p.id, p.name, tp.role, tp.position, p.known_for, p.birthday FROM title_people tp JOIN people p ON p.id = tp.person_id WHERE tp.title_id = ${id} ORDER BY tp.role, tp.position`),
    rowsOf(sql`SELECT * FROM title_streaming WHERE title_id = ${id}`),
    titleStreamingLine(id),
    rowsOf(sql`SELECT * FROM title_translations WHERE title_id = ${id}`),
    rowsOf(sql`SELECT * FROM language_classifications WHERE title_id = ${id}`),
    rowsOf(sql`SELECT catalog_id, position, fetched_at FROM catalog_results WHERE title_id = ${id} ORDER BY position`),
    rowsOf(sql`SELECT source, rank FROM title_source_rankings WHERE title_id = ${id}`),
    rowsOf(sql`SELECT * FROM dub_detections WHERE id = ${id}`),
    film ? rowsOf(sql`SELECT * FROM remake_links WHERE original_tmdb_id = ${title.tmdb_id} OR remake_tmdb_id = ${title.tmdb_id} ORDER BY remake_year, original_year`) : [],
    film ? rowsOf(sql`SELECT * FROM remake_checks WHERE tmdb_id = ${title.tmdb_id}`) : [],
    rowsOf(sql`SELECT extras, extras_fetched_at, extras_fresh_until, videos_fetched_at, videos_fresh_until,
      CASE WHEN jsonb_typeof(videos) = 'array' THEN jsonb_array_length(videos) END AS episodes,
      CASE WHEN jsonb_typeof(videos) = 'array' THEN jsonb_path_query_array(videos, '$[last - 2 to last]') END AS last_episodes
      FROM title_details WHERE title_id = ${id}`),
    rowsOf(sql`SELECT * FROM details_fills WHERE title_id = ${id}`),
    rowsOf(sql`SELECT shown, source, reason, changed_at FROM dub_changes WHERE title_id = ${id} ORDER BY changed_at DESC LIMIT 20`),
    allCorrections(),
  ])
  const answer = explainDub(title.media_type, title, check ?? null)
  const names = new Map(ALL_CATALOGS.map((catalog) => [catalog.id, catalog.name]))
  const signals = check && (film ? check.signals : { ...check.signals, media_type: 'tv' })
  const tamilRemake = check?.signals.tamil_remake
  return {
    id,
    title: { ...title, search_key: undefined, genres: JSON.parse(title.genres || '[]') },
    dub: {
      ...answer,
      kind: inShort({ ...title, ...check }, answer),
      line: dubLabel(title, check ?? null),
      score: check?.score ?? null,
      estimate: signals && !signals.unchecked ? dubEstimate(signals).estimate : null,
      checked_at: check?.checked_at ?? null,
      wikipedia_read: check?.signals.wikipedia_checked ?? null,
    },
    remakes: [
      ...remakes.map((pair) => ({ original: { id: pair.original_tmdb_id, title: pair.original_title, year: pair.original_year, language: languageName(pair.original_language) }, remake: { id: pair.remake_tmdb_id, title: pair.remake_title, year: pair.remake_year, language: languageName(pair.remake_language) }, found_at: pair.created_at })),
      // found while its dub was checked, and not (yet) among the pairs
      ...(tamilRemake && !remakes.some((pair) => pair.remake_tmdb_id === tamilRemake.tmdb_id)
        ? [{ original: { id: title.tmdb_id, title: title.title, year: yearOf(title.release_date), language: languageName(title.tmdb_language) }, remake: { id: tamilRemake.tmdb_id, title: tamilRemake.title, year: null, language: 'Tamil' }, found_at: check.checked_at }]
        : []),
    ],
    remakes_checked_at: remakeCheck?.checked_at ?? null,
    // only films in Indian languages are looked up (src/language/remake-job.js)
    remakes_due: title.tmdb_language === 'ta' || INDIAN_LANGUAGES.has(title.tmdb_language),
    people,
    streaming: streamingText,
    rows: rows.map((row) => ({ name: names.get(row.catalog_id) || row.catalog_id, position: row.position })),
    changes,
    corrections: correctionsOf(made, title),
    stored: { titles: title, language_classifications: language, dub_detections: check, remake_links: remakes, remake_checks: remakeCheck, title_streaming: streaming[0], title_translations: translations, title_details: details, details_fills: fill, catalog_results: rows, title_source_rankings: lists, title_people: people },
  }
}

const correctionsOf = (made, title) => [...made.values()].filter((row) => row.title_id === title.id
  || (title.media_type === 'movie' && row.id.startsWith('remake:') && row.id.split(':').includes(String(title.tmdb_id))))

// Every correction, newest first
export const ownerCorrections = async () => [...(await allCorrections()).values()].sort((a, b) => b.made_at - a.made_at)

// What visitors said is wrong on the page "Dub check" (dub_reports), the last first, each with
// what the title is here now: [{ title_id, title, year, media_type, says, count, last_at, kind }].
// dismiss: a title's id, whose reports are dropped first.
const REPORTS_AT_MOST = 100
export async function ownerReports({ dismiss } = {}) {
  if (dismiss !== undefined) await forgetDubReports(String(dismiss))
  const rows = await rowsOf(sql`SELECT r.title_id, r.says, r.count, r.last_at, t.title, t.release_date, t.media_type, t.tmdb_language, t.is_adult, d.score, d.signals
    FROM dub_reports r JOIN titles t ON t.id = r.title_id LEFT JOIN dub_detections d ON d.id = r.title_id
    ORDER BY r.last_at DESC, r.id LIMIT ${REPORTS_AT_MOST}`)
  return rows.map((row) => ({
    title_id: row.title_id, title: row.title, year: yearOf(row.release_date), media_type: row.media_type, says: row.says, count: row.count, last_at: row.last_at,
    kind: inShort(row, explainDub(row.media_type, row, row.signals ? row : null)),
  }))
}

// A correction changed what the apps get: the cache in front of the server forgets its answers.
// The correction itself is made by then, so a failure is only said.
async function forgetAnswers() {
  try {
    if (edgeCaching()) await renewSharedVersion() // first what links share (src/db/shared-version.js)
    await purgeTags([EDGE_TAGS.rows, EDGE_TAGS.details, EDGE_TAGS.collections])
    return ''
  } catch (error) {
    console.warn(`[owner] the cache was not cleared after a correction: ${errorMessage(error)}`)
    return ' Apps may show the old answer for a few hours more.'
  }
}

// After a dub was corrected or its correction taken back: its check, the rows, and what changed
async function dubCorrected(id) {
  await applyDubCorrections()
  // Out of every row until the next update builds them anew: a row built before may hold it as a dub
  await db.delete(catalogResults).where(eq(catalogResults.title_id, id))
  await recordDubChanges()
}

// One correction: { message }, or { error } when it can't be made. action: 'dub', 'not-dub',
// 'not-remake' (with remake: { original, remake }, TMDB ids), 'hide', 'refresh' (fetch the title
// from TMDB again), or 'undo' (with correction: its id).
export async function correctTitle({ id, action, remake, correction } = {}) {
  if (action === 'undo') return undo(String(correction ?? ''))
  const [, mediaType, number] = TITLE_ID.exec(String(id)) || []
  const [title] = mediaType ? await db.select().from(titles).where(eq(titles.id, id)).limit(1) : []
  if (!title) return { error: 'That title is not in the library.' }
  const named = { title_id: id, title: title.title }

  if (action === 'dub' || action === 'not-dub') {
    if (title.tmdb_language === 'ta') return { error: 'It is a Tamil original, not a dub.' }
    const value = action === 'dub'
    if (value && title.is_adult) return { error: 'It is marked adult, and those are never shown as dubs.' }
    await saveCorrection({ ...named, id: dubKey(id), value })
    await forgetDubReports(id) // what visitors said of it is settled
    await dubCorrected(id)
    const later = await forgetAnswers()
    if (!value) return { message: `It is no longer a dub.${later}` }
    if (!title.release_date || title.release_date > isoDate()) return { message: `Noted. It is shown as a dub from its release on.${later}` }
    return { message: `It is a dub now. Search and its details page show it at once, the rows from the next update.${later}` }
  }
  if (action === 'not-remake') {
    const [original, other] = [Number(remake?.original), Number(remake?.remake)]
    if (![original, other].includes(title.tmdb_id) || !(original > 0) || !(other > 0) || mediaType !== 'movie') return { error: 'That is not one of its remakes.' }
    const [pair] = await rowsOf(sql`DELETE FROM remake_links WHERE original_tmdb_id = ${original} AND remake_tmdb_id = ${other} RETURNING original_title, remake_title`)
    await saveCorrection({ id: remakeKey(original, other), title_id: `movie_tmdb_${original}`, title: pair ? `${pair.original_title} and ${pair.remake_title}` : title.title })
    await applyDubCorrections()
    await recordDubChanges()
    return { message: `They are no longer linked.${await forgetAnswers()}` }
  }
  if (action === 'hide') {
    await saveCorrection({ ...named, id: hideKey(id) })
    // its people, services, rows and details go with it
    await db.delete(titles).where(eq(titles.id, id))
    TMDBService.forgetTitle(mediaType, Number(number))
    await recordDubChanges()
    return { message: `Hidden from every row, list and search.${await forgetAnswers()}`, gone: true }
  }
  if (action === 'refresh') {
    try {
      if (!await TMDBService.refreshTitle(Number(number), mediaType)) return { error: 'TMDB has no such title any more, or this server has no TMDB key.' }
    } catch (error) {
      return { error: `TMDB could not be asked now: ${errorMessage(error)}` }
    }
    return { message: `Fetched from TMDB again.${await forgetAnswers()}` }
  }
  return { error: 'Unknown correction.' }
}

async function undo(id) {
  const row = await deleteCorrection(id)
  if (!row) return { error: 'That correction is already taken back.' }
  const [kind, first] = id.split(':')
  let message = 'Taken back.'
  if (kind === 'dub') await dubCorrected(row.title_id)
  if (kind === 'remake') {
    // looked up again by the next update, both ways it is found
    await db.execute(sql`DELETE FROM remake_checks WHERE tmdb_id IN (${Number(first)}, ${Number(id.split(':')[2])})`)
    await db.execute(sql`UPDATE dub_detections SET signals = signals - 'tamil_remake' WHERE id = ${row.title_id} AND signals->>'tamil_remake' = 'false'`)
    message = 'Taken back. The next updates look the remake up again.'
  }
  if (kind === 'hide') {
    const [, mediaType, number] = TITLE_ID.exec(row.title_id)
    TMDBService.forgetTitle(mediaType, Number(number))
    try {
      if (await TMDBService.syncTitle(mediaType, Number(number))) message = 'It is back. The rows show it from the next update.'
    } catch (error) {
      console.warn(`[owner] ${row.title_id} was not fetched again: ${errorMessage(error)}`)
      message = 'Taken back. TMDB could not be asked now: it comes back with an update, or when someone opens it.'
    }
    await recordDubChanges()
  }
  return { message: `${message}${await forgetAnswers()}` }
}
