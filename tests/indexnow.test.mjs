// Telling search engines what changed, by IndexNow (src/api/search-engines.js): what is sent, when,
// what happens when they don't take it, and the servers that never send anything
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import app from '../src/api/index.js'
import { tellSearchEngines } from '../src/api/search-engines.js'
import { db } from '../src/db/index.js'
import { appSettings, dubDetections, streamingProviders, titles, titleStreaming } from '../src/db/schema.js'
import { forgetDerivedValues } from '../src/db/derived.js'
import { isoDate, isoDateInDays } from '../src/helpers.js'

const BASE = 'https://seetiyo.example.org'
const SETTINGS = ['indexnow', 'indexnow_key']
const MAIN = ['/', '/new', '/dub-check', '/configure', '/collections', '/help']
// Zulu films, ten to begin with: just enough for a list of their own
const FIRST = Array.from({ length: 10 }, (_, i) => 997001 + i)
const [ADDED, GUESS] = [997021, 997022]
const ALL = [...FIRST, ADDED, GUESS]
const id = (n) => `movie_tmdb_${n}`
const quiet = { log() {}, warn() {} }

async function addDub(n, signals = { original_language: 'zu', listed_dub: true }) {
  await db.insert(titles).values({ id: id(n), tmdb_id: n, title: `Vuyzo ${n}`, media_type: 'movie', tmdb_language: 'zu', release_date: '2021-05-01', is_adult: false, genres: '["Drama"]', poster_path: `/p${n}.jpg`, popularity: 5 })
  await db.insert(dubDetections).values({ id: id(n), tmdb_id: n, media_type: 'movie', score: 0.99, signals, model_version: 'test' })
}
async function removeDub(...ids) {
  await db.delete(titleStreaming).where(inArray(titleStreaming.title_id, ids.map(id)))
  await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, ids))
  await db.delete(titles).where(inArray(titles.tmdb_id, ids))
}

// IndexNow, as far as this server sees it: what it was sent, and how it answers
const engine = (status = 200) => vi.fn(async () => new Response(null, { status }))
const sentTo = (fetchImpl, call = 0) => JSON.parse(fetchImpl.mock.calls[call][1].body)
const pathsOf = (body) => body.urlList.map((url) => url.slice(BASE.length))
const tell = (at, fetchImpl) => tellSearchEngines({ now: new Date(at), fetchImpl, log: quiet })

beforeEach(async () => {
  await removeDub(...ALL)
  await db.delete(appSettings).where(inArray(appSettings.key, SETTINGS))
  for (const n of FIRST) await addDub(n)
  await forgetDerivedValues()
  vi.stubEnv('SEARCH_INDEXING', 'on')
  vi.stubEnv('PUBLIC_URL', `${BASE}/`)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeDub(...ALL)
  await db.delete(streamingProviders).where(eq(streamingProviders.id, 8))
  await db.delete(appSettings).where(inArray(appSettings.key, SETTINGS))
  await forgetDerivedValues()
})

describe('telling search engines what changed', () => {
  it('begins with the main pages and the lists, and leaves the older dubs to the sitemap', async () => {
    const fetchImpl = engine()
    expect(await tell('2027-01-01T09:30:00Z', fetchImpl)).toBe(7)
    const [address, request] = fetchImpl.mock.calls[0]
    expect(address).toBe('https://api.indexnow.org/indexnow')
    expect(request.method).toBe('POST')
    expect(request.headers['Content-Type']).toBe('application/json; charset=utf-8')
    const body = sentTo(fetchImpl)
    expect(body.host).toBe('seetiyo.example.org')
    expect(body.key).toMatch(/^[0-9a-f]{32}$/)
    expect(body.keyLocation).toBe(`${BASE}/${body.key}.txt`)
    expect(pathsOf(body)).toEqual([...MAIN, '/dub-check/zulu-films'])
    // everything sent is a page the sitemap names
    const sitemap = await (await app.request('/sitemap.xml')).text()
    for (const url of body.urlList) expect(sitemap).toContain(`<loc>${url}</loc>`)
  })

  it('then sends only what came, what went and the pages that show it, two hours after an update', async () => {
    const fetchImpl = engine()
    await tell('2027-01-01T09:30:00Z', fetchImpl)
    await addDub(ADDED)
    await addDub(GUESS, { original_language: 'zu', genres: ['Drama'], tamil_overview: true }) // an estimate: never a page to list
    await removeDub(FIRST[0], FIRST[1])
    await forgetDerivedValues()

    // the update of 12:00 may still be running until 14:00
    for (const at of ['2027-01-01T10:30:00Z', '2027-01-01T13:30:00Z']) expect(await tell(at, fetchImpl), at).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    expect(await tell('2027-01-01T14:30:00Z', fetchImpl)).toBe(4)
    // nine are left: too few for a list, so its page is gone too
    expect(pathsOf(sentTo(fetchImpl, 1)).sort()).toEqual(['/dub-check/film/997001', '/dub-check/film/997002', '/dub-check/film/997021', '/dub-check/zulu-films'])
    expect(sentTo(fetchImpl, 1).key).toBe(sentTo(fetchImpl, 0).key)

    // told once: nothing more until something changes
    for (const at of ['2027-01-01T15:30:00Z', '2027-01-02T02:30:00Z']) expect(await tell(at, fetchImpl), at).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('sends the pages of new releases when a title reached a streaming service', async () => {
    const fetchImpl = engine()
    await tell('2027-01-01T09:30:00Z', fetchImpl)
    await db.insert(streamingProviders).values({ id: 8, name: 'Netflix', logo_path: '/n.png' }).onConflictDoNothing()
    await db.update(titles).set({ release_date: isoDateInDays(-40) }).where(eq(titles.tmdb_id, FIRST[2]))
    await db.insert(titleStreaming).values({ title_id: id(FIRST[2]), providers: { IN: { 8: { kinds: ['flatrate'], since: isoDate() } } }, streaming_since: { IN: isoDate() }, digital_dates: {} })
    await forgetDerivedValues()
    await tell('2027-01-01T14:30:00Z', fetchImpl)
    expect(pathsOf(sentTo(fetchImpl, 1))).toEqual(['/new', '/dub-check'])
  })

  it('tries again an hour later when they could not be reached, with everything still to say', async () => {
    const away = vi.fn(async () => { throw new Error('fetch failed') })
    for (const [at, fetchImpl] of [['2027-01-01T09:30:00Z', away], ['2027-01-01T10:30:00Z', engine(503)]]) expect(await tell(at, fetchImpl), at).toBe(0)
    const fetchImpl = engine(202) // taken, the key still to be looked at
    expect(await tell('2027-01-01T11:30:00Z', fetchImpl)).toBe(7)
    expect(await tell('2027-01-01T12:30:00Z', fetchImpl)).toBe(0)
  })

  it('waits for the next time when they refused, and forgets nothing meanwhile', async () => {
    const fetchImpl = engine()
    await tell('2027-01-01T09:30:00Z', fetchImpl)
    await addDub(ADDED)
    await forgetDerivedValues()
    const busy = engine(429)
    for (const at of ['2027-01-01T14:30:00Z', '2027-01-01T15:30:00Z']) expect(await tell(at, busy), at).toBe(0)
    expect(busy).toHaveBeenCalledTimes(1)
    await tell('2027-01-02T02:30:00Z', fetchImpl)
    expect(pathsOf(sentTo(fetchImpl, 1)).sort()).toEqual(['/dub-check/film/997021', '/dub-check/zulu-films'])
  })

  it('refused at the very first, begins again the next time', async () => {
    expect(await tell('2027-01-01T09:30:00Z', engine(403))).toBe(0)
    const fetchImpl = engine()
    expect(await tell('2027-01-01T10:30:00Z', fetchImpl)).toBe(0)
    expect(await tell('2027-01-01T14:30:00Z', fetchImpl)).toBe(7)
  })

  it('begins anew at a new address', async () => {
    const fetchImpl = engine()
    await tell('2027-01-01T09:30:00Z', fetchImpl)
    vi.stubEnv('PUBLIC_URL', 'https://seetiyo.example.net')
    expect(await tell('2027-01-01T10:30:00Z', fetchImpl)).toBe(7)
    expect(sentTo(fetchImpl, 1).host).toBe('seetiyo.example.net')
  })

  it('never stops the server, whatever goes wrong', async () => {
    const execute = vi.spyOn(db, 'select').mockImplementation(() => { throw new Error('the database is away') })
    expect(await tell('2027-01-01T09:30:00Z', engine())).toBe(0)
    execute.mockRestore()
  })
})

describe('a server that says nothing', () => {
  it.each([
    ['keeps out of search', { SEARCH_INDEXING: '' }],
    ['has turned it off', { INDEXNOW: 'off' }],
    ['has no address of its own', { PUBLIC_URL: '' }],
    ['is on this computer', { PUBLIC_URL: 'https://localhost:3000' }],
    ['has no https address', { PUBLIC_URL: 'http://192.168.1.5:3000' }],
    ['has an address that is none', { PUBLIC_URL: 'seetiyo' }],
  ])('%s', async (_why, settings) => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value)
    const fetchImpl = engine()
    expect(await tell('2027-01-01T09:30:00Z', fetchImpl)).toBe(0)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await db.select().from(appSettings).where(inArray(appSettings.key, SETTINGS))).toEqual([])
    expect((await app.request(`/${'a'.repeat(32)}.txt`)).status).toBe(404)
  })
})

describe('the key file, which proves the pages are this server’s', () => {
  it('holds the key at its own address, and no other name is answered', async () => {
    const fetchImpl = engine()
    await tell('2027-01-01T09:30:00Z', fetchImpl)
    const { key } = sentTo(fetchImpl)
    const file = await app.request(`/${key}.txt`)
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toMatch(/^text\/plain/)
    expect(await file.text()).toBe(key)
    for (const other of ['a'.repeat(32), key.slice(1), key.toUpperCase()].filter((name) => name !== key)) expect((await app.request(`/${other}.txt`)).status, other).toBe(404)
    // it never says what else the server keeps under that name
    vi.stubEnv('INDEXNOW', 'off')
    expect((await app.request(`/${key}.txt`)).status).toBe(404)
  })
})
