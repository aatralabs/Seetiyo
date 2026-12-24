// TMDB API Client for Seetiyo
// Primary metadata provider - TMDB integration
// Handles movie/series discovery, metadata, and external ID matching

// TMDB API base URLs
import { currentTmdbKey } from './key-context.js'
import { isAdultTitle } from '../language/adult.js'
import { isTvSerial, TV_SERIAL } from '../catalog/tv-serials.js'
import { ageRating, CERTIFICATE_COUNTRIES } from '../catalog/age-rating.js'
import { isoDate } from '../helpers.js'

const TMDB_BASE_URL = 'https://api.themoviedb.org/3'
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/'

// TMDB API endpoints
const ENDPOINTS = {
  // Movie endpoints
  discoverMovies: '/discover/movie',
  movieDetails: (id) => `/movie/${id}`,
  movieSearch: '/search/movie',
  // Series endpoints
  discoverSeries: '/discover/tv',
  seriesDetails: (id) => `/tv/${id}`,
  seriesSearch: '/search/tv',
  // Trending (global, all languages): /trending/{movie|tv}/{day|week}
  trending: (mediaType, window) => `/trending/${mediaType}/${window}`,
  // Genre
  genreMovies: '/genre/movie/list',
  genreTv: '/genre/tv/list',
  // Configuration
  configuration: '/configuration',
}

const inOtherScript = (text) => /(?!\p{Script=Latin})\p{L}/u.test(text)

// TMDB's English name of a title, or its original one when only the English one is in another
// script: someone put it there by mistake (the Telugu film G.O.A.T was "बकरी।", goat in Hindi)
const englishName = (name, original) => (name && original && inOtherScript(name) && !inOtherScript(original) ? original : name)

// Title logos (the stylised name shown on the app's hero banner and details page).
// Tamil originals prefer a Tamil logo, everything else an English one; then any other.
const LOGO_LANGUAGES = 'ta,en,null'
const VIDEO_LANGUAGES = 'ta,en,null'
export function pickLogo(logos, originalLanguage) {
  if (!Array.isArray(logos) || logos.length === 0) return ''
  const order = originalLanguage === 'ta' ? ['ta', 'en', null] : ['en', null, 'ta']
  const rank = (logo) => { const i = order.indexOf(logo.iso_639_1 ?? null); return i === -1 ? order.length : i }
  const best = logos.filter((logo) => logo?.file_path)
    .sort((a, b) => rank(a) - rank(b) || (b.vote_average || 0) - (a.vote_average || 0))[0]
  return best ? best.file_path : ''
}

// Air date of a series' most recent aired episode, never a future date (YYYY-MM-DD or null)
export function lastAiredDate(tmdbData, today = isoDate()) {
  const candidates = [tmdbData?.last_episode_to_air?.air_date, tmdbData?.last_air_date]
  return candidates.find((date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today) || null
}

const MAX_CAST = 20
const DIRECTOR_JOBS = new Set(['Director'])
const WRITER_JOBS = new Set(['Screenplay', 'Writer', 'Story', 'Novel', 'Author', 'Original Story', 'Teleplay', 'Characters'])

// TMDB credits (movie /credits or series /aggregate_credits) → the people a details page shows.
// Series give roles[] / jobs[] lists instead of one character / job.
export function normalizeCredits(data) {
  const photo = (path) => (path ? `${TMDB_IMAGE_BASE_URL}w185${path}` : null)
  const cast = (Array.isArray(data?.cast) ? data.cast : [])
    .filter((person) => person?.name)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .slice(0, MAX_CAST)
    .map((person) => {
      const character = person.character || person.roles?.map((role) => role.character).filter(Boolean)[0] || null
      return { name: person.name, character, photo: photo(person.profile_path) }
    })
  const crewWith = (jobs) => {
    const people = new Map()
    for (const person of Array.isArray(data?.crew) ? data.crew : []) {
      const personJobs = person?.jobs ? person.jobs.map((job) => job.job) : [person?.job]
      if (!person?.name || !personJobs.some((job) => jobs.has(job))) continue
      // series: the people credited on the most episodes first
      const weight = person.total_episode_count ?? 0
      const known = people.get(person.name)
      if (!known || weight > known.weight) people.set(person.name, { name: person.name, photo: photo(person.profile_path), weight })
    }
    return [...people.values()].sort((a, b) => b.weight - a.weight).slice(0, 5).map(({ name, photo: p }) => ({ name, photo: p }))
  }
  return { cast, directors: crewWith(DIRECTOR_JOBS), writers: crewWith(WRITER_JOBS) }
}

const displayNames = (type) => {
  try {
    return new Intl.DisplayNames(['en'], { type })
  } catch {
    return null
  }
}
const LANGUAGE_NAMES = displayNames('language')
const REGION_NAMES = displayNames('region')
const nameOf = (names, code) => {
  try {
    return (code && names?.of(code)) || null
  } catch {
    return null
  }
}

// Age ratings are taken from India first (the audience these rows are for), then the US
const RATING_COUNTRIES = CERTIFICATE_COUNTRIES

// A film's certificate in each rating country that has one: { IN: 'U', US: 'PG' }
function movieCertificates(releaseDates) {
  const found = {}
  for (const country of RATING_COUNTRIES) {
    const entry = releaseDates?.results?.find((result) => result.iso_3166_1 === country)
    // theatrical (3) first, then any release with a certificate
    const dates = [...(entry?.release_dates || [])].sort((a, b) => (a.type === 3 ? -1 : 0) - (b.type === 3 ? -1 : 0))
    const certification = dates.map((date) => date.certification?.trim()).find(Boolean)
    if (certification) found[country] = certification
  }
  return found
}

// A series' rating in each rating country that has one
function seriesCertificates(contentRatings) {
  const found = {}
  for (const country of RATING_COUNTRIES) {
    const certification = contentRatings?.results?.find((result) => result.iso_3166_1 === country)?.rating?.trim()
    if (certification) found[country] = certification
  }
  return found
}

// The certificate shown for a title: the first rating country's. { certification, country } or null
function shownCertificate(certificates) {
  const country = RATING_COUNTRIES.find((code) => certificates[code])
  return country ? { certification: certificates[country], country } : null
}
const movieCertificate = (releaseDates) => shownCertificate(movieCertificates(releaseDates))
const seriesCertificate = (contentRatings) => shownCertificate(seriesCertificates(contentRatings))

const movieAgeRating = (releaseDates) => movieCertificate(releaseDates)?.certification ?? null
const seriesAgeRating = (contentRatings) => seriesCertificate(contentRatings)?.certification ?? null

// YouTube trailers, best first: trailers before teasers, official before not, Tamil before
// English before untagged, newest first
function pickTrailers(videos, originalLanguage) {
  const languageRank = (video) => (video.iso_639_1 === originalLanguage ? 0 : video.iso_639_1 === 'en' ? 1 : 2)
  return (Array.isArray(videos?.results) ? videos.results : [])
    .filter((video) => video?.site === 'YouTube' && video.key && (video.type === 'Trailer' || video.type === 'Teaser'))
    .sort((a, b) => (a.type === 'Trailer' ? 0 : 1) - (b.type === 'Trailer' ? 0 : 1)
      || (b.official === true) - (a.official === true)
      || languageRank(a) - languageRank(b)
      || String(b.published_at || '').localeCompare(String(a.published_at || '')))
    .slice(0, 3)
    .map((video) => ({ key: video.key, name: video.name || video.type, type: video.type, official: video.official === true }))
}

// A film's running time in minutes, or null when TMDB has none
const filmMinutes = (data) => (data.runtime > 0 ? Math.min(Math.round(data.runtime), 32767) : null)

// TMDB details (with credits, videos and ratings appended) → the extras a details page shows
export function normalizeDetailsExtras(data, mediaType) {
  if (!data) return null
  const isTv = mediaType === 'tv'
  const minutes = isTv
    ? (data.episode_run_time?.find((n) => n > 0) ?? data.last_episode_to_air?.runtime ?? null)
    : filmMinutes(data)
  const countries = isTv
    ? (data.origin_country || []).map((code) => nameOf(REGION_NAMES, code) || code)
    : (data.production_countries || []).map((country) => country.name).filter(Boolean)
  const spoken = (data.spoken_languages || []).find((language) => language.iso_639_1 === data.original_language)
  return {
    credits: normalizeCredits(isTv ? data.aggregate_credits : data.credits),
    runtime: minutes ? `${minutes} min` : null,
    status: data.status || null,
    country: countries.length ? [...new Set(countries)].join(', ') : null,
    language: spoken?.english_name || nameOf(LANGUAGE_NAMES, data.original_language) || null,
    ageRating: isTv ? seriesAgeRating(data.content_ratings) : movieAgeRating(data.release_dates),
    trailers: pickTrailers(data.videos, data.original_language),
    website: typeof data.homepage === 'string' && /^https?:\/\//.test(data.homepage) ? data.homepage : null,
  }
}

// ---- What a sync keeps about a title beyond its own row (src/tmdb/extras-store.js) ----
// Main cast, directors, series creators and music composers; where it streams in every
// country TMDB lists; its first digital release per country; its certificate; and its name
// and description in the languages below. All of it comes with the details request.
const STORED_CAST = 10
const STORED_CREW = 5
const COMPOSER_JOBS = new Set(['Original Music Composer', 'Music Director', 'Music', 'Songs'])
// TMDB's kinds of availability that mean "watch it with a subscription or for free"
// (rent and buy are left out)
const STREAMING_KINDS = ['flatrate', 'free', 'ads']
const DIGITAL_RELEASE = 4 // TMDB release type
const TRANSLATION_LANGUAGES = ['ta']

const storedPerson = (person) => ({
  id: person.id,
  name: person.name,
  profile_path: person.profile_path || null,
  known_for: person.known_for_department || null,
  popularity: typeof person.popularity === 'number' ? person.popularity : null,
})
const isPerson = (person) => Number.isInteger(person?.id) && Boolean(person?.name)

function storedPeople(data, isTv) {
  const credits = isTv ? data.aggregate_credits : data.credits
  const listed = []
  // one entry per person in a role: TMDB lists an actor's double role twice
  const once = (persons) => { const seen = new Set(); return persons.filter((person) => !seen.has(person.id) && seen.add(person.id)) }
  const add = (role, persons) => persons.forEach((person, position) => listed.push({ role, position, person: storedPerson(person) }))
  add('cast', once((Array.isArray(credits.cast) ? credits.cast : []).filter(isPerson)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))).slice(0, STORED_CAST))
  // series list every job a person held (jobs[]); the most-credited people come first
  const crewWith = (jobs) => {
    const found = new Map()
    for (const person of Array.isArray(credits.crew) ? credits.crew : []) {
      const held = person?.jobs ? person.jobs.map((job) => job.job) : [person?.job]
      if (!isPerson(person) || !held.some((job) => jobs.has(job))) continue
      const weight = person.total_episode_count ?? 0
      const known = found.get(person.id)
      if (!known || weight > known.weight) found.set(person.id, { person, weight })
    }
    return [...found.values()].sort((a, b) => b.weight - a.weight).slice(0, STORED_CREW).map((entry) => entry.person)
  }
  add('director', crewWith(DIRECTOR_JOBS))
  add('composer', crewWith(COMPOSER_JOBS))
  if (isTv) add('creator', once((Array.isArray(data.created_by) ? data.created_by : []).filter(isPerson)).slice(0, STORED_CREW))
  return listed
}

// { streaming: { IN: { '119': ['flatrate', 'free'] } }, providers: [{ id, name, logo_path }] }
function storedStreaming(watchProviders) {
  const streaming = {}
  const providers = new Map()
  for (const [region, entry] of Object.entries(watchProviders.results || {})) {
    const services = {}
    for (const kind of STREAMING_KINDS) {
      for (const provider of Array.isArray(entry?.[kind]) ? entry[kind] : []) {
        if (!Number.isInteger(provider?.provider_id) || !provider.provider_name) continue
        ;(services[provider.provider_id] ||= []).push(kind)
        providers.set(provider.provider_id, { id: provider.provider_id, name: provider.provider_name, logo_path: provider.logo_path || null })
      }
    }
    if (/^[A-Z]{2}$/.test(region) && Object.keys(services).length) streaming[region] = services
  }
  return { streaming, providers: [...providers.values()] }
}

// { IN: '2022-07-08' }: the earliest digital release TMDB lists in each country (films only)
function storedDigitalDates(releaseDates) {
  const dates = {}
  for (const country of releaseDates?.results || []) {
    const first = (country.release_dates || [])
      .filter((release) => release.type === DIGITAL_RELEASE && /^\d{4}-\d{2}-\d{2}/.test(release.release_date || ''))
      .map((release) => release.release_date.slice(0, 10)).sort()[0]
    if (first && /^[A-Z]{2}$/.test(country.iso_3166_1 || '')) dates[country.iso_3166_1] = first
  }
  return dates
}

// TMDB leaves a translation's fields empty when they are the same as the original, so only
// translations with something in them are returned
function storedTranslations(translations) {
  const kept = []
  for (const language of TRANSLATION_LANGUAGES) {
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null)
    const found = (translations.translations || [])
      .filter((entry) => entry?.iso_639_1 === language)
      .map((entry) => ({ language, title: text(entry.data?.title) || text(entry.data?.name), overview: text(entry.data?.overview) }))
      .find((entry) => entry.title || entry.overview)
    if (found) kept.push(found)
  }
  return kept
}

// undefined unless TMDB's answer carries every part (a list result, or a request that did
// not ask for them, stores nothing and leaves what is stored alone)
export function normalizeStoredExtras(data, mediaType) {
  const isTv = mediaType === 'tv'
  const credits = isTv ? data?.aggregate_credits : data?.credits
  const ratings = isTv ? data?.content_ratings : data?.release_dates
  if (!credits || !ratings || !data['watch/providers'] || !data.translations) return undefined
  const certificates = isTv ? seriesCertificates(ratings) : movieCertificates(ratings)
  return {
    // the age the title is certified for, the stricter of its certificates (age-rating.js)
    ageRating: ageRating(certificates),
    minutes: isTv ? null : filmMinutes(data),
    people: storedPeople(data, isTv),
    ...storedStreaming(data['watch/providers']),
    digitalDates: isTv ? {} : storedDigitalDates(ratings),
    translations: storedTranslations(data.translations),
    // what its details page shows, when the answer has the trailers too (src/tmdb/details-store.js)
    ...(data.videos ? { details: normalizeDetailsExtras(data, mediaType) } : {}),
  }
}

// Default TMDB image sizes (from configuration)
const DEFAULT_IMAGE_SIZES = {
  logo: 'w500',
  poster: 'w500',
  // wide enough for a TV screen; 'original' can be several megabytes for one picture
  backdrop: 'w1280',
}

// Network policy for every TMDB request
const TMDB_TIMEOUT_MS = 10000
const TMDB_MAX_RETRIES = 2
const TMDB_RETRY_BASE_MS = 300
const TMDB_MAX_RETRY_WAIT_MS = 10000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// TMDB accounts have two credentials with the same read access: the 32-character
// "API Key" (sent as ?api_key=) and the long "API Read Access Token" (a JWT starting
// "eyJ", sent as a Bearer header). Either may be used anywhere a key is accepted.
const TMDB_API_KEY_REGEX = /^[a-f0-9]{32}$/i
const TMDB_TOKEN_REGEX = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/
function isTmdbReadToken(value) {
  return typeof value === 'string' && value.length <= 2000 && TMDB_TOKEN_REGEX.test(value)
}
export function isTmdbCredential(value) {
  return typeof value === 'string' && (TMDB_API_KEY_REGEX.test(value) || isTmdbReadToken(value))
}

// The server's own key from TMDB_API_KEY, or null when it is missing or is not a TMDB key
// (the placeholder from .env.example, a pasted sentence): without this check the server
// would believe it has a key and fail every sync with "401 Unauthorized".
export function serverTmdbKey(value = process.env.TMDB_API_KEY) {
  const key = String(value ?? '').trim()
  return isTmdbCredential(key) ? key : null
}

// A Read Access Token passed as api_key moves into the Authorization header
// (it is not valid as api_key, and stays out of the URL)
function withCredentials(url) {
  const parsed = new URL(url)
  const key = parsed.searchParams.get('api_key')
  if (!isTmdbReadToken(key)) return { url, headers: undefined }
  parsed.searchParams.delete('api_key')
  return { url: parsed.toString(), headers: { authorization: `Bearer ${key}` } }
}

// fetch() with a timeout, retrying network errors, 429 and 5xx responses.
// 429 honours Retry-After (capped). Error messages never include the URL,
// which carries the API key.
async function tmdbFetch(rawUrl) {
  const { url, headers } = withCredentials(rawUrl)
  for (let attempt = 0; ; attempt++) {
    let response
    try {
      response = await fetch(url, headers ? { headers, signal: AbortSignal.timeout(TMDB_TIMEOUT_MS) } : { signal: AbortSignal.timeout(TMDB_TIMEOUT_MS) })
    } catch (error) {
      if (attempt < TMDB_MAX_RETRIES) {
        await sleep(TMDB_RETRY_BASE_MS * 2 ** attempt)
        continue
      }
      const reason = error.name === 'TimeoutError' ? `timed out after ${TMDB_TIMEOUT_MS}ms` : error.message
      throw new Error(`TMDB request failed: ${reason}`, { cause: error })
    }

    const retryable = response.status === 429 || response.status >= 500
    if (retryable && attempt < TMDB_MAX_RETRIES) {
      const retryAfter = Number(response.headers?.get?.('retry-after'))
      const wait = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, TMDB_MAX_RETRY_WAIT_MS)
        : TMDB_RETRY_BASE_MS * 2 ** attempt
      // the failed answer's body is not read: let it go, so its connection is free again
      await response.body?.cancel?.().catch?.(() => {})
      await sleep(wait)
      continue
    }
    return response
  }
}

// Throw on non-2xx responses or TMDB error payloads
function validateResponse(response) {
  if (!response.ok) {
    throw new Error(`TMDB API error: ${response.status} ${response.statusText}`)
  }
}

// Parse JSON and validate TMDB success flag
async function parseResponse(response) {
  validateResponse(response)
  const data = await response.json()
  if (data.success === false) {
    throw new Error(`TMDB API error: ${data.status_message || 'Unknown error'}`)
  }
  return data
}

// Build query string from known filter params
function buildQueryString(baseParams, extraParams = {}) {
  const params = { ...baseParams, ...extraParams }
  const parts = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  }
  return parts.join('&')
}

// One page of a TMDB list (search, discover, trending)
function listPage(data) {
  return { results: data.results || [], page: data.page || 1, total_pages: data.total_pages || 1, total_results: data.total_results || 0 }
}

// ---- One request for the opening of a details page ----
// A details page needs what we store about the title, its extras (cast, trailers, ratings),
// for a foreign title its dub clues, and for a series its seasons: three or more requests
// when asked for one by one. expectOpening() says a page is about to be built; the first of
// those requests then asks TMDB for all of it at once, and the others read the same answer
// (kept for a minute). The worker's bulk syncs never say so and keep their small requests.
const OPENING_APPENDS = {
  movie: 'images,keywords,release_dates,credits,videos,translations,alternative_titles,watch/providers',
  tv: 'external_ids,images,keywords,aggregate_credits,videos,content_ratings,translations,alternative_titles,watch/providers',
}
// What a sync asks for: the title's own fields and the extras it stores (see
// normalizeStoredExtras), the trailers included, so that it keeps what a details page shows
// (src/tmdb/details-store.js). Other callers of the details methods keep the short list.
const SYNC_APPENDS = {
  movie: 'images,keywords,release_dates,credits,videos,translations,watch/providers',
  tv: 'external_ids,images,keywords,aggregate_credits,videos,content_ratings,translations,watch/providers',
}
// TMDB allows 20 appended parts; a series uses 9, which leaves room for its first 11 seasons
// (a season TMDB does not have is simply left out of the answer)
const OPENING_SEASONS = 11
// Seasons asked for in one request after the opening one (TMDB's append_to_response limit)
const SEASONS_PER_REQUEST = 20
const OPENING_TTL_MS = 60 * 1000
const OPENING_MAX = 20
const openings = new Map() // 'movie:603' → { data: Promise | null, expiresAt }

export function clearOpenings() {
  openings.clear()
}

// TMDB API client class
class TMDBClient {
  constructor(apiKey) {
    this.serverApiKey = apiKey
    this.imageBaseUrl = TMDB_IMAGE_BASE_URL
    this.genreMap = new Map() // genreId -> { id, name }
  }

  // The requesting user's own key when their install link carries one (key-context.js),
  // otherwise the server's key
  get apiKey() {
    return currentTmdbKey() || this.serverApiKey
  }

  // One TMDB request: a path under /3 and its query (the key is added; empty values are left
  // out). The parsed answer; when TMDB has no such thing (404), options.missing if given,
  // else an error.
  async request(path, params = {}, options = {}) {
    const response = await tmdbFetch(`${TMDB_BASE_URL}${path}?${buildQueryString({ api_key: this.apiKey, ...params })}`)
    if (response.status === 404 && 'missing' in options) return options.missing
    return parseResponse(response)
  }

  // Fetch and cache genre ID -> name mappings for movies and TV
  async fetchGenres() {
    const [movieData, tvData] = await Promise.all([this.request(ENDPOINTS.genreMovies), this.request(ENDPOINTS.genreTv)])
    for (const g of [...(movieData.genres || []), ...(tvData.genres || [])]) {
      this.genreMap.set(g.id, g.name)
    }
    return { movies: movieData.genres || [], tv: tvData.genres || [] }
  }

  // Resolve TMDB genre ID to name using cached genre map
  genreIdToName(genreId) {
    return this.genreMap.get(genreId)
  }

  // Search for a movie or a series by title
  async searchMovie(query, { language = 'en-US', page = 1 } = {}) {
    return (await this.request(ENDPOINTS.movieSearch, { query, language, page })).results || []
  }

  async searchSeries(query, { language = 'en-US', page = 1 } = {}) {
    return (await this.request(ENDPOINTS.seriesSearch, { query, language, page })).results || []
  }

  // A details page for this title is about to be built (see OPENING_APPENDS above)
  expectOpening(tmdbId, mediaType) {
    const key = `${mediaType}:${tmdbId}`
    const now = Date.now()
    const current = openings.get(key)
    if (current && current.expiresAt > now) return
    for (const [other, entry] of openings) if (entry.expiresAt <= now) openings.delete(other)
    while (openings.size >= OPENING_MAX) openings.delete(openings.keys().next().value)
    openings.set(key, { data: null, expiresAt: now + OPENING_TTL_MS })
  }

  // TMDB's full answer for a title whose page is being built: undefined when none is
  // expected (or the request failed: the caller then makes its own), null when TMDB has no
  // such title
  async openingDetails(tmdbId, mediaType) {
    const key = `${mediaType}:${tmdbId}`
    const entry = openings.get(key)
    if (!entry || entry.expiresAt <= Date.now()) return undefined
    if (!entry.data) {
      entry.data = this.fetchOpeningDetails(tmdbId, mediaType).catch(() => {
        if (openings.get(key) === entry) openings.delete(key)
        return undefined
      })
    }
    return entry.data
  }

  async fetchOpeningDetails(tmdbId, mediaType) {
    const isTv = mediaType === 'tv'
    const seasons = isTv ? Array.from({ length: OPENING_SEASONS }, (_, i) => `,season/${i + 1}`).join('') : ''
    return this.request(isTv ? ENDPOINTS.seriesDetails(tmdbId) : ENDPOINTS.movieDetails(tmdbId), {
      language: 'en-US',
      append_to_response: OPENING_APPENDS[isTv ? 'tv' : 'movie'] + seasons,
      include_image_language: LOGO_LANGUAGES,
      include_video_language: VIDEO_LANGUAGES,
    }, { missing: null })
  }

  // Get movie details by TMDB ID. options.extras: also ask for what a sync stores (people,
  // streaming services, translations)
  async getMovieDetails(tmdbId, options = {}) {
    if (!options.language) {
      const opening = await this.openingDetails(tmdbId, 'movie')
      if (opening !== undefined) return this.normalizeMovieData(opening)
    }
    const data = await this.request(ENDPOINTS.movieDetails(tmdbId), {
      language: options.language || 'en-US',
      // keywords and release_dates (the US rating) feed the adult check (src/language/adult.js)
      append_to_response: options.extras ? SYNC_APPENDS.movie : 'images,keywords,release_dates',
      include_image_language: LOGO_LANGUAGES,
      include_video_language: options.extras ? VIDEO_LANGUAGES : null,
    }, { missing: null })
    return this.normalizeMovieData(data)
  }

  // Get series details by TMDB ID (options.extras as for films)
  async getSeriesDetails(tmdbId, options = {}) {
    if (!options.language) {
      const opening = await this.openingDetails(tmdbId, 'tv')
      if (opening !== undefined) return this.normalizeSeriesData(opening)
    }
    const data = await this.request(ENDPOINTS.seriesDetails(tmdbId), {
      language: options.language || 'en-US',
      // Series details carry no imdb_id; external_ids does
      append_to_response: options.extras ? SYNC_APPENDS.tv : 'external_ids,images,keywords',
      include_image_language: LOGO_LANGUAGES,
      include_video_language: options.extras ? VIDEO_LANGUAGES : null,
    }, { missing: null })
    return this.normalizeSeriesData(data)
  }

  // Everything a details page shows beyond the stored title, in one request: cast and crew,
  // runtime, status, countries, language, age rating, trailers (normalizeDetailsExtras), or
  // null when TMDB does not know the title. Series use aggregate_credits: everyone across
  // all seasons, ranked by billing.
  async getDetailsExtras(tmdbId, mediaType) {
    const isTv = mediaType === 'tv'
    const opening = await this.openingDetails(tmdbId, isTv ? 'tv' : 'movie')
    if (opening !== undefined) return normalizeDetailsExtras(opening, mediaType)
    const data = await this.request(isTv ? ENDPOINTS.seriesDetails(tmdbId) : ENDPOINTS.movieDetails(tmdbId), {
      language: 'en-US',
      append_to_response: isTv ? 'aggregate_credits,videos,content_ratings' : 'credits,videos,release_dates',
      include_video_language: VIDEO_LANGUAGES,
    }, { missing: null })
    return data && normalizeDetailsExtras(data, mediaType)
  }

  // Several seasons with their episodes, in the order asked: those the opening request brought,
  // and the rest twenty to a request (TMDB appends at most twenty), so a long-running series
  // costs a few requests, not one a season (a Worker may make 50 outside fetches a request).
  // A season TMDB does not have is null.
  async getSeasons(tmdbId, seasonNumbers) {
    const opening = await this.openingDetails(tmdbId, 'tv')
    const found = new Map()
    const missing = []
    for (const n of seasonNumbers) {
      const season = opening?.[`season/${n}`]
      if (season) found.set(n, season)
      else missing.push(n)
    }
    const groups = []
    for (let i = 0; i < missing.length; i += SEASONS_PER_REQUEST) groups.push(missing.slice(i, i + SEASONS_PER_REQUEST))
    const answers = await Promise.all(groups.map((group) => this.request(ENDPOINTS.seriesDetails(tmdbId), {
      language: 'en-US',
      append_to_response: group.map((n) => `season/${n}`).join(','),
    }, { missing: null })))
    groups.forEach((group, i) => {
      for (const n of group) found.set(n, answers[i]?.[`season/${n}`] ?? null)
    })
    return seasonNumbers.map((n) => found.get(n) ?? null)
  }

  // What films and series share: genre names (list results carry genre_ids, details carry
  // genres), language and artwork
  commonData(tmdbData) {
    return {
      original_language: tmdbData.original_language,
      genres: [...new Set([
        ...(tmdbData.genre_ids || []).map((gid) => this.genreIdToName(gid)).filter(Boolean),
        ...(tmdbData.genres || []).map((g) => g.name).filter(Boolean),
      ])],
      genre_ids: tmdbData.genre_ids || [],
      poster_path: tmdbData.poster_path || null,
      backdrop_path: tmdbData.backdrop_path || null,
      poster_url: tmdbData.poster_path ? `${this.imageBaseUrl}${DEFAULT_IMAGE_SIZES.poster}${tmdbData.poster_path}` : null,
      backdrop_url: tmdbData.backdrop_path ? `${this.imageBaseUrl}${DEFAULT_IMAGE_SIZES.backdrop}${tmdbData.backdrop_path}` : null,
    }
  }

  // Normalize movie data from TMDB format to internal format
  normalizeMovieData(tmdbData) {
    if (!tmdbData) return null
    return {
      tmdb_id: tmdbData.id,
      imdb_id: tmdbData.imdb_id,
      title: englishName(tmdbData.title, tmdbData.original_title),
      original_title: tmdbData.original_title,
      overview: tmdbData.overview,
      release_date: tmdbData.release_date,
      vote_average: tmdbData.vote_average,
      vote_count: tmdbData.vote_count,
      popularity: tmdbData.popularity,
      media_type: 'movie',
      status: tmdbData.status,
      // people, streaming services, certificate, translations: undefined for a list result
      extras: normalizeStoredExtras(tmdbData, 'movie'),
      logo_path: tmdbData.images ? pickLogo(tmdbData.images.logos, tmdbData.original_language) : undefined,
      // undefined without a keywords block (list results): leaves the stored value
      is_adult: tmdbData.keywords ? isAdultTitle(tmdbData) : undefined,
      ...this.commonData(tmdbData),
    }
  }

  // Normalize series data from TMDB format to internal format
  normalizeSeriesData(tmdbData) {
    if (!tmdbData) return null
    return {
      tmdb_id: tmdbData.id,
      imdb_id: tmdbData.imdb_id || tmdbData.external_ids?.imdb_id || null,
      name: englishName(tmdbData.name, tmdbData.original_name),
      original_name: tmdbData.original_name,
      overview: tmdbData.overview,
      first_air_date: tmdbData.first_air_date,
      vote_average: tmdbData.vote_average,
      vote_count: tmdbData.vote_count,
      popularity: tmdbData.popularity,
      last_air_date: tmdbData.last_air_date,
      last_aired: lastAiredDate(tmdbData),
      // TV_SERIAL for a TV channel's serial, else TMDB's; '' when TMDB gives no type, so the
      // title is not refetched for it again
      series_type: isTvSerial(tmdbData) ? TV_SERIAL : tmdbData.type || '',
      is_adult: tmdbData.keywords ? isAdultTitle(tmdbData) : undefined,
      // undefined when the response had no images block (list results): leaves the stored value
      logo_path: tmdbData.images ? pickLogo(tmdbData.images.logos, tmdbData.original_language) : undefined,
      number_of_seasons: tmdbData.number_of_seasons,
      number_of_episodes: tmdbData.number_of_episodes,
      seasons: (tmdbData.seasons || []).map((s) => ({
        season_number: s.season_number,
        episode_count: s.episode_count,
        air_date: s.air_date,
      })),
      media_type: 'tv',
      status: tmdbData.status,
      extras: normalizeStoredExtras(tmdbData, 'tv'),
      ...this.commonData(tmdbData),
    }
  }

  // Discover movies with filters (genre, release, popularity, votes)
  async discoverMovies({ with_genres, with_original_language, sort_by = 'popularity.desc', page = 1, vote_count_gte, primary_release_date_gte, primary_release_date_lte } = {}) {
    return listPage(await this.request(ENDPOINTS.discoverMovies, {
      language: 'en-US',
      sort_by,
      page,
      with_genres,
      with_original_language,
      'vote_count.gte': vote_count_gte,
      'primary_release_date.gte': primary_release_date_gte,
      'primary_release_date.lte': primary_release_date_lte,
    }))
  }

  // Discover series with filters
  async discoverSeries({ with_genres, with_original_language, sort_by = 'popularity.desc', page = 1, vote_count_gte, first_air_date_gte, first_air_date_lte, air_date_gte, air_date_lte } = {}) {
    return listPage(await this.request(ENDPOINTS.discoverSeries, {
      language: 'en-US',
      sort_by,
      page,
      with_genres,
      with_original_language,
      'vote_count.gte': vote_count_gte,
      'first_air_date.gte': first_air_date_gte,
      'first_air_date.lte': first_air_date_lte,
      // air_date: a series with any episode airing in the range (finds old shows still running)
      'air_date.gte': air_date_gte,
      'air_date.lte': air_date_lte,
    }))
  }

  // One page of /discover/movie or /discover/tv with any TMDB discover parameters (e.g.
  // region, with_release_type, sort_by=revenue.desc), for dub candidate discovery
  async discoverMoviesRaw(params = {}) {
    return listPage(await this.request(ENDPOINTS.discoverMovies, { language: 'en-US', include_adult: 'false', include_video: 'false', ...params }))
  }

  async discoverSeriesRaw(params = {}) {
    return listPage(await this.request(ENDPOINTS.discoverSeries, { language: 'en-US', include_adult: 'false', ...params }))
  }

  // One page of TMDB's trending list. mediaType: 'movie' | 'tv'; window: 'day' | 'week'.
  // The list covers every language and has no language filter.
  async getTrending(mediaType, { window = 'week', page = 1 } = {}) {
    if (mediaType !== 'movie' && mediaType !== 'tv') throw new Error(`Invalid trending media type: ${mediaType}`)
    if (window !== 'day' && window !== 'week') throw new Error(`Invalid trending window: ${window}`)
    return listPage(await this.request(ENDPOINTS.trending(mediaType, window), { language: 'en-US', page }))
  }

  // Whether TMDB accepts an API key (configure page). Throws when TMDB cannot be reached.
  static async verifyApiKey(key) {
    const response = await tmdbFetch(`${TMDB_BASE_URL}${ENDPOINTS.configuration}?${buildQueryString({ api_key: key })}`)
    if (response.status === 401) return false
    validateResponse(response)
    return true
  }

  // Raw details with what Tamil dub detection reads: release dates (films) or content ratings
  // (series), translations, alternative titles and keywords. null when TMDB has no such title.
  async getMovieDubDetails(tmdbId) {
    const opening = await this.openingDetails(tmdbId, 'movie')
    if (opening !== undefined) return opening
    return this.request(ENDPOINTS.movieDetails(tmdbId), { language: 'en-US', append_to_response: 'release_dates,translations,alternative_titles,keywords' }, { missing: null })
  }

  async getSeriesDubDetails(tmdbId) {
    const opening = await this.openingDetails(tmdbId, 'tv')
    if (opening !== undefined) return opening
    return this.request(ENDPOINTS.seriesDetails(tmdbId), { language: 'en-US', append_to_response: 'translations,alternative_titles,content_ratings,keywords' }, { missing: null })
  }

  // The TMDB ids behind an IMDb id: { movie, tv } (each a TMDB id or null), and a film's votes.
  // Apps ask for details by IMDb id, also for titles we don't store yet (the meta route).
  async findByImdbId(imdbId) {
    const data = await this.request(`/find/${encodeURIComponent(imdbId)}`, { external_source: 'imdb_id' }, { missing: {} })
    return { movie: data.movie_results?.[0]?.id ?? null, tv: data.tv_results?.[0]?.id ?? null, votes: data.movie_results?.[0]?.vote_count ?? 0 }
  }

  // A movie's raw crew list (job, department, id, name), for the Tamil remake check
  async getMovieCrew(tmdbId) {
    return (await this.request(`/movie/${tmdbId}/credits`, {}, { missing: {} })).crew || []
  }

  // A person's raw movie crew credits (each with id, title, job, original_language,
  // release_date), for the Tamil remake check
  async getPersonMovieCrew(personId) {
    return (await this.request(`/person/${personId}/movie_credits`, { language: 'en-US' }, { missing: {} })).crew || []
  }

  // A person's date of birth as YYYY-MM-DD, or '' when TMDB has none (or no such person)
  async getPersonBirthday(personId) {
    const { birthday } = await this.request(`/person/${personId}`, { language: 'en-US' }, { missing: {} })
    return typeof birthday === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(birthday) ? birthday : ''
  }
}

// Export the TMDB client
export { TMDBClient, ENDPOINTS, DEFAULT_IMAGE_SIZES, TMDB_IMAGE_BASE_URL }
