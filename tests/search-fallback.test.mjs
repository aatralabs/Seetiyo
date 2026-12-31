// Search fallback: titles in any language are found through TMDB search, after our own results
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { inArray } from 'drizzle-orm'
import app, { clearImdbLookups } from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications } from '../src/db/schema.js'
import { tmdbClient } from '../src/tmdb/service.js'
import { clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { encryptConfig, normalizeConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { rateLimiters } from '../src/api/http.js'

const STORED = 'movie_tmdb_994001'
const HIDDEN = 'movie_tmdb_994002'
const nextYear = new Date().getFullYear() + 1
const result = (id, extra = {}) => ({ id, title: `Kaveri ${id}`, original_language: 'ta', poster_path: `/${id}.jpg`, release_date: '2001-05-01', vote_average: 6.5, genre_ids: [], overview: 'A village drama.', ...extra })

const TMDB_RESULTS = [
  result(994001), // stored and eligible: comes from our own search, not added twice
  result(994002, { original_language: 'te' }), // stored, but our search leaves it out (not a detected dub): added with our data
  result(994003),
  result(994004, { original_language: 'te' }), // not Tamil: after the Tamil titles
  result(994005, { poster_path: null }), // no poster
  result(994006, { release_date: `${nextYear}-01-01` }), // upcoming
  result(994007, { overview: 'An erotic tale.' }), // adult by description
  result(994008, { adult: true }), // TMDB's adult flag
]

async function search(path) {
  const res = await app.request(path)
  expect(res.status).toBe(200)
  return (await res.json()).metas.map((m) => m.id)
}

describe('search fallback', () => {
  let spy
  const serverKey = tmdbClient.serverApiKey
  beforeAll(async () => {
    process.env.RATE_LIMIT_DISABLED = 'true'
    process.env.CONFIG_SECRET = process.env.CONFIG_SECRET || 'a-test-secret-that-is-long-enough-123'
    await db.insert(titles).values([
      { id: STORED, tmdb_id: 994001, title: 'Kaveri 994001', media_type: 'movie', tmdb_language: 'ta', release_date: '2001-05-01', poster_path: '/a.jpg' },
      { id: HIDDEN, tmdb_id: 994002, title: 'Our name for it', media_type: 'movie', tmdb_language: 'te', release_date: '2001-05-01', poster_path: '/b.jpg' },
    ])
    await db.insert(languageClassifications).values([
      { id: `${STORED}-c`, title_id: STORED, tamil_audio: 'original', is_verified: true },
      { id: `${HIDDEN}-c`, title_id: HIDDEN, tamil_audio: 'unverified', is_verified: false },
    ])
  })
  afterEach(() => {
    spy?.mockRestore()
    clearSearchFallbackCache()
    tmdbClient.serverApiKey = serverKey
  })
  afterAll(async () => {
    delete process.env.RATE_LIMIT_DISABLED
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, [STORED, HIDDEN]))
    await db.delete(titles).where(inArray(titles.id, [STORED, HIDDEN]))
  })

  it('adds titles in any language after our own results, Tamil first', async () => {
    tmdbClient.serverApiKey = 'server-key'
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue(TMDB_RESULTS)
    const res = await app.request('/catalog/movie/ta_search_movies/search=kaveri.json')
    const metas = (await res.json()).metas
    const ids = metas.map((m) => m.id)
    // ours, then Tamil titles from TMDB, then the rest; no poster, TMDB's adult flag and (by
    // default) the unreleased title and the one adult by its description stay out
    expect(ids).toEqual(['tmdb:994001', 'tmdb:994003', 'tmdb:994002', 'tmdb:994004'])
    // a title we store is shown with our data
    expect(metas.find((m) => m.id === 'tmdb:994002').name).toBe('Our name for it')
    // its three pages were asked for at once; cached: a second search does not ask TMDB again
    expect(spy).toHaveBeenCalledTimes(3)
    await search('/catalog/movie/ta_search_movies/search=kaveri.json')
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it("follows the install link's preferences, with the install's own key", async () => {
    tmdbClient.serverApiKey = null
    let keyUsed = null
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockImplementation(async () => {
      keyUsed = tmdbClient.apiKey
      return TMDB_RESULTS
    })
    const token = encryptConfig(normalizeConfig({ rows: ['ta_latest'], keys: { tmdb: '0123456789abcdef0123456789abcdef' }, prefs: { search: true, hide_upcoming: true, hide_adult: true } }), await getConfigSecret())
    const ids = await search(`/${token}/catalog/movie/ta_search_movies/search=kaveri.json`)
    // the adult title and the unreleased one stay out
    expect(ids).toEqual(['tmdb:994001', 'tmdb:994003', 'tmdb:994002', 'tmdb:994004'])
    expect(keyUsed).toBe('0123456789abcdef0123456789abcdef')
  })

  it('a link that turned "hide unreleased" off finds the unreleased title too', async () => {
    tmdbClient.serverApiKey = null
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue(TMDB_RESULTS)
    const link = async (prefs) => encryptConfig(normalizeConfig({ rows: ['ta_latest'], keys: { tmdb: '0123456789abcdef0123456789abcdef' }, prefs }), await getConfigSecret())
    const shown = await search(`/${await link({ hide_upcoming: false })}/catalog/movie/ta_search_movies/search=kaveri.json`)
    expect(shown).toContain('tmdb:994006')
    // a link made without saying either way hides it, like a plain request
    clearSearchFallbackCache()
    const hidden = await search(`/${await link({})}/catalog/movie/ta_search_movies/search=kaveri.json`)
    expect(hidden).not.toContain('tmdb:994006')
    expect(hidden).not.toContain('tmdb:994007')
    // and a link that turned "Hide adult titles" off finds the one adult by its description
    clearSearchFallbackCache()
    expect(await search(`/${await link({ hide_adult: false })}/catalog/movie/ta_search_movies/search=kaveri.json`)).toContain('tmdb:994007')
  })

  it('gives our results only when TMDB fails or there is no key', async () => {
    tmdbClient.serverApiKey = 'server-key'
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockRejectedValue(new Error('TMDB down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await search('/catalog/movie/ta_search_movies/search=kaveri.json')).toEqual(['tmdb:994001'])
    spy.mockClear()
    tmdbClient.serverApiKey = null
    expect(await search('/catalog/movie/ta_search_movies/search=kaveri.json')).toEqual(['tmdb:994001'])
    expect(spy).not.toHaveBeenCalled()
  })

  it('continues on the next page where our results ended', async () => {
    tmdbClient.serverApiKey = 'server-key'
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue(TMDB_RESULTS)
    // our 1 result + 3 from TMDB; skip 2 starts at the second TMDB title
    expect(await search('/catalog/movie/ta_search_movies/search=kaveri&skip=2.json')).toEqual(['tmdb:994002', 'tmdb:994004'])
    expect(await search('/catalog/movie/ta_search_movies/search=kaveri&skip=9.json')).toEqual([])
  })

  it('with more of our own matches than a hundred, TMDB titles still start exactly where ours end', async () => {
    tmdbClient.serverApiKey = 'server-key'
    const ids = Array.from({ length: 110 }, (_, i) => `movie_tmdb_${997000 + i}`)
    await db.insert(titles).values(ids.map((id, i) => ({ id, tmdb_id: 997000 + i, title: `Vaigai ${i}`, media_type: 'movie', tmdb_language: 'ta', release_date: '2001-05-01', poster_path: '/v.jpg' })))
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `${id}-c`, title_id: id, tamil_audio: 'original', is_verified: true })))
    const fromTmdb = Array.from({ length: 6 }, (_, i) => result(998000 + i))
    const tmdbIds = fromTmdb.map((item) => `tmdb:${item.id}`)
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue(fromTmdb)
    try {
      // pages of 20: our last 10, then TMDB's 6
      const sixth = await search('/catalog/movie/ta_search_movies/search=vaigai&skip=100.json')
      expect(sixth.length).toBe(16)
      expect(sixth.slice(10)).toEqual(tmdbIds)
      expect(await search('/catalog/movie/ta_search_movies/search=vaigai&skip=112.json')).toEqual(tmdbIds.slice(2))
      // every title exactly once across the pages
      const all = []
      for (let skip = 0; skip < 140; skip += 20) all.push(...await search(`/catalog/movie/ta_search_movies/search=vaigai&skip=${skip}.json`))
      expect(all.length).toBe(116)
      expect(new Set(all).size).toBe(116)
    } finally {
      await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, ids))
      await db.delete(titles).where(inArray(titles.id, ids))
    }
  })

  // "Them" is also in "The Mosque", as a search leaves spaces out: many such titles of ours must
  // not keep a series of just that name from the first page
  describe('a well-known title with just the name searched for', () => {
    const OURS = Array.from({ length: 25 }, (_, i) => `movie_tmdb_${997200 + i}`)
    const STORED_THEM = 'movie_tmdb_997250'
    const THEM = result(998100, { title: 'Them', original_language: 'en', vote_count: 502 })
    const OTHERS = [result(998101, { title: 'Them', original_language: 'en', vote_count: 3 }), result(998102, { title: 'Killing Them', original_language: 'en', vote_count: 2575 })]
    const store = async (id, title, tamil_audio = 'original') => {
      await db.insert(titles).values({ id, tmdb_id: Number(id.split('_').at(-1)), title, media_type: 'movie', tmdb_language: tamil_audio === 'original' ? 'ta' : 'en', release_date: '2001-05-01', poster_path: '/v.jpg' })
      await db.insert(languageClassifications).values({ id: `${id}-c`, title_id: id, tamil_audio, is_verified: true })
    }
    const pages = async () => {
      const all = []
      for (let skip = 0; skip < 60; skip += 20) all.push(...await search(`/catalog/movie/ta_search_movies/search=them&skip=${skip}.json`))
      return all
    }
    beforeAll(async () => { for (const [i, id] of OURS.entries()) await store(id, `The Mosque ${i}`) })
    afterAll(async () => {
      await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, OURS))
      await db.delete(titles).where(inArray(titles.id, OURS))
    })
    afterEach(async () => {
      await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, [STORED_THEM]))
      await db.delete(titles).where(inArray(titles.id, [STORED_THEM]))
    })

    it('comes first when a page of ours only holds the letters; a little known one stays at the end', async () => {
      tmdbClient.serverApiKey = 'server-key'
      spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([...OTHERS, THEM])
      const first = await search('/catalog/movie/ta_search_movies/search=them.json')
      expect(first.length).toBe(20)
      expect(first[0]).toBe('tmdb:998100')
      // every title exactly once across the pages
      const all = await pages()
      expect(all.length).toBe(28)
      expect(new Set(all).size).toBe(28)
      expect(all.slice(-2)).toEqual(['tmdb:998101', 'tmdb:998102'])
    })

    it('comes first too when it is one of ours, far down, and is there once', async () => {
      tmdbClient.serverApiKey = 'server-key'
      await store(STORED_THEM, 'Them', 'english_fallback')
      spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([{ ...THEM, id: 997250 }])
      const all = await pages()
      expect(all[0]).toBe('tmdb:997250')
      expect(all.length).toBe(26)
      expect(new Set(all).size).toBe(26)
    })

    it('comes first too when ours are few, and TMDB is asked no more than before', async () => {
      tmdbClient.serverApiKey = 'server-key'
      spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([{ ...THEM, title: 'Mosque 2' }])
      const take = vi.spyOn(rateLimiters.searchFallback, 'take')
      delete process.env.RATE_LIMIT_DISABLED
      // six of ours: The Mosque 2, and 20 to 24
      const ids = await search('/catalog/movie/ta_search_movies/search=mosque%202.json')
      process.env.RATE_LIMIT_DISABLED = 'true'
      expect(take).toHaveBeenCalledTimes(1) // one search, however much of TMDB's answer it uses
      take.mockRestore()
      expect(ids.length).toBe(7)
      expect(ids[0]).toBe('tmdb:998100')
      expect(spy).toHaveBeenCalledTimes(3) // its three pages, once
    })

    it('is not asked for when one of the first of ours has that name, or the words are a person’s name', async () => {
      tmdbClient.serverApiKey = 'server-key'
      spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([THEM])
      await store(STORED_THEM, 'Them')
      expect((await search('/catalog/movie/ta_search_movies/search=them.json'))[0]).toBe('tmdb:997250')
      expect(spy).not.toHaveBeenCalled()
      const whole = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'the mosque', {}, { upTo: 20 })
      const matches = vi.spyOn(CatalogEngine, 'searchCatalogMatches').mockResolvedValue({ ...whole, person: true })
      await search('/catalog/movie/ta_search_movies/search=them.json')
      matches.mockRestore()
      expect(spy).not.toHaveBeenCalled()
    })

    it('leaves our own results as they are when TMDB does not answer', async () => {
      tmdbClient.serverApiKey = 'server-key'
      spy = vi.spyOn(tmdbClient, 'searchMovie').mockRejectedValue(new Error('TMDB down'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect((await search('/catalog/movie/ta_search_movies/search=them.json')).length).toBe(20)
      warn.mockRestore()
    })
  })

  it('a stored title the preferences hide stays hidden', async () => {
    tmdbClient.serverApiKey = 'server-key'
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue(TMDB_RESULTS)
    await db.update(titles).set({ is_adult: true }).where(inArray(titles.id, [HIDDEN]))
    try {
      const token = encryptConfig(normalizeConfig({ rows: ['ta_latest'], prefs: { search: true, hide_adult: true } }), await getConfigSecret())
      const ids = await search(`/${token}/catalog/movie/ta_search_movies/search=kaveri.json`)
      expect(ids).not.toContain('tmdb:994002')
      expect(ids).toContain('tmdb:994004')
    } finally {
      await db.update(titles).set({ is_adult: null }).where(inArray(titles.id, [HIDDEN]))
    }
  })

  it('reads further TMDB pages while the page before was full', async () => {
    tmdbClient.serverApiKey = 'server-key'
    const page = (from) => Array.from({ length: 20 }, (_, i) => result(995000 + from + i, { original_language: 'en' }))
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockImplementation(async (query, { page: n }) => (n === 1 ? page(0) : n === 2 ? page(20).slice(0, 7) : []))
    const ids = await search('/catalog/movie/ta_search_movies/search=zzzz&skip=20.json')
    // the three pages are asked for together; page 3 doesn't count, page 2 not being full
    expect(spy.mock.calls.map(([, options]) => options.page)).toEqual([1, 2, 3])
    expect(ids).toEqual(page(20).slice(0, 7).map((item) => `tmdb:${item.id}`))
  })

  it('asks for every page at once: one wait, not two', async () => {
    tmdbClient.serverApiKey = 'server-key'
    const page = (from) => Array.from({ length: 20 }, (_, i) => result(997500 + from + i, { original_language: 'en' }))
    let release
    const firstPage = new Promise((resolve) => { release = resolve })
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockImplementation(async (query, { page: n }) => (n === 1 ? firstPage : page(n * 20)))
    const pending = search('/catalog/movie/ta_search_movies/search=wwww.json')
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3)) // before page 1 has answered
    release(page(0))
    expect(await pending).toEqual(page(0).map((item) => `tmdb:${item.id}`))
  })

  it('when page 1 fails the search gives our results only, whatever the other pages say', async () => {
    tmdbClient.serverApiKey = 'server-key'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockImplementation(async (query, { page: n }) => {
      if (n === 1) throw new Error('TMDB down')
      return Array.from({ length: 20 }, (_, i) => result(997700 + n * 20 + i, { original_language: 'en' }))
    })
    expect(await search('/catalog/movie/ta_search_movies/search=vvvv&skip=20.json')).toEqual([])
  })

  it('a page that is not needed may fail; when a needed one fails the pages before it are used, and asked again next time', async () => {
    tmdbClient.serverApiKey = 'server-key'
    const page = (from, n = 20) => Array.from({ length: n }, (_, i) => result(996000 + from + i, { original_language: 'en' }))
    spy = vi.spyOn(tmdbClient, 'searchMovie').mockImplementation(async (query, { page: n }) => {
      if (n === 1) return page(0)
      if (n === 2) return page(20, 5)
      throw new Error('TMDB down')
    })
    expect(await search('/catalog/movie/ta_search_movies/search=yyyy&skip=20.json')).toEqual(page(20, 5).map((item) => `tmdb:${item.id}`))
    clearSearchFallbackCache()
    spy.mockImplementation(async (query, { page: n }) => {
      if (n === 1) return page(0)
      throw new Error('TMDB down')
    })
    expect(await search('/catalog/movie/ta_search_movies/search=xxxx.json')).toEqual(page(0).map((item) => `tmdb:${item.id}`))
    // not kept: the next search asks TMDB again
    spy.mockClear()
    await search('/catalog/movie/ta_search_movies/search=xxxx.json')
    expect(spy).toHaveBeenCalledTimes(3)
  })
})

// Apps open a search result, a recommendation or a film from an actor's page by its IMDb id
describe('details of a title we do not store, asked by IMDb id', () => {
  const serverKey = tmdbClient.serverApiKey
  let find
  let details
  beforeAll(() => {
    process.env.RATE_LIMIT_DISABLED = 'true'
  })
  afterEach(() => {
    vi.restoreAllMocks()
    clearImdbLookups()
    tmdbClient.serverApiKey = serverKey
    delete process.env.REQUIRE_USER_KEYS
  })
  afterAll(() => {
    delete process.env.RATE_LIMIT_DISABLED
  })
  const stub = (found = { movie: 996001, tv: null }) => {
    find = vi.spyOn(tmdbClient, 'findByImdbId').mockResolvedValue(found)
    details = vi.spyOn(CatalogEngine, 'getTitleMeta').mockImplementation(async (id, type) => ({ id: 'tt9960010', type, name: `Fetched ${id}` }))
  }

  it('asks TMDB which title it is, then fetches it like any new title', async () => {
    tmdbClient.serverApiKey = 'server-key'
    stub()
    const res = await app.request('/meta/movie/tt9960010.json')
    expect(res.status).toBe(200)
    expect((await res.json()).meta.name).toBe('Fetched tmdb:996001')
    expect(find).toHaveBeenCalledWith('tt9960010')
    // remembered: opening it again does not ask TMDB again
    await app.request('/meta/movie/tt9960010.json')
    expect(find).toHaveBeenCalledTimes(1)
    expect(details).toHaveBeenCalledTimes(2)
  })

  it('an id of the other type, or one TMDB does not know, is left to other addons', async () => {
    tmdbClient.serverApiKey = 'server-key'
    stub()
    expect((await app.request('/meta/series/tt9960010.json')).status).toBe(404)
    find.mockResolvedValue({ movie: null, tv: null })
    expect((await app.request('/meta/movie/tt9960011.json')).status).toBe(404)
    // the miss is remembered too
    expect((await app.request('/meta/movie/tt9960011.json')).status).toBe(404)
    expect(find).toHaveBeenCalledTimes(2)
    expect(details).not.toHaveBeenCalled()
  })

  it('without a TMDB key, or when TMDB fails, the title is left to other addons', async () => {
    tmdbClient.serverApiKey = null
    stub()
    expect((await app.request('/meta/movie/tt9960010.json')).status).toBe(404)
    tmdbClient.serverApiKey = 'server-key'
    process.env.REQUIRE_USER_KEYS = 'true'
    expect((await app.request('/meta/movie/tt9960010.json')).status).toBe(404)
    expect(find).not.toHaveBeenCalled()
    delete process.env.REQUIRE_USER_KEYS
    find.mockRejectedValue(new Error('TMDB down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await app.request('/meta/movie/tt9960010.json')).status).toBe(404)
    // a failure is not remembered
    find.mockResolvedValue({ movie: 996001, tv: null })
    expect((await app.request('/meta/movie/tt9960010.json')).status).toBe(200)
  })

  it("an install link uses its own key on a server that requires users' keys", async () => {
    tmdbClient.serverApiKey = null
    process.env.REQUIRE_USER_KEYS = 'true'
    stub()
    const token = encryptConfig(normalizeConfig({ rows: ['ta_latest'], keys: { tmdb: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4' } }), await getConfigSecret())
    expect((await app.request(`/${token}/meta/movie/tt9960010.json`)).status).toBe(200)
    expect(find).toHaveBeenCalledTimes(1)
  })
})
