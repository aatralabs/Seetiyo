// The setup page (/configure) and what it asks of the server (/api/config/…): checking
// keys, searching, previews, collections, and making, opening and changing install links
// (docs/configure.md)
// @ts-nocheck

import { Hono } from 'hono'
import { CatalogEngine } from '../catalog/engine.js'
import { TMDBClient, isTmdbCredential } from '../tmdb/client.js'
import {
  BROWSE_CATALOGS, DISCOVER_LISTS, discoverKey, filterRowInfo, filterRowMetas, filterRowChoices, streamingRowChoices,
  searchPeopleRows,
} from '../catalog/browse.js'
import {
  buildChosenCollections, collectionChoices, collectionsLink, normalizeCollections, discoverListKeys, tileChoices, parseTile,
  CollectionsError, MAX_OWN_COLLECTIONS, MAX_TILES, MAX_CHOSEN_TILES, PERSON_FACETS, TILE_GROUPS, TILE_EMOJI,
} from '../catalog/collections.js'
import { AGE_LIMITS } from '../catalog/age-rating.js'
import {
  ROWS, PRESETS, TOKEN_PATTERN, SAVED_PREFIX, ConfigError, normalizeConfig, encryptConfig, defaultConfig, listRowInfo, listRowId,
} from '../config/user-config.js'
import {
  createSavedLink, openSavedLink, updateSavedLink, deleteSavedLink, cleanEditCode, cleanOwnCode, findSavedLinkByCode,
  changeEditCode, ownCodeProof, SERVER_WORKS_PROOFS, LINK_ID_REGEX, PROOF_REGEX, OWN_CODE_MIN, OWN_CODE_MAX,
} from '../config/saved-links.js'
import { statusPageUrl } from './status.js'
import { verifyMdblistKey, parseListReference, getListInfo, searchLists, isMdblistKeyFormat, MdblistError } from '../mdblist/client.js'
import { getConfigSecret } from '../config/secret.js'
import { searchText } from '../helpers.js'
import { renderConfigurePage } from './configure-page.js'
import { rateLimit, rateLimitingDisabled, clientIp, tooManyRequests } from './rate-limit.js'
import {
  rateLimiters, DATA_ATTRIBUTION, requireUserKeys, searchIndexing, publicBaseUrl, linkBaseUrl, versionedAsset, pageHeaders, readJsonObject, jsonBodyLimit,
} from './http.js'

const routes = new Hono()
export default routes

routes.get('/configure', (c) => configurePage(c, defaultConfig()))
// Collections for Nuvio: the same page, opened on its Collections screen
routes.get('/collections', (c) => configurePage(c, defaultConfig(), { start: 'collections' }))
// Your link: the same page; the link this device made or opened is shown at its own address
// (…/s1.<id>/configure#link), where the page goes; with none, what to do instead
routes.get('/link', (c) => configurePage(c, defaultConfig(), { start: 'link' }))

// The Discover lists a person can tick on the configure page, each with the names its lists
// have in the app
function discoverListChoices() {
  return DISCOVER_LISTS.map((list) => {
    const catalogs = BROWSE_CATALOGS.filter((catalog) => discoverKey(catalog) === list.key)
    // types: what the list holds, movies, series or both (the setup page says so on its card)
    return { ...list, names: catalogs.map((catalog) => catalog.name), types: [...new Set(catalogs.map((catalog) => catalog.type))] }
  })
}

// saved: the saved link the page was opened from (savedLinkPage), whose settings it shows
// without the keys until the edit code is given; keptInLink: opened from a link that holds
// the settings itself (u1.…), so the page keeps to that kind
// start: the screen the page opens on ('make', 'collections' or 'link')
export async function configurePage(c, initial, { notice = null, saved = null, keptInLink = false, start = 'make' } = {}) {
  pageHeaders(c)
  // The rows a person can add: a streaming service (read from the library), a genre, a decade
  const filterChoices = [...await streamingRowChoices(), ...filterRowChoices()]
  return c.html(renderConfigurePage({
    rows: ROWS,
    filterChoices,
    presets: PRESETS,
    initial,
    requireKey: requireUserKeys(),
    notice,
    attribution: DATA_ATTRIBUTION,
    assets: { css: versionedAsset('/configure/page.css'), js: versionedAsset('/configure/page.js'), words: versionedAsset('/configure/words.js'), codes: versionedAsset('/configure/codes.js') },
    ownCode: { min: OWN_CODE_MIN, max: OWN_CODE_MAX },
    collections: {
      choices: collectionChoices(),
      limits: { own: MAX_OWN_COLLECTIONS, tiles: MAX_TILES, chosen: MAX_CHOSEN_TILES },
      groups: TILE_GROUPS,
      emoji: TILE_EMOJI,
      personFacets: [...PERSON_FACETS],
    },
    discoverLists: discoverListChoices(),
    ageLimits: AGE_LIMITS,
    saved,
    keptInLink,
    start,
    statusPage: statusPageUrl(),
    baseUrl: publicBaseUrl(c),
    indexable: searchIndexing(),
  }))
}

// What the setup page needs of a saved link, and the link of its collections' file.
// link: the id the page sends back with the edit code.
export async function savedLinkInfo(c, id, collectionsId) {
  const origin = await linkBaseUrl(c)
  const base = `${origin}/${SAVED_PREFIX}${id}`
  return {
    link: id,
    manifest_url: `${base}/manifest.json`,
    configure_url: `${base}/configure`,
    collections_url: `${origin}/collections/${collectionsId}.json`,
  }
}

// Settings with every row and collection tile they may hold fit well within this
const configureBodyLimit = jsonBodyLimit(32 * 1024)
routes.use('/api/config', rateLimit(rateLimiters.configure), configureBodyLimit)
routes.use('/api/config/*', rateLimit(rateLimiters.configure), configureBodyLimit)

// Checks a TMDB key. Returns null when it works, or an error response.
async function checkTmdbKey(c, key) {
  try {
    if (await TMDBClient.verifyApiKey(key)) return null
    return c.json({ error: 'TMDB did not accept this key. Copy the "API Key" or the "API Read Access Token" from themoviedb.org → Settings → API.' }, 400)
  } catch {
    return c.json({ error: 'Could not reach TMDB to check the key; try again in a moment.' }, 502)
  }
}

routes.post('/api/config/test-key', async (c) => {
  const body = await readJsonObject(c)
  const key = typeof body?.tmdb_key === 'string' ? body.tmdb_key.trim() : ''
  if (!isTmdbCredential(key)) return c.json({ valid: false, error: 'Paste the "API Key" (32 letters and numbers) or the "API Read Access Token" (starts with eyJ) from your TMDB settings.' }, 400)
  const failure = await checkTmdbKey(c, key)
  return failure || c.json({ valid: true })
})

// MDBList key check for the configure page: { valid, username, remaining }
async function checkMdblistKey(c, key) {
  try {
    return { account: await verifyMdblistKey(key) }
  } catch (error) {
    if (error instanceof MdblistError && error.isKeyRejected) {
      return { failure: c.json({ valid: false, error: 'MDBList did not accept this key. Copy it from mdblist.com → Preferences → API.' }, 400) }
    }
    return { failure: c.json({ valid: false, error: 'Could not reach MDBList to check the key; try again in a moment.' }, 502) }
  }
}

routes.post('/api/config/test-mdblist', async (c) => {
  const body = await readJsonObject(c)
  const key = typeof body?.mdblist_key === 'string' ? body.mdblist_key.trim() : ''
  if (!isMdblistKeyFormat(key)) return c.json({ valid: false, error: 'Paste the API key from mdblist.com → Preferences → API.' }, 400)
  const { account, failure } = await checkMdblistKey(c, key)
  return failure || c.json({ valid: true, username: account.username, remaining: account.remaining })
})

// Looks up an MDBList list link for the configure page: { id (row id), name, kind, items }
routes.post('/api/config/mdblist-list', async (c) => {
  const body = await readJsonObject(c)
  const key = typeof body?.mdblist_key === 'string' ? body.mdblist_key.trim() : ''
  if (!isMdblistKeyFormat(key)) return c.json({ error: 'Add your MDBList key first.' }, 400)
  const reference = parseListReference(body?.url)
  if (!reference) return c.json({ error: 'Paste a list link like https://mdblist.com/lists/username/list-name' }, 400)
  try {
    const list = await getListInfo(reference, key)
    return c.json({ id: listRowId(list.id, list.kind), name: list.name.slice(0, 60), kind: list.kind, items: list.items })
  } catch (error) {
    return mdblistFailure(c, error, 'MDBList has no list at that link (or it is private).')
  }
})

// Searches public MDBList lists by name for the configure page:
// { results: [{ id (row id), name, kind, items, user, likes, description }] }
routes.post('/api/config/mdblist-search', async (c) => {
  const body = await readJsonObject(c)
  const key = typeof body?.mdblist_key === 'string' ? body.mdblist_key.trim() : ''
  if (!isMdblistKeyFormat(key)) return c.json({ error: 'Add your MDBList key first.' }, 400)
  const query = typeof body?.query === 'string' ? body.query.trim() : ''
  if (Array.from(query).length < 2 || Array.from(query).length > 100) return c.json({ error: 'Type 2 to 100 characters to search.' }, 400)
  try {
    const lists = await searchLists(query, key, { limit: 20 })
    return c.json({ results: lists.map((list) => ({ ...list, id: listRowId(list.id, list.kind), name: list.name.slice(0, 60), description: list.description?.slice(0, 160) ?? null })) })
  } catch (error) {
    return mdblistFailure(c, error, 'MDBList found no lists.')
  }
})

// Finds actors, directors and music directors for the configure page, to add as rows or as
// collection tiles: { results: [{ id (row id), name, role, titles, photo, facet, person }] }
// media 'm': counted by their films only, those with none left out (a tile opens a person's films)
routes.post('/api/config/people', async (c) => {
  const body = await readJsonObject(c)
  const query = typeof body?.query === 'string' ? searchText(body.query) : ''
  if (Array.from(query).length < 2 || Array.from(query).length > 60) return c.json({ error: 'Type 2 to 60 characters to search.' }, 400)
  return c.json({ results: await searchPeopleRows(query, { media: body.media === 'm' ? 'm' : 'x' }) })
})

// The configure page's collection editor: every tile the library offers, the tiles of each
// ready-made collection, and a description of the tiles asked for (people chosen by hand).
// { ids: [tile id] } -> { tiles: [{ id, title, group, shape, picture, emoji }], readyMade: { key: [tile id] } }
routes.post('/api/config/tiles', async (c) => {
  const body = await readJsonObject(c)
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => parseTile(id)) : []
  return c.json(await tileChoices({ ids }))
})

// The collections a person is making on the configure page: the file, which they paste into
// Nuvio, and a link that gives the same file.
// { collections, discover: [Discover list key] } -> { url, collections: [the file] }
// url is null when no collection would be in the file.
routes.post('/api/config/collections', async (c) => {
  const body = await readJsonObject(c)
  let chosen
  try {
    chosen = normalizeCollections(body?.collections ?? null)
  } catch (error) {
    if (error instanceof CollectionsError) return c.json({ error: error.message }, 400)
    throw error
  }
  const lists = discoverListKeys(body?.discover)
  const baseUrl = await linkBaseUrl(c)
  const collections = await buildChosenCollections(chosen, { lists, baseUrl })
  const url = collections.length ? collectionsLink(`${baseUrl}/collections.json`, chosen, lists) : null
  return c.json({
    url,
    collections,
  })
})

// Poster previews for the setup page: the first posters of each row, as the person's settings
// would show them. Built-in rows, and rows about a person, service, festival, genre or decade;
// MDBList rows need the person's own key and are left out.
// { rows: [row id], prefs } -> { previews: { rowId: [poster url] } }
const PREVIEW_POSTERS = 4
const PREVIEW_ROWS = 60
const PREVIEWS_AT_ONCE = 5
// A preview shows the poster 30 pixels wide: TMDB's smallest useful size is plenty
const smallPoster = (url) => url.replace(/\/t\/p\/w\d+\//, '/t/p/w154/')

routes.post('/api/config/previews', async (c) => {
  const body = await readJsonObject(c)
  if (!Array.isArray(body?.rows)) return c.json({ error: 'rows must be a list' }, 400)
  const ids = body.rows.filter((id) => typeof id === 'string' && !listRowInfo(id)).slice(0, PREVIEW_ROWS)
  // Read as a stored link is: unknown rows and settings out of range are dropped, not refused
  // (search on: no row with a preview is then no failure)
  const { rows, prefs } = normalizeConfig({ rows: ids, prefs: { ...(body.prefs && typeof body.prefs === 'object' ? body.prefs : {}), search: true } }, { stored: true })
  const previews = {}
  // The built-in rows in one query; a row about a person, service, genre or decade has its own
  const builtIn = await CatalogEngine.rowPosters(rows.map((row) => row.id), prefs, PREVIEW_POSTERS)
  for (const [id, posters] of builtIn) previews[id] = posters.map(smallPoster)
  const filterRows = rows.map((row) => [row.id, filterRowInfo(row.id)]).filter(([, filter]) => filter)
  for (let i = 0; i < filterRows.length; i += PREVIEWS_AT_ONCE) {
    await Promise.all(filterRows.slice(i, i + PREVIEWS_AT_ONCE).map(async ([id, filter]) => {
      const metas = await filterRowMetas(filter, { skip: 0, limit: PREVIEW_POSTERS, prefs })
      previews[id] = metas.map((meta) => meta.poster).filter(Boolean).slice(0, PREVIEW_POSTERS).map(smallPoster)
    }))
  }
  return c.json({ previews })
})

function mdblistFailure(c, error, notFound) {
  if (!(error instanceof MdblistError)) throw error
  if (error.isKeyRejected) return c.json({ error: 'MDBList did not accept the key.' }, 400)
  if (error.status === 404) return c.json({ error: notFound }, 404)
  if (error.isRateLimited) return c.json({ error: 'MDBList daily limit reached for this key; try again tomorrow.' }, 429)
  return c.json({ error: 'Could not reach MDBList; try again in a moment.' }, 502)
}

// Settings from the setup page, validated, with any key that is new checked with its service:
// { config } or { failure } (the answer to send). before: the settings saved so far, whose
// keys were checked when they were saved.
async function settingsFromPage(c, input, before = null) {
  let config
  try {
    config = normalizeConfig(input, { requireTmdbKey: requireUserKeys() })
  } catch (error) {
    if (error instanceof ConfigError) return { failure: c.json({ error: error.message }, 400) }
    throw error
  }
  if (config.keys.tmdb && config.keys.tmdb !== before?.keys.tmdb) {
    const failure = await checkTmdbKey(c, config.keys.tmdb)
    if (failure) return { failure }
  }
  if (config.keys.mdblist && config.keys.mdblist !== before?.keys.mdblist) {
    const { failure } = await checkMdblistKey(c, config.keys.mdblist)
    if (failure) return { failure }
  }
  if (!config.keys.mdblist && config.rows.some((row) => listRowInfo(row.id))) {
    return { failure: c.json({ error: 'MDBList list rows need your MDBList key.' }, 400) }
  }
  return { config }
}

// Validates settings, checks the keys, and makes the install link.
// { settings, keep } -> keep 'server' (the default): a saved link (src/config/saved-links.js),
// { kept: 'server', manifest_url, configure_url, link, edit_code, collections_url };
// keep 'link': the settings in the link itself, { kept: 'link', manifest_url, configure_url }.
const TOKEN_REGEX = new RegExp(`^${TOKEN_PATTERN}$`)
routes.post('/api/config', async (c) => {
  const body = await readJsonObject(c)
  const { config, failure } = await settingsFromPage(c, body?.settings)
  if (failure) return failure
  if (body?.keep === 'link') {
    const token = encryptConfig(config, await getConfigSecret())
    if (!TOKEN_REGEX.test(token)) return c.json({ error: 'That is too much for one link: remove some rows or collection tiles, or keep your settings on the server.' }, 400)
    const base = `${await linkBaseUrl(c)}/${token}`
    return c.json({ kept: 'link', manifest_url: `${base}/manifest.json`, configure_url: `${base}/configure` })
  }
  if (!rateLimitingDisabled()) {
    const { allowed, retryAfterSec } = await rateLimiters.newSavedLink.take(`newSavedLink:${clientIp(c)}`)
    if (!allowed) return tooManyRequests(c, retryAfterSec, 'Too many new links from here for now. Try again in an hour.')
  }
  const saved = await createSavedLink(config)
  return c.json({ kept: 'server', ...await savedLinkInfo(c, saved.id, saved.collectionsId), edit_code: saved.editCode })
})

// A saved link and its edit code, from the setup page: { id, opened } (openSavedLink) or
// { failure }. The page sends { link, code }, or for a code the person chose { link, proof }
// (src/config/saved-links.js). Wrong codes are counted per link; after ten in an hour the link
// takes none. Each try is counted before the code is checked, and given back unless it was a
// wrong code: what cannot be a code of the link's kind is turned away without counting.
async function withEditCode(c, body) {
  const id = typeof body?.link === 'string' ? body.link : ''
  if (!LINK_ID_REGEX.test(id)) return { failure: c.json({ error: 'That is not a saved link.' }, 400) }
  const code = typeof body.code === 'string' && body.code.trim() && body.code.length <= 200 ? body.code : null
  const proof = typeof body.proof === 'string' && PROOF_REGEX.test(body.proof) ? body.proof : null
  if (!code && !proof) return { failure: c.json({ error: 'Type your edit code.' }, 400) }
  const limit = `editCode:${id}`
  const { allowed, retryAfterSec } = await rateLimiters.editCode.take(limit)
  if (!allowed) return { failure: tooManyRequests(c, retryAfterSec, `Too many wrong edit codes for this link. Try again in ${Math.ceil(retryAfterSec / 60)} minutes.`) }
  const opened = await openSavedLink(id, { code, proof })
  if (opened.status !== 'wrong') await rateLimiters.editCode.giveBack(limit)
  if (opened.status === 'missing') return { failure: c.json({ error: 'This link is no longer on this server.' }, 404) }
  if (opened.status === 'needs-proof') return { failure: c.json({ error: NEEDS_PROOF }, 400) }
  if (opened.status !== 'ok') return { failure: c.json({ error: 'That is not the edit code for this link.' }, 403) }
  return { id, opened }
}

// The settings of a saved link, keys included, for the person with its edit code:
// { link, code | proof } -> { settings, edit_code, own } (own: a code the person chose;
// edit_code null for one given only as its proof)
routes.post('/api/config/saved/open', async (c) => {
  const body = await readJsonObject(c)
  const { opened, failure } = await withEditCode(c, body)
  if (failure) return failure
  return c.json({ settings: opened.config, edit_code: opened.code, own: opened.own })
})

// The link an edit code the server made belongs to, for a person who has the code and not the
// link: { code } -> { link }. A code the person chose works only with its link, so it finds
// nothing. Codes that find no link: twenty an hour from one address (counted first, given back
// when the code finds its link or cannot be one the server made).
routes.post('/api/config/saved/find', async (c) => {
  const body = await readJsonObject(c)
  if (typeof body?.code !== 'string' || !body.code.trim()) return c.json({ error: 'Type your edit code.' }, 400)
  const limit = `findCode:${clientIp(c)}`
  const { allowed, retryAfterSec } = await rateLimiters.findCode.take(limit)
  if (!allowed) return tooManyRequests(c, retryAfterSec, `Too many codes that found no link. Try again in ${Math.ceil(retryAfterSec / 60)} minutes, or paste your link instead.`)
  const link = await findSavedLinkByCode(body.code)
  if (link || !cleanEditCode(body.code)) await rateLimiters.findCode.giveBack(limit)
  if (!link) {
    return c.json({ error: 'No link has that edit code. If you chose your own code, paste your link instead, then the code.' }, 404)
  }
  return c.json({ link })
})

// A new edit code for a saved link; the old one stops working.
// { link, code | proof, own | own_proof } -> { edit_code, own }: own, the code the person chose,
// or own_proof, its proof as the setup page works it out (it then works only together with the
// link); with neither, a new one from the server. edit_code: null for a chosen code given only
// as its proof (the page shows what was typed).
// A chosen code sent as text where the server does not work its proof out (Cloudflare): the
// setup page always sends the proof there, so only another client sees this
const NEEDS_PROOF = 'Send the code from the setup page: it works out what this server checks.'
const OWN_CODE_RULES = `Choose a code of ${OWN_CODE_MIN} to ${OWN_CODE_MAX} characters, not all the same one, and not five words like the codes Seetiyo makes.`
routes.post('/api/config/saved/code', async (c) => {
  const body = await readJsonObject(c)
  const ownProof = typeof body?.own_proof === 'string' && PROOF_REGEX.test(body.own_proof) ? body.own_proof : null
  const own = !ownProof && typeof body?.own === 'string' && body.own.trim() ? cleanOwnCode(body.own) : null
  if (typeof body?.own_proof === 'string' && !ownProof) return c.json({ error: 'That code could not be set; reload the page and try again.' }, 400)
  if (!ownProof && typeof body?.own === 'string' && body.own.trim() && !own) return c.json({ error: OWN_CODE_RULES }, 400)
  if (own && !SERVER_WORKS_PROOFS) return c.json({ error: NEEDS_PROOF }, 400)
  const { id, failure } = await withEditCode(c, body)
  if (failure) return failure
  const chosen = ownProof || (own ? await ownCodeProof(own, id) : null)
  const code = await changeEditCode(id, chosen)
  return c.json({ edit_code: chosen ? (own || null) : code, own: Boolean(chosen) })
})

// New settings behind a saved link: the apps get them the next time they ask, with no new link.
// { link, code, settings } -> { saved: true }
routes.post('/api/config/saved/save', async (c) => {
  const body = await readJsonObject(c)
  const { id, opened, failure } = await withEditCode(c, body)
  if (failure) return failure
  const checked = await settingsFromPage(c, body.settings, opened.config)
  if (checked.failure) return checked.failure
  await updateSavedLink(id, checked.config)
  return c.json({ saved: true })
})

// Deletes a saved link, settings and keys with it; it stops working in every app.
// { link, code } -> { deleted: true }
routes.post('/api/config/saved/delete', async (c) => {
  const body = await readJsonObject(c)
  const { id, failure } = await withEditCode(c, body)
  if (failure) return failure
  await deleteSavedLink(id)
  return c.json({ deleted: true })
})
