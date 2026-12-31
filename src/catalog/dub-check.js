// What the page "Dub check" looks up (src/api/dub-check-page.js): the films and series that
// have a name (searchTitles), what is known about one of them (titleAnswer), and what visitors
// say is wrong (saveDubReport; the owner page lists it, src/api/owner-titles.js). The answers
// themselves: src/language/tamil-answer.js.
//
// A title we store is read from the database; one we don't is fetched from TMDB, stored and
// checked, as when someone opens its details page in an app.

import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { derivedValue } from '../db/derived.js'
import { hiddenKeys, hideKey, isHidden } from '../db/corrections.js'
import { dubDetections, dubReports, titles, titleStreaming } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { isoDate, titleId } from '../helpers.js'
import { detectTitleDub } from '../language/dub-detector.js'
import { tamilAnswer } from '../language/tamil-answer.js'
import { background } from '../runtime.js'
import TMDBService from '../tmdb/service.js'
import { searchFold, searchRelevanceSql } from './engine.js'
import { tmdbMatches } from './search-fallback.js'
import { streamingColumns, streamingLineOf } from './streaming.js'

const SHOWN = 24
const CHECK_WAIT_MS = 5000

const yearOf = (date) => Number((date || '').slice(0, 4)) || null
// A check that holds only a correction taken back, or was never made, says nothing
const checkOf = (row) => (row.signals && !(row.signals.unchecked && !('owner_dub' in row.signals)) ? { score: row.score, signals: row.signals } : null)
const shownTitle = (row) => ({
  id: titleId(row.media_type, row.tmdb_id), type: row.media_type, tmdb_id: row.tmdb_id, name: row.title, original_name: row.original_title,
  year: yearOf(row.release_date), language: row.tmdb_language, poster: row.poster_path, released: row.release_date || null, unreleased: !row.release_date || row.release_date > isoDate(),
})

// A name without what people leave out or write another way: "The Fast and the Furious" is
// "fast & furious", "Bāhubali" is "baahubali"
function loosely(name) {
  const words = String(name || '').replace(/&/g, ' and ').replace(/(?<![\p{L}\p{N}])(?:the|an?|and)(?![\p{L}\p{N}])/giu, ' ')
  return (searchFold(words) || searchFold(name)).replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u')
}

// Where the words of a name end, counted in its folded letters: [3, 9] for "The Matrix"
function wordEnds(name) {
  let end = 0
  return String(name || '').split(/[\s\p{P}\p{S}]+/u).map(searchFold).filter(Boolean).map((word) => (end += word.length))
}

// Whether a name holds what was typed only across a space that was not typed, and only a part of
// the word there: "them" in "The Matrix". "spiderman" in "Spider-Man" has both words whole, and
// "the ma" in "The Matrix" has the space.
function onlyAcross(name, query) {
  const [whole, asked] = [searchFold(name), searchFold(query)]
  const ends = wordEnds(name)
  const typed = new Set(wordEnds(query))
  let from = whole.indexOf(asked)
  if (from < 0) return false
  for (; from >= 0; from = whole.indexOf(asked, from + 1)) {
    const to = from + asked.length
    const inside = ends.filter((end) => end > from && end < to)
    const cutAtStart = from > 0 && !ends.includes(from)
    const cutAtEnd = !ends.includes(to)
    if (inside.length === 0 || !((cutAtStart && !typed.has(inside[0] - from)) || (cutAtEnd && !typed.has(inside.at(-1) - from)))) return false
  }
  return true
}

// How well a name fits what was typed: in full (4), its start (3), a part (1), only across a
// space (0.5). "avengers" is "The Avengers" in full.
function fits(row, query) {
  return Math.max(...[row.title, row.original_title].flatMap((name) => [searchFold, loosely].map((fold) => {
    const [whole, asked] = [fold(name), fold(query)]
    if (whole === asked) return 4
    if (!whole.includes(asked)) return 0
    return onlyAcross(name, query) ? 0.5 : whole.startsWith(asked) ? 3 : 1
  })))
}

// Its place among what was found: how well its name fits, and, when that is in full or its start,
// what people here most likely mean: a Tamil film, then a known dub, then a famous title (up to
// about 1.5 for ten thousand votes on TMDB). One of these with just this name comes before those
// that only begin with it: "her" gives Her before Hereditary. But "kalki"
// gives Kalki 2898-AD before a film that few know and that has just this name. A mere part of a
// name never comes before a whole one.
const MEANT = { tamil: 2.5, yes: 2 }
const FAMOUS_VOTES = 1000
const WHOLE_NAME = 1.5
function placeOf({ row, fit, answer }) {
  const votes = row.vote_count || 0
  const likely = (MEANT[answer?.kind] ?? 0) + Math.min(1.5, Math.log10(votes + 1) / 3)
  const known = answer?.kind in MEANT || votes >= FAMOUS_VOTES
  return fit + (fit === 4 && known ? WHOLE_NAME : 0) + (fit >= 3 ? likely : likely / 10)
}

// "fast and furious" is "Fast & Furious" in the library, and the other way round
const spellings = (query) => [...new Set([query, query.replace(/(?<=\s)and(?=\s)/gi, ' '), query.replace(/&/g, ' and ')].map((one) => one.replace(/\s+/g, ' ')))].filter((one) => searchFold(one))

// What people type around a name: "avengers endgame tamil dubbed", "is oppenheimer in tamil?",
// "dune 2021", "dark season 2"
const AROUND = new Set(['in', 'tamil', 'dubbed', 'dub', 'dubbing', 'audio', 'version', 'language', 'full', 'movie', 'film', 'web', 'series', 'show', 'online', 'ott', 'hd', 'available', 'season'])
// { name, year }: the name in it, and the year it gives or null. Never empty: "Tamil" is "Tamil".
export function askedName(query) {
  const words = query.replace(/[?!]+\s*$/, '').trim().split(/\s+/)
  const bare = (word) => word.replace(/[()[\],.:]/g, '').toLowerCase()
  if (words.length > 2 && bare(words[0]) === 'is' && bare(words.at(-1)) === 'tamil') words.shift()
  let year = null
  while (words.length > 1) {
    const last = bare(words.at(-1))
    if (/^(?:19|20)\d\d$/.test(last)) year ??= Number(last)
    else if (/^\d{1,2}$/.test(last) && bare(words.at(-2)) === 'season') words.pop()
    else if (!AROUND.has(last) && !/^s\d{1,2}$/.test(last)) break
    words.pop()
  }
  return { name: words.join(' '), year }
}

// The names in the library closest to one that is nowhere, for a spelling mistake: "money hiest".
// By the letters they share (PostgreSQL's pg_trgm, which a database may lack: then none)
const CLOSE = 0.4
const CLOSEST = 6
async function closestTitles(name) {
  try {
    const { rows } = await db.execute(sql`SELECT * FROM (
      SELECT t.id, t.tmdb_id, t.media_type, t.title, t.original_title, t.release_date, t.poster_path, t.tmdb_language, t.is_adult, t.popularity, d.score, d.signals,
        GREATEST(similarity(split_part(t.search_key, '|', 1), asked.name), similarity(split_part(t.search_key, '|', 2), asked.name), word_similarity(asked.name, split_part(t.search_key, '|', 1)) * 0.8) AS close
      FROM (SELECT search_fold(${name}) AS name) asked, titles t LEFT JOIN dub_detections d ON d.id = t.id
      WHERE t.is_adult IS NOT TRUE AND COALESCE(t.poster_path, '') <> ''
    ) near WHERE close >= ${CLOSE} ORDER BY round(close::numeric, 1) DESC, popularity DESC NULLS LAST, id LIMIT ${CLOSEST}`)
    return rows.map((row) => ({ ...shownTitle(row), answer: tamilAnswer(row, checkOf(row)) })).filter((one) => one.answer)
  } catch (error) {
    console.warn(`[dub-check] no close names: ${errorMessage(error)}`)
    return []
  }
}

// What someone typed, looked up: as it stands; then, when nothing has that name, the name in it
// (askedName); then the closest names we have. { titles, complete, close }: titles and complete as
// titlesNamed gives them; close: true when they are only close.
export async function searchTitles(query, options) {
  const typed = await titlesNamed(query, options)
  if (typed.titles.some((one) => one.fit > 0)) return { ...typed, close: false }
  const { name, year } = askedName(query)
  const asked = searchFold(name) === searchFold(query) ? typed : await titlesNamed(name, { ...options, year })
  // TMDB also finds a title by another name it goes by, which fits nothing we can see
  const found = asked.titles.length ? asked : typed
  if (found.titles.length) return { ...found, complete: asked.complete, close: false }
  return { titles: await closestTitles(name), complete: asked.complete, close: true }
}

// The films and series with this name, ours and TMDB's, the likeliest first (placeOf):
// { titles: [{ …shownTitle, fit, answer }], complete }. year: those of that year come first.
// answer: tamilAnswer()'s, or null for a title we don't store. complete false: TMDB was not asked (askTmdb false) or did not answer.
// Adult and hidden titles are left out, and so is one without a poster.
async function titlesNamed(query, { askTmdb = false, year = null } = {}) {
  if (!searchFold(query)) return { titles: [], complete: true }
  let complete = askTmdb
  const matches = !askTmdb ? [] : (await Promise.all(['movie', 'tv'].map(async (mediaType) => {
    try {
      return (await tmdbMatches(query, mediaType, { pages: 1 })).results
    } catch (error) {
      console.warn(`[dub-check] TMDB search unavailable: ${error.message}`)
      complete = false
      return []
    }
  }))).flat()
  const ids = matches.map((row) => titleId(row.media_type, row.tmdb_id))
  const { rows } = await db.execute(sql`SELECT h.hidden, found.* FROM (SELECT ${hiddenKeys} AS hidden) h LEFT JOIN (
    SELECT t.id, t.tmdb_id, t.media_type, t.title, t.original_title, t.release_date, t.poster_path, t.tmdb_language, t.is_adult, t.popularity, t.vote_count, d.score, d.signals
    FROM titles t LEFT JOIN dub_detections d ON d.id = t.id
    WHERE t.id = ANY(string_to_array(${ids.join(',')}, ',')) OR t.id IN (
      SELECT ${titles.id} FROM ${titles}
      WHERE (${sql.join(spellings(query).map((one) => sql`${titles.search_key} LIKE '%' || search_fold(${one}) || '%'`), sql` OR `)}) AND ${titles.is_adult} IS NOT TRUE AND COALESCE(${titles.poster_path}, '') <> ''
      ORDER BY ${searchRelevanceSql(query)} DESC, ${titles.popularity} DESC NULLS LAST, ${titles.id} LIMIT ${SHOWN * 2})
  ) found ON true`)
  const hidden = new Set(rows[0].hidden)
  const stored = new Map(rows.filter((row) => row.id).map((row) => [row.id, row]))
  const all = [...stored.values(), ...matches.filter((row, i) => !stored.has(ids[i]) && !hidden.has(hideKey(ids[i])))]
  const ofYear = ({ row, fit }) => Number(year !== null && fit > 0 && yearOf(row.release_date) === year)
  const listed = all
    .filter((row) => !row.is_adult && row.poster_path)
    .map((row) => ({ row, fit: fits(row, query), answer: stored.has(row.id) || row.tmdb_language === 'ta' ? tamilAnswer(row, checkOf(row)) : undefined }))
    .filter((one) => one.answer !== null)
    .sort((a, b) => ofYear(b) - ofYear(a) || placeOf(b) - placeOf(a) || (b.row.popularity || 0) - (a.row.popularity || 0) || a.row.tmdb_id - b.row.tmdb_id)
    .slice(0, SHOWN)
  return { titles: listed.map(({ row, fit, answer }) => ({ ...shownTitle(row), fit, answer: answer ?? null })), complete }
}

async function storedTitle(id) {
  const [row] = await db.select({
    tmdb_id: titles.tmdb_id, media_type: titles.media_type, title: titles.title, original_title: titles.original_title,
    release_date: titles.release_date, poster_path: titles.poster_path, tmdb_language: titles.tmdb_language, is_adult: titles.is_adult,
    overview: titles.overview, vote_count: titles.vote_count, score: dubDetections.score, signals: dubDetections.signals, ...streamingColumns(),
  }).from(titles)
    .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    .leftJoin(titleStreaming, eq(titleStreaming.title_id, titles.id))
    .where(eq(titles.id, id)).limit(1)
  return row ?? null
}

// The title's dub check, waited for a few seconds: a slower one goes on by itself. Whether it is done.
async function checked(mediaType, tmdbId) {
  const check = background(detectTitleDub(mediaType, tmdbId).then(() => true, (error) => {
    console.warn(`[dub-check] check of ${titleId(mediaType, tmdbId)} failed: ${error.message}`)
    return false
  }))
  let timer
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), CHECK_WAIT_MS) })
  const done = await Promise.race([check, late])
  clearTimeout(timer)
  return done
}

// ============ The pages search engines may list ============

// Those of the dubs something states (statesDub, as tamilAnswer's yes), of titles that are out and
// have a poster. An estimate is never among them: what a search engine shows is read as a fact.
const said = (key) => sql`d.signals->>${key} = 'true'`
const listedSql = () => sql`(t.is_adult IS NOT TRUE AND t.tmdb_language IS DISTINCT FROM 'ta' AND COALESCE(t.poster_path, '') <> ''
  AND COALESCE(t.release_date, '') <> '' AND t.release_date <= ${isoDate()}
  AND COALESCE(d.signals->>'owner_dub', '') <> 'false'
  AND (${said('owner_dub')} OR (${said('adult')} IS NOT TRUE AND jsonb_typeof(d.signals->'tamil_remake') IS DISTINCT FROM 'object'))
  AND (${sql.join(['owner_dub', 'listed_dub', 'wikipedia_tamil_dub', 'tamil_release'].map(said), sql` OR `)}
    OR COALESCE(d.signals->>'audio_tamil', '') <> '' OR COALESCE(d.signals->>'stated_dub', '') <> ''))`
export const mayBeListed = ({ title, answer }) => answer.kind === 'yes' && Boolean(title.poster) && !title.unreleased

// { movie: [TMDB id], tv: [TMDB id] }, the best known first, for the sitemap. Kept as a derived value.
export const listedDubs = () => derivedValue('listed-dubs:ta', async () => {
  const { rows } = await db.execute(sql`SELECT t.media_type, jsonb_agg(t.tmdb_id ORDER BY COALESCE(t.vote_count, 0) DESC, t.id) AS ids
    FROM titles t JOIN dub_detections d ON d.id = t.id WHERE ${listedSql()} GROUP BY t.media_type`)
  return { movie: [], tv: [], ...Object.fromEntries(rows.map((row) => [row.media_type, row.ids])) }
})

// Those dubs as lists, one for each language and kind that has LIST_MIN or more: [{ type, language,
// count }], films before series, the longest first. Kept as a derived value.
const LIST_MIN = 10
export const LIST_PAGE = 60
export const dubLists = () => derivedValue('dub-lists:ta', async () => {
  const { rows } = await db.execute(sql`SELECT t.media_type AS type, t.tmdb_language AS language, count(*)::int AS count
    FROM titles t JOIN dub_detections d ON d.id = t.id WHERE ${listedSql()} AND t.tmdb_language IS NOT NULL
    GROUP BY 1, 2 HAVING count(*) >= ${LIST_MIN} ORDER BY t.media_type, count(*) DESC, t.tmdb_language`)
  return rows
})

// The titles on one page of a list (1 is the first), the best known first
export async function dubsOfList({ type, language }, page = 1) {
  const { rows } = await db.execute(sql`SELECT t.tmdb_id, t.media_type, t.title, t.original_title, t.release_date, t.poster_path, t.tmdb_language
    FROM titles t JOIN dub_detections d ON d.id = t.id
    WHERE t.media_type = ${type} AND t.tmdb_language = ${language} AND ${listedSql()}
    ORDER BY COALESCE(t.vote_count, 0) DESC, t.id LIMIT ${LIST_PAGE} OFFSET ${(page - 1) * LIST_PAGE}`)
  return rows.map(shownTitle)
}

// Other such dubs of the same language and kind: the next best known after this one, and after the
// last of them the first again, so that every page is reached from another
const ALIKE = 6
async function dubsLike(row) {
  const place = sql`(COALESCE(t.vote_count, 0), t.id)`
  const { rows } = await db.execute(sql`SELECT t.tmdb_id, t.media_type, t.title, t.original_title, t.release_date, t.poster_path, t.tmdb_language
    FROM titles t JOIN dub_detections d ON d.id = t.id
    WHERE t.media_type = ${row.media_type} AND t.tmdb_language = ${row.tmdb_language} AND t.tmdb_id <> ${row.tmdb_id} AND ${listedSql()}
    ORDER BY ${place} < (${row.vote_count || 0}, ${titleId(row.media_type, row.tmdb_id)}) DESC, ${place} DESC LIMIT ${ALIKE}`)
  return rows.map(shownTitle)
}

// One title and its answer: { title: shownTitle and its overview, answer, streaming: its line or
// null, alike: other dubs like it, for one that may be listed }; null when
// there is none to show (TMDB doesn't know it; adult; hidden). mayAsk(): called once, before
// TMDB is asked for anything, and says whether it may be; when it may not, or TMDB fails, a title
// we don't store gives { problem: true }, and one we do its answer from what is known.
export async function titleAnswer(mediaType, tmdbId, { mayAsk = () => true } = {}) {
  const id = titleId(mediaType, tmdbId)
  let row = await storedTitle(id)
  if (row?.is_adult) return null
  const unchecked = () => row.tmdb_language && row.tmdb_language !== 'ta' && !row.signals && String(process.env.DUB_ON_OPEN || 'on').toLowerCase() !== 'off'
  if (!row) {
    if (!mayAsk()) return { problem: true }
    try {
      row = await TMDBService.getTitleByTmdbId(tmdbId, mediaType)
    } catch (error) {
      console.warn(`[dub-check] ${id} could not be fetched: ${errorMessage(error)}`)
      return { problem: true }
    }
    // TMDBService keeps what it fetched for a while: a title hidden since is still among it
    if (!row || row.is_adult || await isHidden(id)) return null
    if (unchecked()) await checked(mediaType, tmdbId)
    row = await storedTitle(id) ?? row
  } else if (unchecked() && mayAsk() && await checked(mediaType, tmdbId)) {
    row = await storedTitle(id) ?? row
  }
  const answer = tamilAnswer(row, checkOf(row))
  if (!answer) return null
  const found = { title: { ...shownTitle(row), overview: row.overview || null }, answer, streaming: streamingLineOf(row) }
  return { ...found, alike: mayBeListed(found) ? await dubsLike(row) : [] }
}

// ============ What visitors say is wrong ============

export const REPORTS = ['dub', 'no-dub']

// One more visitor says this. Whether it was kept: only for a title we store that is not a Tamil
// original and not an adult one.
export async function saveDubReport(mediaType, tmdbId, says) {
  const id = titleId(mediaType, tmdbId)
  const { rowCount } = await db.execute(sql`INSERT INTO dub_reports (id, title_id, says)
    SELECT t.id || ':' || ${says}::text, t.id, ${says}::text FROM titles t WHERE t.id = ${id} AND t.tmdb_language IS DISTINCT FROM 'ta' AND t.is_adult IS NOT TRUE
    ON CONFLICT (id) DO UPDATE SET count = dub_reports.count + 1, last_at = now()`)
  return rowCount > 0
}

// Dismissed by the owner, or settled by a correction of the title
export const forgetDubReports = (id) => db.delete(dubReports).where(eq(dubReports.title_id, id))
