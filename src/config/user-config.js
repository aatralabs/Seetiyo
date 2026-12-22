// Per-user settings and the install links that carry them (docs/configure.md).
//
// An install link comes in two kinds:
// - https://host/s1.<id>/manifest.json, a saved link: the settings are kept on the server
//   (src/config/saved-links.js), so the link never changes when they do. The default.
// - https://host/u1.<token>/manifest.json, settings kept only in the link: the token is the
//   settings, compressed and encrypted with AES-256-GCM, and the server keeps nothing.
// Either way the settings are sealed the same way (sealConfig), and the link must be treated
// like a password, since it uses the person's keys; it is never logged (see redactPath).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { Buffer } from 'node:buffer'
import { ALL_CATALOGS } from '../catalog/engine.js'
import { LanguageState } from '../language/index.js'
import { filterRowInfo, MAX_FILTER_ROWS, DISCOVER_LISTS, DEFAULT_DISCOVER } from '../catalog/browse.js'
import { KIDS_AGE_LIMIT, parseAgeLimit, nearestStricterAgeLimit } from '../catalog/age-rating.js'
import { isMdblistKeyFormat } from '../mdblist/client.js'
import { isTmdbCredential } from '../tmdb/client.js'
import { normalizeCollections, packCollections, unpackCollections, CollectionsError } from '../catalog/collections.js'
import { tidyName } from '../helpers.js'

const TOKEN_PREFIX = 'u1.'
export const TOKEN_PATTERN = 'u1\\.[A-Za-z0-9_-]{20,6000}'
const TOKEN_REGEX = new RegExp(`^${TOKEN_PATTERN}$`)
// A saved link's id: 16 random bytes (src/config/saved-links.js)
export const SAVED_PREFIX = 's1.'
const SAVED_PATTERN = 's1\\.[A-Za-z0-9_-]{22}'
// The path segment of either kind of install link
export const LINK_PATTERN = `(?:${TOKEN_PATTERN}|${SAVED_PATTERN})`

export const SEARCH_ROW_IDS = ['ta_search_movies', 'ta_search_series']

function rowKind(catalog) {
  const types = [catalog.filter.media_type].flat()
  if (types.includes('movie') && types.includes('tv')) return 'Movies & Series'
  return types.includes('tv') ? 'Series' : 'Movies'
}

function rowGroup(catalog) {
  if (catalog.id.startsWith('en_')) return 'English'
  return catalog.filter.tamil_audio === LanguageState.DUBBED ? 'Tamil dubbed' : 'Tamil'
}

// Every row a user can choose (search rows are a separate switch), in home-screen order, the
// order of src/catalog/engine.js: { id, name, kind, group }. The manifest uses the order too.
export const ROWS = ALL_CATALOGS
  .filter((catalog) => !SEARCH_ROW_IDS.includes(catalog.id))
  .map((catalog) => ({ id: catalog.id, name: catalog.name, kind: rowKind(catalog), group: rowGroup(catalog) }))
const ROW_ORDER = ROWS.map((row) => row.id)
const ROW_IDS = new Set(ROW_ORDER)

// The 17 default rows (the plain /manifest.json shows the same set): Tamil first, then
// Tamil dubbed (new Indian, new global, popular), genres (Tamil plus Indian dubs),
// animation, English. The set is settled: what is added from here on comes as lists on the
// apps' Discover screens and as collections (src/catalog/browse.js, collections.js), so an
// install link never has a new row to miss.
export const DEFAULT_ROW_IDS = [
  'ta_latest', 'ta_latest_series', 'ta_mixed_trending', 'ta_mixed_popular', 'ta_mixed_top_rated',
  'ta_mixed_dubbed_latest_indian', 'ta_mixed_dubbed_latest_global', 'ta_mixed_dubbed',
  'ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance', 'ta_classics',
  'ta_mixed_animation', 'ta_mixed_dubbed_animation',
  'en_popular', 'en_series', 'en_animation',
]

export const PRESETS = {
  recommended: { name: 'Recommended', description: `The ${DEFAULT_ROW_IDS.length} default rows`, rows: DEFAULT_ROW_IDS },
  // The genre rows include Indian dubs, so Tamil only leaves them out
  tamil_only: {
    name: 'Tamil only',
    description: 'Tamil films and series; no dubbed or English rows',
    rows: ['ta_latest', 'ta_latest_series', 'ta_mixed_trending', 'ta_mixed_popular', 'ta_mixed_top_rated', 'ta_classics', 'ta_mixed_animation'],
  },
  // prefs: preferences a preset also switches on (the page ticks them; they stay changeable)
  family: {
    name: 'Family',
    description: 'Animation, comedy and family rows first; adult titles hidden',
    rows: ['ta_mixed_animation', 'ta_mixed_dubbed_animation', 'en_animation', 'ta_mixed_comedy', 'ta_latest', 'ta_mixed_popular', 'ta_classics'],
    prefs: { hide_adult: true },
  },
  // A link for a child: an age limit (preferences), and rows that stay full under it. The
  // built-in rows keep their best 100 titles and then lose most of them to the limit; the
  // animation rows lose the fewest, and the two genre rows read the whole library
  // (src/catalog/browse.js), so they are full whatever the limit.
  kids: {
    name: 'Kids',
    description: 'For a child of 7 to 12: only U and U/A 7+ titles, animation and family rows first',
    rows: ['ta_mixed_animation', 'ta_mixed_dubbed_animation', 'en_animation', 'ta_pick_genre_m_family', 'ta_pick_genre_m_comedy', 'ta_latest', 'ta_mixed_popular', 'ta_mixed_top_rated', 'ta_classics'],
    prefs: { hide_adult: true, age_limit: KIDS_AGE_LIMIT },
  },
  everything: { name: 'Everything', description: `All ${ROW_ORDER.length} rows, including Tamil Reality Shows and Upcoming`, rows: ROW_ORDER },
}

// Unreleased titles are hidden unless a user turns that off: a title nobody can watch yet
// is clutter in a row (the Upcoming row, which exists to show them, is not affected)
// discover: the lists on the apps' Discover screens, by genre, year, person, streaming
// service… (DISCOVER_LISTS in src/catalog/browse.js); browse: whether there is any
// hide_in_cinemas: new films that are not online anywhere yet (onlyInCinemas in src/catalog/streaming.js)
// age_limit: a kids profile, null for none (src/catalog/age-rating.js)
export const DEFAULT_PREFS = Object.freeze({ hide_upcoming: true, hide_in_cinemas: false, hide_adult: true, age_limit: null, min_rating: null, min_year: null, search: true, browse: true, discover: Object.freeze([...DEFAULT_DISCOVER]) })

// The Discover lists asked for, in the order of DISCOVER_LISTS. browse false is none at all,
// and no choice at all is the default lists (a link's token then says nothing, to stay short).
// A stored link keeps the lists that still exist.
function discoverLists(prefsIn, stored) {
  if (prefsIn.browse === false) return []
  if (prefsIn.discover === undefined || prefsIn.discover === null) return [...DEFAULT_DISCOVER]
  if (!Array.isArray(prefsIn.discover)) {
    if (stored) return [...DEFAULT_DISCOVER]
    throw new ConfigError('Discover lists must be a list')
  }
  const wanted = new Set(prefsIn.discover.map(String))
  const known = DISCOVER_LISTS.map((list) => list.key)
  if (!stored) for (const key of wanted) if (!known.includes(key)) throw new ConfigError(`There is no Discover list "${key.slice(0, 40)}"`)
  return known.filter((key) => wanted.has(key))
}

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

// MDBList lists as rows: "mdbl_<kind>_<list id>", kind m = movies, s = series, x = both
const LIST_ROW_REGEX = /^mdbl_([msx])_(\d{1,10})$/
const LIST_KINDS = { m: 'movie', s: 'series', x: 'mixed' }
const MAX_LIST_ROWS = 10

export function listRowId(listId, kind) {
  const code = Object.keys(LIST_KINDS).find((key) => LIST_KINDS[key] === kind) || 'x'
  return `mdbl_${code}_${listId}`
}

// { listId, kind, type } for a list row id, else null. type is what the app is told
// (a row of both movies and series is announced as movies, like the mixed Tamil rows).
export function listRowInfo(id) {
  const match = typeof id === 'string' ? id.match(LIST_ROW_REGEX) : null
  if (!match) return null
  const kind = LIST_KINDS[match[1]]
  return { listId: Number(match[2]), kind, type: kind === 'series' ? 'series' : 'movie' }
}

const MAX_NAME_LENGTH = 60

function cleanName(name) {
  if (name === undefined || name === null) return null
  if (typeof name !== 'string') throw new ConfigError('Row names must be text')
  return tidyName(name, MAX_NAME_LENGTH)
}

// Validates settings from the configure page into the canonical shape:
// { keys: { tmdb, mdblist }, rows: [{ id, name }], prefs: { hide_upcoming, hide_in_cinemas, hide_adult, age_limit, min_rating, min_year, search, browse, discover }, collections }
// collections: the Nuvio collections chosen (normalizeCollections in src/catalog/collections.js),
// null for the ready-made ones as they come. Kept here so the configure page shows them again;
// the collections file is made from its own link, and the manifest does not use them.
// rows mixes built-in rows, MDBList list rows (listRowInfo) and filter rows (filterRowInfo: a
// person, streaming service, genre or decade). List rows, person rows and the rows of one
// streaming service always carry a name.
// stored: the settings come out of an install link made earlier, perhaps by an older
// version. What this version no longer accepts (a row that was removed, a preference out of
// range) is then dropped, so the rest of the link keeps working; from the configure page
// the same things are errors the person can fix. The one preference never dropped is the age
// limit: one this version does not know becomes the nearest stricter limit it does.
export function normalizeConfig(input, { requireTmdbKey = false, stored = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConfigError('Settings must be an object')

  const tmdb = typeof input.keys?.tmdb === 'string' ? input.keys.tmdb.trim() : ''
  if (tmdb && !isTmdbCredential(tmdb)) throw new ConfigError('Paste the TMDB "API Key" (32 letters and numbers) or the "API Read Access Token" from your TMDB settings')
  if (requireTmdbKey && !tmdb) throw new ConfigError('This server needs your own TMDB key')
  const mdblist = typeof input.keys?.mdblist === 'string' ? input.keys.mdblist.trim() : ''
  if (mdblist && !isMdblistKeyFormat(mdblist)) throw new ConfigError('The MDBList key should be the API key from mdblist.com → Preferences → API')

  if (!Array.isArray(input.rows)) throw new ConfigError('rows must be a list')
  const seen = new Set()
  const rows = []
  let listRows = 0
  let filterRows = 0
  for (const entry of input.rows) {
    const id = typeof entry === 'string' ? entry : entry?.id
    const list = listRowInfo(id)
    const filter = list ? null : filterRowInfo(id)
    if (!list && !filter && !ROW_IDS.has(id)) {
      if (stored) continue
      throw new ConfigError(`Unknown row: ${String(id).slice(0, 40)}`)
    }
    if (seen.has(id)) continue
    seen.add(id)
    const name = typeof entry === 'string' ? null : cleanName(entry.name)
    if (list) {
      if (++listRows > MAX_LIST_ROWS) {
        if (stored) continue
        throw new ConfigError(`At most ${MAX_LIST_ROWS} MDBList lists`)
      }
      rows.push({ id, name: name || `MDBList list ${list.listId}` })
      continue
    }
    if (filter) {
      if (++filterRows > MAX_FILTER_ROWS) {
        if (stored) continue
        throw new ConfigError(`At most ${MAX_FILTER_ROWS} rows about a person, streaming service, genre or decade`)
      }
      // A genre or decade row has a name of its own; a person's or a streaming service's
      // row is called after them, a name only the configure page knows
      rows.push({ id, name: filter.named ? (name || filter.defaultName) : (name && name !== filter.defaultName ? name : null) })
      continue
    }
    const defaultName = ROWS.find((row) => row.id === id).name
    rows.push({ id, name: name && name !== defaultName ? name : null })
  }

  const prefsIn = input.prefs || {}
  let rating = prefsIn.min_rating === null || prefsIn.min_rating === undefined || prefsIn.min_rating === '' ? null : Number(prefsIn.min_rating)
  if (rating !== null && !(Number.isFinite(rating) && rating >= 0 && rating <= 10)) {
    if (!stored) throw new ConfigError('Minimum rating must be between 0 and 10')
    rating = null
  }
  let year = prefsIn.min_year === null || prefsIn.min_year === undefined || prefsIn.min_year === '' ? null : Number(prefsIn.min_year)
  const thisYear = new Date().getUTCFullYear()
  if (year !== null && !(Number.isInteger(year) && year >= 1900 && year <= thisYear)) {
    if (!stored) throw new ConfigError(`Released-after year must be between 1900 and ${thisYear}`)
    year = null
  }

  let ageLimit = parseAgeLimit(prefsIn.age_limit)
  if (ageLimit === undefined) {
    if (!stored) throw new ConfigError('Choose one of the age limits offered')
    ageLimit = nearestStricterAgeLimit(prefsIn.age_limit)
  }

  const discover = discoverLists(prefsIn, stored)
  const prefs = {
    hide_upcoming: prefsIn.hide_upcoming === undefined ? DEFAULT_PREFS.hide_upcoming : Boolean(prefsIn.hide_upcoming),
    hide_in_cinemas: Boolean(prefsIn.hide_in_cinemas),
    // Adult (erotic) titles left out of every row (src/language/adult.js); an age limit
    // leaves them out too
    hide_adult: (prefsIn.hide_adult === undefined ? DEFAULT_PREFS.hide_adult : Boolean(prefsIn.hide_adult)) || ageLimit !== null,
    // Only titles certified for this age or younger; titles with no certificate are left out
    age_limit: ageLimit,
    min_rating: rating ? Math.round(rating * 10) / 10 : null,
    min_year: year,
    search: prefsIn.search === undefined ? true : Boolean(prefsIn.search),
    browse: discover.length > 0,
    discover,
  }
  if (rows.length === 0 && !prefs.search) throw new ConfigError('Turn on at least one row')

  let collections
  try {
    collections = normalizeCollections(input.collections, { stored })
  } catch (error) {
    if (error instanceof CollectionsError) throw new ConfigError(error.message)
    throw error
  }

  return { keys: { tmdb: tmdb || null, mdblist: mdblist || null }, rows, prefs, collections }
}

// Compact form inside the token (short keys keep install links short). A setting is written
// only when it is not the default: u 0 and a 0 for unreleased and adult titles shown, c 1 for
// films still only in cinemas hidden, s 0 for no search rows, b 0 for no Discover lists and d for a
// choice of them. Beside p, c is the collections, when not the ready-made ones as they come
// (packCollections).
function toCompact(config) {
  const discover = config.prefs.browse === false ? [] : config.prefs.discover ?? DEFAULT_DISCOVER
  const asDefault = discover.length === DEFAULT_DISCOVER.length && DEFAULT_DISCOVER.every((key) => discover.includes(key))
  return {
    v: 1,
    k: config.keys.tmdb || config.keys.mdblist ? { t: config.keys.tmdb || undefined, m: config.keys.mdblist || undefined } : undefined,
    r: config.rows.map((row) => (row.name ? [row.id, row.name] : row.id)),
    p: {
      u: config.prefs.hide_upcoming ? undefined : 0,
      c: config.prefs.hide_in_cinemas ? 1 : undefined,
      a: config.prefs.hide_adult ? undefined : 0,
      g: config.prefs.age_limit ?? undefined,
      m: config.prefs.min_rating ?? undefined,
      y: config.prefs.min_year ?? undefined,
      s: config.prefs.search ? undefined : 0,
      b: discover.length ? undefined : 0,
      d: discover.length && !asDefault ? [...discover] : undefined,
    },
    c: packCollections(config.collections ?? null),
  }
}

function fromCompact(compact) {
  if (compact?.v !== 1) throw new ConfigError('Unsupported settings version')
  return normalizeConfig({
    keys: { tmdb: compact.k?.t, mdblist: compact.k?.m },
    rows: (compact.r || []).map((entry) => (Array.isArray(entry) ? { id: entry[0], name: entry[1] } : entry)),
    prefs: { hide_upcoming: compact.p?.u !== 0, hide_in_cinemas: compact.p?.c === 1, hide_adult: compact.p?.a !== 0, age_limit: compact.p?.g, min_rating: compact.p?.m, min_year: compact.p?.y, search: compact.p?.s !== 0, browse: compact.p?.b !== 0, discover: Array.isArray(compact.p?.d) ? compact.p.d : undefined },
    collections: unpackCollections(compact.c),
  }, { stored: true })
}

const keyFromSecret = (secret) => createHash('sha256').update(`seetiyo-config:${secret}`).digest()

// Settings compressed and encrypted (AES-256-GCM), as base64url text: an install link's token
// after its prefix, and what a saved link keeps in the database
export function sealConfig(config, secret) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFromSecret(secret), iv)
  const body = Buffer.concat([cipher.update(deflateRawSync(JSON.stringify(toCompact(config)))), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

// The settings sealed in text, or null if it is malformed, tampered with or sealed with
// another secret. Settings this version no longer accepts (a removed row) are dropped and the
// rest keeps working; null only when nothing would be left to show.
export function openConfig(sealed, secret) {
  if (typeof sealed !== 'string' || !/^[A-Za-z0-9_-]{38,40000}$/.test(sealed)) return null
  try {
    const raw = Buffer.from(sealed, 'base64url')
    if (raw.length < 29) return null
    const decipher = createDecipheriv('aes-256-gcm', keyFromSecret(secret), raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(12, 28))
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()])
    return fromCompact(JSON.parse(inflateRawSync(plain, { maxOutputLength: 64 * 1024 }).toString('utf8')))
  } catch {
    return null
  }
}

export function encryptConfig(config, secret) {
  return TOKEN_PREFIX + sealConfig(config, secret)
}

// The settings in an install link's token (u1.…), or null (openConfig)
export function decryptConfig(token, secret) {
  if (typeof token !== 'string' || !TOKEN_REGEX.test(token)) return null
  return openConfig(token.slice(TOKEN_PREFIX.length), secret)
}

// The same settings without the keys: what a saved link's setup page shows before the edit
// code is given
export function withoutKeys(config) {
  return { ...config, keys: { tmdb: null, mdblist: null } }
}

// Settings equivalent to the plain /manifest.json
export function defaultConfig() {
  return { keys: { tmdb: null, mdblist: null }, rows: DEFAULT_ROW_IDS.map((id) => ({ id, name: null })), prefs: { ...DEFAULT_PREFS }, collections: null }
}

// Paths with an install link in them, safe to log
export function redactPath(path) {
  return String(path).replace(/\/(u1|s1)\.[A-Za-z0-9_-]+/g, '/$1.<redacted>')
}

// A short, non-reversible id for a user key (rate-limit buckets; never the key itself)
export function keyFingerprint(key) {
  return createHash('sha256').update(String(key)).digest('hex').slice(0, 16)
}
