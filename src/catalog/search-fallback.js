// Search fallback: search finds any film or series TMDB knows, in any language. When our
// database has too few matches for a search, TMDB's matches are added after our own results.
// Our rows stay curated and Tamil-first; search is where everything else can be found.
//
// - Order: our own results first (Tamil originals, Tamil dubs, English titles: the engine's
//   search), then TMDB's matches with Tamil-language titles ahead of the rest, each group in
//   TMDB's order. Only titles with a poster are added.
// - A title we store but our own search leaves out (a foreign film that isn't a detected dub)
//   is added here with our data, so a title doesn't vanish from search once it was opened.
//   One our search already showed is never repeated.
// - A short name is also in many longer ones ("Them" in "The Matrix", as spaces don't count).
//   When none of the first of our matches has just the name asked for, the well-known titles
//   that have it come before them (namesakeMetas).
// - The install link's preferences apply. For titles we don't store, TMDB search returns the
//   release date and rating, so "hide upcoming", "released after" and "minimum rating" are
//   exact. TMDB leaves titles it flags as adult out of search; with "Hide adult titles" on,
//   titles whose title or description gives them away (isAdultTitle) are dropped as well.
// - Opening one fetches its details from TMDB and stores it (the meta route's cache-fill).
// - Up to MAX_PAGES pages (20 matches each) are read per query, all asked for at once (one
//   wait instead of two), and cached for 30 minutes. When the first page fails, the search
//   gives our results only; when a later one fails, the pages before it are used (and not
//   cached, so the next search asks again).

import { hideKey } from '../db/corrections.js'
import { tmdbClient } from '../tmdb/service.js'
import { isAdultTitle } from '../language/adult.js'
import { CatalogEngine, previewMeta, passesUserFilters, searchFold, searchPrefs } from './engine.js'
import { titleId, TtlCache } from '../helpers.js'

const PAGE_SIZE = 20
const MAX_PAGES = 3
const cache = new TtlCache(30 * 60_000, 500) // `${mediaType}:${pages}:${query}` -> results

export function clearSearchFallbackCache() {
  cache.clear()
}

// TMDB's matches with a poster, as row-like objects: Tamil-language titles first, each group
// in TMDB's order. Every page is asked for at once; a page counts only while the one before was
// full, so the same query always gives the same list (a page that is not needed may fail
// without harm). { results, complete }: complete false when a page that was needed failed.
// pages: how many are asked for.
export async function tmdbMatches(query, mediaType, { pages: wanted = MAX_PAGES } = {}) {
  const cacheKey = `${mediaType}:${wanted}:${query.toLowerCase()}`
  const hit = cache.get(cacheKey)
  if (hit) return { results: hit, complete: true }

  const fetchPage = (page) => (mediaType === 'tv' ? tmdbClient.searchSeries(query, { page }) : tmdbClient.searchMovie(query, { page }))
  const pages = await Promise.all(Array.from({ length: wanted }, (_, index) => fetchPage(index + 1).catch((error) => ({ error }))))
  if (pages[0].error) throw pages[0].error
  const found = new Map()
  let complete = true
  for (const items of pages) {
    if (items.error) {
      complete = false
      break
    }
    for (const item of items) if (!found.has(item.id)) found.set(item.id, item)
    if (items.length < PAGE_SIZE) break
  }
  const rows = [...found.values()]
    .filter((item) => item.poster_path && !item.adult)
    .map((item) => ({
      tmdb_id: item.id,
      media_type: mediaType,
      title: item.title || item.name,
      original_title: item.original_title || item.original_name || null,
      overview: item.overview || null,
      release_date: item.release_date || item.first_air_date || null,
      vote_average: item.vote_average ?? null,
      vote_count: item.vote_count ?? null,
      popularity: item.popularity ?? null,
      tmdb_language: item.original_language || null,
      poster_path: item.poster_path,
      backdrop_path: item.backdrop_path || null,
      genres: (item.genre_ids || []).map((id) => tmdbClient.genreIdToName(id)).filter(Boolean),
      is_adult: isAdultTitle(item),
    }))
  const results = [...rows.filter((row) => row.tmdb_language === 'ta'), ...rows.filter((row) => row.tmdb_language !== 'ta')]

  if (complete) cache.set(cacheKey, results)
  return { results, complete }
}

// Previews from TMDB for a search, after the install's preferences. shownIds: the meta ids
// our own search returned for this query (never repeated). start/count: the slice wanted,
// counted within the fallback's own list. onIncomplete: called when TMDB gave only a part.
export async function searchFallbackMetas({ query, mediaType, catalogId, prefs = {}, start = 0, count = 20, shownIds = new Set(), onIncomplete = () => {} }) {
  if (count <= 0) return []
  const { results: matches, complete } = await tmdbMatches(query, mediaType)
  if (!complete) onIncomplete()
  return (await previewsOf(matches, { mediaType, catalogId, prefs, shownIds })).slice(start, start + count)
}

// The well-known titles whose whole name is what was searched for, best known first
const WELL_KNOWN_VOTES = 100
const MAX_NAMESAKES = 3
export async function namesakeMetas({ query, mediaType, catalogId, prefs = {} }) {
  const { results } = await tmdbMatches(query, mediaType)
  const asked = searchFold(query)
  const same = results.filter((row) => (row.vote_count ?? 0) >= WELL_KNOWN_VOTES && [row.title, row.original_title].some((name) => searchFold(name) === asked))
    .sort((a, b) => b.vote_count - a.vote_count)
  return (await previewsOf(same, { mediaType, catalogId, prefs })).slice(0, MAX_NAMESAKES)
}

// TMDB's matches as previews, in their order: without those hidden, those the preferences leave
// out and those already shown; a title we store with our data
async function previewsOf(matches, { mediaType, catalogId, prefs, shownIds = new Set() }) {
  if (matches.length === 0) return []
  const idOf = (row) => titleId(mediaType, row.tmdb_id)
  const wanted = searchPrefs(prefs)
  const { stored, hidden } = await CatalogEngine.getMatchPreviews(matches.map(idOf), wanted)
  const metas = []
  for (const row of matches) {
    if (hidden.has(hideKey(idOf(row)))) continue
    const known = stored.get(idOf(row))
    if (known ? !known.passes : !passesUserFilters(row, catalogId, wanted)) continue
    const meta = known ? known.meta : previewMeta(row)
    if (!shownIds.has(meta.id)) metas.push(meta)
  }
  return metas
}
