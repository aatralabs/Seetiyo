// TMDB Service for Seetiyo
// Integrates TMDB API with PostgreSQL database and Nuvio addon protocol
// Handles metadata synchronization, caching, and language classification

import { TMDBClient, serverTmdbKey, TMDB_IMAGE_BASE_URL } from './client.js'
import { db } from '../db/index.js'
import { isHidden } from '../db/corrections.js'
import { titles, titleSourceRankings } from '../db/schema.js'
import { and, eq, getTableColumns, sql, inArray, lt, lte } from 'drizzle-orm'
import { TRENDING_SOURCES } from '../db/source-ids.js'
import { TAMIL_GENRE_DISCOVERY, ENGLISH_ANIMATION_FAMILY, anyOfGenres } from './genres.js'
import { onlyInCinemas } from '../catalog/streaming.js'
import { classifyFromPrimaryLanguage } from '../language/classification-service.js'
import { extrasTitleColumns, storeNewTitle, writeTitleExtras } from './extras-store.js'
import { storedExtras, storedVideos, keepExtras, keepVideos, extrasFreshMs, videosFreshMs, OPENED_EXTRAS_MS, STALE_VIDEOS_MS, HUGE_LIST_CHARS, HUGE_VIDEOS_MS } from './details-store.js'
import { background } from '../runtime.js'
import { errorMessage } from '../db/health.js'
import { envInt, IMDB_ID_PATTERN, isoDate, isoDateInDays, JsonText, titleId } from '../helpers.js'

// Tamil titles to collect per trending list, and how deep to scan (TMDB serves up to 500 pages)
const TRENDING_TARGET = 40
// TMDB list pages asked for together after the first, read in page order. One at a time,
// the trending scan took minutes: its series list holds about one Tamil title in 500, so
// it reads every page. Five keeps well under TMDB's rate limit (about 40 a second).
const PAGES_AT_ONCE = 5
const TRENDING_SCAN_MAX_PAGES = envInt('TRENDING_SCAN_MAX_PAGES', 500, 1, 500)

// Titles each list sync covers (up to 5 TMDB pages of 20), and how old a stored title may
// get before a sync refetches its full details (fresher ones only get list fields updated)
const SYNC_TITLES_PER_TASK = envInt('SYNC_TITLES_PER_TASK', 100, 20, 500)
const AIRING_WINDOW_DAYS = 30
const DETAIL_REFRESH_DAYS = envInt('DETAIL_REFRESH_DAYS', 7, 1, 90)
// How often TMDB is asked again about a film it had no IMDb id for
const IMDB_ID_RECHECK_DAYS = 7
// Tamil back catalogue (library task): best-known movies and series, by TMDB vote count
const LIBRARY_MOVIE_PAGES = envInt('LIBRARY_MOVIE_PAGES', 25, 1, 200)
const LIBRARY_SERIES_PAGES = envInt('LIBRARY_SERIES_PAGES', 5, 1, 100)
// Tamil archive (the archive job): every Tamil film and series TMDB lists with a poster.
// It comes in batches: a run fetches at most this many titles of each kind that are new or
// due again (0 turns the job off), about six minutes' work, and the scheduler starts the
// next batch right after, so other jobs get their turn in between. A stored title is
// fetched again after ARCHIVE_REFRESH_DAYS.
const ARCHIVE_TITLES_PER_RUN = envInt('ARCHIVE_TITLES_PER_RUN', 1000, 0, 20000)
const ARCHIVE_REFRESH_DAYS = envInt('ARCHIVE_REFRESH_DAYS', 30, 7, 365)
// A film reaches the streaming services some weeks after the cinemas. Films and series out in
// the last STREAMING_WATCH_DAYS days (0 turns it off) are therefore fetched again once a day,
// and the day a service first appears is kept (extras-store.js): the lists by streaming
// service are ordered by it. About a hundred titles a day.
const STREAMING_WATCH_DAYS = envInt('STREAMING_WATCH_DAYS', 120, 0, 365)
const STREAMING_WATCH_PAGES = 15
const STREAMING_RECHECK_HOURS = 20
// Films still only in cinemas are fetched again at every update (12 hours apart, or more)
const IN_CINEMAS_PER_RUN = 300
const IN_CINEMAS_RECHECK_HOURS = 10
// The archive is read a year at a time, newest first (TMDB serves at most 500 pages of a
// list, which a big language passes); everything before this year is one list
const ARCHIVE_FIRST_YEAR = 1950
export function archiveSlices(today = isoDate()) {
  const slices = []
  for (let year = Number(today.slice(0, 4)); year >= ARCHIVE_FIRST_YEAR; year--) {
    const end = `${year}-12-31`
    slices.push([`${year}-01-01`, end < today ? end : today])
  }
  slices.push([undefined, `${ARCHIVE_FIRST_YEAR - 1}-12-31`])
  return slices
}
const pagesFor = (limit) => Math.max(1, Math.ceil(limit / 20))

// The server's own TMDB key. It runs the background sync that fills the rows; without it
// the rows stay empty, and titles are fetched only with a user's own key.
const TMDB_API_KEY = serverTmdbKey()

if (!TMDB_API_KEY) {
  console.warn(String(process.env.TMDB_API_KEY ?? '').trim()
    ? '⚠️  TMDB_API_KEY is not a TMDB key (is it still the placeholder from .env.example?). It is ignored: the rows will not be filled.'
    : '⚠️  TMDB_API_KEY is not set: the rows will not be filled (the background sync needs a key of the server).')
}

export const tmdbClient = new TMDBClient(TMDB_API_KEY)

// An episode list of more characters of JSON than this is given as it is kept, not taken apart
const LONG_LIST_CHARS = 100_000

// Caching layer: in-memory LRU with per-entry TTL (bounded so arbitrary
// request IDs cannot grow memory without limit). Redis can replace it later.
const CACHE_MAX_ENTRIES = 2000
const cache = {
  entries: new Map(), // key -> { value, expiresAt }; Map order = least recently used first

  async get(key) {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key)
      return null
    }
    // Mark as most recently used
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  },

  async set(key, value, ttlSeconds = 3600) {
    this.entries.delete(key)
    this.entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 })
    while (this.entries.size > CACHE_MAX_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value)
    }
  },

  delete(key) {
    this.entries.delete(key)
  },

  clear() {
    this.entries.clear()
  },
}

// Cached marker for 'TMDB has no such title', so repeated requests for a
// missing ID do not reach TMDB again
const NOT_FOUND = Symbol('not-found')
const NOT_FOUND_TTL_SECONDS = 3600

// Concurrent requests for the same key share one in-flight promise
const inflight = new Map()
function dedupe(key, fn) {
  if (inflight.has(key)) return inflight.get(key)
  const promise = Promise.resolve().then(fn).finally(() => inflight.delete(key))
  inflight.set(key, promise)
  return promise
}

// Fetch pages 1..pages of a discover query (no further than its last page; PAGES_AT_ONCE
// at a time after the first); returns { results } in page order, with repeats removed
async function discoverPages(fetchPage, pages) {
  const results = []
  const seen = new Set()
  const add = (data) => {
    for (const item of data.results || []) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      results.push(item)
    }
  }
  const first = await fetchPage(1)
  add(first)
  const last = Math.min(pages, first.total_pages || 1)
  for (let page = 2; page <= last; page += PAGES_AT_ONCE) {
    const batch = Array.from({ length: Math.min(PAGES_AT_ONCE, last - page + 1) }, (_, i) => page + i)
    for (const data of await Promise.all(batch.map(fetchPage))) add(data)
  }
  return { results }
}

// The TMDB lists the syncs read: films or series, what the list is called in the log, its
// discover query (worked out at each run, for the dates), and optionally how many pages it
// always reads and how old a stored title may get before it is fetched again
const TMDB_LISTS = {
  // English (feeds en_* rows, which only accept English-original titles)
  english_movies: { media: 'movie', label: 'popular English movies', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'en', vote_count_gte: 50 }) },
  english_series: { media: 'tv', label: 'trending English series', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'en' }) },
  english_animation: { media: 'movie', label: 'English animation & family movies', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'en', with_genres: anyOfGenres(ENGLISH_ANIMATION_FAMILY.movie), vote_count_gte: 50 }) },
  // Tamil films. Recent popular ones top up the Trending row when the trending list has too
  // few Tamil titles; popular is of all time
  recent_popular_movies: { media: 'movie', label: 'recent popular Tamil movies', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'ta', primary_release_date_gte: isoDateInDays(-90), primary_release_date_lte: isoDate() }) },
  latest_movies: { media: 'movie', label: 'latest Tamil movies', query: () => ({ sort_by: 'primary_release_date.desc', with_original_language: 'ta', primary_release_date_lte: isoDate() }) },
  upcoming_movies: { media: 'movie', label: 'upcoming Tamil movies', query: () => ({ sort_by: 'primary_release_date.asc', with_original_language: 'ta', primary_release_date_gte: isoDateInDays(1) }) },
  popular_movies: { media: 'movie', label: 'popular Tamil movies', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'ta' }) },
  top_rated_movies: { media: 'movie', label: 'top rated Tamil movies', query: () => ({ sort_by: 'vote_average.desc', vote_count_gte: 50, with_original_language: 'ta' }) },
  // Classics: established films released at least 10 years ago (the year boundary of the
  // row's is_classic filter), most popular first
  classics: { media: 'movie', label: 'Tamil classics', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'ta', primary_release_date_lte: `${new Date().getFullYear() - 10}-12-31`, vote_count_gte: 10 }) },
  // Tamil series (release_date stores first_air_date). Airing: an episode aired in the last
  // AIRING_WINDOW_DAYS days, old shows included, fetched again at every run so the latest
  // episode date stays current. Few Tamil series have many votes (10 with 10 or more, 2026-12-05)
  latest_series: { media: 'tv', label: 'latest Tamil series', query: () => ({ sort_by: 'first_air_date.desc', with_original_language: 'ta', first_air_date_lte: isoDate() }) },
  airing_series: { media: 'tv', label: 'airing Tamil series', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'ta', air_date_gte: isoDateInDays(-AIRING_WINDOW_DAYS), air_date_lte: isoDate() }), refreshHours: 6 },
  popular_series: { media: 'tv', label: 'popular Tamil series', query: () => ({ sort_by: 'popularity.desc', with_original_language: 'ta' }) },
  top_rated_series: { media: 'tv', label: 'top rated Tamil series', query: () => ({ sort_by: 'vote_average.desc', vote_count_gte: 10, with_original_language: 'ta' }) },
  // Back catalogue: the best-known Tamil films and series (by TMDB vote count), so genre,
  // classics and search rows reach beyond what is popular this month
  library_movies: { media: 'movie', label: 'Tamil library movies', query: () => ({ sort_by: 'vote_count.desc', with_original_language: 'ta', primary_release_date_lte: isoDate() }), pages: LIBRARY_MOVIE_PAGES },
  library_series: { media: 'tv', label: 'Tamil library series', query: () => ({ sort_by: 'vote_count.desc', with_original_language: 'ta', first_air_date_lte: isoDate() }), pages: LIBRARY_SERIES_PAGES },
}

// One page of a discover query, films or series
const discover = (media, query) => (page) => (media === 'tv' ? tmdbClient.discoverSeries({ ...query, page }) : tmdbClient.discoverMovies({ ...query, page }))

// TMDB Metadata Service
const TMDBService = {
  // Load the genre names TMDB uses
  async initialize() {
    if (tmdbClient.apiKey) {
      await tmdbClient.fetchGenres()
      console.log('[tmdb] Genres loaded')
    }
  },

  // Fetches a film or series from TMDB and stores it: its row, its extras (people, streaming
  // services, translations) and its language. Returns the stored row, or null when TMDB has no
  // such title. The row and its extras are written in one transaction, so a title never has
  // half of them, and a failed write leaves the title due for its next sync.
  // isNew: the caller has just looked for the title and we don't have it (storeNewTitle)
  async syncTitle(mediaType, tmdbId, { isNew = false } = {}) {
    // hidden by the owner: never stored
    if (await isHidden(titleId(mediaType, tmdbId))) return null
    const cacheKey = `${mediaType}_${tmdbId}`
    const cached = await cache.get(cacheKey)
    if (cached && cached !== NOT_FOUND) return cached

    let data
    try {
      data = mediaType === 'tv'
        ? await tmdbClient.getSeriesDetails(tmdbId, { extras: true })
        : await tmdbClient.getMovieDetails(tmdbId, { extras: true })
    } catch (error) {
      error.isTMDB = true
      throw error
    }
    if (!data) {
      console.warn(`[tmdb] ${mediaType === 'tv' ? 'Series' : 'Movie'} ${tmdbId} not found`)
      return null
    }

    const id = titleId(mediaType, data.tmdb_id)
    const columns = {
      tmdb_id: data.tmdb_id,
      ...(mediaType === 'tv'
        ? { title: data.name, original_title: data.original_name, release_date: data.first_air_date, last_aired: data.last_aired, series_type: data.series_type ?? null }
        : { title: data.title, original_title: data.original_title, release_date: data.release_date }),
      overview: data.overview,
      vote_average: data.vote_average,
      vote_count: data.vote_count,
      popularity: data.popularity,
      tmdb_language: data.original_language,
      media_type: data.media_type,
      status: data.status,
      imdb_id: data.imdb_id || '',
      poster_path: data.poster_path || null,
      logo_path: data.logo_path,
      is_adult: data.is_adult,
      backdrop_path: data.backdrop_path || null,
      genres: JSON.stringify(data.genres || []),
      ...(data.extras ? extrasTitleColumns(data.extras) : {}),
      updated_at: sql`now()`,
    }
    // TMDB has no IMDb id for it: one found on Wikidata stays (imdb-ids.js)
    const kept = data.imdb_id ? { imdb_source: null } : { imdb_id: sql`CASE WHEN ${titles.imdb_source} = 'wikidata' THEN ${titles.imdb_id} ELSE '' END` }
    // isNew: this statement made the row (created_at is never changed afterwards, and now() is
    // the time its transaction began)
    const upsert = async (runner) => {
      const [{ is_new: isNew, ...row }] = await runner.insert(titles).values({ id, ...columns, created_at: sql`now()` })
        .onConflictDoUpdate({ target: titles.id, set: { ...columns, ...kept } })
        .returning({ ...getTableColumns(titles), is_new: sql`${titles.created_at} = LOCALTIMESTAMP` })
      return { row, isNew }
    }

    try {
      const made = isNew && data.extras ? await storeNewTitle({ id, ...columns, created_at: sql`now()` }, data.extras, mediaType) : null
      if (made) {
        await cache.set(cacheKey, made, 86400)
        return made
      }
      const { row } = data.extras
        ? await db.transaction(async (tx) => {
          const written = await upsert(tx)
          await writeTitleExtras(tx, id, data.extras, { mediaType, releaseDate: columns.release_date, isNew: written.isNew })
          return written
        })
        : await upsert(db)
      await classifyFromPrimaryLanguage(id, data.original_language)
      await cache.set(cacheKey, row, 86400)
      return row
    } catch (error) {
      error.isDB = true
      throw error
    }
  },

  syncMovie(tmdbId) {
    return this.syncTitle('movie', tmdbId)
  },

  syncSeries(tmdbId) {
    return this.syncTitle('tv', tmdbId)
  },

  // Sync the first `limit` results of a TMDB discover query.
  // One failed title never stops the batch; throws only if every title failed.
  // refreshHours: how old stored details may be before a full refetch (default DETAIL_REFRESH_DAYS)
  // maxFetches: full fetches allowed; titles due beyond that are left for a later run (deferred)
  // quiet: no summary line (the caller prints its own)
  async syncDiscovered(label, discoverPromise, syncFn, limit, { refreshHours = DETAIL_REFRESH_DAYS * 24, maxFetches = Infinity, quiet = false } = {}) {
    const result = await discoverPromise
    const items = (result.results || []).slice(0, limit)
    const mediaType = syncFn === this.syncSeries ? 'tv' : 'movie'
    let succeeded = 0
    let failed = 0
    let refreshed = 0
    let fetched = 0
    let deferred = 0
    const errors = []

    // Titles stored recently only need the list's changing fields (popularity, votes);
    // new or older titles get a full details fetch. Keeps repeated syncs cheap.
    const ids = items.map((item) => titleId(mediaType, item.id))
    const stored = ids.length
      ? await db.select({ id: titles.id, updated_at: titles.updated_at, imdb_id: titles.imdb_id, last_aired: titles.last_aired, logo_path: titles.logo_path, series_type: titles.series_type, is_adult: titles.is_adult, extras_synced_at: titles.extras_synced_at }).from(titles).where(inArray(titles.id, ids))
      : []
    const cutoff = Date.now() - refreshHours * 3600000
    // Refetched regardless: a title whose IMDb id, logo or adult check was never looked up
    // (null; '' means TMDB has none, and is asked again only with the regular refresh), one
    // whose people and streaming services were never stored, and a series with no
    // latest-episode date or show type
    const fresh = new Set(stored.filter((row) => row.imdb_id !== null && row.is_adult !== null && (mediaType !== 'tv' || (row.last_aired && row.series_type !== null))
      && row.logo_path !== null && row.extras_synced_at !== null && row.updated_at && row.updated_at.getTime() >= cutoff).map((row) => row.id))

    // The fresh ones in one statement: the jobs may run far from the database, where each
    // statement waits a fifth of a second
    const listOnly = items.filter((item) => fresh.has(titleId(mediaType, item.id)))
    if (listOnly.length) {
      try {
        const rows = listOnly.map((item) => ({ id: titleId(mediaType, item.id), popularity: item.popularity ?? null, vote_average: item.vote_average ?? null, vote_count: item.vote_count ?? null }))
        await db.execute(sql`UPDATE titles AS t SET popularity = v.popularity, vote_average = v.vote_average, vote_count = v.vote_count
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(id text, popularity real, vote_average real, vote_count integer)
          WHERE t.id = v.id`)
        refreshed = listOnly.length
        succeeded += listOnly.length
      } catch (error) {
        failed += listOnly.length
        errors.push(`list fields: ${errorMessage(error)}`)
        console.error(`[sync] Failed to update ${label} from the list:`, errorMessage(error))
      }
    }

    for (const item of items) {
      if (fresh.has(titleId(mediaType, item.id))) continue
      try {
        if (fetched >= maxFetches) {
          deferred++
          continue
        }
        // Details are due: skip the in-memory copy so TMDB is actually asked again
        fetched++
        cache.delete(`${mediaType}_${item.id}`)
        await syncFn.call(this, item.id)
        succeeded++
      } catch (error) {
        failed++
        errors.push(`${item.id}: ${errorMessage(error)}`)
        console.error(`[sync] Failed to sync ${label} ${item.id}:`, errorMessage(error))
      }
    }

    if (!quiet) console.log(`[sync] Synced ${succeeded}/${items.length} ${label} (${refreshed} list-only updates, ${failed} failed)`)
    if (items.length > 0 && failed === items.length) {
      throw new Error(`All ${failed} ${label} syncs failed: ${errors.slice(0, 3).join('; ')}`)
    }
    return { succeeded, failed, errors, total: items.length - deferred, fetched, deferred }
  },

  // Syncs the first `limit` titles of one of TMDB_LISTS (a list with pages of its own reads those)
  async syncList(key, limit = SYNC_TITLES_PER_TASK) {
    const list = TMDB_LISTS[key]
    if (!list) throw new Error(`Unknown TMDB list: ${key}`)
    const pages = list.pages ?? pagesFor(limit)
    return this.syncDiscovered(list.label, discoverPages(discover(list.media, list.query()), pages),
      list.media === 'tv' ? this.syncSeries : this.syncMovie, list.pages ? pages * 20 : limit,
      list.refreshHours ? { refreshHours: list.refreshHours } : {})
  },

  // ---- Tamil trending (TMDB /trending, weekly) ----
  // TMDB's trending list has no language filter and few Tamil titles (about 8 movies and
  // 1 series in the top 500 each, measured 2026-12-05), so the scan pages through the list
  // until it has `target` Tamil-original titles or reaches `maxPages`.
  // On success the source's snapshot in title_source_rankings is replaced as a whole;
  // if the scan fails, or every title sync fails, the previous snapshot is kept.
  async syncTrendingTamil(mediaType, { target = TRENDING_TARGET, maxPages = TRENDING_SCAN_MAX_PAGES } = {}) {
    const label = `trending Tamil ${mediaType === 'tv' ? 'series' : 'movies'}`
    const source = TRENDING_SOURCES[mediaType]
    const found = [] // { tmdbId, rank, score }
    const seen = new Set() // the list can shift between page requests; keep each title once
    let position = 0
    let pagesRead = 0
    const read = (data) => {
      pagesRead++
      for (const item of data.results) {
        position++
        if (item.original_language === 'ta' && found.length < target && !seen.has(item.id)) {
          seen.add(item.id)
          found.push({ tmdbId: item.id, rank: position })
        }
      }
    }
    const fetchPage = (page) => tmdbClient.getTrending(mediaType, { window: 'week', page })

    const first = await fetchPage(1)
    const lastPage = Math.min(first.total_pages || 1, maxPages)
    read(first)
    // Further pages a few at a time, read in page order so ranks stay the list's own
    while (found.length < target && pagesRead < lastPage) {
      const next = pagesRead + 1
      const batch = Array.from({ length: Math.min(PAGES_AT_ONCE, lastPage - pagesRead) }, (_, i) => next + i)
      for (const data of await Promise.all(batch.map(fetchPage))) {
        if (found.length >= target) break
        read(data)
      }
    }

    const syncFn = mediaType === 'tv' ? this.syncSeries : this.syncMovie
    const rows = []
    const errors = []
    for (const entry of found) {
      try {
        const synced = await syncFn.call(this, entry.tmdbId)
        if (synced) rows.push({ source, title_id: titleId(mediaType, entry.tmdbId), rank: entry.rank })
        else errors.push(`${entry.tmdbId}: not found`)
      } catch (error) {
        errors.push(`${entry.tmdbId}: ${errorMessage(error)}`)
        console.error(`[sync] Failed to sync ${label} ${entry.tmdbId}:`, errorMessage(error))
      }
    }

    if (found.length > 0 && rows.length === 0) {
      throw new Error(`All ${found.length} ${label} syncs failed: ${errors.slice(0, 3).join('; ')}`)
    }

    await db.transaction(async (tx) => {
      await tx.delete(titleSourceRankings).where(eq(titleSourceRankings.source, source))
      if (rows.length > 0) {
        await tx.insert(titleSourceRankings).values(rows.map((row) => ({
          ...row, id: `${row.source}:${row.title_id}`,
        })))
      }
    })

    console.log(`[sync] Synced ${rows.length}/${found.length} ${label} (scanned ${position} titles over ${pagesRead} pages)`)
    return { succeeded: rows.length, failed: found.length - rows.length, errors, total: found.length }
  },

  // Recent releases, checked daily for the day they reach a streaming service
  // (STREAMING_WATCH_DAYS above)
  async syncRecentTamilReleases(mediaType, { days = STREAMING_WATCH_DAYS } = {}) {
    if (days <= 0) return { succeeded: 0, failed: 0, errors: [], total: 0, fetched: 0, deferred: 0 }
    const [from, to] = [isoDateInDays(-days), isoDate()]
    const query = mediaType === 'tv'
      ? { sort_by: 'first_air_date.desc', with_original_language: 'ta', first_air_date_gte: from, first_air_date_lte: to }
      : { sort_by: 'primary_release_date.desc', with_original_language: 'ta', primary_release_date_gte: from, primary_release_date_lte: to }
    return this.syncDiscovered(`recent Tamil ${mediaType === 'tv' ? 'series' : 'movies'} (streaming check)`,
      discoverPages(discover(mediaType, query), STREAMING_WATCH_PAGES),
      mediaType === 'tv' ? this.syncSeries : this.syncMovie, STREAMING_WATCH_PAGES * 20, { refreshHours: STREAMING_RECHECK_HOURS })
  },

  // New films in every language that are not online anywhere yet, looked up again at every
  // update: a film hidden by "Hide films still only in cinemas" comes back soon after TMDB has it
  // online. One the check above just fetched is left alone.
  async syncFilmsInCinemas({ days = STREAMING_WATCH_DAYS } = {}) {
    if (days <= 0) return { succeeded: 0, failed: 0, errors: [], total: 0, fetched: 0, deferred: 0 }
    const waiting = await db.select({ id: titles.tmdb_id, popularity: titles.popularity, vote_average: titles.vote_average, vote_count: titles.vote_count }).from(titles)
      .where(and(onlyInCinemas(), lte(titles.release_date, isoDate()), lt(titles.updated_at, new Date(Date.now() - IN_CINEMAS_RECHECK_HOURS * 3600000))))
      .orderBy(sql`COALESCE(${titles.popularity}, 0) DESC`, titles.id)
      .limit(IN_CINEMAS_PER_RUN)
    return this.syncDiscovered('films still only in cinemas', Promise.resolve({ results: waiting }), this.syncMovie, waiting.length, { refreshHours: IN_CINEMAS_RECHECK_HOURS })
  },

  // ---- Genre discovery (feeds the genre and animation rows) ----
  // Tamil titles in one genre group (src/tmdb/genres.js) for one media type, by popularity.
  async syncTamilGenre(group, mediaType, limit = SYNC_TITLES_PER_TASK) {
    const config = TAMIL_GENRE_DISCOVERY[group]
    if (!config) throw new Error(`Unknown genre group: ${group}`)
    const genres = config[mediaType]
    if (!genres) return { succeeded: 0, failed: 0, errors: [], total: 0 }

    const label = `Tamil ${group} ${mediaType === 'tv' ? 'series' : 'movies'}`
    const query = { sort_by: 'popularity.desc', with_original_language: 'ta', with_genres: anyOfGenres(genres) }
    return this.syncDiscovered(label, discoverPages(discover(mediaType, query), pagesFor(limit)), mediaType === 'tv' ? this.syncSeries : this.syncMovie, limit)
  },

  // Tamil archive: every Tamil film (or series) TMDB lists with a poster, a year at a time,
  // newest first. A title already stored and fetched in the last ARCHIVE_REFRESH_DAYS costs
  // no request; the others are fetched until the run's budget is used, and the walk stops
  // there: the next run passes the stored years quickly and carries on.
  // The result also says how many titles were fetched, and whether the walk reached the last
  // year (complete) or stopped at its budget.
  async syncTamilArchive(mediaType, { budget = ARCHIVE_TITLES_PER_RUN, today = isoDate() } = {}) {
    const total = { succeeded: 0, failed: 0, errors: [], total: 0, fetched: 0, complete: true }
    if (!(budget > 0)) return total
    const isTv = mediaType === 'tv'
    const label = `Tamil archive ${isTv ? 'series' : 'movies'}`
    let fetched = 0
    let failedLists = 0
    let complete = true
    for (const [from, to] of archiveSlices(today)) {
      if (fetched >= budget) {
        complete = false
        break
      }
      try {
        const list = await discoverPages(discover(mediaType, isTv
          ? { sort_by: 'popularity.desc', with_original_language: 'ta', first_air_date_gte: from, first_air_date_lte: to }
          : { sort_by: 'popularity.desc', with_original_language: 'ta', primary_release_date_gte: from, primary_release_date_lte: to }), 500)
        const withPoster = list.results.filter((item) => item.poster_path)
        if (withPoster.length === 0) continue
        const result = await this.syncDiscovered(label, Promise.resolve({ results: withPoster }), isTv ? this.syncSeries : this.syncMovie, withPoster.length,
          { refreshHours: ARCHIVE_REFRESH_DAYS * 24, maxFetches: budget - fetched, quiet: true })
        total.succeeded += result.succeeded
        total.failed += result.failed
        total.total += result.total
        total.errors.push(...result.errors)
        fetched += result.fetched
        if (result.deferred > 0) complete = false
        failedLists = 0
      } catch (error) {
        // one year failing does not stop the walk; TMDB being down does
        total.failed++
        total.total++
        total.errors.push(`${from || 'early years'}: ${errorMessage(error)}`)
        if (++failedLists >= 3) throw new Error(`${label}: TMDB keeps failing (${error.message})`, { cause: error })
      }
    }
    console.log(`[sync] ${label}: ${total.succeeded} checked, ${fetched} fetched from TMDB, ${total.failed} failed${complete ? '' : '; older years follow in the next batch'}`)
    return { ...total, fetched, complete }
  },

  // Titles stored before a field was kept, and not in any list since: a logo never looked up,
  // people and streaming services never stored, or an aired series with no latest-episode
  // date (year ranges like "2011 - 2015"). Also the titles an update marks to be fetched again
  // (extras_synced_at set to null). Fetched in batches, oldest
  // first, films and series each; the batch is three times a list's, so that what one update
  // marks is done in a single run.
  async syncIncompleteTitles(limit = SYNC_TITLES_PER_TASK * 3) {
    const incomplete = (mediaType) => db.select({ tmdb_id: titles.tmdb_id }).from(titles)
      .where(mediaType === 'tv'
        ? sql`${titles.media_type} = 'tv' AND (${titles.logo_path} IS NULL OR ${titles.series_type} IS NULL OR ${titles.is_adult} IS NULL OR ${titles.extras_synced_at} IS NULL OR (${titles.last_aired} IS NULL AND ${titles.release_date} <= ${isoDate()}))`
        : sql`${titles.media_type} = 'movie' AND (${titles.logo_path} IS NULL OR ${titles.is_adult} IS NULL OR ${titles.extras_synced_at} IS NULL)`)
      .orderBy(titles.updated_at)
      .limit(limit)
    const [movies, series] = await Promise.all([incomplete('movie'), incomplete('tv')])
    const asList = (rows) => Promise.resolve({ results: rows.map((row) => ({ id: row.tmdb_id })) })
    const results = []
    if (movies.length) results.push(await this.syncDiscovered('incomplete movies', asList(movies), this.syncMovie, limit))
    if (series.length) results.push(await this.syncDiscovered('incomplete series', asList(series), this.syncSeries, limit))
    return results.reduce((sum, r) => ({ succeeded: sum.succeeded + r.succeeded, failed: sum.failed + r.failed, errors: [...sum.errors, ...r.errors], total: sum.total + r.total }),
      { succeeded: 0, failed: 0, errors: [], total: 0 })
  },

  // Titles TMDB had no IMDb id for, fetched again after a week: ids are added to TMDB later, often
  // to many old films at once, and other addons find a title by it. Films only: TMDB seldom gets
  // one for a series that had none. The longest ago first, `limit` an update.
  async syncTitlesWithoutImdbId(limit = SYNC_TITLES_PER_TASK * 2) {
    const rows = await db.select({ id: titles.tmdb_id }).from(titles)
      .where(sql`${titles.media_type} = 'movie' AND ${titles.imdb_id} = '' AND COALESCE(${titles.poster_path}, '') <> '' AND ${titles.updated_at} < now() - make_interval(days => ${IMDB_ID_RECHECK_DAYS})`)
      .orderBy(titles.updated_at, titles.id)
      .limit(limit)
    if (rows.length === 0) return { succeeded: 0, failed: 0, errors: [], total: 0 }
    return this.syncDiscovered('films without an IMDb id', Promise.resolve({ results: rows }), this.syncMovie, limit, { refreshHours: IMDB_ID_RECHECK_DAYS * 24 })
  },

  // Fetch a stored title again (its details page is being opened and the stored copy may be
  // out of date). One TMDB request, shared with the page's extras. Returns the stored row,
  // or null without a key or when TMDB no longer has the title.
  async refreshTitle(tmdbId, mediaType) {
    if (!tmdbClient.apiKey) return null
    return dedupe(`refresh:${mediaType}:${tmdbId}`, async () => {
      cache.delete(`${mediaType}_${tmdbId}`)
      cache.delete(`extras_${mediaType}_${tmdbId}`)
      tmdbClient.expectOpening(tmdbId, mediaType)
      return mediaType === 'tv' ? this.syncSeries(tmdbId) : this.syncMovie(tmdbId)
    })
  },

  // Fetch a stored title again because it is getting old (src/worker/retention.js): TMDB's
  // data may be kept six months at most. Returns the stored row, or null when TMDB no longer
  // has the title.
  refreshStored(mediaType, tmdbId) {
    cache.delete(`${mediaType}_${tmdbId}`)
    cache.delete(`extras_${mediaType}_${tmdbId}`)
    return mediaType === 'tv' ? this.syncSeries(tmdbId) : this.syncMovie(tmdbId)
  },

  // Forget a title this process keeps in memory (it was hidden or shown again)
  forgetTitle(mediaType, tmdbId) {
    cache.delete(`${mediaType}_${tmdbId}`)
    cache.delete(`extras_${mediaType}_${tmdbId}`)
  },

  // A title someone opens that we don't store (the caller has just looked): fetched and stored
  async getTitleByTmdbId(tmdbId, mediaType = 'movie') {
    const cacheKey = `${mediaType}_${tmdbId}`
    const cached = await cache.get(cacheKey)
    if (cached === NOT_FOUND) return null
    if (cached) return cached

    return dedupe(`title:${cacheKey}`, async () => {
      // Everything its page needs comes in one TMDB request (TMDBClient.expectOpening), shared
      // by the sync below, the dub check and the page's extras
      tmdbClient.expectOpening(tmdbId, mediaType)
      const synced = await this.syncTitle(mediaType, tmdbId, { isNew: true })
      if (!synced) {
        await cache.set(cacheKey, NOT_FOUND, NOT_FOUND_TTL_SECONDS)
        return null
      }
      return synced
    })
  },

  // Details-page extras (cast and crew, runtime, status, country, language, age rating,
  // trailers; see TMDBClient.getDetailsExtras): kept in the database for every process
  // (src/tmdb/details-store.js), and asked of TMDB when none are kept. Kept ones that have gone
  // stale are given at once and asked for again in the background, so a running series' status and
  // new trailers show up at the next opening; onStale() is then called, for the caller not to
  // keep this answer. releaseDate: the stored title's (how long a film's extras stay fresh).
  // kept: what the database keeps of them, when the caller has just read it (keptDetails; null
  // for nothing); without it they are read here.
  // null without a TMDB key or when TMDB has no such title.
  async getDetailsExtras(tmdbId, mediaType, { releaseDate = null, onStale = () => {}, kept: read } = {}) {
    if (!tmdbClient.apiKey) return null
    const cacheKey = `extras_${mediaType}_${tmdbId}`
    const ask = () => dedupe(`fetch-extras:${mediaType}:${tmdbId}`, async () => {
      const { extras, written } = await this.fetchExtras(tmdbId, mediaType, releaseDate)
      if (extras) await cache.set(cacheKey, extras, 3 * 86400)
      background(written)
      return extras
    })
    const { value, stale } = await dedupe(`extras:${mediaType}:${tmdbId}`, async () => {
      const cached = await cache.get(cacheKey)
      if (cached) return { value: cached }
      const kept = read !== undefined ? read : await storedExtras(mediaType, tmdbId).catch(() => null)
      if (!kept) return { value: await ask() }
      if (kept.fresh) await cache.set(cacheKey, kept.value, 6 * 3600)
      else this.refreshLater(`extras of ${mediaType}/${tmdbId}`, ask)
      return { value: kept.value, stale: !kept.fresh }
    })
    if (stale) onStale()
    return value
  },

  // Asks TMDB again for something a page was just given an older copy of
  refreshLater(what, ask) {
    background(ask().catch((error) => console.warn(`[details] could not refresh the ${what}: ${errorMessage(error)}`)))
  },

  // Asks TMDB for a title's extras and keeps them. Returns { extras, written }: written settles
  // once the write is over, true when they were stored (a failed write is logged, never thrown:
  // a details page still shows what TMDB gave; the daily fill counts it as not filled)
  async fetchExtras(tmdbId, mediaType, releaseDate) {
    // a series page also needs its seasons: one request for both
    if (mediaType === 'tv') tmdbClient.expectOpening(tmdbId, 'tv')
    const extras = await tmdbClient.getDetailsExtras(tmdbId, mediaType)
    const written = extras
      ? keepExtras(mediaType, tmdbId, extras, extrasFreshMs(mediaType, extras, releaseDate, OPENED_EXTRAS_MS))
        .then(() => true, (error) => {
          console.warn(`[details] could not keep the extras of ${mediaType}/${tmdbId}: ${errorMessage(error)}`)
          return false
        })
      : Promise.resolve(false)
    return { extras, written }
  },

  // The Stremio `videos` list of a series, one entry per episode (specials, season 0, are
  // skipped). Kept in the database for every process (src/tmdb/details-store.js); one gone stale
  // is given at once and asked for again in the background (onStale and kept, as for
  // getDetailsExtras), unless it is days old. A long list is given as the JsonText it is kept as
  async getSeriesVideos(tmdbId, { onStale = () => {}, kept: read } = {}) {
    if (!tmdbClient.apiKey) return []
    const cacheKey = `videos_tv_${tmdbId}`
    const ask = () => dedupe(`fetch-videos:${tmdbId}`, async () => {
      const { videos, written } = await this.fetchSeriesVideos(tmdbId)
      if (videos) await cache.set(cacheKey, videos, 6 * 3600)
      background(written)
      return videos ?? []
    })
    const { value, stale } = await dedupe(`videos:${tmdbId}`, async () => {
      const cached = await cache.get(cacheKey)
      if (cached) return { value: cached }
      const stored = () => storedVideos(tmdbId).catch(() => null)
      const ageOf = (list) => Date.now() - list.fetchedAt?.getTime()
      const usable = (list) => Boolean(list) && (list.fresh || ageOf(list) < STALE_VIDEOS_MS)
      let kept = read !== undefined ? read : await stored()
      // one the page's read left out is read now that it is of use (or, when another has taken
      // its place since, the one there is now)
      if (usable(kept) && kept.read) kept = await kept.read().catch(() => null) ?? await stored()
      if (!usable(kept)) return { value: await ask() }
      const age = ageOf(kept)
      const fresh = kept.fresh || (kept.text.length > HUGE_LIST_CHARS && age < HUGE_VIDEOS_MS)
      const videos = kept.text.length > LONG_LIST_CHARS ? new JsonText(kept.text) : kept.value
      if (fresh) await cache.set(cacheKey, videos, 3600)
      else this.refreshLater(`episodes of tv/${tmdbId}`, ask)
      return { value: videos, stale: !fresh }
    })
    if (stale) onStale()
    return value
  },

  // Asks TMDB for a series' episode list and keeps it. Returns { videos, written } (videos null
  // when TMDB has no such series; written as for fetchExtras, true when the list was stored)
  async fetchSeriesVideos(tmdbId) {
    // the series, its first seasons and the page's extras arrive in one request
    tmdbClient.expectOpening(tmdbId, 'tv')
    const series = await tmdbClient.getSeriesDetails(tmdbId)
    if (!series) return { videos: null, written: Promise.resolve(false) }

    const seasonNumbers = (series.seasons || [])
      .map((s) => s.season_number)
      .filter((n) => Number.isInteger(n) && n > 0)

    // the first seasons came with the series; the rest twenty to a request
    const seasons = await tmdbClient.getSeasons(tmdbId, seasonNumbers)

    // Episode ids are what the app sends to stream addons; most only understand IMDb ids
    // (tt…:season:episode), so those are used when TMDB knows the series' IMDb id
    const idBase = IMDB_ID_PATTERN.test(series.imdb_id || '') ? series.imdb_id : `tmdb:${tmdbId}`
    const videos = []
    for (const season of seasons) {
      if (!season) continue
      for (const ep of season.episodes || []) {
        if (!Number.isInteger(ep.episode_number)) continue
        const video = {
          id: `${idBase}:${season.season_number}:${ep.episode_number}`,
          title: ep.name || `Episode ${ep.episode_number}`,
          season: season.season_number,
          episode: ep.episode_number,
        }
        // TMDB sometimes holds a date that isn't one; the episode is then listed without it
        const aired = ep.air_date ? new Date(ep.air_date) : null
        if (aired && !Number.isNaN(aired.getTime())) video.released = aired.toISOString()
        if (ep.overview) video.overview = ep.overview
        if (ep.still_path) video.thumbnail = `${TMDB_IMAGE_BASE_URL}w300${ep.still_path}`
        videos.push(video)
      }
    }

    // a series that has ended keeps its list until the six-month step; a running one gets new episodes
    const written = keepVideos(tmdbId, videos, videosFreshMs(series.status))
      .then(() => true, (error) => {
        console.warn(`[details] could not keep the episodes of tv/${tmdbId}: ${errorMessage(error)}`)
        return false
      })
    return { videos, written }
  },
}

// Export the service
export { cache as titleCache }
export default TMDBService
