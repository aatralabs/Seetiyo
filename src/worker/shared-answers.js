// On Cloudflare, what many install links show alike leaves the database once for all of them. Each
// link has answers of its own in the cache in front of the Worker, yet most links have the same
// preferences, so the same rows, and a title's details page is the same under every link; and a
// hosted database counts what it sends. So the Worker asks an inner part of itself for them
// (SharedAnswers in src/cloudflare.js, which nobody outside can reach), and Workers Cache, which
// stands in front of that part too, gives what it has kept without running it.
//
// An answer goes by everything that decides it: what is asked for, the preferences that choose its
// titles, and the version (src/db/shared-version.js), a new one once rows, titles or the day
// changed. So nothing kept here is ever cleared.

import { listMetas } from '../catalog/browse.js'
import { CatalogEngine, FILTER_PREFS, MAX_SEARCH_QUERY_LENGTH, searchPrefs } from '../catalog/engine.js'
import { errorMessage } from '../db/health.js'
import { IMDB_ID_PATTERN, jsonBody } from '../helpers.js'
import { sharedAnswers } from '../runtime.js'

const KEPT_SECONDS = 6 * 3600
const TITLE_ID = /^tmdb:\d{1,10}$/
const PATH = /^\/shared\/(list|search|page)$/
const isCount = (value) => Number.isInteger(value) && value >= 0
// The preferences that choose the titles, as the end of a list, and back
const choices = (prefs) => FILTER_PREFS.map((key) => prefs[key] ?? null)
const prefsFrom = (values) => Object.fromEntries(FILTER_PREFS.map((key, at) => [key, values[at] ?? null]))

// Each kind: what is asked for as a list (name), and what makes the answer's body out of it
// (null: there is none to share)
const KINDS = {
  // a page of a row or a Discover list
  list: {
    name: ({ catalogId, genre, skip, limit, prefs }) => [catalogId, genre ?? null, skip, limit, ...choices(prefs)],
    async body([catalogId, genre, skip, limit, ...values]) {
      if (typeof catalogId !== 'string' || !isCount(skip) || !isCount(limit)) return null
      const metas = await listMetas({ catalogId, genre, skip, limit, prefs: prefsFrom(values) })
      return metas && JSON.stringify({ metas })
    },
  },
  // what a search finds among the titles we store: every match as searchCatalogMatches gives them,
  // and the previews of one page of them by title id. What TMDB adds is asked for with the key of
  // the one who searches, and is not in it. A search is the same in any case and spacing.
  search: {
    name: ({ catalogId, query, start, limit, prefs }) => [catalogId, query.toLowerCase().replace(/\s+/g, ' '), start, limit, ...choices(searchPrefs(prefs))],
    async body([catalogId, query, start, limit, ...values]) {
      if (typeof catalogId !== 'string' || typeof query !== 'string' || !isCount(start) || !isCount(limit) || Array.from(query).length > MAX_SEARCH_QUERY_LENGTH) return null
      const found = await CatalogEngine.searchCatalogMatches(catalogId, query, prefsFrom(values), { upTo: start + limit })
      const previews = {}
      await CatalogEngine.previewsInOrder(found.matches.slice(start, start + limit).map((match) => match.titleId), (meta, id) => { previews[id] = meta })
      return JSON.stringify({ ...found, previews })
    },
  },
  // the details page of a title we store, when all of it is up to date
  page: {
    name: ({ type, id }) => [type, id],
    async body([type, id]) {
      if (!['movie', 'series'].includes(type) || !(TITLE_ID.test(id) || IMDB_ID_PATTERN.test(id))) return null
      const meta = await CatalogEngine.getStoredMeta(id, type)
      return meta && jsonBody('meta', meta)
    },
  },
}

// The body of an answer shared by everyone, or null: there is none (always so on a Node server,
// which has no such cache), or it could not be had, and the caller makes the answer itself.
// version: of what is shared (a function that reads it, when it is not known yet)
export async function sharedAnswer(kind, asked, version) {
  const ask = sharedAnswers()
  if (!ask) return null
  try {
    return await ask(kind, asked, typeof version === 'function' ? await version() : version)
  } catch (error) {
    console.warn(`[shared] a ${kind} could not be had from the shared answers: ${errorMessage(error)}`)
    return null
  }
}

// The Worker's side: asks the inner part (its binding)
export async function askShared(part, kind, asked, version) {
  if (!part) throw new Error('the Worker cannot ask its inner part (ctx.exports)')
  const query = new URLSearchParams({ v: version, asked: JSON.stringify(KINDS[kind].name(asked)) })
  const response = await part.fetch(`https://seetiyo.internal/shared/${kind}?${query}`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`the inner part answered ${response.status}`)
  return response.text()
}

// The inner part's side
export async function answerShared(request) {
  const { pathname, searchParams } = new URL(request.url)
  const [, kind] = (request.method === 'GET' && PATH.exec(pathname)) || []
  const asked = kind && listOf(searchParams.get('asked'))
  const body = asked ? await KINDS[kind].body(asked) : null
  return body === null
    ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    : new Response(body, { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${KEPT_SECONDS}` } })
}

function listOf(text) {
  try {
    const value = JSON.parse(text)
    return Array.isArray(value) ? value : null
  } catch {
    return null
  }
}
