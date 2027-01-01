// Browsing the whole library by genre, year, person, streaming service, festival or birthday.
//
// The home rows are built by the worker and stored (catalog_results). These lists are not:
// there are far too many combinations, so each request is one query over the stored titles.
//
// Two ways in:
//  - browse catalogs (BROWSE_CATALOGS), for the apps' Discover screens. The value chosen
//    travels as the catalog's `genre` extra, the one drop-down Stremio and Nuvio offer, so a
//    "genre" here can be a year, a person's name or a streaming service. Nuvio's collections
//    (src/catalog/collections.js) are folders that each open one of these lists.
//  - filter rows (filterRowInfo): one fixed filter as a home row, added on the configure page.
//
// Every list holds a language's own titles (Tamil originals today), best known first; the
// lists by streaming service have the latest arrival first, festival releases the latest
// year first, and the birthday lists go star by star.

import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db, latestOnly } from '../db/index.js'
import { derivedValue, forgetDerived } from '../db/derived.js'
import { titles, languageClassifications, people, titlePeople, streamingProviders, titleStreaming, dubDetections } from '../db/schema.js'
import { LanguageState } from '../language/index.js'
import { dubThresholds, hasDubEvidence, statesDub } from '../language/dub-signals.js'
import { TMDB_IMAGE_BASE_URL } from '../tmdb/client.js'
import { CatalogEngine, PREVIEW_COLUMNS, previewMeta, userFilterConditions, searchFold, rowsNeedPosters, notShortCondition } from './engine.js'
import { notTvSerialCondition } from './tv-serials.js'
import { peopleNamed } from './people-search.js'
import { streamingCountry, serviceGroups, serviceKey, serviceName, serviceRank, streamingColumns, streamingListDaySql, streamingServices } from './streaming.js'
import { FESTIVALS, festivalNamed, movingFestivalDates } from './festivals.js'
import { isoDate, isoDateInDays, paragraphs, slug, todayInIndia, TtlCache } from '../helpers.js'

// Languages that can be browsed: TMDB's code for the original language, and its name in row names
export const LANGUAGES = { ta: 'Tamil' }

// m = films, s = series, x = both
const MEDIA = { m: ['movie'], s: ['tv'], x: ['movie', 'tv'] }
const MEDIA_NAMES = { m: 'Movies', s: 'Series', x: 'Movies & Series' }

// TMDB's genre names, as stored in titles.genres (films and series have their own lists)
export const GENRES = {
  m: ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'Thriller', 'War', 'Western'],
  s: ['Action & Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Kids', 'Mystery', 'News', 'Reality', 'Sci-Fi & Fantasy', 'Soap', 'Talk', 'War & Politics', 'Western'],
}

// The people a title is listed under. Series have creators where films have directors.
const PERSON_ROLES = { cast: ['cast'], director: ['director', 'creator'], composer: ['composer'] }
const PERSON_NAMES = { cast: 'Actor', director: 'Director', composer: 'Music Director' }
const EVERY_ROLE = [...new Set(Object.values(PERSON_ROLES).flat())]
// How many names a Discover drop-down offers, and how many titles a person needs to be offered
const PERSON_OPTIONS = { cast: 150, director: 100, composer: 60 }
export const MIN_TITLES_OFFERED = 3

// Birthday stars: the best-known actors, directors and music directors whose birthday falls
// in this week or this month. Fewer than the drop-downs offer: a star here is someone a
// family knows by name. With these, a week has two stars on average, and five weeks of the
// year have none (December 2026). A list goes star by star, today's first, then the best
// known (the month's list starts with this week's), with this many of each one's films.
export const BIRTHDAY_STARS = { cast: 60, director: 40, composer: 25 }
const BIRTHDAY_SPANS = { week: 'This week', month: 'This month' }
const BIRTHDAY_ROW_NAMES = { week: 'Birthday Stars This Week', month: 'Birthday Stars This Month' }
const FILMS_PER_STAR = 10

// The lists by streaming service: every service together is the first choice of the
// drop-down, and a service is offered once it has this many titles of the kind listed
export const ALL_SERVICES = { key: 'all', label: 'All services' }
// The tiles of the "Tamil on OTT" collection open the dubs on a service as a choice of the
// Tamil lists that their drop-down never offers, "Netflix (dubbed)", in a tab of their own
// ("Tamil Movies on OTT · Netflix (dubbed)"): Nuvio sends a tile's choice as it is, offered
// or not. So the tiles need no list of dubs on Discover, where "Tamil Dubbed Movies on OTT"
// is there only for a person who asks for it (DISCOVER_LISTS).
const DUBBED_SUFFIX = ' (dubbed)'
export const dubbedChoice = (label) => `${label}${DUBBED_SUFFIX}`
export const MIN_TITLES_PER_SERVICE = 5

// Years before this one are offered a decade at a time ("1970s"): few titles each
const FIRST_SINGLE_YEAR = 1980
const EARLIEST_YEAR = 1900

// The lists a person can have on Discover, in the order the configure page offers them, each
// standing for its movies and its series (about: said under it on the page). All but the dubs by streaming service are there
// unless a person leaves them out. A collection's tiles open these lists, so a collection
// needs its lists on (collections.js).
export const DISCOVER_LISTS = [
  { key: 'genre', label: 'By genre' },
  { key: 'ott', label: 'By streaming service' },
  { key: 'ott_dubbed', label: 'Tamil dubs by streaming service', optional: true, about: 'Also in the Tamil on OTT collection' },
  { key: 'year', label: 'By year' },
  { key: 'festival', label: 'Festival releases' },
  { key: 'birthday', label: 'Birthday stars' },
  { key: 'cast', label: 'By actor' },
  { key: 'director', label: 'By director' },
  { key: 'composer', label: 'By music director' },
]
export const DEFAULT_DISCOVER = DISCOVER_LISTS.filter((list) => !list.optional).map((list) => list.key)
// Which of DISCOVER_LISTS a list is
export const discoverKey = (catalog) => (catalog.audio === 'dubbed' ? 'ott_dubbed' : catalog.facet)

// The names say whether they hold movies or series. Nuvio names a collection folder's tabs
// from the list's name and its choice ("Tamil Movies on OTT · Netflix"), and adds the type
// only when its "Show catalog type" setting is on; with it off, a name without the type
// would give a folder's movies and series tabs the same name. An addon cannot name a tab.
export const BROWSE_CATALOGS = [
  { id: 'ta_browse_genre_movies', type: 'movie', name: 'Tamil Movies by Genre', language: 'ta', media: 'm', facet: 'genre' },
  { id: 'ta_browse_ott_movies', type: 'movie', name: 'Tamil Movies on OTT', language: 'ta', media: 'm', facet: 'ott' },
  { id: 'ta_browse_ott_dubbed_movies', type: 'movie', name: 'Tamil Dubbed Movies on OTT', language: 'ta', media: 'm', facet: 'ott', audio: 'dubbed' },
  { id: 'ta_browse_year_movies', type: 'movie', name: 'Tamil Movies by Year', language: 'ta', media: 'm', facet: 'year' },
  { id: 'ta_browse_festival_movies', type: 'movie', name: 'Tamil Festival Releases', language: 'ta', media: 'm', facet: 'festival' },
  { id: 'ta_browse_birthday_movies', type: 'movie', name: 'Tamil Birthday Stars', language: 'ta', media: 'm', facet: 'birthday' },
  { id: 'ta_browse_actors', type: 'movie', name: 'Tamil Movies by Actor', language: 'ta', media: 'm', facet: 'cast' },
  { id: 'ta_browse_directors', type: 'movie', name: 'Tamil Movies by Director', language: 'ta', media: 'm', facet: 'director' },
  { id: 'ta_browse_composers', type: 'movie', name: 'Tamil Movies by Music Director', language: 'ta', media: 'm', facet: 'composer' },
  { id: 'ta_browse_genre_series', type: 'series', name: 'Tamil Series by Genre', language: 'ta', media: 's', facet: 'genre' },
  { id: 'ta_browse_ott_series', type: 'series', name: 'Tamil Series on OTT', language: 'ta', media: 's', facet: 'ott' },
  { id: 'ta_browse_ott_dubbed_series', type: 'series', name: 'Tamil Dubbed Series on OTT', language: 'ta', media: 's', facet: 'ott', audio: 'dubbed' },
  { id: 'ta_browse_year_series', type: 'series', name: 'Tamil Series by Year', language: 'ta', media: 's', facet: 'year' },
]
const catalogsById = new Map(BROWSE_CATALOGS.map((catalog) => [catalog.id, catalog]))

export function browseCatalog(id) {
  return catalogsById.get(id) || null
}

// ============ Filters ============

// '1995' -> that year; '1990s' -> that decade. null for anything else.
export function yearRange(label, thisYear = new Date().getUTCFullYear()) {
  const match = /^(\d{4})(s?)$/.exec(String(label))
  if (!match) return null
  const year = Number(match[1])
  const decade = match[2] === 's'
  if (year < EARLIEST_YEAR || year > thisYear + 1 || (decade && year % 10 !== 0)) return null
  return { from: `${year}-01-01`, to: `${decade ? year + 9 : year}-12-31`, decade }
}

// The titles a list can hold: a language's own titles of the kind asked for. The same rule
// as the home rows: a verified classification, no short film (engine.js), no TV channel's serial
// (tv-serials.js), and a poster (a title without one is a blank tile on a TV;
// ROW_REQUIRE_POSTER=false turns that off).
export function eligibleConditions({ language, media, audio }) {
  if (audio === 'dubbed') return dubbedConditions({ language, media })
  const conditions = [
    eq(titles.tmdb_language, language),
    inArray(titles.media_type, MEDIA[media]),
    eq(languageClassifications.tamil_audio, LanguageState.ORIGINAL),
    eq(languageClassifications.is_verified, true),
    notShortCondition(),
    notTvSerialCondition(),
  ]
  if (rowsNeedPosters()) conditions.push(sql`COALESCE(${titles.poster_path}, '') <> ''`)
  return conditions
}

// The dubs into a language, found as the home rows find them (applyDetectedDubs in
// src/catalog/engine.js): a title whose stored state is dubbed, or one made in another
// language whose dub score reaches the threshold of its kind, never adult or unreleased. The query must
// left-join language_classifications and dub_detections. Only the lists by streaming service
// read dubs.
function dubbedConditions({ language, media }) {
  const thresholds = dubThresholds()
  // a score is at most 1: a threshold that is not a number turns detection off
  const limit = (value) => (Number.isFinite(value) ? value : 2)
  const today = isoDate()
  const stored = sql`(${languageClassifications.tamil_audio} = ${LanguageState.DUBBED} AND ${languageClassifications.is_verified} = true)`
  const detected = sql`(COALESCE(${titles.tmdb_language}, '') <> ${language}
    AND COALESCE(${titles.is_adult}, false) = false
    AND COALESCE(${titles.release_date}, '') <> '' AND ${titles.release_date} <= ${today}
    AND ${dubDetections.score} >= CASE WHEN ${titles.media_type} = 'tv' THEN ${limit(thresholds.tv)}::real ELSE ${limit(thresholds.movie)}::real END)`
  const conditions = [inArray(titles.media_type, MEDIA[media]), sql`(${stored} OR ${detected})`, notShortCondition()]
  if (rowsNeedPosters()) conditions.push(sql`COALESCE(${titles.poster_path}, '') <> ''`)
  return conditions
}

// The condition for one filter value, or null when the value means nothing.
// value: a TMDB genre name, a year or decade label, a festival's key, or a TMDB person id
// (in a birthday list the person counts in any role).
function facetCondition({ media, facet, value }) {
  if (facet === 'festival') {
    const festival = festivalNamed(value)
    if (!festival) return null
    // release_date is YYYY-MM-DD: the month and day are its characters 6 to 10
    if (festival.fixed) return sql`substr(${titles.release_date}, 6, 5) BETWEEN ${festival.fixed.from} AND ${festival.fixed.to}`
    return inArray(titles.release_date, movingFestivalDates(festival, new Date().getUTCFullYear() + 1))
  }
  if (facet === 'genre') {
    // genres is a JSON list of names; the quotes keep "Action" from matching "Action & Adventure"
    return (GENRES[media] || []).includes(value) ? sql`position(${JSON.stringify(value)} in ${titles.genres}) > 0` : null
  }
  if (facet === 'year') {
    const range = yearRange(value)
    return range ? and(gte(titles.release_date, range.from), lte(titles.release_date, range.to)) : null
  }
  const roles = facet === 'birthday' ? EVERY_ROLE : PERSON_ROLES[facet]
  if (!roles || !Number.isInteger(value) || value <= 0) return null
  return sql`EXISTS (SELECT 1 FROM ${titlePeople} WHERE ${titlePeople.title_id} = ${titles.id} AND ${titlePeople.person_id} = ${value} AND ${inArray(titlePeople.role, roles)})`
}

// The reads of a list are never answered from a cache in front of the database (latestOnly): what
// they give may be kept for hours for everyone (src/worker/shared-answers.js)

// One page of a list, as poster previews. Best known first: by number of TMDB votes, which
// puts the films everyone has seen ahead of this week's releases (the Latest and Popular
// rows are where those are). Festival releases go year by year, the latest first, and best
// known first within a year: this Pongal's films, then last Pongal's.
// spec: { language, media, facet, value }; value null lists everything of that kind.
async function listTitles(spec, { skip = 0, limit = 20, prefs = {} } = {}) {
  const conditions = eligibleConditions(spec)
  if (spec.value !== null) {
    const condition = facetCondition(spec)
    if (!condition) return []
    conditions.push(condition)
  }
  // A year chosen by hand wins over the "released in or after" preference
  const readPrefs = spec.facet === 'year' ? { ...prefs, min_year: null } : prefs
  const rows = await db.select(PREVIEW_COLUMNS).from(titles)
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(...conditions, ...userFilterConditions(null, readPrefs), latestOnly))
    .orderBy(...(spec.facet === 'festival' ? [sql`left(${titles.release_date}, 4) DESC`] : []), sql`COALESCE(${titles.vote_count}, 0) DESC`, sql`COALESCE(${titles.popularity}, 0) DESC`, titles.tmdb_id, titles.id)
    .limit(Math.min(Math.max(limit, 1), 100))
    .offset(Math.max(skip, 0))
  return rows.map(previewMeta)
}

// ============ Birthday stars ============

const DAY_MS = 86400000

// The days of the week (Monday to Sunday) or the month that holds `today`, as month-day
// ("12-12"), from today on and then the days already past: the order a list shows its stars
export function birthdayDays(span, today = todayInIndia()) {
  const start = Date.parse(`${today}T00:00:00Z`)
  const day = (offset) => new Date(start + offset * DAY_MS).toISOString().slice(5, 10)
  let before
  let after
  if (span === 'week') {
    before = (new Date(start).getUTCDay() + 6) % 7 // days since Monday
    after = 6 - before
  } else if (span === 'month') {
    before = Number(today.slice(8, 10)) - 1
    after = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate() - before - 1
  } else {
    return []
  }
  const days = []
  for (let offset = 0; offset <= after; offset++) days.push(day(offset))
  for (let offset = -before; offset < 0; offset++) days.push(day(offset))
  return days
}

// The stars of a list's language, whatever their birthday: [{ id, name, birthday, standing }],
// those whose birthday is known. standing says how well known: a star's place in the people
// list of their role over the number of stars taken from it (0.02 for the first of 60
// actors), the best of their roles. Kept as a derived value (src/db/derived.js).
function birthdayStars({ language, media }) {
  return derivedValue(`birthday-stars:${language}:${media}`, () => findBirthdayStars({ language, media }))
}
async function findBirthdayStars({ language, media }) {
  const standing = new Map()
  const lists = await Promise.all(Object.entries(BIRTHDAY_STARS).map(async ([facet, count]) =>
    [count, await rankedPeople({ language, media, facet }, { limit: count, minTitles: MIN_TITLES_OFFERED })]))
  for (const [count, ranked] of lists) {
    ranked.forEach((person, index) => {
      const place = (index + 1) / count
      if (!standing.has(person.id) || place < standing.get(person.id)) standing.set(person.id, place)
    })
  }
  const rows = standing.size === 0 ? [] : await db.select({ id: people.id, name: people.name, birthday: people.birthday }).from(people)
    .where(and(inArray(people.id, [...standing.keys()]), sql`COALESCE(${people.birthday}, '') <> ''`))
  return rows.map((row) => ({ ...row, standing: standing.get(row.id) }))
}

// The stars born on one of the days: today's first, then the rest of this week's, then the
// others, each group the best known first. So the month's list starts with the week's.
async function birthdayPeople(spec, days, today = todayInIndia()) {
  if (days.length === 0) return []
  const wanted = new Set(days)
  const thisWeek = new Set(birthdayDays('week', today))
  const group = (star) => {
    const day = star.birthday.slice(5)
    return day === today.slice(5) ? 0 : thisWeek.has(day) ? 1 : 2
  }
  return (await birthdayStars(spec)).filter((star) => wanted.has(star.birthday.slice(5)))
    .sort((a, b) => group(a) - group(b) || a.standing - b.standing || a.id - b.id)
}

// How well a film stands for a star: a lead role counts in full and a small part little (the
// tenth name in the cast a tenth), as the people lists rank people; directing or scoring a
// film counts in full. A much-watched film counts more than an obscure one.
const creditWeight = sql`max(CASE WHEN ${titlePeople.role} = 'cast' THEN ln(2 + COALESCE(${titles.vote_count}, 0)) / (1 + COALESCE(${titlePeople.position}, 0)) ELSE ln(2 + COALESCE(${titles.vote_count}, 0)) END)`

// A span's list, as a Map of title id -> the star it is listed under, in the list's order:
// star by star (birthdayPeople), each with the films that stand for them best
// (FILMS_PER_STAR; a film two of them made is listed once, under the first)
async function birthdayListing(spec, span, prefs, today) {
  const listed = new Map()
  const stars = await birthdayPeople(spec, birthdayDays(span, today), today)
  if (stars.length === 0) return listed
  const credits = await db.select({ person_id: titlePeople.person_id, id: titles.id, votes: titles.vote_count, weight: creditWeight.mapWith(Number) }).from(titlePeople)
    .innerJoin(titles, eq(titles.id, titlePeople.title_id))
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(inArray(titlePeople.person_id, stars.map((star) => star.id)), inArray(titlePeople.role, EVERY_ROLE), ...eligibleConditions(spec), ...userFilterConditions(null, prefs), latestOnly))
    .groupBy(titlePeople.person_id, titles.id)
  credits.sort((a, b) => b.weight - a.weight || (b.votes ?? 0) - (a.votes ?? 0) || a.id.localeCompare(b.id))
  const filmsOf = new Map()
  for (const credit of credits) {
    if (!filmsOf.has(credit.person_id)) filmsOf.set(credit.person_id, [])
    filmsOf.get(credit.person_id).push(credit.id)
  }
  for (const star of stars) {
    let taken = 0
    for (const id of filmsOf.get(star.id) || []) {
      if (taken >= FILMS_PER_STAR) break
      if (listed.has(id)) continue
      listed.set(id, star)
      taken += 1
    }
  }
  return listed
}

// The entries of one page of a list: from skip, at most limit (1 to 100)
function pageOf(list, skip, limit) {
  const start = Math.max(skip, 0)
  return list.slice(start, start + Math.min(Math.max(limit, 1), 100))
}

// One page of a span's list. Each film's description starts by saying whose birthday it is.
async function listBirthdayTitles(spec, span, { skip = 0, limit = 20, prefs = {} } = {}) {
  const today = todayInIndia()
  const listed = await birthdayListing(spec, span, prefs, today)
  return CatalogEngine.previewsInOrder(pageOf([...listed.keys()], skip, limit), (meta, id) => {
    meta.description = paragraphs(birthdayLine(listed.get(id), today), meta.description)
  })
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// "1950-12-12" -> "12 Dec"
const dayOfBirth = (birthday) => `${Number(birthday.slice(8, 10))} ${MONTHS[Number(birthday.slice(5, 7)) - 1]}`
// "🎂 Rajinikanth's birthday, 12 Dec." or "🎂 Rajinikanth's birthday today."
function birthdayLine(star, today = todayInIndia()) {
  return `🎂 ${star.name}'s birthday${star.birthday.slice(5) === today.slice(5) ? ' today' : `, ${dayOfBirth(star.birthday)}`}.`
}

// This week and this month, each when someone has a birthday in it, then this month's stars
// by name with their day, in the order of the calendar
async function birthdayOptions(catalog) {
  const today = todayInIndia()
  const [week, month] = await Promise.all([birthdayPeople(catalog, birthdayDays('week', today), today), birthdayPeople(catalog, birthdayDays('month', today), today)])
  const options = []
  if (week.length > 0) options.push({ label: BIRTHDAY_SPANS.week, value: 'week' })
  if (month.length > 0) options.push({ label: BIRTHDAY_SPANS.month, value: 'month' })
  const seen = new Set()
  for (const star of [...month].sort((a, b) => a.birthday.slice(5).localeCompare(b.birthday.slice(5)))) {
    if (seen.has(star.name)) continue
    seen.add(star.name)
    options.push({ label: `${star.name} (${dayOfBirth(star.birthday)})`, value: star.id })
  }
  return options
}

// What a choice of the birthday list stands for: 'week', 'month', a person's id, or null.
// A name is found whatever the month (an app may still hold last month's drop-down), among
// the people whose birthday is known.
async function birthdayChoice(option) {
  const text = String(option).trim()
  const span = Object.keys(BIRTHDAY_SPANS).find((key) => key === text.toLowerCase() || BIRTHDAY_SPANS[key].toLowerCase() === text.toLowerCase())
  if (span) return span
  const name = text.replace(/ \([^)]*\)$/, '')
  const rows = await db.select({ id: people.id }).from(people)
    .where(and(eq(people.name, name), sql`COALESCE(${people.birthday}, '') <> ''`))
    .orderBy(sql`COALESCE(${people.popularity}, 0) DESC`, people.id).limit(1)
  return rows[0]?.id ?? null
}

// ============ Streaming services ============

// One page of the titles on a streaming service, as poster previews, the newest first: recent
// releases by the day they reached streaming, older titles by their release day
// (streamingListDay; best known first among titles of the same day). The database works the
// day out from three stored dates and sends only the page's ids; a second read gets their
// previews.
// spec: { language, media, audio, value }; value: the service's TMDB provider ids, null for
// every service; audio 'dubbed' lists the dubs into the language instead of its own titles.
async function listStreamingTitles(spec, { skip = 0, limit = 20, prefs = {} } = {}) {
  return CatalogEngine.previewsInOrder(await streamingTitleIds(spec, prefs, { skip, limit }))
}

// The day a title stands at in these lists, in a query of titles joined to title_streaming
const listDayIn = (country) => streamingListDaySql({
  release: titles.release_date,
  since: sql`${titleStreaming.streaming_since} ->> ${country}::text`,
  digital: sql`${titleStreaming.digital_dates} ->> ${country}::text`,
})

// The ids of one page of a streaming list, in its order
async function streamingTitleIds(spec, prefs, { skip = 0, limit = 20 } = {}) {
  const country = streamingCountry()
  const services = sql`${titleStreaming.providers} -> ${country}::text`
  const onService = spec.value
    ? sql`jsonb_typeof(${services}) = 'object' AND EXISTS (SELECT 1 FROM jsonb_object_keys(${services}) AS service(id) WHERE service.id IN (${sql.join(spec.value.map((id) => sql`${String(id)}`), sql`, `)}))`
    : sql`jsonb_typeof(${services}) = 'object' AND ${services} <> '{}'::jsonb`
  const day = listDayIn(country)
  const rows = await db.select({ id: titles.id }).from(titles)
    .leftJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    .innerJoin(titleStreaming, eq(titleStreaming.title_id, titles.id))
    .where(and(...eligibleConditions(spec), onService, ...userFilterConditions(null, prefs), latestOnly))
    .orderBy(sql`${day} DESC`, sql`coalesce(${titles.popularity}, 0) DESC`, sql`${titles.id} COLLATE "C"`)
    .limit(Math.min(Math.max(limit, 1), 100))
    .offset(Math.max(skip, 0))
  return rows.map((row) => row.id)
}

// What reached the streaming services in the last NEW_DAYS days, for the page at /new
// (src/api/new-page.js), the newest first: { original, dubbed }, the language's own titles and the
// dubs into it, each [{ type, tmdb_id, name, language, poster, day, services, audio }].
//   day: the day it stands at in the lists above
//   services: their names, the best known first
//   audio: for a dub, the service known to have it with Tamil audio (streaming-audio.js, which
//     knows India only), or null
// The page is for everyone, so it is stricter than the lists: no adult title, nothing not out yet,
// and only dubs that something states (hasDubEvidence). Kept as a derived value.
export const NEW_DAYS = 30
const NEW_AT_MOST = 100
export function newOnStreaming(language = 'ta') {
  const country = streamingCountry()
  return derivedValue(`new-on-streaming:${language}:${country}`, async () => {
    const [original, dubbed] = await Promise.all(['original', 'dubbed'].map((audio) => findNewOnStreaming(language, audio, country)))
    return { original, dubbed }
  })
}
// "Prime Video" is what people call it, and fits under a poster
const shortName = (name) => name.replace(/^Amazon Prime Video$/, 'Prime Video')
async function findNewOnStreaming(language, audio, country) {
  const day = listDayIn(country)
  const { services, service_names } = streamingColumns(country)
  const rows = await db.select({
    type: titles.media_type, tmdb_id: titles.tmdb_id, name: titles.title, language: titles.tmdb_language, poster: titles.poster_path,
    day, services, service_names, signals: dubDetections.signals,
  }).from(titles)
    .leftJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    .innerJoin(titleStreaming, eq(titleStreaming.title_id, titles.id))
    .where(and(...eligibleConditions({ language, media: 'x', audio }), ...userFilterConditions(null, { hide_adult: true, hide_upcoming: true }),
      sql`COALESCE(${titles.poster_path}, '') <> ''`, sql`jsonb_typeof(${services}) = 'object'`, sql`${day} >= ${isoDateInDays(-NEW_DAYS)}`))
    .orderBy(sql`${day} DESC`, sql`coalesce(${titles.popularity}, 0) DESC`, sql`${titles.id} COLLATE "C"`)
    .limit(NEW_AT_MOST)
  return rows.filter((row) => audio !== 'dubbed' || hasDubEvidence(row.signals)).map(({ services: stored, service_names: names, signals, ...title }) => {
    const { subscription, free } = streamingServices(stored, new Map(Object.entries(names || {}).map(([id, name]) => [Number(id), name])))
    return {
      ...title,
      services: [...subscription, ...free].map(shortName),
      stated: audio === 'dubbed' && statesDub(signals), // in so many words, not only a sign on TMDB
      audio: audio === 'dubbed' && country === 'IN' && signals.audio_tamil ? shortName(serviceName(signals.audio_tamil).name) : null,
    }
  }).filter((title) => title.services.length > 0)
}

// ============ Pictures that change by themselves ============

// The collection tiles whose picture follows what they open (served by the api's /covers,
// src/catalog/covers.js): a backdrop of a title from the tile's first list.
//   birthdays    the film that stands best for the first star of the month's list (today's
//                star, else this week's, the best known first)
//   new-on-ott   the best known of the language's films that reached streaming last
// Never an adult title or one not out yet: a tile is the same in every profile. The TMDB
// backdrop path, or null; kept for ten minutes.
export const LIVE_COVERS = ['birthdays', 'new-on-ott']
const NEW_ON_OTT_CHOICES = 20
const coverCache = new TtlCache(10 * 60 * 1000) // language:cover -> backdrop path or null

export async function coverBackdrop(cover, language = 'ta') {
  const cacheKey = `${language}:${cover}`
  const cached = coverCache.get(cacheKey)
  if (cached !== undefined) return cached
  const prefs = { hide_adult: true, hide_upcoming: true }
  const list = (facet) => BROWSE_CATALOGS.find((catalog) => catalog.language === language && catalog.facet === facet && catalog.media === 'm' && !catalog.audio)
  let ids = []
  let best = (rows) => rows[0]
  if (cover === 'birthdays' && list('birthday')) {
    ids = [...(await birthdayListing(list('birthday'), 'month', prefs, todayInIndia())).keys()].slice(0, FILMS_PER_STAR)
  } else if (cover === 'new-on-ott' && list('ott')) {
    ids = await streamingTitleIds({ ...list('ott'), value: null }, prefs, { limit: NEW_ON_OTT_CHOICES })
    best = (rows) => [...rows].sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0))[0]
  }
  let value = null
  if (ids.length > 0) {
    const rows = await db.select({ id: titles.id, backdrop_path: titles.backdrop_path, vote_count: titles.vote_count }).from(titles).where(inArray(titles.id, ids))
    const byId = new Map(rows.map((row) => [row.id, row]))
    const withBackdrop = ids.map((id) => byId.get(id)).filter((row) => row?.backdrop_path)
    value = withBackdrop.length > 0 ? best(withBackdrop).backdrop_path : null
  }
  return coverCache.set(cacheKey, value)
}

// The streaming services that carry a language's titles in the country shown:
//   { all: { movies, series }, services: [{ key, label, name, channel, ids, logo_path, movies, series }] }
// all: how many titles are on any service. services: best known first, then by number of
// titles. A service is TMDB's providers folded together (serviceGroups): its plans, and the
// channels that sell it in another shop (channel: that shop, when it is sold nowhere else);
// its logo is that of the provider that carries its name.
// audio 'dubbed' counts the dubs into the language instead of its own titles.
// Read from the database, and kept as a derived value (src/db/derived.js).
export function streamingOffered(language = 'ta', audio = 'original') {
  const country = streamingCountry()
  return derivedValue(`services:${language}:${audio}:${country}`, () => findStreamingOffered(language, audio, country))
}
async function findStreamingOffered(language, audio, country) {
  const [providers, rows] = await Promise.all([
    db.select({ id: streamingProviders.id, name: streamingProviders.name, logo_path: streamingProviders.logo_path }).from(streamingProviders).orderBy(streamingProviders.id),
    // counted by the database: how many titles of each kind are on the same providers
    db.select({
      media_type: titles.media_type,
      ids: sql`ARRAY(SELECT id::int FROM jsonb_object_keys(${titleStreaming.providers} -> ${country}::text) AS provider(id) ORDER BY 1)`,
      titles: sql`count(*)::int`,
    }).from(titles)
      .leftJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
      .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
      .innerJoin(titleStreaming, eq(titleStreaming.title_id, titles.id))
      .where(and(...eligibleConditions({ language, media: 'x', audio }), sql`jsonb_typeof(${titleStreaming.providers} -> ${country}::text) = 'object'`))
      .groupBy(sql`1`, sql`2`),
  ])
  const groups = serviceGroups(providers)
  const keyOfProvider = new Map()
  for (const group of groups.values()) for (const id of group.ids) keyOfProvider.set(id, group.key)
  const all = { movies: 0, series: 0 }
  const counts = new Map() // service key -> { movies, series }
  const titlesOfProvider = new Map() // provider id -> number of titles
  for (const row of rows) {
    if (row.ids.length === 0) continue
    const kind = row.media_type === 'tv' ? 'series' : 'movies'
    all[kind] += row.titles
    const keys = new Set()
    for (const id of row.ids) {
      titlesOfProvider.set(id, (titlesOfProvider.get(id) || 0) + row.titles)
      if (keyOfProvider.has(id)) keys.add(keyOfProvider.get(id))
    }
    for (const key of keys) {
      const count = counts.get(key) || { movies: 0, series: 0 }
      count[kind] += row.titles
      counts.set(key, count)
    }
  }
  // The provider whose logo stands for the service: the one named as the service is (not a
  // plan "with Ads", not a channel in another shop), and of those the one with most titles
  const logoOf = (group) => {
    const rank = (provider) => {
      const { name, channel } = serviceName(provider.name)
      if (channel) return 2
      return String(provider.name).trim().toLowerCase() === name.toLowerCase() ? 0 : 1
    }
    const own = providers.filter((provider) => group.ids.includes(provider.id) && provider.logo_path)
    own.sort((a, b) => rank(a) - rank(b) || (titlesOfProvider.get(b.id) || 0) - (titlesOfProvider.get(a.id) || 0) || a.id - b.id)
    return own[0]?.logo_path || null
  }
  const services = [...counts.entries()].map(([key, count]) => {
    const group = groups.get(key)
    return { key, label: group.label, name: group.name, channel: group.channel, ids: group.ids, logo_path: logoOf(group), ...count }
  })
  services.sort((a, b) => serviceRank(a.key) - serviceRank(b.key) || (b.movies + b.series) - (a.movies + a.series) || a.label.localeCompare(b.label))
  return { all, services }
}

// The TMDB provider ids a choice of service stands for: null for every service, undefined
// when no title is on a service by that name. The name can be spelt as the drop-down has it
// ("Sun NXT"), as a row id has it ("sunnxt") or as TMDB does ("Sun Nxt").
async function serviceIds(language, choice, audio = 'original') {
  if (choice === ALL_SERVICES.label || choice === ALL_SERVICES.key) return null
  const key = serviceKey(choice)
  return (await streamingOffered(language, audio)).services.find((service) => service.key === key)?.ids
}

// ============ What the drop-downs offer ============


// Every service together, then each service with enough titles of the catalog's kind
async function serviceOptions(catalog) {
  const { all, services } = await streamingOffered(catalog.language, catalog.audio)
  const count = (entry) => (catalog.media === 's' ? entry.series : entry.movies)
  if (!count(all)) return []
  return [
    { label: ALL_SERVICES.label, value: ALL_SERVICES.key },
    ...services.filter((service) => count(service) >= MIN_TITLES_PER_SERVICE).map((service) => ({ label: service.label, value: service.key })),
  ]
}

export function clearBrowseCache() {
  forgetDerived()
  coverCache.clear()
}

// Genres that have titles, in TMDB's (alphabetical) order
async function genreOptions(catalog) {
  const rows = await db.selectDistinct({ genres: titles.genres }).from(titles)
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(...eligibleConditions(catalog)))
  const used = new Set()
  for (const row of rows) for (const genre of CatalogEngine.parseGenres(row.genres)) used.add(genre)
  return GENRES[catalog.media].filter((genre) => used.has(genre)).map((genre) => ({ label: genre, value: genre }))
}

// The festivals that have releases, in the order of the year
async function festivalOptions(catalog) {
  const found = await Promise.all(FESTIVALS.map((festival) => db.select({ id: titles.id }).from(titles)
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(...eligibleConditions(catalog), facetCondition({ ...catalog, value: festival.key })))
    .limit(1)))
  return FESTIVALS.filter((_, i) => found[i].length > 0).map((festival) => ({ label: festival.label, value: festival.key }))
}

// Years that have titles, newest first, then the older decades. This year is the last one
// offered: a title that is not out yet belongs to the Upcoming row.
async function yearOptions(catalog, thisYear = new Date().getUTCFullYear()) {
  const rows = await db.select({ year: sql`left(${titles.release_date}, 4)` }).from(titles)
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(...eligibleConditions(catalog), gte(titles.release_date, `${EARLIEST_YEAR}-01-01`), lte(titles.release_date, `${thisYear}-12-31`)))
    .groupBy(sql`1`)
  const labels = new Set(rows.map(({ year }) => (Number(year) >= FIRST_SINGLE_YEAR ? year : `${year.slice(0, 3)}0s`)))
  return [...labels].sort((a, b) => b.localeCompare(a)).map((label) => ({ label, value: label }))
}

// Where a person's titles count towards their place in a list: a lead counts in full, the
// tenth name in the cast a tenth; a much-watched title counts more than an obscure one.
// Directors and composers are stored most-credited first, and count the same in any place.
const personWeight = (facet) => (facet === 'cast'
  ? sql`ln(2 + COALESCE(t.vote_count, 0)) / (1 + tp.position)`
  : sql`ln(2 + COALESCE(t.vote_count, 0))`)

// People with titles in a list, most prominent first: [{ id, name, profile_path, titles, score }].
// The score is summed as exact decimals: a float sum depends on the order rows arrive in, so
// two people with the same films (a directing duo) could swap places from one run to the next.
// query (optional) keeps the names that contain it, whatever the accents, spaces or dots;
// ids (optional) only these people.
export async function rankedPeople({ language, media, facet }, { limit, minTitles = 1, query = null, ids = null }) {
  const roles = PERSON_ROLES[facet]
  const poster = rowsNeedPosters() ? sql`AND COALESCE(t.poster_path, '') <> ''` : sql``
  const named = query ? sql`AND p.search_key LIKE '%' || search_fold(${query}) || '%'` : sql``
  if (ids && ids.length === 0) return []
  const only = ids ? sql`AND p.id IN (${sql.join(ids.map((id) => sql`${Number(id)}`), sql`, `)})` : sql``
  const result = await db.execute(sql`
    SELECT p.id, p.name, p.profile_path, count(DISTINCT t.id)::int AS titles, sum((${personWeight(facet)})::numeric)::float AS score
    FROM ${titlePeople} tp
    JOIN ${people} p ON p.id = tp.person_id
    JOIN ${titles} t ON t.id = tp.title_id
    JOIN ${languageClassifications} c ON c.title_id = t.id
    WHERE tp.role IN (${sql.join(roles.map((role) => sql`${role}`), sql`, `)})
      AND t.tmdb_language = ${language}
      AND t.media_type IN (${sql.join(MEDIA[media].map((type) => sql`${type}`), sql`, `)})
      AND c.tamil_audio = ${LanguageState.ORIGINAL} AND c.is_verified
      AND ${notShortCondition('t')}
      AND ${notTvSerialCondition('t')}
      ${poster} ${named} ${only}
    GROUP BY p.id, p.name, p.profile_path
    HAVING count(DISTINCT t.id) >= ${minTitles}
    ORDER BY score DESC, p.id
    LIMIT ${limit}`)
  return result.rows
}

// The best-known people of a catalog. Two people can share a name: the drop-down carries
// names only, so the better known one keeps it.
async function personOptions(catalog) {
  const count = PERSON_OPTIONS[catalog.facet]
  const seen = new Set()
  const options = []
  for (const person of await rankedPeople(catalog, { limit: count + 20, minTitles: MIN_TITLES_OFFERED })) {
    if (seen.has(person.name) || options.length >= count) continue
    seen.add(person.name)
    options.push({ label: person.name, value: person.id })
  }
  return options
}

// A catalog's options: [{ label, value }], label being what the app shows and sends back.
// Every catalog's are worked out together and kept as one derived value (src/db/derived.js),
// a few KB that the manifest reads; the birthday lists' follow the day, from the stars kept.
const optionBuilders = { genre: genreOptions, year: yearOptions, ott: serviceOptions, festival: festivalOptions }
async function catalogOptions(catalog) {
  if (catalog.facet === 'birthday') return birthdayOptions(catalog)
  const all = await derivedValue('discover-options', async () => Object.fromEntries(await Promise.all(BROWSE_CATALOGS
    .filter((each) => each.facet !== 'birthday')
    .map(async (each) => [each.id, await (optionBuilders[each.facet] || personOptions)(each)]))))
  return all[catalog.id] || []
}

// Works out every derived value the manifest and the setup page read (src/db/derived.js), so
// that the first request after an update job does not have to: the end of a job run
export async function workOutDiscoverValues() {
  await advertisedBrowseCatalogs()
  await streamingRowChoices()
}

// The browse catalogs that have something to offer, each with the labels of its drop-down:
// [{ ...catalog, options: [label] }]. A catalog with nothing to choose from is left out (the
// people lists, until the first sync has stored who worked on what).
export async function advertisedBrowseCatalogs() {
  const all = await Promise.all(BROWSE_CATALOGS.map(async (catalog) => ({ ...catalog, options: (await catalogOptions(catalog)).map((option) => option.label) })))
  return all.filter((catalog) => catalog.options.length > 0)
}

// A name the app sent back, as a person id. Names in the drop-down are found at once; any
// other (the drop-down has changed since the app read it, or an app's saved collection
// still asks for someone who has dropped off the list) is looked up among everyone. A name
// with an id after it, "Vijay (1234)", is that person (personLabel).
const NAME_WITH_ID = /^(.+) \((\d{1,9})\)$/
async function personByName(catalog, name) {
  const offered = (await catalogOptions(catalog)).find((option) => option.label === name)
  if (offered) return offered.value
  const withId = NAME_WITH_ID.exec(name)
  if (withId) {
    const result = await db.execute(sql`
      SELECT p.id FROM ${people} p JOIN ${titlePeople} tp ON tp.person_id = p.id
      WHERE p.id = ${Number(withId[2])} AND p.name = ${withId[1]} AND tp.role IN (${sql.join(PERSON_ROLES[catalog.facet].map((role) => sql`${role}`), sql`, `)})
      LIMIT 1`)
    if (result.rows[0]) return result.rows[0].id
  }
  const result = await db.execute(sql`
    SELECT p.id FROM ${people} p JOIN ${titlePeople} tp ON tp.person_id = p.id
    WHERE p.name = ${name} AND tp.role IN (${sql.join(PERSON_ROLES[catalog.facet].map((role) => sql`${role}`), sql`, `)})
    GROUP BY p.id ORDER BY count(*) DESC, p.id LIMIT 1`)
  return result.rows[0]?.id ?? null
}

// The choice that opens a person's list: their name, or, when the name would open the list
// of someone better known who has it too, the name with their id ("Vijay (1234)"). For a
// collection tile, which sends its choice as it is (src/catalog/collections.js).
export async function personLabel(catalog, { id, name }) {
  return Number(await personByName(catalog, name)) === Number(id) ? name : `${name} (${id})`
}

// personLabel for many people at once, in one query however many there are: Map id -> label.
// (A collection may name 200 people chosen by hand; one query each would be hundreds.)
export async function personLabels(catalog, persons) {
  const labels = new Map()
  const options = await catalogOptions(catalog)
  const looked = []
  for (const person of persons) {
    const offered = options.find((option) => option.label === person.name)
    if (offered) labels.set(person.id, Number(offered.value) === Number(person.id) ? person.name : `${person.name} (${person.id})`)
    else if (NAME_WITH_ID.test(person.name)) labels.set(person.id, await personLabel(catalog, person))
    else looked.push(person)
  }
  if (looked.length) {
    const result = await db.execute(sql`
      SELECT DISTINCT ON (name) name, id FROM (
        SELECT p.name, p.id, count(*) AS n FROM ${people} p JOIN ${titlePeople} tp ON tp.person_id = p.id
        WHERE p.name IN (${sql.join([...new Set(looked.map((person) => person.name))].map((name) => sql`${name}`), sql`, `)})
          AND tp.role IN (${sql.join(PERSON_ROLES[catalog.facet].map((role) => sql`${role}`), sql`, `)})
        GROUP BY p.name, p.id) counted
      ORDER BY name, n DESC, id`)
    const best = new Map(result.rows.map((row) => [row.name, Number(row.id)]))
    for (const person of looked) labels.set(person.id, best.get(person.name) === Number(person.id) ? person.name : `${person.name} (${person.id})`)
  }
  return labels
}

// ============ Serving ============

// A page of a browse catalog. option: the `genre` extra as the app sent it; without one
// (apps always send it, the extra being required) the list is everything of that kind.
export async function browseCatalogMetas(catalog, option, paging = {}) {
  const chosen = option !== null && option !== undefined && option !== ''
  if (catalog.facet === 'ott') {
    // a list of dubs, or "Netflix (dubbed)" in a Tamil list: the dubs on the service (dubbedChoice)
    const text = chosen ? String(option) : ''
    const suffixed = text.endsWith(DUBBED_SUFFIX)
    const audio = catalog.audio === 'dubbed' || suffixed ? 'dubbed' : 'original'
    const service = suffixed ? text.slice(0, -DUBBED_SUFFIX.length) : text
    const ids = chosen ? await serviceIds(catalog.language, service, audio) : null
    return ids === undefined ? [] : listStreamingTitles({ ...catalog, audio, value: ids }, paging)
  }
  if (catalog.facet === 'birthday') {
    // this month's stars when nothing is chosen; a star's name opens all their films
    const choice = chosen ? await birthdayChoice(option) : 'month'
    if (choice === null) return []
    return typeof choice === 'string' ? listBirthdayTitles(catalog, choice, paging) : listTitles({ ...catalog, value: choice }, paging)
  }
  if (catalog.facet === 'festival') {
    const festival = chosen ? festivalNamed(option) : null
    return festival ? listTitles({ ...catalog, value: festival.key }, paging) : []
  }
  let value = null
  if (chosen) {
    value = PERSON_ROLES[catalog.facet] ? await personByName(catalog, String(option)) : String(option)
    if (value === null) return []
  }
  return listTitles({ ...catalog, value }, paging)
}

// ============ Filter rows: one filter as a home row ============

// "<language>_pick_<filter>_<m|s|x>_<value>": ta_pick_cast_x_91555 (a TMDB person id),
// ta_pick_genre_m_horror, ta_pick_year_m_1990s, ta_pick_ott_x_sunnxt (a streaming service),
// ta_pick_ott_x_all (every service: what is new on OTT), ta_pick_festival_m_pongal,
// ta_pick_birthday_m_week (this week's birthday stars)
const FILTER_ROW_REGEX = /^([a-z]{2})_pick_(genre|year|cast|director|composer|ott|festival|birthday)_([msx])_([a-z0-9-]{1,40})$/
export const MAX_FILTER_ROWS = 30

export function filterRowId({ language = 'ta', facet, media, value }) {
  return `${language}_pick_${facet}_${media}_${facet === 'genre' ? slug(value) : value}`
}

// What a filter row shows, or null when the id is not one (or names something unknown):
// { language, media, facet, value, type, kind, group, defaultName, named }
// type is what the app is told (a row of films and series is announced as films, like the
// mixed rows); kind and group are the configure page's labels. named: the row is called
// after a person or a streaming service, a name only the library knows, so the configure
// page always sends it along (defaultName is then only what to show without one).
export function filterRowInfo(id) {
  const match = typeof id === 'string' ? FILTER_ROW_REGEX.exec(id) : null
  if (!match) return null
  const [, language, facet, media, raw] = match
  const languageName = LANGUAGES[language]
  if (!languageName) return null
  const base = { language, media, facet, type: media === 's' ? 'series' : 'movie', kind: MEDIA_NAMES[media] }
  if (facet === 'genre') {
    const genre = (GENRES[media] || []).find((name) => slug(name) === raw)
    return genre ? { ...base, value: genre, group: 'Genre', defaultName: `${languageName} ${genre} ${MEDIA_NAMES[media]}` } : null
  }
  if (facet === 'year') {
    const range = media === 'x' ? null : yearRange(raw)
    return range ? { ...base, value: raw, group: range.decade ? 'Decade' : 'Year', defaultName: `${languageName} ${MEDIA_NAMES[media]} of ${range.decade ? 'the ' : ''}${raw}` } : null
  }
  if (facet === 'festival') {
    const festival = media === 'm' ? FESTIVALS.find((entry) => entry.key === raw) : null
    return festival ? { ...base, value: festival.key, group: 'Festival', defaultName: `${festival.label} Releases` } : null
  }
  if (facet === 'birthday') {
    return media === 'm' && BIRTHDAY_ROW_NAMES[raw] ? { ...base, value: raw, group: 'Birthdays', defaultName: BIRTHDAY_ROW_NAMES[raw] } : null
  }
  if (facet === 'ott') {
    if (raw.includes('-')) return null
    if (raw === ALL_SERVICES.key) return { ...base, value: raw, group: 'Streaming', defaultName: `New on OTT: ${languageName} ${MEDIA_NAMES[media]}` }
    return { ...base, value: raw, group: 'Streaming', defaultName: `${languageName} ${MEDIA_NAMES[media]} on OTT`, named: true }
  }
  if (!/^[1-9]\d{0,8}$/.test(raw)) return null
  return { ...base, value: Number(raw), group: PERSON_NAMES[facet], defaultName: `${languageName} ${MEDIA_NAMES[media]}`, named: true }
}

export async function filterRowMetas(info, paging = {}) {
  if (info.facet === 'birthday') return listBirthdayTitles(info, info.value, paging)
  if (info.facet !== 'ott') return listTitles(info, paging)
  const ids = await serviceIds(info.language, info.value)
  return ids === undefined ? [] : listStreamingTitles({ ...info, value: ids }, paging)
}

// A page of any row or list that is not a search: a Discover list (genre: what was chosen in it), a
// filter as a row, or a row the update jobs build. null when there is no such row.
export async function listMetas({ catalogId, genre = null, skip, limit, prefs }) {
  const paging = { skip, limit, prefs }
  const browse = browseCatalog(catalogId)
  if (browse) return browseCatalogMetas(browse, genre, paging)
  const filterRow = filterRowInfo(catalogId)
  return filterRow ? filterRowMetas(filterRow, paging) : CatalogEngine.getCatalogResults(catalogId, limit, 1, skip, prefs)
}

// ============ For the configure page ============

// The birthday, festival, genre and decade rows a user can add: [{ id, name, group, kind }]
export function filterRowChoices(language = 'ta', thisYear = new Date().getUTCFullYear()) {
  const ids = []
  for (const span of Object.keys(BIRTHDAY_ROW_NAMES)) ids.push(filterRowId({ language, facet: 'birthday', media: 'm', value: span }))
  for (const festival of FESTIVALS) ids.push(filterRowId({ language, facet: 'festival', media: 'm', value: festival.key }))
  for (const media of ['m', 's']) for (const genre of GENRES[media]) ids.push(filterRowId({ language, facet: 'genre', media, value: genre }))
  for (let decade = Math.floor(thisYear / 10) * 10; decade >= 1930; decade -= 10) ids.push(filterRowId({ language, facet: 'year', media: 'm', value: `${decade}s` }))
  return ids.map((id) => {
    const info = filterRowInfo(id)
    return { id, name: info.defaultName, group: info.group, kind: info.kind }
  })
}

// The streaming rows a user can add: [{ id, name, group, kind, named }]. What is new on every
// service together, then a row for each service with titles, films and series in one row.
export async function streamingRowChoices(language = 'ta') {
  const { all, services } = await streamingOffered(language)
  if (!LANGUAGES[language] || all.movies + all.series === 0) return []
  const everything = filterRowId({ language, facet: 'ott', media: 'x', value: ALL_SERVICES.key })
  const choices = [{ id: everything, name: filterRowInfo(everything).defaultName, group: 'Streaming', kind: MEDIA_NAMES.x }]
  for (const service of services) {
    const id = filterRowId({ language, facet: 'ott', media: 'x', value: service.key })
    if (service.movies + service.series < MIN_TITLES_PER_SERVICE || !filterRowInfo(id)) continue
    choices.push({ id, name: `${LANGUAGES[language]} on ${service.label}`, group: 'Streaming', kind: MEDIA_NAMES.x, named: true })
  }
  return choices
}

// People to add as a row: [{ id (the row's id), name, role, titles, photo, facet, person }].
// A person row holds their films and series together. Someone who acts and directs is found
// once for each. Order: who the search means, as in the apps' search (people-search.js: the
// name in Tamil letters, in another spelling, or one they are known by), then the name typed in
// full, names that start with it and names that contain it; within each, best known first.
// media 'm' finds and counts films only: a collection tile opens a person's films.
export async function searchPeopleRows(query, { language = 'ta', limit = 12, media = 'x' } = {}) {
  const text = String(query || '').trim().slice(0, 60)
  const folded = searchFold(text)
  if (folded.length < 2 || !LANGUAGES[language]) return []
  const meant = (await peopleNamed(text))?.ids || []
  const found = []
  for (const facet of Object.keys(PERSON_ROLES)) {
    const list = { language, media, facet }
    const people = [...await rankedPeople(list, { limit: meant.length, ids: meant }), ...await rankedPeople(list, { limit: limit * 3, query: text })]
    for (const person of new Map(people.map((each) => [each.id, each])).values()) {
      const name = searchFold(person.name)
      const place = meant.indexOf(person.id)
      found.push({
        closeness: place >= 0 ? place - meant.length : name === folded ? 0 : name.startsWith(folded) ? 1 : 2,
        score: person.score,
        row: {
          id: filterRowId({ language, facet, media: 'x', value: person.id }),
          name: person.name,
          role: PERSON_NAMES[facet],
          titles: person.titles,
          photo: person.profile_path ? `${TMDB_IMAGE_BASE_URL}w185${person.profile_path}` : null,
          facet,
          person: person.id,
        },
      })
    }
  }
  return found.sort((a, b) => a.closeness - b.closeness || b.score - a.score).slice(0, limit).map((person) => person.row)
}
