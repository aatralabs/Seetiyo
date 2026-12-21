// The manifests: the plain one (/manifest.json) and an install link's (its rows, in its
// order, with its names), and which rows can be advertised
// @ts-nocheck

import { inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { catalogResults } from '../db/schema.js'
import { ALL_CATALOGS, CATALOG_IDS, catalogById, getCatalogType } from '../catalog/engine.js'
import {
  BROWSE_CATALOGS, DEFAULT_DISCOVER, discoverKey, advertisedBrowseCatalogs, filterRowInfo, clearBrowseCache,
} from '../catalog/browse.js'
import { clearCollectionsCache } from '../catalog/collections.js'
import { AGE_LIMITS } from '../catalog/age-rating.js'
import { SEARCH_ROW_IDS, DEFAULT_ROW_IDS, listRowInfo } from '../config/user-config.js'
import { statusPageUrl } from './status.js'
import { VERSION, ADDON_ID } from '../version.js'
import { DATA_ATTRIBUTION, requireUserKeys } from './http.js'
import { TtlCache } from '../helpers.js'

// Only the two search rows offer search; the other rows are for browsing
export const SEARCH_ENABLED_CATALOG_IDS = new Set(SEARCH_ROW_IDS)
// The plain manifest: the default rows and search. Every other row (the movie-only and
// series-only rows the mixed rows replaced, the reality row) is for configured install links.
const PLAIN_MANIFEST_IDS = new Set([...DEFAULT_ROW_IDS, ...SEARCH_ROW_IDS])

// ============ Manifest Endpoint (Nuvio/Stremio addon manifest) ============
// This is the primary discovery endpoint for Nuvio
// Follows the Stremio/Nuvio addon manifest contract
// Discovery rows with no items are left out of the manifest (search catalogs always stay).
// A row appears once the worker fills it, when the client next fetches the manifest.
// HIDE_EMPTY_CATALOGS=false advertises every row (the test suite uses this).
function hideEmptyCatalogs() {
  return process.env.HIDE_EMPTY_CATALOGS !== 'false'
}

// Which rows have items, when empty rows are hidden (null when every row is shown).
// Shared by every manifest; cached briefly because the manifest is fetched on every app start.
const MANIFEST_TTL_MS = 60_000
const manifestCache = new TtlCache(MANIFEST_TTL_MS) // 'availability' and 'manifest'

export function clearManifestCache() {
  manifestCache.clear()
  clearBrowseCache()
  clearCollectionsCache()
}

async function catalogAvailability() {
  const cached = manifestCache.get('availability')
  if (cached) return cached
  let nonEmpty = null
  if (hideEmptyCatalogs()) {
    const filled = await db.selectDistinct({ id: catalogResults.catalog_id }).from(catalogResults)
      .where(inArray(catalogResults.catalog_id, CATALOG_IDS))
    nonEmpty = new Set(filled.map((row) => row.id))
  }
  return manifestCache.set('availability', { nonEmpty })
}

// Whether a row can be advertised: it exists and, unless it is a search row, has items
function isAdvertisable(catalogId, { nonEmpty }) {
  if (!catalogById(catalogId)) return false
  return SEARCH_ENABLED_CATALOG_IDS.has(catalogId) || !nonEmpty || nonEmpty.has(catalogId)
}

// Search rows declare search as required: that is how Stremio and Nuvio know a row is for
// search only. Nuvio puts every row without a required extra on Home, whatever showInHome says.
// Every row declares skip: without it the apps show a row's first page and never ask for the
// next one, so "See all" would end after 20 titles.
const PAGING = { name: 'skip', isRequired: false }
function manifestCatalogEntry(type, catalogId, name) {
  const isSearchCatalogue = SEARCH_ENABLED_CATALOG_IDS.has(catalogId)
  return {
    type,
    id: catalogId,
    name,
    showInHome: !isSearchCatalogue,
    extra: isSearchCatalogue ? [{ name: 'search', isRequired: true }, PAGING] : [PAGING],
  }
}

// The lists by genre, year, person and streaming service (src/catalog/browse.js). Their filter is a required
// `genre` extra with options: that puts them on the apps' Discover screens and keeps them
// off Home. Their ids never carry a layout tag: an app's saved collection that points at
// one keeps working when the home rows change. They go first in the manifest: the apps list
// every home row on Discover as well (an addon cannot prevent that), in manifest order, and
// open Discover on the first one. Home skips them, so its order is that of the home rows.
// A link names the lists it wants (prefs.discover, keys of DISCOVER_LISTS); the plain
// manifest has the ones a link gets by default.
async function browseManifestEntries(discover = DEFAULT_DISCOVER) {
  const wanted = new Set(discover)
  return (await advertisedBrowseCatalogs()).filter((catalog) => wanted.has(discoverKey(catalog))).map((catalog) => ({
    type: catalog.type,
    id: catalog.id,
    name: catalog.name,
    showInHome: false,
    extra: [{ name: 'genre', isRequired: true, options: catalog.options }, PAGING],
  }))
}
export const browseCatalogIds = (discover) => {
  const wanted = new Set(discover)
  return BROWSE_CATALOGS.filter((catalog) => wanted.has(discoverKey(catalog))).map((catalog) => catalog.id)
}

// What the addon is, as the apps and the lists of addons show it. Name each new language in it
// when its rows arrive
const ABOUT = 'Tamil films, series and dubs as catalogs: new releases, classics, festivals, stars and streaming services, with search in English or Tamil letters. No streams.'

// The description ends with where to see whether the server is up (STATUS_PAGE_URL), when the
// server names an outside status page, and the data credits
function manifestShell({ catalogs: catalogList, description, configurationRequired = false }) {
  const outside = statusPageUrl()
  return {
    id: ADDON_ID,
    version: VERSION,
    name: 'Seetiyo',
    description: `${description}${outside ? ` Status: ${outside}` : ''} ${DATA_ATTRIBUTION}`,
    resources: [
      { name: 'catalog', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] },
      // Titles carry their IMDb id (tt…) when known, else tmdb:<id>
      { name: 'meta', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] },
    ],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: catalogList,
    // The app's "Configure" button opens <install link base>/configure
    behaviorHints: { configurable: true, configurationRequired },
  }
}

// The proof stremio-addons.net gives an addon's owner to claim its page there: public by design,
// but one server's own, so a setting. Only the plain manifest, the one listed there, carries it
function listingProof() {
  const signature = (process.env.STREMIO_ADDONS_SIGNATURE || '').trim()
  return /^[\w-]+(\.[\w-]*){2,4}$/.test(signature) ? { stremioAddonsConfig: { issuer: 'https://stremio-addons.net', signature } } : {}
}

async function buildManifest() {
  return { ...await plainManifest(), ...listingProof() }
}

async function plainManifest() {
  if (requireUserKeys()) {
    return manifestShell({
      catalogs: [],
      description: 'Open Configure to add your free TMDB key and choose your rows.',
      configurationRequired: true,
    })
  }
  const availability = await catalogAvailability()

  // The rows in home-screen order (the engine's), search last, after the Discover lists
  const catalogsList = ALL_CATALOGS
    .filter((catalog) => PLAIN_MANIFEST_IDS.has(catalog.id) && isAdvertisable(catalog.id, availability))
    .map((catalog) => manifestCatalogEntry(catalog.type, catalog.id, catalog.name))
  catalogsList.unshift(...await browseManifestEntries())

  return manifestShell({
    catalogs: catalogsList,
    description: ABOUT,
  })
}

// A row's id never changes. Nuvio keeps its own home order, a place for each row and
// collection by id, and puts one it has not seen before at the bottom: ids that changed with
// the rows would drop them all below the collections. A person arranges the rows in Nuvio, or
// turns on its "Follow addons order" (newer versions), which lays them out in the manifest's
// order and keeps the collections where they are.
//
// Manifest for a configured install link: the user's rows, in their order, with their names
export async function buildUserManifest(config) {
  if (!config) {
    return manifestShell({
      catalogs: [],
      description: 'This install link no longer works. Open Configure to set the addon up again.',
      configurationRequired: true,
    })
  }
  const availability = await catalogAvailability()
  const entry = (id, name) => manifestCatalogEntry(getCatalogType(id), id, name)
  const catalogsList = []
  for (const row of config.rows) {
    const list = listRowInfo(row.id)
    if (list) {
      // MDBList list: always shown (its items are only known when the row is opened);
      // skip lets the app page through long lists
      catalogsList.push({ type: list.type, id: row.id, name: row.name, showInHome: true, extra: [PAGING] })
      continue
    }
    const filter = filterRowInfo(row.id)
    if (filter) {
      // A person, genre or decade as a row: read live, like a list
      catalogsList.push({ type: filter.type, id: row.id, name: row.name || filter.defaultName, showInHome: true, extra: [PAGING] })
      continue
    }
    if (!getCatalogType(row.id) || !isAdvertisable(row.id, availability)) continue
    catalogsList.push(entry(row.id, row.name || catalogById(row.id).name))
  }
  if (config.prefs.search) {
    for (const id of SEARCH_ROW_IDS) {
      if (isAdvertisable(id, availability)) catalogsList.push(entry(id, catalogById(id).name))
    }
  }
  if (config.prefs.discover.length) catalogsList.unshift(...await browseManifestEntries(config.prefs.discover))
  // A link with an age limit says so first, so the app's list of add-ons shows which profile has it
  const ageLimit = AGE_LIMITS.find((limit) => limit.age === config.prefs.age_limit)
  const settings = ageLimit ? `Your settings; age limit: ${ageLimit.label}, ${ageLimit.allows}.` : 'Your settings.'
  return manifestShell({ catalogs: catalogsList, description: `${settings} ${ABOUT}` })
}

export async function getManifest() {
  return manifestCache.get('manifest') ?? manifestCache.set('manifest', await buildManifest())
}
