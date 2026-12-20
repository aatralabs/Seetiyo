// MDBList (list rows) and TMDB title logos. Ratings are left to the app: Nuvio fetches them
// itself from imdb_id, so Seetiyo sends no ratings.
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { inArray } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { normalizeConfig, encryptConfig, decryptConfig, ConfigError, listRowInfo, listRowId } from '../src/config/user-config.js'
import { parseListReference, getListInfo, getListPage, searchLists, MdblistError } from '../src/mdblist/client.js'
import { clearListRowCache, getListRowMetas } from '../src/mdblist/list-rows.js'
import { pickLogo } from '../src/tmdb/client.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { titleCache, tmdbClient } from '../src/tmdb/service.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'

const MDB_KEY = 'abc123def456ghi789'
const SECRET = 'a-test-secret-that-is-long-enough-123'
const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = (res) => res.json()

// Routes fetch calls to api.mdblist.com through `handler(url, init)`; anything else fails the test
function mockMdblist(handler) {
  const calls = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    const url = new URL(String(input))
    if (url.hostname !== 'api.mdblist.com') throw new Error(`unexpected fetch ${url.hostname}`)
    calls.push({ url, init })
    const { status = 200, body = {} } = (await handler(url, init)) || {}
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  })
  return calls
}

describe('MDBList client', () => {
  afterEach(() => vi.restoreAllMocks())

  it('understands list links', () => {
    expect(parseListReference('https://mdblist.com/lists/garycrawfordgc/tamil-movies')).toEqual({ username: 'garycrawfordgc', slug: 'tamil-movies' })
    expect(parseListReference('mdblist.com/lists/someone/best-of/?sort=rank')).toEqual({ username: 'someone', slug: 'best-of' })
    expect(parseListReference('12345')).toEqual({ id: 12345 })
    expect(parseListReference('https://example.com/lists/a/b')).toBe(null)
    expect(parseListReference('https://mdblist.com/movie/tt123')).toBe(null)
  })

  it('keeps the key out of error messages', async () => {
    mockMdblist(() => ({ status: 401 }))
    const error = await getListInfo({ id: 1 }, MDB_KEY).catch((e) => e)
    expect(error).toBeInstanceOf(MdblistError)
    expect(error.isKeyRejected).toBe(true)
    expect(error.message).not.toContain(MDB_KEY)
  })

  it('reads list items in either response shape', async () => {
    mockMdblist(() => ({ body: [
      { id: 101, ids: { tmdb: 101 }, mediatype: 'movie', title: 'A', release_year: 2020, poster: 'https://image.tmdb.org/t/p/w200/a.jpg', genres: ['action', 'sci-fi'] },
      { id: 202, mediatype: 'show', title: 'B', poster: '/b.jpg' },
      { id: 303, mediatype: 'person' },
    ] }))
    expect((await getListPage(5, MDB_KEY)).items).toEqual([
      { tmdbId: 101, type: 'movie', title: 'A', year: 2020, poster: 'https://image.tmdb.org/t/p/w500/a.jpg', description: null, genres: ['Action', 'Sci-fi'] },
      { tmdbId: 202, type: 'series', title: 'B', year: null, poster: 'https://image.tmdb.org/t/p/w500/b.jpg', description: null, genres: [] },
    ])
    vi.restoreAllMocks()
    mockMdblist(() => ({ body: { movies: [{ id: 1, mediatype: 'movie', title: 'M' }], shows: [{ id: 2, mediatype: 'show', title: 'S' }] } }))
    expect((await getListPage(5, MDB_KEY)).items.map((item) => item.type)).toEqual(['movie', 'series'])
  })
})

describe('TMDB logos', () => {
  it('Tamil originals prefer a Tamil logo, other titles an English one', () => {
    const logos = [{ iso_639_1: 'en', file_path: '/en.png', vote_average: 5 }, { iso_639_1: 'ta', file_path: '/ta.png', vote_average: 1 }, { iso_639_1: null, file_path: '/x.png' }]
    expect(pickLogo(logos, 'ta')).toBe('/ta.png')
    expect(pickLogo(logos, 'en')).toBe('/en.png')
    expect(pickLogo([], 'ta')).toBe('')
  })
})

describe('Settings with MDBList', () => {
  it('keeps the MDBList key and list rows through the install link', () => {
    const config = normalizeConfig({ keys: { mdblist: MDB_KEY }, rows: ['ta_latest', { id: 'mdbl_x_42', name: 'Family picks' }, 'mdbl_m_7'] })
    expect(config.rows).toEqual([{ id: 'ta_latest', name: null }, { id: 'mdbl_x_42', name: 'Family picks' }, { id: 'mdbl_m_7', name: 'MDBList list 7' }])
    expect(decryptConfig(encryptConfig(config, SECRET), SECRET)).toEqual(config)
    expect(listRowInfo('mdbl_s_9')).toEqual({ listId: 9, kind: 'series', type: 'series' })
    expect(listRowInfo('mdbl_x_9').type).toBe('movie')
    expect(listRowId(9, 'mixed')).toBe('mdbl_x_9')
    expect(() => normalizeConfig({ keys: { mdblist: 'bad key!' }, rows: ['ta_latest'] })).toThrow(ConfigError)
    expect(() => normalizeConfig({ rows: Array.from({ length: 11 }, (_, i) => `mdbl_m_${i + 1}`) })).toThrow('At most 10')
  })
})

describe('MDBList in the addon', () => {
  const ids = ['movie_tmdb_770001', 'movie_tmdb_770002', 'tv_tmdb_770003']

  beforeAll(async () => {
    await db.insert(titles).values([
      { id: ids[0], tmdb_id: 770001, title: 'Loved Classic', media_type: 'movie', tmdb_language: 'ta', release_date: '1995-01-01', vote_average: 6.0, vote_count: 100, poster_path: '/p1.jpg', logo_path: '/logo1.png' },
      { id: ids[1], tmdb_id: 770002, title: 'Overrated Classic', media_type: 'movie', tmdb_language: 'ta', release_date: '1990-01-01', vote_average: 7.5, vote_count: 100, poster_path: '/p2.jpg', logo_path: '' },
      { id: ids[2], tmdb_id: 770003, title: 'Stored Series', media_type: 'tv', tmdb_language: 'ta', release_date: '2015-01-01', vote_average: 7, poster_path: '/p3.jpg', logo_path: '' },
    ]).onConflictDoNothing()
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true }))).onConflictDoNothing()
    await db.insert(catalogResults).values(ids.slice(0, 2).map((id, i) => ({ id: `mdb_${id}`, catalog_id: 'ta_classics', title_id: id, position: i + 1 }))).onConflictDoNothing()
  })

  beforeEach(() => {
    titleCache.clear?.()
    clearListRowCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearManifestCache()
  })

  afterAll(async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  })

  async function createLink(settings) {
    const res = await post('/api/config', { settings })
    const body = await json(res)
    expect(res.status, body.error).toBe(200)
    return new URL(body.manifest_url).pathname.replace('/manifest.json', '')
  }

  it('sends no ratings and calls MDBList only for list rows, even with a key', async () => {
    const calls = mockMdblist((url) => (url.pathname === '/user' ? { body: { username: 'amma' } } : { body: [] }))
    const base = await createLink({ keys: { mdblist: MDB_KEY }, rows: ['ta_classics'] })
    const metas = (await json(await app.request(`${base}/catalog/movie/ta_classics.json`))).metas
    expect(metas.filter((meta) => meta.imdbRating)).toEqual([])
    const meta = (await json(await app.request(`${base}/meta/movie/tmdb:770001.json`))).meta
    expect(meta.imdbRating).toBeUndefined()
    expect(meta.logo).toBe('https://image.tmdb.org/t/p/w500/logo1.png')
    expect(calls.filter((call) => call.url.pathname !== '/user')).toEqual([])
  })

  it('the minimum rating uses TMDB; rows carry logos', async () => {
    const metas = await CatalogEngine.getCatalogResults('ta_classics', 50)
    expect(metas.find((meta) => meta.id === 'tmdb:770001').logo).toBe('https://image.tmdb.org/t/p/w500/logo1.png')
    expect(metas.find((meta) => meta.id === 'tmdb:770002').logo).toBeUndefined()

    const names = (await CatalogEngine.getCatalogResults('ta_classics', 50, 1, null, { min_rating: 7 })).map((meta) => meta.name)
    expect(names).not.toContain('Loved Classic') // TMDB 6.0
    expect(names).toContain('Overrated Classic') // TMDB 7.5
  })

  it('titles are served under their IMDb id when known, so Nuvio finds their ratings', async () => {
    await db.update(titles).set({ imdb_id: 'tt7700010' }).where(inArray(titles.id, [ids[0]]))
    await db.update(titles).set({ imdb_id: 'not-an-id' }).where(inArray(titles.id, [ids[1]]))
    try {
      const meta = (await json(await app.request('/meta/movie/tmdb:770001.json'))).meta
      expect(meta.imdb_id).toBe('tt7700010')
      expect(meta.id).toBe('tt7700010')
      const metas = (await json(await app.request('/catalog/movie/ta_classics.json'))).metas
      expect(metas.find((m) => m.id === 'tt7700010').imdb_id).toBe('tt7700010')
      // no valid IMDb id: tmdb:<id>
      expect(metas.find((m) => m.id === 'tmdb:770002').imdb_id).toBeUndefined()
      // details answer to both ids; an IMDb id we don't store, or of the other type, is left to other addons
      expect((await json(await app.request('/meta/movie/tt7700010.json'))).meta.name).toBe('Loved Classic')
      expect((await app.request('/meta/movie/tt9999999.json')).status).toBe(404)
      expect((await app.request('/meta/series/tt7700010.json')).status).toBe(404)
      const manifest = await json(await app.request('/manifest.json'))
      expect(manifest.resources.find((r) => r.name === 'meta').idPrefixes).toEqual(['tt', 'tmdb:'])
    } finally {
      await db.update(titles).set({ imdb_id: null }).where(inArray(titles.id, ids.slice(0, 2)))
    }
  })

  it('adds a list from its link, shows it as a row and serves its items', async () => {
    mockMdblist((url) => {
      if (url.pathname === '/user') return { body: { username: 'amma' } }
      if (url.pathname === '/lists/amma/family-night') return { body: [{ id: 4242, name: 'Family night', mediatype: '', items: 3 }] }
      if (url.pathname === '/lists/4242/items') {
        return { body: [
          { id: 770001, ids: { tmdb: 770001 }, mediatype: 'movie', title: 'Loved Classic (MDBList name)' },
          { id: 990001, ids: { tmdb: 990001 }, mediatype: 'movie', title: 'Not Stored', release_year: 2021, poster: 'https://img/ns.jpg' },
          { id: 770003, ids: { tmdb: 770003 }, mediatype: 'show', title: 'Stored Series' },
        ] }
      }
      return { status: 404 }
    })
    const added = await json(await post('/api/config/mdblist-list', { url: 'https://mdblist.com/lists/amma/family-night', mdblist_key: MDB_KEY }))
    expect(added).toMatchObject({ id: 'mdbl_x_4242', name: 'Family night', kind: 'mixed', items: 3 })

    const base = await createLink({ keys: { mdblist: MDB_KEY }, rows: [{ id: added.id, name: added.name }, 'ta_classics'], prefs: { search: false, browse: false, hide_adult: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    expect(manifest.catalogs.map((c) => [c.id, c.type, c.name])).toEqual([
      ['mdbl_x_4242', 'movie', 'Family night'],
      ['ta_classics', 'movie', 'Tamil Classics'],
    ])
    expect(manifest.catalogs[0].extra).toEqual([{ name: 'skip', isRequired: false }])

    const listUrl = `${base}/catalog/movie/${manifest.catalogs[0].id}.json`
    const metas = (await json(await app.request(listUrl))).metas
    expect(metas.map((m) => [m.id, m.type, m.name])).toEqual([
      ['tmdb:770001', 'movie', 'Loved Classic'], // stored: our data
      ['tmdb:990001', 'movie', 'Not Stored'], // not stored: MDBList's data
      ['tmdb:770003', 'series', 'Stored Series'],
    ])
    expect(metas[1]).toMatchObject({ poster: 'https://img/ns.jpg', releaseInfo: '2021' })
    // wrong type, or a list that is not in this link: not found
    expect((await app.request(`${base}/catalog/series/${manifest.catalogs[0].id}.json`)).status).toBe(404)
    expect((await app.request(`${base}/catalog/movie/mdbl_x_999.json`)).status).toBe(404)
  })

  it('searches public lists by name and offers them as rows', async () => {
    const calls = mockMdblist((url) => {
      if (url.pathname === '/user') return { body: { username: 'amma' } }
      if (url.pathname !== '/lists/search') return { status: 404 }
      return { body: [
        { id: 51, name: 'Tamil Movies 2026', user_name: 'amma', mediatype: 'movie', items: 120, likes: 40, description: ' New Tamil films ' },
        { id: 52, name: 'Tamil Web Series', user_name: 'appa', mediatype: 'show', items: 30, likes: 0, description: '' },
        { id: 53, name: 'Mixed bag', user_name: 'kid', mediatype: '', items: null },
        { id: 54, name: 'Secret', mediatype: 'movie', private: true },
        { name: 'No id' },
      ] }
    })
    expect(await searchLists('tamil', MDB_KEY)).toEqual([
      { id: 51, name: 'Tamil Movies 2026', kind: 'movie', items: 120, user: 'amma', likes: 40, description: 'New Tamil films' },
      { id: 52, name: 'Tamil Web Series', kind: 'series', items: 30, user: 'appa', likes: 0, description: null },
      { id: 53, name: 'Mixed bag', kind: 'mixed', items: null, user: 'kid', likes: 0, description: null },
    ])
    expect(calls[0].url.searchParams.get('query')).toBe('tamil')

    const found = await json(await post('/api/config/mdblist-search', { query: ' tamil ', mdblist_key: MDB_KEY }))
    expect(found.results.map((list) => [list.id, list.name, list.kind])).toEqual([
      ['mdbl_m_51', 'Tamil Movies 2026', 'movie'],
      ['mdbl_s_52', 'Tamil Web Series', 'series'],
      ['mdbl_x_53', 'Mixed bag', 'mixed'],
    ])
    // a found list is added like a pasted one: the row id is all the link needs
    const base = await createLink({ keys: { mdblist: MDB_KEY }, rows: [{ id: 'mdbl_s_52', name: 'Tamil Web Series' }], prefs: { search: false, browse: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    expect(manifest.catalogs.map((c) => [c.id, c.type])).toEqual([['mdbl_s_52', 'series']])
  })

  it('list search needs a key and 2 to 100 characters, and reports MDBList problems', async () => {
    const calls = mockMdblist(() => ({ status: 429 }))
    expect((await post('/api/config/mdblist-search', { query: 'tamil' })).status).toBe(400)
    expect((await post('/api/config/mdblist-search', { query: 't', mdblist_key: MDB_KEY })).status).toBe(400)
    expect((await post('/api/config/mdblist-search', { query: 'x'.repeat(101), mdblist_key: MDB_KEY })).status).toBe(400)
    expect(calls).toHaveLength(0)
    const limited = await post('/api/config/mdblist-search', { query: 'tamil', mdblist_key: MDB_KEY })
    expect(limited.status).toBe(429)
    expect((await json(limited)).error).toMatch(/daily limit/)
  })

  it('list rows follow the install link preferences (adult, unreleased, rating, year)', async () => {
    await db.update(titles).set({ is_adult: true }).where(inArray(titles.id, [ids[1]]))
    try {
      const nextYear = new Date().getFullYear() + 1
      mockMdblist((url) => {
        if (url.pathname === '/user') return { body: { username: 'amma' } }
        if (url.pathname === '/lists/77/items') {
          return { body: [
            { id: 770001, ids: { tmdb: 770001 }, mediatype: 'movie', title: 'Loved Classic' }, // stored, 1995, 6.0
            { id: 770002, ids: { tmdb: 770002 }, mediatype: 'movie', title: 'Overrated Classic' }, // stored, adult
            { id: 990002, ids: { tmdb: 990002 }, mediatype: 'movie', title: 'Coming Soon', release_year: nextYear },
            { id: 990003, ids: { tmdb: 990003 }, mediatype: 'movie', title: 'Old Unstored', release_year: 2001 },
          ] }
        }
        return { status: 404 }
      })
      const names = async (prefs) => {
        clearListRowCache()
        const base = await createLink({ keys: { mdblist: MDB_KEY }, rows: [{ id: 'mdbl_m_77', name: 'Picks' }], prefs: { search: false, hide_upcoming: false, hide_adult: false, ...prefs } })
        const manifest = await json(await app.request(`${base}/manifest.json`))
        const row = manifest.catalogs.find((catalog) => catalog.id.startsWith('mdbl_m_77'))
        return (await json(await app.request(`${base}/catalog/movie/${row.id}.json`))).metas.map((m) => m.name)
      }
      // titles not in the database are checked on TMDB under "Hide adult titles": 990002 is adult there
      const tmdbLookups = vi.spyOn(tmdbClient, 'getMovieDetails').mockImplementation(async (id) => ({ id, is_adult: id === 990002 }))
      expect(await names({})).toEqual(['Loved Classic', 'Overrated Classic', 'Coming Soon', 'Old Unstored'])
      expect(tmdbLookups).not.toHaveBeenCalled()
      expect(await names({ hide_adult: true })).toEqual(['Loved Classic', 'Old Unstored'])
      expect(tmdbLookups.mock.calls.map(([id]) => id).sort()).toEqual([990002, 990003])
      // TMDB's answers are remembered: showing the row again asks TMDB nothing
      await getListRowMetas({ listId: 77, kind: 'movie', key: MDB_KEY, prefs: { hide_adult: true } })
      expect(tmdbLookups).toHaveBeenCalledTimes(2)
      // a title TMDB can't be asked about is left out until it can
      tmdbLookups.mockRejectedValue(new Error('TMDB down'))
      expect(await names({ hide_adult: true })).toEqual(['Loved Classic'])
      tmdbLookups.mockRestore()
      expect(await names({ hide_upcoming: true })).toEqual(['Loved Classic', 'Overrated Classic', 'Old Unstored'])
      // and that is the default for a link that does not say
      expect(await names({ hide_upcoming: undefined })).toEqual(['Loved Classic', 'Overrated Classic', 'Old Unstored'])
      // titles not in the database have no rating here, so a minimum rating leaves them in
      expect(await names({ min_rating: 7 })).toEqual(['Overrated Classic', 'Coming Soon', 'Old Unstored'])
      expect(await names({ min_year: 2000 })).toEqual(['Coming Soon', 'Old Unstored'])
    } finally {
      await db.update(titles).set({ is_adult: null }).where(inArray(titles.id, [ids[1]]))
    }
  })

  // An app asks for "the next titles after the N it was given". A row of films from a list
  // of films and series is given fewer than the list holds, so N counts titles, not list entries.
  it('pages through a filtered list without repeating or losing a title', async () => {
    const entries = Array.from({ length: 250 }, (_, i) => ({ id: 880000 + i, ids: { tmdb: 880000 + i }, mediatype: i % 2 ? 'show' : 'movie', title: `Entry ${i}` }))
    const calls = mockMdblist((url) => {
      if (url.pathname !== '/lists/88/items') return { status: 404 }
      const offset = Number(url.searchParams.get('offset'))
      return { body: entries.slice(offset, offset + Number(url.searchParams.get('limit'))) }
    })
    const page = async (skip) => (await getListRowMetas({ listId: 88, kind: 'movie', key: MDB_KEY, skip })).map((m) => m.name)
    const films = entries.filter((entry) => entry.mediatype === 'movie').map((entry) => entry.title)

    const first = await page(0)
    expect(first).toEqual(films.slice(0, 100))
    const second = await page(first.length)
    expect(second).toEqual(films.slice(100))
    expect(await page(first.length + second.length)).toEqual([])
    // the list was read in whole pages, each one once (they are cached)
    expect(calls.map(({ url }) => Number(url.searchParams.get('offset')))).toEqual([0, 100, 200])
  })

  // Cloudflare's free plan allows 50 outside fetches a request (FETCHES_PER_REQUEST there)
  it('keeps to its fetches a request: titles not checked yet come on a later answer', async () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({ id: 882000 + i, ids: { tmdb: 882000 + i }, mediatype: 'movie', title: `Unstored ${i}` }))
    mockMdblist(() => ({ body: entries }))
    const lookups = vi.spyOn(tmdbClient, 'getMovieDetails').mockImplementation(async (id) => ({ id, is_adult: false }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.LIST_ROW_FETCHES = '4'
    try {
      const names = async () => (await getListRowMetas({ listId: 90, kind: 'movie', key: MDB_KEY, prefs: { hide_adult: true } })).map((m) => m.name)
      // one fetch for the list's page, three TMDB checks
      expect(await names()).toEqual(['Unstored 0', 'Unstored 1', 'Unstored 2'])
      expect(lookups).toHaveBeenCalledTimes(3)
      // the page is cached and those answers remembered: the next answer checks the rest
      expect(await names()).toEqual(entries.map((entry) => entry.title))
      expect(lookups).toHaveBeenCalledTimes(6)
    } finally {
      delete process.env.LIST_ROW_FETCHES
    }
  })

  it('a list that MDBList stops serving part-way shows what was read', async () => {
    const entries = Array.from({ length: 150 }, (_, i) => ({ id: 881000 + i, ids: { tmdb: 881000 + i }, mediatype: 'movie', title: `Entry ${i}` }))
    mockMdblist((url) => {
      const offset = Number(url.searchParams.get('offset'))
      return offset === 0 ? { body: entries.slice(0, 100) } : { status: 429 }
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const metas = await getListRowMetas({ listId: 89, kind: 'mixed', key: MDB_KEY, skip: 60 })
    expect(metas.map((m) => m.name)).toEqual(entries.slice(60, 100).map((entry) => entry.title))
  })

  it('list rows need an MDBList key; a rejected key gives an empty row, not an error', async () => {
    const res = await post('/api/config', { settings: { rows: ['mdbl_m_5'] } })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain('MDBList')

    mockMdblist((url) => (url.pathname === '/user' ? { body: { username: 'amma' } } : { status: 401 }))
    const base = await createLink({ keys: { mdblist: MDB_KEY }, rows: ['mdbl_m_5'] })
    const res2 = await app.request(`${base}/catalog/movie/mdbl_m_5.json`)
    expect(res2.status).toBe(200)
    expect((await json(res2)).metas).toEqual([])
  })

  it('checks an MDBList key on the configure page', async () => {
    mockMdblist(() => ({ body: { username: 'amma', rate_limit_remaining: 990 } }))
    expect(await json(await post('/api/config/test-mdblist', { mdblist_key: MDB_KEY }))).toEqual({ valid: true, username: 'amma', remaining: 990 })
    vi.restoreAllMocks()
    mockMdblist(() => ({ status: 403 }))
    const res = await post('/api/config/test-mdblist', { mdblist_key: MDB_KEY })
    expect(res.status).toBe(400)
    expect((await json(res)).valid).toBe(false)
  })
})
