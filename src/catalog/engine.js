// Catalog Engine for Seetiyo
// Produces the home rows from the database
// Handles genre filtering, ranking, sorting, deduplication, and pagination

import { db } from '../db/index.js'
import { isHidden } from '../db/corrections.js'
import { titles, languageClassifications, catalogResults, titleSourceRankings, dubDetections, remakeLinks, titlePeople } from '../db/schema.js'
import { and, or, eq, sql, inArray, gte } from 'drizzle-orm'
import { LanguageClassifier, LanguageState } from '../language/index.js'
import TMDBService from '../tmdb/service.js'
import { TRENDING_SOURCES } from '../db/source-ids.js'
import { TMDB_IMAGE_BASE_URL, DEFAULT_IMAGE_SIZES } from '../tmdb/client.js'
import { dubEstimate, dubThresholds, tmdbTamilSign, INDIAN_LANGUAGES } from '../language/dub-signals.js'
import { languageName } from '../language/remake-links.js'
import { detectTitleDub } from '../language/dub-detector.js'
import { onlyInCinemas, titleStreamingLine } from './streaming.js'
import { peopleNamed } from './people-search.js'
import { TV_SERIAL } from './tv-serials.js'
import { withinAgeLimit, genresHiddenUnder, hasHiddenGenre } from './age-rating.js'
import { errorMessage } from '../db/health.js'
import { background } from '../runtime.js'
import { IMDB_ID_PATTERN, isoDate, isoDateInDays, paragraphs, titleId } from '../helpers.js'

// The rows, in their order on the home screen and the setup page: what each one holds
// (filter) and how it is ordered (sort). The names here are the ones the apps show. A row's
// type, what an app is told it holds, follows from its filter: series for a row of series
// only, films otherwise (a row of both is announced as films).
// A row id never changes: Nuvio keeps its home order by id (src/api/manifest.js).
const ALL_CATALOGS = [
  // Tamil
  { id: 'ta_latest', name: 'Latest Tamil Movies', filter: { media_type: 'movie', tamil_audio: LanguageState.ORIGINAL, released: true }, sort: { release_date: -1 } },
  { id: 'ta_latest_series', name: 'Latest Tamil Series', filter: { media_type: 'tv', tamil_audio: LanguageState.ORIGINAL, latest_activity: true }, sort: { latest_activity: -1 } },
  // Reality, game and talk shows get their own row (optional; every other row leaves them out)
  { id: 'ta_reality', name: 'Tamil Reality Shows', filter: { media_type: 'tv', tamil_audio: LanguageState.ORIGINAL, unscripted: 'only' }, sort: { latest_activity: -1 } },
  { id: 'ta_mixed_trending', name: 'Trending Tamil Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.ORIGINAL }, sort: { popularity: -1 }, trending: { sources: Object.values(TRENDING_SOURCES), top_up_days: 365 } },
  { id: 'ta_mixed_popular', name: 'Popular Tamil Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.ORIGINAL, min_vote_count: { movie: 50, tv: 5 } }, sort: { popularity: -1 } },
  { id: 'ta_mixed_top_rated', name: 'Top-Rated Tamil Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.ORIGINAL, min_vote_count: 10 }, sort: { vote_average: -1 } },
  { id: 'ta_upcoming', name: 'Upcoming Tamil Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.ORIGINAL, upcoming: true }, sort: { release_date: 1 } },
  // Tamil dubs. dub_origin: 'indian' = Telugu, Hindi, Malayalam, Kannada… films and series
  // dubbed into Tamil; 'global' = everything else (Hollywood, anime, K-drama)
  { id: 'ta_mixed_dubbed_latest_indian', name: 'Latest Tamil Dubbed Movies & Series (Indian)', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.DUBBED, latest: true, dub_origin: 'indian' }, sort: { release_date: -1 } },
  { id: 'ta_mixed_dubbed_latest_global', name: 'Latest Tamil Dubbed Movies & Series (Global)', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.DUBBED, latest: true, dub_origin: 'global' }, sort: { release_date: -1 } },
  { id: 'ta_mixed_dubbed', name: 'Popular Tamil Dubbed Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.DUBBED }, sort: { popularity: -1 } },
  // Genres: Tamil titles with Indian dubs blended in
  { id: 'ta_mixed_action', name: 'Tamil Action & Thriller', filter: { media_type: ['movie', 'tv'], tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED], dub_origin: 'indian', genre: ['action', 'thriller'] }, sort: { popularity: -1 } },
  { id: 'ta_mixed_comedy', name: 'Tamil Comedy & Family', filter: { media_type: ['movie', 'tv'], tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED], dub_origin: 'indian', genre: ['comedy', 'family'] }, sort: { popularity: -1 } },
  { id: 'ta_mixed_romance', name: 'Tamil Romance & Drama', filter: { media_type: ['movie', 'tv'], tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED], dub_origin: 'indian', genre: ['romance', 'drama'] }, sort: { popularity: -1 } },
  // A classic is an older film people still watch: at least ten TMDB votes. The library holds
  // every Tamil film with a poster, and without the votes this row would be the oldest
  // hundred of them, most of which nobody remembers.
  { id: 'ta_classics', name: 'Tamil Classics', filter: { media_type: 'movie', tamil_audio: LanguageState.ORIGINAL, is_classic: true, min_vote_count: 10 }, sort: { release_date: 1 } },
  // Animation
  { id: 'ta_mixed_animation', name: 'Tamil Animation Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.ORIGINAL, genre: ['animation'] }, sort: { popularity: -1 } },
  { id: 'ta_mixed_dubbed_animation', name: 'Tamil Dubbed Animation Movies & Series', filter: { media_type: ['movie', 'tv'], tamil_audio: LanguageState.DUBBED, genre: ['animation'] }, sort: { popularity: -1 } },
  // English
  { id: 'en_popular', name: 'Popular English Movies', filter: { media_type: 'movie', tamil_audio: LanguageState.ENGLISH_FALLBACK }, sort: { popularity: -1 } },
  { id: 'en_series', name: 'Popular English Series', filter: { media_type: 'tv', tamil_audio: LanguageState.ENGLISH_FALLBACK }, sort: { popularity: -1 } },
  { id: 'en_animation', name: 'English Animation & Family', filter: { media_type: 'movie', genre: ['animation', 'family'], tamil_audio: LanguageState.ENGLISH_FALLBACK }, sort: { popularity: -1 } },
  // Search: everything a person may be shown, Tamil first
  { id: 'ta_search_movies', name: 'Search', filter: { unscripted: 'search', media_type: 'movie', tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED, LanguageState.ENGLISH_FALLBACK] }, sort: { popularity: -1 } },
  { id: 'ta_search_series', name: 'Search', filter: { unscripted: 'search', media_type: 'tv', tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED, LanguageState.ENGLISH_FALLBACK] }, sort: { popularity: -1 } },
].map((catalog) => ({ ...catalog, type: catalog.filter.media_type === 'tv' ? 'series' : 'movie' }))

const CATALOGS_BY_ID = new Map(ALL_CATALOGS.map((catalog) => [catalog.id, catalog]))
export const CATALOG_IDS = ALL_CATALOGS.map((catalog) => catalog.id)

// The row with this id, or undefined
export const catalogById = (catalogId) => CATALOGS_BY_ID.get(catalogId)

// What an app is told a row holds: 'movie' or 'series', null for no such row
function getCatalogType(catalogId) {
  return CATALOGS_BY_ID.get(catalogId)?.type ?? null
}

// Maximum search query length (Unicode code points, not UTF-16 code units)
const MAX_SEARCH_QUERY_LENGTH = 200

// Search-specific language priority (distinct from LanguageClassifier.getRank)
// Required: original > dubbed > english_fallback > unknown > unverified
const SEARCH_LANGUAGE_PRIORITY = {
  original: 5,
  dubbed: 4,
  english_fallback: 3,
  unknown: 2,
  unverified: 1,
}

// Search compares titles without case, accents, spaces or punctuation: "bahubali" finds
// "Bāhubali", "kgf" finds "K.G.F". The database does the matching (search_fold() and the
// titles.search_key column, drizzle/0000_seetiyo.sql); this is the same folding for ranking matches.
const COMBINING_ACCENTS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, 'g')
const STROKED_LETTERS = { ø: 'o', đ: 'd', ł: 'l', ı: 'i', ħ: 'h', ŧ: 't' }
export function searchFold(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(COMBINING_ACCENTS, '')
    .toLowerCase()
    .replace(/[øđłıħŧ]/g, (letter) => STROKED_LETTERS[letter])
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

// How well a stored title matches a search, as SQL: the title said in full (4), the start of
// it (3), any part of it (1), whichever of the title and the original title matches best.
// search_key holds both, folded, joined by '|' (a folded search never holds one).
// people: who the search may mean (people-search.js), or null. A title of theirs counts as one
// that starts with the words when the search is clearly their name (3), else less (2).
function searchRelevanceSql(query, people) {
  const tier = (part) => sql`(CASE WHEN ${part} = search_fold(${query}) THEN 4
    WHEN starts_with(${part}, search_fold(${query})) THEN 3
    WHEN strpos(${part}, search_fold(${query})) > 0 THEN 1 ELSE 0 END)`
  const theirs = people ? sql`, (CASE WHEN ${titles.id} IN ${titlesOf(people)} THEN ${sql.raw(people.clear ? '3' : '2')} ELSE 0 END)` : sql``
  return sql`GREATEST(${tier(sql`split_part(${titles.search_key}, '|', 1)`)}, ${tier(sql`split_part(${titles.search_key}, '|', 2)`)}${theirs})`
}
const titlesOf = (people) => sql`(SELECT tp.title_id FROM ${titlePeople} tp WHERE tp.person_id IN (${sql.join(people.ids.map((id) => sql`${id}`), sql`, `)}))`

// A search row's language rule as SQL: { bound, possible }.
//   bound: the best language a title can have in the search: its own, or a dub's when its dub
//     score is high enough for applyDetectedDubs to make it one. Never below what it gets.
//   possible: the titles that can be shown at all: verified in a language the row shows, or
//     dubbed by their score. Every other title is left out by the rules later anyway.
function searchLanguageSql(filter, mediaType, thresholds = dubThresholds()) {
  const stored = sql`(CASE ${languageClassifications.tamil_audio} ${sql.join(Object.entries(SEARCH_LANGUAGE_PRIORITY)
    .map(([state, rank]) => sql`WHEN ${state} THEN ${rank}`), sql` `)} ELSE 0 END)`
  const states = filter.tamil_audio ? [filter.tamil_audio].flat() : []
  const verified = states.length
    ? sql`(${languageClassifications.is_verified} AND ${inArray(languageClassifications.tamil_audio, states)})`
    : sql`${languageClassifications.is_verified}`
  const threshold = mediaType === 'tv' ? thresholds.tv : thresholds.movie
  if (!states.includes(LanguageState.DUBBED) || !Number.isFinite(threshold)) return { bound: stored, possible: verified }
  const dubbed = sql`${dubDetections.score} >= ${threshold}`
  return {
    bound: sql`GREATEST(${stored}, CASE WHEN ${dubbed} THEN ${SEARCH_LANGUAGE_PRIORITY.dubbed} ELSE 0 END)`,
    possible: sql`(${verified} OR ${dubbed})`,
  }
}

// Search order: language (original > dubbed > English), how well it matches, popularity, then
// TMDB id. a and b: { language, relevance, title }. The SQL window (searchCatalogMatches)
// orders by the same keys.
function compareSearchMatches(a, b) {
  return (b.language - a.language) || (b.relevance - a.relevance)
    || ((b.title.popularity || 0) - (a.title.popularity || 0)) || (a.title.tmdb_id - b.title.tmdb_id)
}
// Matches the database sends at most beyond the end of the page asked for. A broad search
// ("i") matches thousands of titles; reading them all took a Worker 170 ms of computing.
const SEARCH_WINDOW = 100
// Past this far into the list, every match is read (an app seldom scrolls that far)
const SEARCH_WINDOW_MAX_END = 1000

// Map DB media_type to contract type
function dbMediaTypeToContractType(mediaType) {
  if (mediaType === 'tv') return 'series'
  return mediaType
}

export { dbMediaTypeToContractType }

// Build a full TMDB image URL from a relative path
function tmdbImageUrl(kind, path) {
  return path ? `${TMDB_IMAGE_BASE_URL}${DEFAULT_IMAGE_SIZES[kind]}${path}` : null
}

// ---------- Genre normalization ----------
// Catalog filters use short lowercase tokens ('action', 'sci-fi', ...).
// TMDB genre names differ between movies and TV ("Science Fiction",
// "Action & Adventure", "Sci-Fi & Fantasy"), so stored names are mapped to tokens.
const GENRE_ALIASES = {
  'science fiction': ['sci-fi'],
  'sci-fi & fantasy': ['sci-fi', 'fantasy'],
  'action & adventure': ['action', 'adventure'],
  'war & politics': ['war', 'politics'],
  kids: ['family'],
}

function normalizeGenreTokens(genres) {
  const tokens = new Set()
  for (const raw of genres || []) {
    if (typeof raw !== 'string') continue
    const name = raw.trim().toLowerCase()
    if (!name) continue
    tokens.add(name)
    if (GENRE_ALIASES[name]) {
      for (const alias of GENRE_ALIASES[name]) tokens.add(alias)
    } else if (name.includes(' & ')) {
      for (const part of name.split(' & ')) tokens.add(part.trim())
    }
  }
  return tokens
}

// ---------- Shared filtering and sorting ----------
function releaseYear(releaseDate) {
  // Parse the year from the string: new Date('2026-01-01').getFullYear() is
  // 2025 in timezones west of UTC
  const year = parseInt(String(releaseDate).slice(0, 4), 10)
  return Number.isFinite(year) ? year : null
}

// Automatic Tamil dub detection (src/language/dub-detector.js): for catalogs that show
// dubbed titles, a row whose detection score reaches the threshold counts as a verified
// dub. Never for Tamil originals, adult or unreleased titles.
// Films and series have their own thresholds ({ movie, tv }; a number applies to both).
// Pure; rows need media_type, dub_score, tmdb_language, is_adult and release_date.
function applyDetectedDubs(rows, filter = {}, thresholds = dubThresholds()) {
  const states = filter.tamil_audio ? [filter.tamil_audio].flat() : []
  const limits = typeof thresholds === 'number' ? { movie: thresholds, tv: thresholds } : thresholds
  if (!states.includes(LanguageState.DUBBED) || (!Number.isFinite(limits.movie) && !Number.isFinite(limits.tv))) return rows
  const today = isoDate()
  return rows.map((row) => {
    const threshold = row.media_type === 'tv' ? limits.tv : limits.movie
    if (row.dub_score === null || row.dub_score === undefined || !(row.dub_score >= threshold)) return row
    if (row.tmdb_language === 'ta') return row
    // Adult titles are never shown as Tamil dubs (src/language/adult.js)
    if (row.is_adult) return row
    // No dub can exist before release
    if (!row.release_date || row.release_date > today) return row
    // Already shown by another allowed state (e.g. English in search): keep it as it is
    if (states.includes(row.tamil_audio) && row.is_verified === true) return row
    return { ...row, tamil_audio: LanguageState.DUBBED, is_verified: true, dub_detected: true }
  })
}

// Rows that show Tamil originals and dubs together (the genre rows with Indian dubs) keep
// Tamil first: at most every `every`-th place goes to a dub, each group keeping its own
// order. When the Tamil titles run out, the remaining dubs follow. Pure.
function blendDubs(ranked, every = 3) {
  const isDub = (row) => row.tamil_audio === LanguageState.DUBBED
  const originals = ranked.filter((row) => !isDub(row))
  const dubs = ranked.filter(isDub)
  const out = []
  while (originals.length || dubs.length) {
    const dubTurn = (out.length + 1) % every === 0
    if ((dubTurn && dubs.length) || !originals.length) out.push(dubs.shift())
    else out.push(originals.shift())
  }
  return out
}

// Titles kept per generated row (ROW_SIZE, default 100). Apps page through a row 20 at a
// time as the user scrolls; catalog configs' own `limit` is the page size.
function rowSize() {
  const value = parseInt(process.env.ROW_SIZE, 10)
  return Number.isFinite(value) ? Math.min(Math.max(value, 20), 500) : 100
}

// A user's read-time filters from their install link (src/config/user-config.js prefs).
// Upcoming rows ignore hide_upcoming: showing upcoming titles is their purpose.
// Whether a title is out. With a date, the date says. Without one (TMDB has none for some
// titles): a series is out once an episode has aired, a film once TMDB calls it Released;
// "In Production" with no date is not out. isReleased() and releasedCondition() are the
// same rule, for a row in memory and for a query.
function isReleased(row, today = isoDate()) {
  if (row.release_date) return row.release_date <= today
  if (row.media_type === 'tv') return Boolean(row.last_aired) && row.last_aired <= today
  return row.status === 'Released'
}

function releasedCondition(today = isoDate()) {
  return sql`(CASE
    WHEN COALESCE(${titles.release_date}, '') <> '' THEN ${titles.release_date} <= ${today}
    WHEN ${titles.media_type} = 'tv' THEN COALESCE(${titles.last_aired}, '') <> '' AND ${titles.last_aired} <= ${today}
    ELSE COALESCE(${titles.status}, '') = 'Released' END)`
}

// An install link's age limit (a kids profile), or null: 0, 7, 13 or 16 (age-rating.js)
const ageLimitOf = (prefs) => (Number.isInteger(prefs.age_limit) ? prefs.age_limit : null)

// The install link's preferences as SQL conditions on titles. The two functions here must
// agree: rows and lists are filtered in SQL, search results and list rows in JS.
function userFilterConditions(catalogId, prefs = {}) {
  const conditions = []
  const ageLimit = ageLimitOf(prefs)
  if (prefs.hide_upcoming && catalogId !== 'ta_upcoming') conditions.push(releasedCondition())
  if (prefs.hide_in_cinemas && catalogId !== 'ta_upcoming') conditions.push(sql`NOT ${onlyInCinemas()}`)
  if (prefs.min_rating) conditions.push(gte(titles.vote_average, prefs.min_rating))
  if (prefs.min_year) conditions.push(gte(titles.release_date, `${prefs.min_year}-01-01`))
  // an age limit hides adult titles too, whatever the other setting says
  if (prefs.hide_adult || ageLimit !== null) conditions.push(sql`${titles.is_adult} IS NOT TRUE`)
  // a title with no age (null) is never at or under a limit, so it is left out
  if (ageLimit !== null) conditions.push(sql`${titles.age_rating} <= ${ageLimit}`)
  // the youngest limits leave out horror too; genres is a JSON list of names, and the quotes
  // keep one name from matching inside another
  for (const genre of genresHiddenUnder(ageLimit)) conditions.push(sql`position(${JSON.stringify(genre)} in COALESCE(${titles.genres}, '')) = 0`)
  return conditions
}

// What passesUserFilters reads beyond the title's own columns: where a film is online is in
// another table, so a query for rows it judges selects this too, when the setting is on
const filterColumns = (prefs = {}) => (prefs.hide_in_cinemas ? { only_in_cinemas: onlyInCinemas().mapWith(Boolean) } : {})

// The same preferences for one row (it needs the columns of PREVIEW_COLUMNS and
// filterColumns). A title that is not stored has no age_rating, so an age limit leaves it out.
function passesUserFilters(row, catalogId, prefs = {}) {
  const ageLimit = ageLimitOf(prefs)
  if (prefs.hide_upcoming && catalogId !== 'ta_upcoming' && !isReleased(row)) return false
  if (prefs.hide_in_cinemas && catalogId !== 'ta_upcoming' && row.only_in_cinemas) return false
  if (prefs.min_rating && !((row.vote_average ?? 0) >= prefs.min_rating)) return false
  if (prefs.min_year && !(row.release_date && row.release_date >= `${prefs.min_year}-01-01`)) return false
  if ((prefs.hide_adult || ageLimit !== null) && row.is_adult === true) return false
  if (!withinAgeLimit(row.age_rating, ageLimit)) return false
  if (hasHiddenGenre(row.genres, ageLimit)) return false
  return true
}

// The preferences as a search applies them: a film someone looks for by name is found, also
// while it is only in cinemas
export const searchPrefs = (prefs = {}) => ({ ...prefs, hide_in_cinemas: false })

const UNSCRIPTED_TOKENS = ['reality', 'talk', 'news']
// TMDB show types of unscripted series (some have no genres at all, only the type)
const UNSCRIPTED_SERIES_TYPES = new Set(['Reality', 'Talk Show', 'News'])

// A short film: under an hour, and not one many people know (The Elephant Whisperers, 40
// minutes, has over a hundred votes). TMDB lists many made by a few friends, and by release date
// they would fill the latest row. They stay out of every row and list; a search finds them. One
// whose running time TMDB does not have is not taken for short. isShortFilm() and
// notShortCondition() are the same rule, for a row in memory and for a query (table: the name the
// query gives the titles).
const FEATURE_MINUTES = 60
const KNOWN_SHORT_VOTES = 10
export const isShortFilm = (row) => row.media_type === 'movie' && row.runtime > 0 && row.runtime < FEATURE_MINUTES && (row.vote_count || 0) < KNOWN_SHORT_VOTES
export const notShortCondition = (table = 'titles') => sql.raw(`(${table}.media_type <> 'movie' OR COALESCE(${table}.runtime, ${FEATURE_MINUTES}) NOT BETWEEN 1 AND ${FEATURE_MINUTES - 1} OR COALESCE(${table}.vote_count, 0) >= ${KNOWN_SHORT_VOTES})`)

// Apply a catalog's filter rules to rows (pure; no DB access).
// Rows with missing data never satisfy a filter that needs it.
function applyCatalogFilters(rows, filter = {}) {
  const currentYear = new Date().getFullYear()
  const today = isoDate()
  const allowedTypes = filter.media_type
    ? (Array.isArray(filter.media_type) ? filter.media_type : [filter.media_type])
    : null
  const allowedStates = filter.tamil_audio
    ? (Array.isArray(filter.tamil_audio) ? filter.tamil_audio : [filter.tamil_audio])
    : null
  const genreSet = filter.genre ? new Set(filter.genre.map((g) => g.toLowerCase())) : null

  return rows.filter((row) => {
    if (allowedTypes && !allowedTypes.includes(row.media_type)) return false
    if (allowedStates && !allowedStates.includes(row.tamil_audio)) return false
    // short films are found by search text only
    if (filter.shorts !== 'include' && isShortFilm(row)) return false
    // dub_origin limits which dubs a row shows (Tamil originals are unaffected):
    // 'indian' = dubbed from another Indian language, 'global' = from any other language
    if (filter.dub_origin && row.tamil_audio === LanguageState.DUBBED) {
      const indian = INDIAN_LANGUAGES.has(row.tmdb_language)
      if (filter.dub_origin === 'indian' ? !indian : indian) return false
    }

    // worked out only for a rule that needs them (search rows need none)
    let tokens = null
    const genreTokens = () => (tokens ??= normalizeGenreTokens(CatalogEngine.parseGenres(row.genres)))
    if (genreSet && ![...genreTokens()].some((t) => genreSet.has(t))) return false

    // Unscripted TV (reality, talk, news) appears only in rows that ask for it:
    // unscripted 'only' (the reality row) or 'include'; every other row leaves it out. The search
    // rows use 'search': reality shows are found by search text but kept out of the plain list
    // apps show when the search row is browsed without text (Nuvio's series page)
    // A TV channel's serial is in no row at all, only in a search by name (tv-serials.js)
    if (filter.unscripted !== 'include') {
      if (row.series_type === TV_SERIAL) return false
      const unscripted = UNSCRIPTED_SERIES_TYPES.has(row.series_type) || UNSCRIPTED_TOKENS.some((t) => genreTokens().has(t))
      if (filter.unscripted === 'only' ? !unscripted : unscripted) return false
    }

    const needsDate = filter.latest || filter.released || filter.upcoming || filter.is_classic
    if (needsDate && !row.release_date) return false
    const year = needsDate ? releaseYear(row.release_date) : null

    // latest = released in the current or previous year (never future titles)
    if (filter.latest && (year === null || year < currentYear - 1 || row.release_date > today)) return false
    if (filter.released && row.release_date > today) return false
    if (filter.upcoming && row.release_date <= today) return false
    if (filter.is_classic && (year === null || year > currentYear - 10)) return false
    // latest_activity = a new show or a new episode in the current or previous year
    if (filter.latest_activity) {
      const activity = latestActivityDate(row, today)
      if (!activity || releaseYear(activity) < currentYear - 1) return false
    }

    // A number applies to every row; an object sets a threshold per media type ({ movie, tv })
    const minVotes = typeof filter.min_vote_count === 'object' && filter.min_vote_count !== null
      ? filter.min_vote_count[row.media_type]
      : filter.min_vote_count
    if (minVotes && (row.vote_count || 0) < minVotes) return false

    return true
  })
}

// A series' most recent aired date: its latest episode, or its premiere when no episode date
// is known. Future dates never count.
export function latestActivityDate(row, today = isoDate()) {
  const dates = [row.last_aired, row.release_date].filter((date) => date && date <= today)
  return dates.length ? dates.sort().at(-1) : null
}

// Year text shown under a poster. Movies: "2024". Series: "2011 - Present" while running,
// "2011 - 2015" once ended, "2011" when it ended the year it began or the end is unknown.
const RUNNING_SERIES_STATUSES = new Set(['Returning Series', 'In Production', 'Planned', 'Pilot'])
export function formatReleaseInfo(row) {
  const start = (row.media_type === 'tv' ? (row.first_air_date ?? row.release_date) : row.release_date)?.slice(0, 4)
  if (!start || row.media_type !== 'tv') return start || undefined
  if (start > String(new Date().getFullYear())) return start
  if (RUNNING_SERIES_STATUSES.has(row.status)) return `${start} - Present`
  const end = row.last_aired?.slice(0, 4)
  return end && end > start ? `${start} - ${end}` : start
}

// Columns every poster preview needs (catalog rows, search, MDBList list rows)
const PREVIEW_COLUMNS = {
  id: titles.id,
  tmdb_id: titles.tmdb_id,
  title: titles.title,
  overview: titles.overview,
  release_date: titles.release_date,
  vote_average: titles.vote_average,
  media_type: titles.media_type,
  poster_path: titles.poster_path,
  backdrop_path: titles.backdrop_path,
  logo_path: titles.logo_path,
  status: titles.status,
  last_aired: titles.last_aired,
  series_type: titles.series_type,
  is_adult: titles.is_adult,
  age_rating: titles.age_rating,
  genres: titles.genres,
  imdb_id: titles.imdb_id,
}

// What a row's rules and order read (applyCatalogFilters, the sorts, passesUserFilters):
// building rows and searching select these, plus the dub signals
const RANKING_COLUMNS = {
  id: titles.id,
  tmdb_id: titles.tmdb_id,
  title: titles.title,
  original_title: titles.original_title,
  release_date: titles.release_date,
  last_aired: titles.last_aired,
  series_type: titles.series_type,
  is_adult: titles.is_adult,
  vote_average: titles.vote_average,
  vote_count: titles.vote_count,
  popularity: titles.popularity,
  runtime: titles.runtime,
  media_type: titles.media_type,
  status: titles.status,
  imdb_id: titles.imdb_id,
  tmdb_language: titles.tmdb_language,
  genres: titles.genres,
  tamil_audio: languageClassifications.tamil_audio,
  is_verified: languageClassifications.is_verified,
  dub_score: dubDetections.score,
}

// The id a title is served under: its IMDb id (tt…) when known, like Cinemeta and most
// addons, else tmdb:<id>. Apps key ratings (Nuvio's MDBList ratings), stream lookups and
// other addons' metadata on IMDb ids. The meta route accepts both forms.
function contentId(row) {
  return IMDB_ID_PATTERN.test(row.imdb_id || '') ? row.imdb_id : `tmdb:${row.tmdb_id}`
}

// Cast and crew on a details page. Stremio's cast / director / writer are name lists;
// app_extras carries the same people with photos and characters, which Nuvio shows.
export function applyCredits(meta, credits) {
  if (!meta || !credits) return meta
  const names = (people) => people.map((person) => person.name)
  if (credits.cast?.length) meta.cast = names(credits.cast)
  if (credits.directors?.length) meta.director = names(credits.directors)
  if (credits.writers?.length) meta.writer = names(credits.writers)
  if (meta.cast || meta.director || meta.writer) {
    meta.app_extras = { cast: credits.cast || [], directors: credits.directors || [], writers: credits.writers || [] }
    // Stremio's current form (the name lists above are its older one): people as links
    // that search for them. Apps that read only links (South Hub sends these) see cast too.
    const link = (category) => (name) => ({ name, category, url: `stremio:///search?search=${encodeURIComponent(name)}` })
    meta.links = [
      ...(meta.cast || []).map(link('Cast')),
      ...(meta.director || []).map(link('Directors')),
      ...(meta.writer || []).map(link('Writers')),
    ]
  }
  return meta
}

// Remake pairs a film is part of (remake_links), with names of films we store taken from
// our database. A database problem leaves remakes out rather than failing the page.
async function optionalRemakes(tmdbId, onIncomplete) {
  try {
    const pairs = await db.select().from(remakeLinks)
      .where(or(eq(remakeLinks.original_tmdb_id, tmdbId), eq(remakeLinks.remake_tmdb_id, tmdbId)))
    if (pairs.length === 0) return []
    const ids = [...new Set(pairs.flatMap((p) => [p.original_tmdb_id, p.remake_tmdb_id]))]
    const stored = await db.select({ tmdb_id: titles.tmdb_id, title: titles.title }).from(titles)
      .where(and(eq(titles.media_type, 'movie'), inArray(titles.tmdb_id, ids)))
    const names = new Map(stored.map((row) => [row.tmdb_id, row.title]))
    return pairs.map((p) => ({
      ...p,
      original_title: names.get(p.original_tmdb_id) || p.original_title,
      remake_title: names.get(p.remake_tmdb_id) || p.remake_title,
    }))
  } catch (error) {
    console.warn(`[meta] remakes unavailable for movie/${tmdbId}: ${error.message}`)
    onIncomplete()
    return []
  }
}

// How long a first opening waits for the title's dub check (getTitleMeta)
const DUB_ON_OPEN_WAIT_MS = 400

// The dub detection behind a title, for its details page: { score, signals } or null
async function optionalDubDetection(id, onIncomplete) {
  try {
    const [row] = await db.select({ score: dubDetections.score, signals: dubDetections.signals })
      .from(dubDetections).where(eq(dubDetections.id, id)).limit(1)
    return row || null
  } catch (error) {
    console.warn(`[meta] dub detection unavailable for ${id}: ${error.message}`)
    onIncomplete()
    return null
  }
}

// How sure the Tamil dub of a title shown as one is, as a line for its details page, or null
// when the title isn't shown as a dub (same rules as applyDetectedDubs). Wikipedia stating
// the dub (wiki-dub.js) confirms it, a public list names it (dub-list.js), another source states
// it (stated-dubs.js), or a streaming service has the Tamil audio (streaming-audio.js); otherwise
// it says how likely the estimate is. Pure; title needs media_type, tmdb_language, is_adult,
// release_date.
export function dubLabel(title, detection, thresholds = dubThresholds()) {
  if (!title || !detection || title.tmdb_language === 'ta' || title.is_adult) return null
  const tv = title.media_type === 'tv'
  const score = detection.score
  if (!(score >= (tv ? thresholds.tv : thresholds.movie))) return null
  if (!title.release_date || title.release_date > isoDate()) return null
  // what it rests on, strongest first, as the score ranks it (scoreWithWeights in dub-signals.js)
  const signals = detection.signals || {}
  if (signals.owner_dub === true) return 'Tamil dub: confirmed by hand.'
  if (signals.listed_dub === true) return 'Tamil dub: named in a public list of Tamil dubs.'
  if (signals.stated_dub) return `Tamil dub: stated by ${signals.stated_dub}.`
  if (signals.audio_tamil) return `Tamil dub: Tamil audio on ${signals.audio_tamil} in India.`
  if (signals.wikipedia_tamil_dub === true) return 'Tamil dub: confirmed by Wikipedia.'
  const sign = tmdbTamilSign(signals)
  if (sign) return `Tamil dub: ${sign}.`
  const { estimate } = dubEstimate(tv ? { ...signals, media_type: 'tv' } : signals)
  return `Tamil dub: estimated, ${Math.round(estimate * 100)}% likely, not confirmed.`
}

// What TMDB calls the stage a title is at, in the words of the notice below
const PRODUCTION_STAGES = { Rumored: 'rumoured', Planned: 'planned', 'In Production': 'in production', 'Post Production': 'in post-production', Pilot: 'pilot made' }
const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

// The first line of an unreleased title's description, since the app shows its Play button
// whether or not there is anything to play:
//   "Yet to release. Releases on 24 December 2026 (in post-production)."
//   "Yet to release. Date not announced (in production)."
// null for a title that is out.
export function releaseNotice(title, today = isoDate()) {
  if (!title || isReleased(title, today)) return null
  if (/^cancel/i.test(title.status || '')) return 'Not released: this title was cancelled.'
  const tv = title.media_type === 'tv'
  const stage = PRODUCTION_STAGES[title.status]
  let when = 'Date not announced'
  if (title.release_date) {
    const date = new Date(`${title.release_date}T00:00:00Z`)
    const text = Number.isNaN(date.getTime()) ? title.release_date : LONG_DATE.format(date)
    when = tv ? `First episode on ${text}` : `Releases on ${text}`
  }
  return `Yet to release. ${when}${stage ? ` (${stage})` : ''}.`
}

// How old the stored copy of an unreleased title may be before its page asks TMDB again
// (its date and stage change, and "yet to release" must not outlive the release)
const UNRELEASED_REFRESH_MS = 24 * 60 * 60 * 1000
// Past this the page waits for the new copy; younger, it shows the stored one meanwhile
const UNRELEASED_WAIT_MS = 14 * 24 * 60 * 60 * 1000

// "Remake of Pokiri (2006, Telugu)." / "Remade as Dhruva (2016, Telugu) and One (2017, Bengali)."
// added to the description, and the same films as links that search for them
export function applyRemakes(meta, pairs, tmdbId) {
  if (!meta || !pairs?.length) return meta
  const label = (title, year, language) => `${title} (${[year, languageName(language)].filter(Boolean).join(', ')})`
  const byYear = (a, b) => (a.year || 0) - (b.year || 0)
  const originals = pairs.filter((p) => p.remake_tmdb_id === tmdbId)
    .map((p) => ({ title: p.original_title, year: p.original_year, label: label(p.original_title, p.original_year, p.original_language) })).sort(byYear)
  const remakes = pairs.filter((p) => p.original_tmdb_id === tmdbId)
    .map((p) => ({ title: p.remake_title, year: p.remake_year, label: label(p.remake_title, p.remake_year, p.remake_language) })).sort(byYear)
  const list = (films) => films.length > 1 ? `${films.slice(0, -1).map((f) => f.label).join(', ')} and ${films.at(-1).label}` : films[0].label
  const lines = []
  if (originals.length) lines.push(`Remake of ${list(originals)}.`)
  if (remakes.length) lines.push(`Remade as ${list(remakes)}.`)
  if (lines.length === 0) return meta
  meta.description = paragraphs(meta.description, lines.join(' '))
  const link = (category) => (film) => ({ name: film.label, category, url: `stremio:///search?search=${encodeURIComponent(film.title)}` })
  meta.links = [...(meta.links || []), ...originals.map(link('Remake of')), ...remakes.map(link('Remade as'))]
  return meta
}

// The rest of a details page, from TMDB (see normalizeDetailsExtras): runtime, status,
// country, language, age rating, trailers, website, cast and crew. Apps that look the title
// up on TMDB themselves (Nuvio's TMDB setting) put their own values over these, field by
// field, and use these only where theirs are missing, so the two never show twice.
export function applyDetailsExtras(meta, extras) {
  if (!meta || !extras) return meta
  if (extras.runtime) meta.runtime = extras.runtime
  if (extras.status) meta.status = extras.status
  if (extras.country) meta.country = extras.country
  if (extras.language) meta.language = extras.language
  if (extras.ageRating) meta.ageRating = extras.ageRating
  if (extras.website) meta.website = extras.website
  if (extras.trailers?.length) {
    // `trailers` is what Nuvio reads; `trailerStreams` is Stremio's form
    meta.trailers = extras.trailers.map((t) => ({ source: t.key, type: t.type, name: t.name, site: 'YouTube', official: t.official }))
    meta.trailerStreams = extras.trailers.map((t) => ({ ytId: t.key, title: t.name }))
  }
  applyCredits(meta, extras.credits)
  if (extras.ageRating) meta.app_extras = { ...(meta.app_extras || {}), certification: extras.ageRating }
  return meta
}

// A poster preview (Stremio Meta Preview) from a row with PREVIEW_COLUMNS
export function previewMeta(row) {
  const meta = {
    id: contentId(row),
    type: dbMediaTypeToContractType(row.media_type),
    name: row.title,
    description: row.overview,
    releaseInfo: formatReleaseInfo(row),
    poster: tmdbImageUrl('poster', row.poster_path),
    background: tmdbImageUrl('backdrop', row.backdrop_path),
    genres: CatalogEngine.parseGenres(row.genres),
  }
  const logo = tmdbImageUrl('logo', row.logo_path)
  if (logo) meta.logo = logo
  if (IMDB_ID_PATTERN.test(row.imdb_id || '')) meta.imdb_id = row.imdb_id
  return meta
}


function sortValue(row, key) {
  switch (key) {
    case 'release_date': return row.release_date || ''
    case 'latest_activity': return latestActivityDate(row) || ''
    case 'vote_average': return row.vote_average || 0
    case 'vote_count': return row.vote_count || 0
    case 'popularity':
    default: return row.popularity || 0
  }
}

// Compare two rows by every key of a sort config, in order ({ key: 1 | -1 }).
// Returns 0 when all keys are equal so callers can add their own tie-breaker.
function compareBySortConfig(a, b, sortConfig = {}) {
  for (const [key, dir] of Object.entries(sortConfig)) {
    if (dir === undefined) continue
    const direction = dir > 0 ? 1 : -1
    const valueA = sortValue(a, key)
    const valueB = sortValue(b, key)
    if (valueA < valueB) return -1 * direction
    if (valueA > valueB) return 1 * direction
  }
  return 0
}

// ---------- Cross-media percentile ranking ----------
// Within each media-type cohort: S = (L + 0.5 * E) / N, where L = cohort values lower than
// the row's, E = cohort values equal to it (itself included) and N = cohort rows with a
// valid number. Missing or non-numeric values score -1, below every valid row; 0 is valid.
// Number of entries in an ascending array that are < value (inclusive=false) or <= value (true)
function countBelow(sorted, value, inclusive = false) {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < value || (inclusive && sorted[mid] === value)) lo = mid + 1
    else hi = mid
  }
  return lo
}

function percentileScores(rows, valueOf) {
  const scores = new Map()
  const cohorts = new Map()
  for (const row of rows) {
    const value = valueOf(row)
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      scores.set(row, -1)
      continue
    }
    if (!cohorts.has(row.media_type)) cohorts.set(row.media_type, [])
    cohorts.get(row.media_type).push({ row, value })
  }
  for (const members of cohorts.values()) {
    const sorted = members.map((m) => m.value).sort((a, b) => a - b)
    for (const { row, value } of members) {
      const lower = countBelow(sorted, value)
      const equal = countBelow(sorted, value, true) - lower
      scores.set(row, (lower + 0.5 * equal) / sorted.length)
    }
  }
  return scores
}

function compareTitlesAsc(a, b) {
  const titleA = (a.title || '').toLowerCase()
  const titleB = (b.title || '').toLowerCase()
  if (titleA < titleB) return -1
  if (titleA > titleB) return 1
  return 0
}

// Rank rows by percentile score (higher first). Ties: vote_average desc, title asc,
// tmdb_id asc, media_type asc, so the order is fully deterministic.
// Sets row.sort_score to the percentile (persisted in catalog_results.sort_score).
function rankByPercentile(rows, valueOf) {
  const scores = percentileScores(rows, valueOf)
  const ranked = [...rows].sort((a, b) =>
    (scores.get(b) - scores.get(a)) ||
    ((b.vote_average ?? -1) - (a.vote_average ?? -1)) ||
    compareTitlesAsc(a, b) ||
    (a.tmdb_id - b.tmdb_id) ||
    String(a.media_type).localeCompare(String(b.media_type)))
  for (const row of ranked) row.sort_score = scores.get(row)
  return ranked
}

// Sort keys ranked by per-media-type percentile in mixed movie+series rows.
// Date sorts (Latest, Upcoming, Classics) stay chronological.
const PERCENTILE_SORT_KEYS = new Set(['popularity', 'vote_average'])

// Home rows show posters: a title without one is a blank tile on a TV (search still finds
// it). ROW_REQUIRE_POSTER=false turns this off (the test suite does).
export function rowsNeedPosters() {
  return process.env.ROW_REQUIRE_POSTER !== 'false'
}

function isMixedCatalog(catalog) {
  return Array.isArray(catalog.filter?.media_type) && catalog.filter.media_type.length > 1
}

// Catalog Engine - produces curated collections from database
const CatalogEngine = {
  // Sort titles by every key of the catalog sort config, then by title (ascending)
  sortTitles(titles, sortConfig) {
    return titles.sort((a, b) => compareBySortConfig(a, b, sortConfig) || compareTitlesAsc(a, b))
  },

  // Apply language priority ranking
  applyLanguagePriority: function(titles) {
    return titles.sort((a, b) => {
      const rankA = LanguageClassifier.getRank(a.tamil_audio || LanguageState.UNKNOWN)
      const rankB = LanguageClassifier.getRank(b.tamil_audio || LanguageState.UNKNOWN)
      return rankB - rankA  // Higher priority first (Tamil original > dubbed > english)
    })
  },

  // Parse genres stored as JSON text in the database
  parseGenres: function(genres) {
    if (!genres) return []
    if (Array.isArray(genres)) return genres
    if (typeof genres === 'string') {
      try {
        const parsed = JSON.parse(genres)
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }
    return []
  },

  // Every title with its language state and dub score: what rows are built from. A rebuild
  // of all rows reads this once (refreshCatalogs) instead of once per row.
  async loadCatalogTitles(mediaTypes = null) {
    const query = db.select({ ...RANKING_COLUMNS, poster_path: titles.poster_path })
      .from(titles)
      .leftJoin(
        languageClassifications,
        eq(languageClassifications.title_id, titles.id)
      )
      .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    // string or array (mixed rows)
    return mediaTypes ? query.where(inArray(titles.media_type, [mediaTypes].flat())) : query
  },

  // Build catalog candidates without writing to the database
  // Pure computation: query, filter, sort, rank, limit
  // Returns the limited candidate array or null if catalog not found.
  // loaded: the result of loadCatalogTitles(), when the caller builds several rows
  async buildCatalogCandidates(catalogId, loaded = null) {
    const catalog = catalogById(catalogId)

    if (!catalog) {
      console.warn(`[catalog] ${catalogId} not found`)
      return null
    }

    const filter = catalog.filter || {}

    let allTitles
    if (loaded) {
      // copies: ranking writes a score on each row, and the list is shared between rows
      const types = filter.media_type ? new Set([filter.media_type].flat()) : null
      allTitles = loaded.filter((row) => !types || types.has(row.media_type)).map((row) => ({ ...row }))
    } else {
      allTitles = await this.loadCatalogTitles(filter.media_type || null)
    }

    // Catalog filter rules (language state, genre, release window, votes)
    let filtered = applyCatalogFilters(applyDetectedDubs(allTitles, filter), filter)

    // Every language-filtered catalog requires a verified classification: Tamil originals and
    // English titles from TMDB's original language, dubs from detection (applyDetectedDubs)
    if (filter.tamil_audio) {
      filtered = filtered.filter(title => title.is_verified === true)
    }

    if (rowsNeedPosters()) {
      filtered = filtered.filter(title => Boolean(title.poster_path))
    }

    const [primaryKey, primaryDir] = Object.entries(catalog.sort || {})[0] || []
    let ranked
    if (catalog.trending) {
      // Trending: titles in the source trending lists, then recent popular titles
      ranked = await this.rankTrending(filtered, catalog.trending)
    } else if (isMixedCatalog(catalog) && PERCENTILE_SORT_KEYS.has(primaryKey) && primaryDir < 0) {
      // Mixed movie+series rows: per-media-type percentile, then one combined order
      ranked = rankByPercentile(filtered, (row) => row[primaryKey])
    } else {
      // Catalog sort, then language priority. Array.prototype.sort is stable, so
      // language priority becomes the primary key and the catalog sort orders
      // titles within each language state (only search catalogs mix states).
      ranked = this.applyLanguagePriority(this.sortTitles(filtered, catalog.sort))
    }

    // Genre rows with Indian dubs: Tamil titles first, a dub in every third place
    const states = [catalog.filter?.tamil_audio].flat()
    if (catalog.filter?.dub_origin && states.includes(LanguageState.ORIGINAL) && states.includes(LanguageState.DUBBED)) {
      ranked = blendDubs(ranked)
    }

    return ranked.slice(0, rowSize())
  },

  // Trending order: rows in the source trending snapshots first, ranked by their
  // trending position (percentile per media type), then the top-up pool: rows released
  // or first aired in the last `top_up_days`, ranked by popularity percentile.
  // Top-up rows get sort_score below every trending row (score - 2).
  async rankTrending(rows, { sources, top_up_days: topUpDays }) {
    const snapshot = await db.select({ title_id: titleSourceRankings.title_id, rank: titleSourceRankings.rank })
      .from(titleSourceRankings)
      .where(inArray(titleSourceRankings.source, sources))
    const trendingRank = new Map(snapshot.map((entry) => [entry.title_id, entry.rank]))

    const today = isoDate()
    const cutoff = isoDateInDays(-topUpDays)
    const trending = rows.filter((row) => trendingRank.has(row.id))
    const topUp = rows.filter((row) => !trendingRank.has(row.id) &&
      row.release_date && row.release_date >= cutoff && row.release_date <= today)

    const rankedTrending = rankByPercentile(trending, (row) => -trendingRank.get(row.id))
    const rankedTopUp = rankByPercentile(topUp, (row) => row.popularity)
    for (const row of rankedTopUp) row.sort_score -= 2
    return [...rankedTrending, ...rankedTopUp]
  },

  // Replace a catalog's results in one transaction: the old rows go and the new ones are
  // written in a single statement. A failure rolls back and leaves the previous results.
  async replaceCatalogResults(catalogId, candidates) {
    const rows = candidates.map((title, index) => ({
      id: `catalog_${catalogId}_${title.media_type}_${title.tmdb_id}`,
      catalog_id: catalogId,
      title_id: title.id,
      position: index + 1,
      sort_score: title.sort_score ?? (title.popularity || title.vote_average || 0),
    }))
    await db.transaction(async (tx) => {
      await tx.delete(catalogResults).where(eq(catalogResults.catalog_id, catalogId))
      if (rows.length > 0) await tx.insert(catalogResults).values(rows)
    })
  },

  // Read previously persisted catalog results for API responses
  // Read-only — no writes to the database
  async getCatalogResults(catalogId, limit = 20, page = 1, offset = null, prefs = {}) {
    const catalog = catalogById(catalogId)
    if (!catalog) return null

    // Validate and bound pagination
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100)
    const safePage = Math.max(parseInt(page, 10) || 1, 1)
    const safeOffset = offset !== null && offset !== undefined ? Math.max(0, parseInt(offset, 10) || 0) : (safePage - 1) * safeLimit

    const whereConditions = [
      eq(catalogResults.catalog_id, catalogId),
      ...userFilterConditions(catalogId, prefs),
    ]
    if (!isMixedCatalog(catalog)) {  // mixed rows hold both media types
      whereConditions.push(eq(titles.media_type, catalog.type === 'series' ? 'tv' : 'movie'))
    }

    const results = await db.select(PREVIEW_COLUMNS)
      .from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(and(...whereConditions))
      .orderBy(catalogResults.position)
      .limit(safeLimit)
      .offset(safeOffset)

    return results.map(previewMeta)
  },

  // The first posters of several rows, as an install link's preferences show them, in one
  // query (the setup page previews every row it lists): Map row id → [poster url]
  async rowPosters(catalogIds, prefs = {}, perRow = 4) {
    const ids = catalogIds.filter((id) => catalogById(id))
    if (ids.length === 0) return new Map()
    const conditions = [inArray(catalogResults.catalog_id, ids), sql`${titles.poster_path} IS NOT NULL`, ...userFilterConditions(null, { ...prefs, hide_upcoming: false, hide_in_cinemas: false })]
    // Upcoming titles stay in the Upcoming row, whatever the settings (userFilterConditions)
    if (prefs.hide_upcoming) conditions.push(sql`(${catalogResults.catalog_id} = 'ta_upcoming' OR ${releasedCondition()})`)
    if (prefs.hide_in_cinemas) conditions.push(sql`(${catalogResults.catalog_id} = 'ta_upcoming' OR NOT ${onlyInCinemas()})`)
    const ranked = db.select({
      catalog_id: catalogResults.catalog_id,
      poster_path: titles.poster_path,
      n: sql`row_number() OVER (PARTITION BY ${catalogResults.catalog_id} ORDER BY ${catalogResults.position})`.as('n'),
    }).from(catalogResults)
      .innerJoin(titles, eq(catalogResults.title_id, titles.id))
      .where(and(...conditions))
      .as('ranked')
    const rows = await db.select({ catalog_id: ranked.catalog_id, poster_path: ranked.poster_path }).from(ranked)
      .where(sql`${ranked.n} <= ${perRow}`).orderBy(ranked.catalog_id, ranked.n)
    const posters = new Map(ids.map((id) => [id, []]))
    for (const row of rows) posters.get(row.catalog_id).push(tmdbImageUrl('poster', row.poster_path))
    return posters
  },

  // Stored titles among the ids: Map id → { meta (poster preview), passes (the install
  // link's preferences, passesUserFilters) }
  async getPreviewsByIds(titleIds, prefs = {}) {
    if (titleIds.length === 0) return new Map()
    const rows = await db.select({ ...PREVIEW_COLUMNS, ...filterColumns(prefs) }).from(titles)
      .where(inArray(titles.id, titleIds))
    return new Map(rows.map((row) => [row.id, { meta: previewMeta(row), passes: passesUserFilters(row, null, prefs) }]))
  },

  // Every match of a search in one search row, ranked: [{ id (the id the title is served
  // under), titleId }]. Matching ignores case, accents, spaces and punctuation
  // (titles.search_key).
  async searchCatalogAll(catalogId, query, prefs = {}) {
    return (await this.searchCatalogMatches(catalogId, query, prefs)).matches
  },

  // The matches of a search, ranked, at least the first `upTo` of them: { matches, complete }.
  // The route pages through them and, past their end, through TMDB's matches
  // (search-fallback.js), which needs every match (complete: true): how many there are and
  // which titles they are. For the first pages the database ranks the matches by the best
  // place each can get (searchLanguageSql, searchRelevanceSql) and sends the page and a hundred
  // more; these are ranked exactly here, and those that come before the last one sent are
  // certain to be the first of the whole list (no title left behind can get ahead of it).
  // When fewer than `upTo` are certain, every match is read after all.
  // Only the columns ranking and filtering need are read; previewsInOrder() reads the rest
  // for the page shown.
  async searchCatalogMatches(catalogId, query, prefs = {}, { upTo = Infinity } = {}) {
    const catalog = catalogById(catalogId)
    if (!catalog) return { matches: [], complete: true }

    const trimmedQuery = query ? query.trim() : ''
    // Validate query length: 200 Unicode code points max, never silently truncate
    if (Array.from(trimmedQuery).length > MAX_SEARCH_QUERY_LENGTH) {
      throw new Error(`Search query exceeds maximum length of ${MAX_SEARCH_QUERY_LENGTH} Unicode code points`)
    }
    // Nothing left to match with ("!!!"): no results, instead of every title
    if (!searchFold(trimmedQuery)) return { matches: [], complete: true }

    prefs = searchPrefs(prefs)
    const mediaType = catalog.type === 'series' ? 'tv' : 'movie'
    // The row's rules (language, genre, release window, votes), verified titles only, and the
    // install link's preferences
    const searchFilter = catalog.filter.unscripted === 'search' ? { ...catalog.filter, unscripted: 'include', shorts: 'include' } : catalog.filter
    const language = searchLanguageSql(searchFilter, mediaType)
    const languageBound = language.bound
    // A person's name finds their films and series too
    const people = await peopleNamed(trimmedQuery)
    const relevance = searchRelevanceSql(trimmedQuery, people)
    // Every search row is ordered by popularity; another order would need its own window
    const sortedByPopularity = JSON.stringify(catalog.sort) === JSON.stringify({ popularity: -1 })
    const window = sortedByPopularity && upTo <= SEARCH_WINDOW_MAX_END ? upTo + SEARCH_WINDOW : null

    const read = (limit) => {
      const query = db.select({
        ...RANKING_COLUMNS,
        age_rating: titles.age_rating,
        relevance: relevance.mapWith(Number),
        language_bound: languageBound.mapWith(Number),
      })
        .from(titles)
        // one classification per title (unique index); a title without one has a null tamil_audio
        .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
        .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
        .where(and(
          eq(titles.media_type, mediaType),
          // search_key holds the title and the original title (usually the Tamil-script
          // title for Tamil films), folded; a folded query has no LIKE wildcards left in it
          sql`search_fold(${trimmedQuery}) <> '' AND (${titles.search_key} LIKE '%' || search_fold(${trimmedQuery}) || '%'${people ? sql` OR ${titles.id} IN ${titlesOf(people)}` : sql``})`,
          // what the rules below leave out anyway is not read: the row's languages and the
          // install link's preferences (a kids profile leaves out most matches)
          language.possible,
          ...userFilterConditions(catalogId, prefs),
        ))
      return limit ? query.orderBy(sql`${languageBound} DESC`, sql`${relevance} DESC`, sql`COALESCE(${titles.popularity}, 0) DESC`, titles.tmdb_id).limit(limit) : query
    }

    // Ranked by language (original > dubbed > English), then how well it matches (exact >
    // starts with > contains; a person's titles by how clearly the search is their name),
    // then popularity, then TMDB id
    const rank = (rows) => applyCatalogFilters(applyDetectedDubs(rows, searchFilter), searchFilter)
      .filter((title) => title.is_verified === true && passesUserFilters(title, catalogId, prefs))
      .map((title) => ({ title, language: SEARCH_LANGUAGE_PRIORITY[title.tamil_audio] || 0, relevance: title.relevance }))
      .sort(compareSearchMatches)
    const asMatches = (ranked) => ranked.map(({ title }) => ({ id: contentId(title), titleId: title.id }))

    if (window) {
      const rows = await read(window)
      if (rows.length < window) return { matches: asMatches(rank(rows)), complete: true }
      const last = rows.at(-1)
      const bound = { language: last.language_bound, relevance: last.relevance, title: last }
      const ranked = rank(rows)
      const certain = ranked.findIndex((entry) => compareSearchMatches(entry, bound) >= 0)
      const sure = certain === -1 ? ranked.length : certain
      if (sure >= upTo) return { matches: asMatches(ranked.slice(0, sure)), complete: false }
    }
    return { matches: asMatches(rank(await read(null))), complete: true }
  },

  // Previews of these stored titles, in this order (one leaves the list if it is gone).
  // decorate(meta, titleId), when given, may add to each preview.
  async previewsInOrder(titleIds, decorate = null) {
    if (titleIds.length === 0) return []
    const rows = await db.select(PREVIEW_COLUMNS).from(titles).where(inArray(titles.id, titleIds))
    const byId = new Map(rows.map((row) => [row.id, row]))
    return titleIds.filter((id) => byId.has(id)).map((id) => {
      const meta = previewMeta(byId.get(id))
      decorate?.(meta, id)
      return meta
    })
  },

  // The TMDB id of a stored title with this IMDb id, or null. (The meta route asks TMDB about
  // an IMDb id we don't store.)
  async tmdbIdForImdbId(imdbId, mediaType) {
    if (!IMDB_ID_PATTERN.test(imdbId)) return null
    try {
      const rows = await db.select({ tmdb_id: titles.tmdb_id }).from(titles)
        .where(and(eq(titles.imdb_id, imdbId), eq(titles.media_type, mediaType === 'series' ? 'tv' : 'movie')))
        .limit(1)
      return rows[0]?.tmdb_id ?? null
    } catch (error) {
      error.isDB = true
      throw error
    }
  },

  // Metadata lookup by canonical tmdb: ID + media type (films and series are numbered
  // separately on TMDB, so the type is part of the identity)
  // DB-first: return cached metadata without TMDB request
  // Cache-fill fallback: TMDBService.getTitleByTmdbId may write to DB (deliberate cache-fill)
  // Returns Stremio Meta Object or null if not found
  // options.beforeCacheFill: called before a DB miss falls through to TMDB;
  // it may throw (e.g. a RateLimitError) to refuse the TMDB request.
  // options.onIncomplete: called when a part of the page (its cast, episodes, dub line…) could not
  // be had now: that answer must not be kept.
  async getTitleMeta(canonicalId, mediaType, { beforeCacheFill, onIncomplete = () => {} } = {}) {
    // Validate canonical tmdb: ID format
    const tmdbMatch = canonicalId.match(/^tmdb:(\d+)$/)
    if (!tmdbMatch) {
      return null
    }

    const tmdbId = parseInt(tmdbMatch[1], 10)
    const dbMediaType = mediaType === 'series' ? 'tv' : 'movie'
    const requestedTitleId = titleId(dbMediaType, tmdbId)

    let titleData = null
    let titleResult

    // DB-first lookup: titles only, no languageClassifications join
    // PostgreSQL errors (including ECONNREFUSED, SQLSTATE violations) → isDB
    try {
      titleResult = await db.select({
        id: titles.id,
        tmdb_id: titles.tmdb_id,
        title: titles.title,
        original_title: titles.original_title,
        overview: titles.overview,
        release_date: titles.release_date,
        first_air_date: titles.release_date,
        vote_average: titles.vote_average,
        vote_count: titles.vote_count,
        popularity: titles.popularity,
        media_type: titles.media_type,
        status: titles.status,
        last_aired: titles.last_aired,
        series_type: titles.series_type,
        is_adult: titles.is_adult,
        logo_path: titles.logo_path,
        imdb_id: titles.imdb_id,
        tmdb_language: titles.tmdb_language,
        genres: titles.genres,
        poster_path: titles.poster_path,
        backdrop_path: titles.backdrop_path,
        updated_at: titles.updated_at,
      })
        .from(titles)
        .where(eq(titles.id, requestedTitleId))
        .limit(1)
    } catch (error) {
      error.isDB = true
      throw error
    }

    if (titleResult.length > 0) {
      titleData = titleResult[0]
      // A stored title that is not out yet: ask TMDB again once a day when someone opens it, in
      // the background, for the next opening. Counted and limited like a new title; if it can't
      // be done, the stored copy is shown.
      const age = Date.now() - (titleData.updated_at?.getTime() ?? 0)
      if (!isReleased(titleData) && age > UNRELEASED_REFRESH_MS) {
        try {
          if (beforeCacheFill) beforeCacheFill()
          const refresh = TMDBService.refreshTitle(tmdbId, dbMediaType).catch((error) => console.warn(`[meta] refresh of ${requestedTitleId} failed: ${errorMessage(error)}`))
          if (age > UNRELEASED_WAIT_MS) {
            titleData = (await refresh) || titleData
          } else {
            background(refresh)
            onIncomplete() // this answer is not kept: the next opening has the new copy
          }
        } catch (error) {
          if (!error.isRateLimited && !error.isConfigRequired) console.warn(`[meta] ${requestedTitleId} not refreshed: ${errorMessage(error)}`)
        }
      }
    } else {
      // TMDB numbers films and series separately (film 1416 and series 1416 are different
      // titles), so a title stored under the other type says nothing about this one.
      // Hidden by the owner: answered like a title TMDB does not have
      try {
        if (await isHidden(requestedTitleId)) return null
      } catch (error) {
        error.isDB = true
        throw error
      }
      // TMDB cache-fill fallback (may write to DB — deliberate)
      // TMDB network/API failures → isTMDB
      if (beforeCacheFill) beforeCacheFill()
      try {
        const synced = await TMDBService.getTitleByTmdbId(tmdbId, dbMediaType)
        if (!synced) {
          return null
        }
        titleData = synced
        // A foreign title new to us: judge whether it has a Tamil dub (one more TMDB request;
        // an Indian title also gets its remake and Wikipedia checks). The page waits briefly, so the dub
        // line can show on this first opening; a slow check finishes in the background.
        // DUB_ON_OPEN=off turns it off.
        if (synced.tmdb_language && synced.tmdb_language !== 'ta' && String(process.env.DUB_ON_OPEN || 'on').toLowerCase() !== 'off') {
          const check = background(detectTitleDub(dbMediaType, tmdbId).catch((error) => console.warn(`[dubs] check of ${requestedTitleId} on opening failed: ${error.message}`)))
          const done = await Promise.race([check.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), DUB_ON_OPEN_WAIT_MS))])
          if (!done) onIncomplete() // the next opening has the dub line
        }
      } catch (error) {
        // Never overwrite an existing isDB classification (from TMDBService's internal DB writes)
        if (!error.isDB) {
          error.isTMDB = true
        }
        throw error
      }
    }

    // Validate returned media type matches requested type (fail-closed)
    if (titleData && dbMediaTypeToContractType(titleData.media_type) !== mediaType) {
      return null
    }

    const meta = this.serializeMeta(titleData)

    // Series need an episode list (videos) or clients cannot show/play episodes; every
    // details page shows cast and crew. Both come from TMDB (cached) and are fetched side by
    // side; a failure leaves that part out rather than failing the whole request.
    const optional = async (what, load) => {
      try {
        return await load()
      } catch (error) {
        console.warn(`[meta] ${what} unavailable for ${titleData.media_type}/${titleData.tmdb_id}: ${errorMessage(error)}`)
        onIncomplete()
        return null
      }
    }
    const id = titleId(titleData.media_type, titleData.tmdb_id)
    const [videos, extras, remakes, detection, streaming] = await Promise.all([
      titleData.media_type === 'tv' ? optional('Episode list', () => TMDBService.getSeriesVideos(titleData.tmdb_id, { onStale: onIncomplete })) : null,
      optional('Details', () => TMDBService.getDetailsExtras(titleData.tmdb_id, titleData.media_type, { releaseDate: titleData.release_date, onStale: onIncomplete })),
      titleData.media_type === 'movie' ? optionalRemakes(titleData.tmdb_id, onIncomplete) : [],
      titleData.tmdb_language === 'ta' ? null : optionalDubDetection(id, onIncomplete),
      optional('Streaming services', () => titleStreamingLine(id)),
    ])
    if (Array.isArray(videos) && videos.length > 0) meta.videos = videos
    applyDetailsExtras(meta, extras)
    // Not out yet: said first, where it is read before Play is pressed
    const notice = releaseNotice(titleData)
    meta.description = paragraphs(notice, meta.description)
    // below the description (Nuvio shows the story first): where it streams, then the dub
    // and remake lines
    meta.description = paragraphs(meta.description, streaming, dubLabel(titleData, detection))
    // after the details: those set the cast links, and remakes add to them
    applyRemakes(meta, remakes, titleData.tmdb_id)

    return meta
  },

  // Serialize title data to Stremio Meta Object
  // Restricted to documented Meta Object fields only
  // No internal language classification fields, no ratings (the app shows them from imdb_id), no fabricated artwork.
  // Movies with an IMDb id get behaviorHints.defaultVideoId for stream-addon compatibility.
  serializeMeta(titleData) {
    const contractType = dbMediaTypeToContractType(titleData.media_type)
    const name = titleData.name ?? titleData.title
    const releaseInfo = titleData.media_type === 'tv'
      ? formatReleaseInfo(titleData)
      : titleData.release_date

    const meta = {
      id: contentId(titleData),
      type: contractType,
      name,
    }

    if (titleData.overview) meta.description = titleData.overview
    if (releaseInfo) meta.releaseInfo = releaseInfo
    const parsedGenres = this.parseGenres(titleData.genres)
    if (parsedGenres.length > 0) meta.genres = parsedGenres
    const poster = titleData.poster_url ?? tmdbImageUrl('poster', titleData.poster_path)
    const background = titleData.backdrop_url ?? tmdbImageUrl('backdrop', titleData.backdrop_path)
    if (poster) meta.poster = poster
    if (background) meta.background = background
    const logo = tmdbImageUrl('logo', titleData.logo_path)
    if (logo) meta.logo = logo
    if (IMDB_ID_PATTERN.test(titleData.imdb_id || '')) meta.imdb_id = titleData.imdb_id
    // Stream addons mostly look movies up by IMDb id: the app then asks them for streams
    // of tt… instead of tmdb:… (series do the same through their episode ids)
    if (titleData.media_type === 'movie' && IMDB_ID_PATTERN.test(titleData.imdb_id || '')) {
      meta.behaviorHints = { defaultVideoId: titleData.imdb_id }
    }

    return meta
  },
}

// Export the catalog engine
export { CatalogEngine, ALL_CATALOGS, applyDetectedDubs, blendDubs, passesUserFilters, userFilterConditions, PREVIEW_COLUMNS, getCatalogType, MAX_SEARCH_QUERY_LENGTH, SEARCH_LANGUAGE_PRIORITY, normalizeGenreTokens, applyCatalogFilters, percentileScores, rankByPercentile }