// On Cloudflare each install link has answers of its own in the cache in front of the Worker, yet
// most links show the same rows and every link the same details pages. So the Worker asks an inner
// part of itself for them, kept for everyone under what decides the answer
// (src/worker/shared-answers.js). Here a map stands in for the cache in front of that part.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, inArray, like, sql } from 'drizzle-orm'
import pg from 'pg'
import app, { rateLimiters } from '../src/api/index.js'
import { correctTitle } from '../src/api/owner-titles.js'
import { FILTER_PREFS } from '../src/catalog/engine.js'
import { DEFAULT_PREFS } from '../src/config/user-config.js'
import { db } from '../src/db/index.js'
import { forgetCorrections } from '../src/db/corrections.js'
import { cacheClears, catalogResults, corrections, languageClassifications, savedLinks, titleDetails, titles } from '../src/db/schema.js'
import { readSharedVersion, renewSharedVersion } from '../src/db/shared-version.js'
import { setRuntime } from '../src/runtime.js'
import { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { clearEdgeCacheIfDue } from '../src/worker/edge-cache.js'
import { answerShared, askShared } from '../src/worker/shared-answers.js'

const ROW = 'ta_latest'
const FILMS = [998601, 998602, 998603]
const SERIES = 998610
const id = (n) => `${n === SERIES ? 'tv' : 'movie'}_tmdb_${n}`
const film = (n, more = {}) => ({ id: id(n), tmdb_id: n, title: `Vyshared ${n}`, media_type: 'movie', tmdb_language: 'ta', overview: 'Long.', release_date: '2019-05-01', status: 'Released', poster_path: '/p.jpg', genres: '["Action"]', vote_average: 7, is_adult: false, updated_at: new Date(), ...more })

let kept, answered, statements
const inner = {
  async fetch(url, init) {
    const request = new Request(url, init)
    const { pathname, search } = new URL(request.url)
    if (kept.has(pathname + search)) return new Response(kept.get(pathname + search))
    answered.push(pathname + search)
    const answer = await answerShared(request)
    if (/max-age=[1-9]/.test(answer.headers.get('cache-control'))) kept.set(pathname + search, await answer.clone().text())
    return answer
  },
}
const onCloudflare = (part = inner) => setRuntime({ edgeCache: true, sharedAnswers: (...asked) => askShared(part, ...asked) })
const texts = () => statements.mock.calls.map(([query]) => (typeof query === 'string' ? query : query.text).replace(/\s+/g, ' '))
const readsOf = (table) => texts().filter((text) => text.includes(`from "${table}"`))
const rowReads = () => readsOf('catalog_results')
const pageReads = () => texts().filter((text) => /"title_details"/.test(text) && /^select/i.test(text))

async function make(prefs = {}) {
  const res = await app.request('/api/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { rows: [ROW], prefs } }) })
  const body = await res.json()
  expect(res.status, body.error).toBe(200)
  return `/s1.${body.link}`
}
const ask = async (path) => {
  titleCache.clear() // another copy of the Worker each time
  const res = await app.request(path)
  return { status: res.status, cache: res.headers.get('cache-control'), type: res.headers.get('content-type'), body: await res.json() }
}
const names = ({ body }) => body.metas.map((meta) => meta.name)
const rebuild = async (order) => {
  await db.delete(catalogResults).where(eq(catalogResults.catalog_id, ROW))
  await db.insert(catalogResults).values(order.map((n, at) => ({ id: `shared:${n}`, catalog_id: ROW, title_id: id(n), position: at + 1, fetched_at: new Date(Date.now() - 60_000) })))
}

const serverKey = tmdbClient.serverApiKey
const cleanup = async () => {
  await db.delete(corrections).where(like(corrections.title_id, '%_tmdb_9986%'))
  forgetCorrections()
  await db.delete(titles).where(like(titles.id, '%_tmdb_9986%'))
  await db.delete(catalogResults).where(eq(catalogResults.catalog_id, ROW))
  await db.delete(cacheClears)
  await db.delete(savedLinks)
}
beforeEach(async () => {
  await cleanup()
  kept = new Map()
  answered = []
  tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('TMDB is not to be asked'))
  await db.insert(titles).values([...FILMS.map((n) => film(n)), film(SERIES, { media_type: 'tv', status: 'Ended' })])
  await db.insert(languageClassifications).values([...FILMS, SERIES].map((n) => ({ id: `shared:${n}`, title_id: id(n), tamil_audio: 'original', is_verified: true })))
  const later = sql`now() + interval '5 days'`
  await db.insert(titleDetails).values([...FILMS, SERIES].map((n) => ({
    title_id: id(n), extras: { status: 'Released', credits: { cast: [{ name: 'Lead' }], directors: [], writers: [] } }, extras_fresh_until: later, extras_fetched_at: sql`now()`,
    ...(n === SERIES ? { videos: [{ id: 'tt9986100:1:1', title: 'Pilot', season: 1, episode: 1 }], videos_fresh_until: later, videos_fetched_at: sql`now()` } : {}),
  })))
  await rebuild(FILMS)
  onCloudflare()
  statements = vi.spyOn(pg.Client.prototype, 'query')
})
afterEach(async () => {
  setRuntime({ edgeCache: false, sharedAnswers: null, purgeTags: async () => {} })
  vi.restoreAllMocks()
  tmdbClient.serverApiKey = serverKey
  titleCache.clear()
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
})
afterAll(cleanup)

describe('rows and lists on Cloudflare', () => {
  it('a row is read once for every link that shows the same titles', async () => {
    const links = [await make(), await make({ search: false, browse: false }), '']
    statements.mockClear()
    const answers = []
    for (const link of links) answers.push(await ask(`${link}/catalog/movie/${ROW}.json`))
    for (const answer of answers) {
      expect(answer.status).toBe(200)
      expect(answer.type).toMatch(/^application\/json/)
      expect(names(answer)).toEqual(FILMS.map((n) => `Vyshared ${n}`))
      expect(answer.body).toEqual(answers[0].body)
    }
    expect(answers[0].cache).toBe('private, max-age=120')
    expect(answers[2].cache).toBe('public, max-age=120')
    expect(answered).toHaveLength(1)
    expect(rowReads()).toHaveLength(1)
  })

  it('a saved link’s request asks the database one question: its settings', async () => {
    const link = await make()
    await ask(`${link}/catalog/movie/${ROW}.json`)
    statements.mockClear()
    expect(names(await ask(`${link}/catalog/movie/${ROW}.json`))).toHaveLength(3)
    expect(texts().filter((text) => !/^update "saved_links"/.test(text))).toEqual([expect.stringMatching(/from "saved_links"/)])
  })

  it('a link with other preferences has its own, and so has each page', async () => {
    await db.update(titles).set({ vote_average: 4 }).where(eq(titles.id, id(FILMS[0])))
    const [all, good] = [await make(), await make({ min_rating: 6 })]
    expect(names(await ask(`${all}/catalog/movie/${ROW}.json`))).toHaveLength(3)
    expect(names(await ask(`${good}/catalog/movie/${ROW}.json`))).toEqual(FILMS.slice(1).map((n) => `Vyshared ${n}`))
    expect(names(await ask(`${all}/catalog/movie/${ROW}/skip=2.json`))).toEqual([`Vyshared ${FILMS[2]}`])
    expect(names(await ask(`${all}/catalog/movie/${ROW}.json?limit=1&page=2`))).toEqual([`Vyshared ${FILMS[1]}`])
    expect(answered).toHaveLength(4)
  })

  it('the preferences that decide what a row shows are all in its name', () => {
    expect([...FILTER_PREFS, 'search', 'browse', 'discover'].sort()).toEqual(Object.keys(DEFAULT_PREFS).sort())
  })

  it('a Discover list and a filter as a row are shared too', async () => {
    for (const path of ['/catalog/movie/ta_browse_year_movies/genre=2019.json', '/catalog/movie/ta_pick_year_m_2019.json']) {
      answered = []
      const first = await ask(path)
      expect(names(first), path).toEqual(expect.arrayContaining(FILMS.map((n) => `Vyshared ${n}`)))
      expect((await ask(path)).body, path).toEqual(first.body)
      expect(answered, path).toHaveLength(1)
    }
    expect(names(await ask('/catalog/movie/ta_browse_year_movies/genre=1950.json'))).not.toContain(`Vyshared ${FILMS[0]}`)
  })

  it('what is kept for everyone is read past the cache in front of the database', async () => {
    for (const path of [`/catalog/movie/${ROW}.json`, '/catalog/movie/ta_browse_year_movies/genre=2019.json', '/catalog/movie/ta_browse_ott_movies.json']) {
      statements.mockClear()
      await ask(path)
      const reads = texts().filter((text) => /from "(catalog_results|titles)"/.test(text))
      expect(reads.length, path).toBeGreaterThan(0)
      for (const text of reads) expect(text, path).toMatch(/now\(\)/)
    }
  })

  it('when the inner part fails, the row is read all the same', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const part of [null, { fetch: async () => { throw new Error('gone') } }, { fetch: async () => new Response('no', { status: 500 }) }]) {
      onCloudflare(part)
      expect(names(await ask(`/catalog/movie/${ROW}.json`))).toHaveLength(3)
    }
    expect(warn).toHaveBeenCalledTimes(3)
    expect(warn.mock.calls[1][0]).toMatch(/gone/)
  })

  it('a server without such a cache reads the row, and no version', async () => {
    setRuntime({ edgeCache: false, sharedAnswers: null })
    const link = await make()
    statements.mockClear()
    for (const from of ['', link]) expect(names(await ask(`${from}/catalog/movie/${ROW}.json`))).toHaveLength(3)
    expect(rowReads()).toHaveLength(2)
    expect(texts().filter((text) => /cache_clears/.test(text))).toEqual([])
  })
})

describe('when what is shared changes', () => {
  const row = async (link = '') => names(await ask(`${link}/catalog/movie/${ROW}.json`))

  it('a new version is read anew, under a link and without one', async () => {
    const link = await make()
    expect(await row()).toHaveLength(3)
    await rebuild(FILMS.slice(0, 1))
    expect(await row()).toHaveLength(3) // not known to have changed yet
    const before = await readSharedVersion()
    await renewSharedVersion()
    expect(await readSharedVersion()).not.toBe(before)
    for (const from of [link, '']) expect(await row(from)).toEqual([`Vyshared ${FILMS[0]}`])
    expect(answered).toHaveLength(2)
  })

  it('the hourly check makes the version new before it clears the cache in front of everything', async () => {
    await row()
    await rebuild(FILMS.slice(1))
    const before = await readSharedVersion()
    let atClear, seen
    await clearEdgeCacheIfDue({ log: { log() {} }, purge: async () => {
      atClear = await readSharedVersion()
      seen = await row() // someone asks at that very moment
      return { success: true }
    } })
    expect(atClear).not.toBe(before)
    expect(seen).toHaveLength(2)
    // nothing changed since: the same version, and nothing read again
    const purge = vi.fn()
    await clearEdgeCacheIfDue({ log: { log() {} }, purge })
    expect(purge).not.toHaveBeenCalled()
    expect(await readSharedVersion()).toBe(atClear)
  })

  it('a clear that fails leaves the new version, and is tried again', async () => {
    const before = await readSharedVersion()
    await expect(clearEdgeCacheIfDue({ log: { log() {} }, purge: async () => ({ success: false, errors: [] }) })).rejects.toThrow('not cleared')
    expect(await readSharedVersion()).not.toBe(before)
    expect(await clearEdgeCacheIfDue({ log: { log() {} }, purge: async () => ({ success: true }) })).not.toBeNull()
  })

  it('a title the owner hides is gone from it at once', async () => {
    let seen
    setRuntime({ purgeTags: async () => { seen = await row() } })
    expect(await row()).toHaveLength(3)
    expect((await correctTitle({ id: id(FILMS[0]), action: 'hide' })).gone).toBe(true)
    expect(seen).toEqual(FILMS.slice(1).map((n) => `Vyshared ${n}`))
  })
})

describe('searches on Cloudflare', () => {
  beforeEach(() => { tmdbClient.serverApiKey = null }) // what TMDB adds is tested in search-fallback.test.mjs
  const search = (words, link = '') => ask(`${link}/catalog/movie/ta_search_movies/search=${encodeURIComponent(words)}.json`)
  const titleReads = () => texts().filter((text) => /from "titles"/.test(text))

  it('the same search is read once for every link, however it is typed', async () => {
    const links = [await make(), await make({ hide_in_cinemas: true }), ''] // (a search finds films in cinemas too)
    statements.mockClear()
    const found = []
    for (const [at, words] of ['vyshared', ' VyShared ', 'vyshared'].entries()) found.push(await search(words, links[at]))
    for (const each of found) {
      expect(each.status).toBe(200)
      expect(names(each)).toEqual(expect.arrayContaining(FILMS.map((n) => `Vyshared ${n}`)))
      expect(each.body).toEqual(found[0].body)
    }
    expect(answered).toHaveLength(1)
    expect(titleReads()).toHaveLength(2) // the matches, and the previews of the page
    for (const text of titleReads()) expect(text).toMatch(/now\(\)/)
  })

  it('finds what it finds without the inner part, page by page', async () => {
    const paths = ['search=vyshared.json', 'search=vyshared&skip=1.json', `search=${encodeURIComponent(`Vyshared ${FILMS[1]}`)}.json`, 'search=nothingatall.json', 'search=!!!.json'].map((rest) => `/catalog/movie/ta_search_movies/${rest}`)
    const shared = []
    for (const path of paths) shared.push((await ask(path)).body, (await ask(path)).body)
    setRuntime({ edgeCache: false, sharedAnswers: null })
    for (const [at, path] of paths.entries()) {
      const { body } = await ask(path)
      expect(shared[2 * at], path).toEqual(body)
      expect(shared[2 * at + 1], path).toEqual(body)
    }
  })

  it('a link with other preferences has its own', async () => {
    await db.update(titles).set({ vote_average: 4 }).where(eq(titles.id, id(FILMS[0])))
    expect(names(await search('vyshared'))).toHaveLength(3)
    expect(names(await search('vyshared', await make({ min_rating: 6 })))).toHaveLength(2)
    expect(answered).toHaveLength(2)
  })

  it('too long a search is refused as before', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await search('x'.repeat(201))).status).toBe(400)
    expect(warn).not.toHaveBeenCalled()
  })

  it('when the inner part fails, the search is made all the same', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onCloudflare({ fetch: async () => { throw new Error('gone') } })
    expect(names(await search('vyshared'))).toHaveLength(3)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/gone/))
  })
})

describe('details pages on Cloudflare', () => {
  const film1 = `/meta/movie/tmdb:${FILMS[0]}.json`

  it('a stored page is made once for every link', async () => {
    const links = [await make(), await make({ min_rating: 6 }), '']
    statements.mockClear()
    const pages = []
    for (const link of links) pages.push(await ask(`${link}${film1}`))
    for (const page of pages) {
      expect(page.status).toBe(200)
      expect(page.body.meta).toMatchObject({ id: `tmdb:${FILMS[0]}`, name: `Vyshared ${FILMS[0]}`, cast: ['Lead'] })
      expect(page.body).toEqual(pages[0].body)
    }
    expect(pages[0].cache).toBe('private, max-age=300')
    expect(pageReads()).toHaveLength(1)
  })

  it('a series comes with its episodes, and is the same as made without the inner part', async () => {
    const path = `/meta/series/tmdb:${SERIES}.json`
    const shared = await ask(path)
    expect((await ask(path)).body).toEqual(shared.body)
    expect(answered).toHaveLength(1)
    setRuntime({ edgeCache: false, sharedAnswers: null })
    expect(shared.body).toEqual((await ask(path)).body)
    expect(shared.body.meta.videos).toHaveLength(1)
  })

  it('a page with something out of date is made for the one who asks, and kept for nobody', async () => {
    await db.update(titleDetails).set({ extras_fresh_until: sql`now() - interval '1 day'` }).where(inArray(titleDetails.title_id, [id(FILMS[0]), id(SERIES)]))
    await db.update(titles).set({ release_date: '2099-01-01', status: 'Planned', updated_at: sql`now() - interval '2 days'` }).where(eq(titles.id, id(FILMS[1])))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const path of [film1, `/meta/series/tmdb:${SERIES}.json`, `/meta/movie/tmdb:${FILMS[1]}.json`]) {
      const page = await ask(path)
      expect(page.status, path).toBe(200)
      expect(page.cache, path).toBe('no-store')
    }
    expect([...kept.keys()]).toEqual([])
  })

  it('a title we do not store, or under the other type, is answered as before', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await ask('/meta/movie/tmdb:998699.json')).status).toBe(502) // TMDB cannot be asked here
    expect((await ask(`/meta/series/tmdb:${FILMS[0]}.json`)).status).toBe(502)
    expect((await ask('/meta/movie/nonsense.json')).status).toBe(400)
    expect([...kept.keys()]).toEqual([])
  })

  it('a link with an age limit is answered by itself', async () => {
    const kids = await make({ age_limit: 7 })
    expect((await ask(`${kids}${film1}`)).status).toBe(404) // no age known: not for them
    expect(answered).toEqual([])
  })

  it('when the inner part fails, the page is read all the same', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onCloudflare({ fetch: async () => { throw new Error('gone') } })
    expect((await ask(film1)).body.meta.name).toBe(`Vyshared ${FILMS[0]}`)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/gone/))
  })
})

it('the inner part answers nothing else', async () => {
  for (const [path, method = 'GET'] of [['/'], ['/shared/other?v=1&asked=%5B%5D'], ['/shared/list?v=1&asked=nonsense'], ['/shared/list?v=1'], ['/shared/page?v=1&asked=%5B%22movie%22%2C%22nonsense%22%5D'], ['/shared/search?v=1&asked=%5B%5D'], ['/shared/list?v=1&asked=%5B%5D', 'POST']]) {
    const answer = await answerShared(new Request(`https://seetiyo.internal${path}`, { method }))
    expect(answer.status, path).toBe(404)
    expect(answer.headers.get('cache-control'), path).toBe('no-store')
  }
})
