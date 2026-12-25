// A public list of titles with Tamil audio: evidence for dub detection (dub-detector.js).
//
// TMDB says nothing about the audio of a title from abroad. The series model can only tell what
// kind of show it is, and took nearly every recent streaming original for a dub; the film model
// is mostly right about the films it shows, but only a few hundred from abroad were ever checked.
// This list names the titles themselves, by IMDb id. Its author makes it from the names of
// releases on isaiDub, a site that shares films without permission; only the list on GitHub is
// read here, never that site, and it holds no films and no links (docs/provider-register.md).
//
// The list does not say which of its titles are series, so each id is looked up on TMDB once
// (DUB_LIST_LOOKUPS a run). It hardly covers anime, cartoons and Indian titles, so what is
// missing from it counts only against the other series (lacksDubEvidence in dub-signals.js),
// never against a film, and only once all of it has been looked up. A list that can't be read,
// or has suddenly lost half its titles, changes nothing: the last one read stays in use.

import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { appSettings } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { isoDate } from '../helpers.js'

const LIST_URL = 'https://raw.githubusercontent.com/Tetrax-10/Tamil-dubbed-Movies-and-TV-shows-database/HEAD/out/imdb/db.json'
const SETTING_KEY = 'dub_list'
const TIMEOUT_MS = 30_000
// It held 4,229 titles in December 2026: far fewer means a broken file, not a shorter list
const MIN_TITLES = 1000
const FAILS_BEFORE_STOP = 5
// The films in it that the library takes in: those people know. It names hundreds nobody looks
// for; one of those still counts as a dub when someone opens it. A film of this year or the
// last has had less time to collect votes.
const KNOWN_FILM_VOTES = 500
const RECENT_FILM_VOTES = 50

export function dubListEnabled(env = process.env) {
  return String(env.DUB_LIST || 'on').trim().toLowerCase() !== 'off'
}

// The titles in the list's file: { "Name|2024": ["Name", "2024", "tt123"], ... } (an entry IMDb
// doesn't have holds null) → Map IMDb id → year, in the file's order, newest first
export function listedIds(data) {
  const ids = new Map()
  for (const entry of Object.values(data || {})) {
    const [, year, id] = Array.isArray(entry) ? entry : []
    if (typeof id === 'string' && /^tt\d{5,12}$/.test(id) && !ids.has(id)) ids.set(id, Number(year) || 0)
  }
  return ids
}

async function fetchList(fetchImpl = fetch) {
  const response = await fetchImpl(LIST_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return response.json()
}

// What is kept, as JSON in app_settings: looked: { tt123: 's<TMDB id>' a series, 'f<id>' a film
// people know, 'l<id>' a little-known film }; complete: all of it was looked up once; changed:
// the day titles were last seen to come or go; series and films: the TMDB ids, for one title's
// check (storedListedSignal)
async function readStored() {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, SETTING_KEY)).limit(1)
  return row ? JSON.parse(row.value) : null
}

const idsOf = (looked, kinds) => [...new Set(Object.values(looked).filter((entry) => kinds.includes(entry[0])).map((entry) => Number(entry.slice(1))))]

async function store({ looked, complete, changed }) {
  const value = JSON.stringify({ looked, complete, changed, series: idsOf(looked, 's'), films: idsOf(looked, 'fl') })
  await db.insert(appSettings).values({ key: SETTING_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } })
}

const asList = ({ looked, complete }) => ({
  series: new Set(idsOf(looked, 's')),
  films: new Set(idsOf(looked, 'fl')),
  knownFilms: idsOf(looked, 'f'),
  complete: complete === true,
})

// Reads the list and looks up the titles in it not looked up before. list: the TMDB ids of its
// series, its films and the films people know, and whether all of it was looked up; null when
// no list was ever read.
export async function updateDubList({ client, readList = fetchList, limit, log = console, today = isoDate() }) {
  const stats = { list_titles: 0, list_series: 0, list_films: 0, list_lookups: 0, list_left: 0, list_problem: null }
  const count = (looked) => Object.assign(stats, { list_series: idsOf(looked, 's').length, list_films: idsOf(looked, 'fl').length })
  const stored = await readStored()
  const known = stored?.looked || {}
  let ids
  try {
    ids = listedIds(await readList())
    if (ids.size < MIN_TITLES || ids.size < Object.keys(known).length / 2) throw new Error(`only ${ids.size} titles in it`)
  } catch (error) {
    stats.list_problem = `the list of Tamil dubs could not be read (${errorMessage(error)})`
    log.warn?.(`[dubs] ${stats.list_problem}${stored ? '; the last one read stays in use' : ''}`)
    if (stored) count(known)
    return { list: stored && asList(stored), stats }
  }

  const isRecent = (id) => ids.get(id) >= Number(today.slice(0, 4)) - 1
  const looked = Object.fromEntries(Object.entries(known).filter(([id]) => ids.has(id)))
  const gone = Object.keys(looked).length < Object.keys(known).length
  const due = [...ids.keys()].filter((id) => !(id in looked))
  // A little-known recent film is asked for again each run: it may have become known since
  const again = Object.keys(looked).filter((id) => looked[id][0] === 'l' && isRecent(id))
  let failsInARow = 0
  let failed = 0
  let added = 0
  for (const id of [...due.slice(0, limit), ...again]) {
    try {
      const { tv, movie, votes } = await client.findByImdbId(id)
      failsInARow = 0
      stats.list_lookups++
      // unknown to TMDB: asked for again at the next run
      if (!tv && !movie) continue
      if (!(id in looked)) added++
      const wellKnown = votes >= (isRecent(id) ? RECENT_FILM_VOTES : KNOWN_FILM_VOTES)
      looked[id] = tv ? `s${tv}` : `${wellKnown ? 'f' : 'l'}${movie}`
    } catch (error) {
      failed++
      if (++failsInARow < FAILS_BEFORE_STOP) continue
      log.warn?.(`[dubs] looking up the list of Tamil dubs stopped after failures in a row: ${errorMessage(error)}`)
      break
    }
  }
  // Every title was asked for once (those TMDB doesn't know included). It stays so: a few new
  // titles left for the next run must not bring back everything the list ruled out
  const complete = stored?.complete === true || (failed === 0 && due.length <= limit)
  if (failed > 0) stats.list_problem = `${failed} titles of the list of Tamil dubs could not be looked up`
  stats.list_titles = ids.size
  stats.list_left = Math.max(0, due.length - limit)
  count(looked)
  await store({ looked, complete, changed: added > 0 || gone || !stored ? today : stored.changed })
  return { list: asList({ looked, complete }), stats }
}

// What the list says of a title: { listed_dub: true }; for a series it doesn't name
// { listed_dub: false }; or {} for a film it doesn't name, and while it can't tell
export function listedSignal(list, mediaType, tmdbId) {
  if ((mediaType === 'tv' ? list?.series : list?.films)?.has(tmdbId)) return { listed_dub: true }
  return mediaType === 'tv' && list?.complete ? { listed_dub: false } : {}
}

// The same for one title, from the list as last read (a title opened outside the daily run):
// as a column of a read, and the signal that column gives
export const listedColumn = (mediaType, tmdbId) => (dubListEnabled()
  ? sql`(SELECT jsonb_build_object('listed', value::jsonb -> ${mediaType === 'tv' ? 'series' : 'films'}::text @> ${JSON.stringify(tmdbId)}::jsonb,
      'complete', value::jsonb ->> 'complete' = 'true') FROM app_settings WHERE key = ${SETTING_KEY})`
  : sql`NULL::jsonb`)
export function storedListedSignal(mediaType, stored) {
  if (stored?.listed) return { listed_dub: true }
  return mediaType === 'tv' && stored?.complete ? { listed_dub: false } : {}
}
