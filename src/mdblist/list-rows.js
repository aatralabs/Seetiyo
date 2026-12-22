// MDBList lists shown as home rows (a user adds them on the configure page).
// Items come from MDBList in the list's own order. A title already in our database is shown
// with our data (logo, ratings, Tamil-aware details); any other title with MDBList's data,
// and its details page is fetched from TMDB when opened, like any title new to the addon.
// With "Hide adult titles" on, a title not in our database is first checked on TMDB, with the
// same adult test as stored titles (src/language/adult.js); one that can't be checked is left
// out, since the preference is there to keep adult titles away from family screens.
//
// On Cloudflare a request may make only 50 outside fetches (the free plan), so a list row keeps
// to FETCHES_PER_REQUEST of them, MDBList pages and TMDB checks together. Titles not checked for
// want of fetches are left out of that answer and checked on a later one (answers are
// remembered for a week), and the row reads no further pages.

import { CatalogEngine } from '../catalog/engine.js'
import { getListPage, MdblistError } from './client.js'
import { keyFingerprint } from '../config/user-config.js'
import { tmdbClient } from '../tmdb/service.js'
import { withTmdbKey } from '../tmdb/key-context.js'
import { isAdultTitle } from '../language/adult.js'
import { titleId, TtlCache } from '../helpers.js'
import { ON_CLOUDFLARE } from '../runtime.js'

const PAGE_SIZE = 100
// A row reads at most this many pages of its list (3,000 entries)
const MAX_LIST_PAGES = 30
// listId:offset:key fingerprint → { items, last }. The key is part of the cache key so a
// private list fetched with its owner's key is never served to someone else.
const pageCache = new TtlCache(30 * 60 * 1000, 500)

// 'movie:<tmdb id>' → adult or not: TMDB's answer for titles not in our database
const adultCache = new TtlCache(7 * 24 * 60 * 60 * 1000, 20000)
const ADULT_LOOKUPS_AT_ONCE = 6
// Outside fetches a list row may make in one request on Cloudflare (its limit is 50; a few are
// left for the rest of the request)
export const FETCHES_PER_REQUEST = 40

export function clearListRowCache() {
  pageCache.clear()
  adultCache.clear()
}

const adultKey = (item) => `${item.type}:${item.tmdbId}`

async function tmdbSaysAdult(item) {
  const cacheKey = adultKey(item)
  const cached = adultCache.get(cacheKey)
  if (cached !== undefined) return cached
  const details = item.type === 'series' ? await tmdbClient.getSeriesDetails(item.tmdbId) : await tmdbClient.getMovieDetails(item.tmdbId)
  // TMDB doesn't know the title: nothing marks it adult
  return adultCache.set(cacheKey, details?.is_adult === true)
}

// The items (not in our database) to leave out under "Hide adult titles": adult on TMDB, or
// not checkable (TMDB failed or no TMDB key). Failures aren't cached, so they're tried again.
// budget: { fetches } left for this request; a title with no answer remembered and no fetch
// left is left out unchecked (budget.short says so; budget.failed, that a check failed)
async function adultItems(items, tmdbKey, budget) {
  const leaveOut = new Set()
  const queue = items.filter((item) => {
    if (!isAdultTitle({ overview: item.description })) return true
    leaveOut.add(item)
    return false
  })
  let failed = 0
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (adultCache.get(adultKey(item)) === undefined) {
        if (budget.fetches <= 0) {
          budget.short = true
          leaveOut.add(item)
          continue
        }
        budget.fetches--
      }
      try {
        if (await tmdbSaysAdult(item)) leaveOut.add(item)
      } catch {
        failed++
        leaveOut.add(item)
      }
    }
  }
  await withTmdbKey(tmdbKey, () => Promise.all(Array.from({ length: ADULT_LOOKUPS_AT_ONCE }, worker)))
  if (failed) budget.failed = true
  if (failed) console.warn(`[mdblist] adult check failed for ${failed} list titles; left out for now`)
  return leaveOut
}

// One page of a list, always at an offset that is a multiple of PAGE_SIZE so that everyone
// reading the list shares the same cached pages: { items, last } (last: the list ends here)
async function listPage(listId, key, offset) {
  const cacheKey = `${listId}:${offset}:${keyFingerprint(key)}`
  const cached = pageCache.get(cacheKey)
  if (cached) return cached
  const { items, received } = await getListPage(listId, key, { offset, limit: PAGE_SIZE })
  return pageCache.set(cacheKey, { items, last: received < PAGE_SIZE })
}

function fallbackPreview(item) {
  const meta = { id: `tmdb:${item.tmdbId}`, type: item.type, name: item.title || 'Untitled' }
  if (item.poster) meta.poster = item.poster
  if (item.year) meta.releaseInfo = String(item.year)
  if (item.description) meta.description = item.description
  if (item.genres.length) meta.genres = item.genres
  return meta
}

// The install link's preferences for a title not in our database, from MDBList's data: only
// the year is known, so the rating and "only in cinemas" preferences can't judge it and leave
// it in (adult: adultItems). An age limit leaves every such title out: its certificate is not known.
function fallbackPasses(item, prefs) {
  if (Number.isInteger(prefs.age_limit)) return false
  const thisYear = new Date().getFullYear()
  if (prefs.hide_upcoming && item.year && item.year > thisYear) return false
  if (prefs.min_year && !(item.year && item.year >= prefs.min_year)) return false
  return true
}

// The previews one page of a list gives a row: the kind the row shows (films, series or
// both), after the install link's preferences
async function pagePreviews(items, { kind, tmdbKey, prefs, budget }) {
  if (kind === 'movie') items = items.filter((item) => item.type === 'movie')
  if (kind === 'series') items = items.filter((item) => item.type === 'series')
  if (items.length === 0) return []
  const idOf = (item) => titleId(item.type === 'series' ? 'tv' : 'movie', item.tmdbId)
  const stored = await CatalogEngine.getPreviewsByIds(items.map(idOf), prefs)
  const unknown = items.filter((item) => !stored.has(idOf(item)) && fallbackPasses(item, prefs))
  const adult = prefs.hide_adult && unknown.length ? await adultItems(unknown, tmdbKey, budget) : new Set()
  return items.flatMap((item) => {
    const known = stored.get(idOf(item))
    if (known) return known.passes ? [known.meta] : []
    return fallbackPasses(item, prefs) && !adult.has(item) ? [fallbackPreview(item)] : []
  })
}

// Previews for a list row, after the install link's preferences (hide adult, hide unreleased,
// minimum rating, released after): up to PAGE_SIZE of them, starting after the first `skip`.
// Never throws for MDBList problems: a rejected key, the daily limit or a deleted list gives
// an empty row (logged) instead of an error in the app.
//
// skip counts previews the app already has (an app asks for "the next ones after the 60 I
// was given"), not entries of the list: a row of films from a list of films and series, or
// one with titles left out by a preference, shows fewer than the list holds. So the list is
// read page by page from its start (pages are cached) until the previews asked for are found.
// tmdbKey: the install link's own TMDB key, for the adult check (else the server's key).
// onIncomplete: called when the row lacks titles for a passing reason: MDBList or TMDB did not
// answer, or some titles wait for a later visit. That answer must not be kept.
// Outside fetches a list row may make now: FETCHES_PER_REQUEST on Cloudflare, no limit on Node
// (tests set LIST_ROW_FETCHES)
function fetchBudget() {
  const set = Number.parseInt(process.env.LIST_ROW_FETCHES ?? '', 10)
  if (Number.isInteger(set) && set >= 0) return set
  return ON_CLOUDFLARE ? FETCHES_PER_REQUEST : Infinity
}

export async function getListRowMetas({ listId, kind, key, tmdbKey = null, skip = 0, prefs = {}, onIncomplete = () => {} }) {
  if (!key) return []
  const start = skip || 0
  const previews = []
  const budget = { fetches: fetchBudget(), short: false, failed: false }
  try {
    for (let page = 0; page < MAX_LIST_PAGES && previews.length < start + PAGE_SIZE; page++) {
      const offset = page * PAGE_SIZE
      if (!pageCache.get(`${listId}:${offset}:${keyFingerprint(key)}`)) {
        if (budget.fetches <= 0) {
          budget.short = true
          break
        }
        budget.fetches--
      }
      const { items, last } = await listPage(listId, key, offset)
      previews.push(...await pagePreviews(items, { kind, tmdbKey, prefs, budget }))
      if (last || budget.short) break
    }
  } catch (error) {
    if (!(error instanceof MdblistError)) throw error
    console.warn(`[mdblist] list ${listId} unavailable: ${error.message}`)
    onIncomplete()
  }
  if (budget.short || budget.failed) onIncomplete()
  if (budget.short) console.warn(`[mdblist] list ${listId}: some titles are checked on a later visit (${FETCHES_PER_REQUEST} fetches a request on Cloudflare)`)
  return previews.slice(start, start + PAGE_SIZE)
}
