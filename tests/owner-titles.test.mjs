// The library on the owner page (src/api/owner-titles.js) and the owner's corrections
// (src/db/corrections.js): what each does, that updates respect it, and that it can be taken back
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, inArray, like, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import app from '../src/api/index.js'
import { catalogResults, corrections, dubChanges, dubDetections, remakeChecks, remakeLinks, titles } from '../src/db/schema.js'
import { forgetCorrections } from '../src/db/corrections.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { searchFallbackMetas } from '../src/catalog/search-fallback.js'
import { applyDubCorrections, detectTitleDub } from '../src/language/dub-detector.js'
import { scoreDubSignals } from '../src/language/dub-signals.js'
import { languageName } from '../src/language/remake-links.js'
import { saveRemakeLinks } from '../src/language/remake-job.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'
import { setRuntime } from '../src/runtime.js'

const OWNER = 'a-long-owner-code-for-tests'
const [DUB, LOW, NEW, TAMIL] = [995001, 995002, 995003, 995004]
const id = (n) => `movie_tmdb_${n}`
const all = [DUB, LOW, NEW, TAMIL].map(id)
const FILM = {
  original_language: 'te', release_year: 2021, vote_count: 900, revenue_usd: 40_000_000, genres: ['Action'], translation_count: 20,
  release_country_count: 12, india_theatrical: true, india_other_language_release: true, tamil_title: true, tamil_overview: true, adult: false, wikipedia_checked: '2026-01-01',
}
const WEAK = { ...FILM, vote_count: 0, revenue_usd: 0, genres: ['Drama'], tamil_title: false, tamil_overview: false, release_country_count: 1, translation_count: 1 }

const post = async (path, body) => {
  const res = await app.request(`/api/owner/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: OWNER, ...body }) })
  return { status: res.status, data: await res.json() }
}
const correct = (body) => post('corrections', body)
const open = async (n) => (await post('titles', { id: id(n) })).data
const line = async (n) => (await CatalogEngine.getTitleMeta(`tmdb:${n}`, 'movie'))?.description ?? null
const cleanup = async () => {
  await db.delete(corrections).where(sql`${corrections.title_id} LIKE 'movie_tmdb_9950%'`)
  await db.delete(dubChanges).where(inArray(dubChanges.title_id, all))
  await db.delete(dubDetections).where(inArray(dubDetections.id, all))
  await db.delete(remakeLinks).where(inArray(remakeLinks.original_tmdb_id, [DUB, LOW]))
  await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, [DUB, LOW, TAMIL]))
  await db.delete(titles).where(inArray(titles.id, all))
  forgetCorrections()
  for (const n of [DUB, LOW, NEW, TAMIL]) TMDBService.forgetTitle('movie', n)
}
const film = (n, extra = {}) => ({ id: id(n), tmdb_id: n, title: `Vyfilm ${n}`, media_type: 'movie', tmdb_language: 'te', release_date: '2021-05-01', is_adult: false, genres: '["Action"]', updated_at: new Date(), ...extra })
const check = (n, signals) => ({ id: id(n), tmdb_id: n, media_type: 'movie', score: scoreDubSignals(signals), signals, model_version: 'test' })
let purged = []

beforeEach(async () => {
  process.env.OWNER_CODE = OWNER
  await cleanup()
  await db.insert(titles).values([film(DUB), film(LOW), film(NEW, { tmdb_language: 'hi', release_date: '2020-02-02' }), film(TAMIL, { tmdb_language: 'ta' })])
  await db.insert(dubDetections).values([check(DUB, FILM), check(LOW, WEAK)])
  vi.spyOn(TMDBService, 'getDetailsExtras').mockResolvedValue(null)
  purged = []
  setRuntime({ purgeTags: async (tags) => { purged.push(tags) } })
})
afterEach(() => {
  vi.restoreAllMocks()
  setRuntime({ purgeTags: async () => {} })
  delete process.env.OWNER_CODE
})
afterAll(cleanup)

it('names a remake’s language however it is stored', () => {
  expect(['Bangla', 'tamil', 'ta', 'Hindi/Bangla', null].map(languageName)).toEqual(['Bengali', 'Tamil', 'Tamil', 'Hindi/Bengali', null])
})

describe('the library on the owner page', () => {
  it('needs the owner code', async () => {
    for (const path of ['titles', 'corrections']) expect((await post(path, { code: 'not-the-code-at-all' })).status).toBe(403)
  })

  it('a dub a named source states, or with Tamil audio on a service, is one of its own kind', async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.id, all))
    await db.insert(dubDetections).values([check(DUB, { ...WEAK, stated_dub: 'DubDB' }), check(LOW, { ...WEAK, audio_tamil: 'JioHotstar' })])
    const { titles: found } = (await post('titles', { q: 'vy film 99500', kind: 'stated' })).data
    expect(Object.fromEntries(found.map((one) => [one.id, one.kind]))).toEqual({ [id(DUB)]: 'Dub, by DubDB', [id(LOW)]: 'Dub, on JioHotstar' })
    expect((await post('titles', { q: 'vy film 99500', kind: 'estimated' })).data.titles).toEqual([])
  })

  it('finds titles by name, kind, language and year, and says what each is', async () => {
    const find = async (body) => Object.fromEntries((await post('titles', { q: 'vy film 99500', ...body })).data.titles.map((one) => [one.id, one.kind]))
    const everything = await find({})
    expect(everything[id(DUB)]).toBe('Dub, Tamil on TMDB')
    expect(everything).toMatchObject({ [id(LOW)]: 'Not a dub', [id(NEW)]: 'Not checked', [id(TAMIL)]: 'Tamil original' })
    expect(Object.keys(await find({ kind: 'dubs' }))).toEqual([id(DUB)])
    expect(Object.keys(await find({ kind: 'tmdb' }))).toEqual([id(DUB)])
    for (const kind of ['mine', 'listed', 'wikipedia', 'estimated']) expect(await find({ kind })).toEqual({})
    expect(Object.keys(await find({ kind: 'tamil' }))).toEqual([id(TAMIL)])
    expect(Object.keys(await find({ kind: 'other', sort: 'name' }))).toEqual([id(LOW), id(NEW)])
    expect(Object.keys(await find({ language: 'hi' }))).toEqual([id(NEW)])
    expect(Object.keys(await find({ year: '2020' }))).toEqual([id(NEW)])
    expect(await find({ type: 'tv' })).toEqual({})
    // nonsense is not an error, and a name without letters finds nothing
    expect((await post('titles', { kind: 'constructor', sort: 5, language: "x'", year: {}, offset: -1 })).status).toBe(200)
    expect(await find({ q: '%%%' })).toEqual({})
  })

  it('shows everything stored about one', async () => {
    const one = await open(DUB)
    expect(one).toMatchObject({ title: { title: `Vyfilm ${DUB}`, genres: ['Action'] }, dub: { shown: true, source: 'TMDB' }, corrections: [], stored: { dub_detections: { signals: { vote_count: 900 } } } })
    expect(one.dub.line).toMatch(/^Tamil dub: /)
    expect((await post('titles', { id: id(1) })).status).toBe(404)
    expect((await post('titles', { id: "x' OR 1=1" })).status).toBe(404)
  })
})

describe('the owner’s corrections', () => {
  it('not a dub: gone as a dub everywhere, also after its next check, until taken back', async () => {
    await db.insert(catalogResults).values({ id: `test_${DUB}`, catalog_id: 'ta_dubbed_test', title_id: id(DUB), position: 1 })
    expect(await line(DUB)).toMatch(/Tamil dub/)
    expect((await correct({ id: id(DUB), action: 'not-dub' })).status).toBe(200)
    expect(await line(DUB)).toBeNull()
    expect((await open(DUB)).dub).toMatchObject({ shown: false, source: 'You' })
    expect(await db.select().from(catalogResults).where(eq(catalogResults.title_id, id(DUB)))).toEqual([])
    expect(purged).toEqual([['rows', 'details', 'collections']])

    // checked anew from TMDB: the correction stays
    await db.delete(dubDetections).where(eq(dubDetections.id, id(DUB)))
    const details = { id: DUB, title: 'x', original_language: 'te', vote_count: 900, revenue: 4e7, genres: [{ name: 'Action' }], release_date: '2021-05-01' }
    expect(await detectTitleDub('movie', DUB, { client: { getMovieDubDetails: async () => details }, wikipedia: false, findRemake: null })).toBe(0)

    const [made] = (await correct({})).data.corrections.filter((one) => one.title_id === id(DUB))
    expect(made).toMatchObject({ id: `dub:${id(DUB)}`, value: false, title: `Vyfilm ${DUB}` })
    expect((await correct({ action: 'undo', correction: made.id })).status).toBe(200)
    const [after] = await db.select().from(dubDetections).where(eq(dubDetections.id, id(DUB)))
    expect(after.signals).not.toHaveProperty('owner_dub')
    expect(after.score).toBeGreaterThan(0)
    expect((await correct({ action: 'undo', correction: made.id })).status).toBe(409)
  })

  it('a dub: shown as one, a title never checked too', async () => {
    for (const n of [LOW, NEW]) {
      expect((await correct({ id: id(n), action: 'dub' })).status).toBe(200)
      expect(await line(n)).toMatch(/Tamil dub: confirmed by hand\./)
      expect((await open(n)).dub).toMatchObject({ shown: true, source: 'You', kind: 'Dub, by you' })
    }
    // a check stored by a run that began before the correction is put right at its end
    await db.update(dubDetections).set({ signals: WEAK, score: 0.1 }).where(eq(dubDetections.id, id(LOW)))
    expect(await applyDubCorrections()).toBe(1)
    expect((await open(LOW)).dub.shown).toBe(true)
    // taken back, the check that held nothing else goes with it
    await correct({ action: 'undo', correction: `dub:${id(NEW)}` })
    expect(await db.select().from(dubDetections).where(eq(dubDetections.id, id(NEW)))).toEqual([])
    expect((await correct({ id: id(TAMIL), action: 'dub' })).data.error).toMatch(/Tamil original/)
  })

  it('a dub that is not out yet: noted, and said to be one from its release', async () => {
    await db.update(titles).set({ release_date: '2999-01-01' }).where(eq(titles.id, id(LOW)))
    expect((await correct({ id: id(LOW), action: 'dub' })).data.message).toMatch(/from its release/)
    expect((await open(LOW)).dub).toMatchObject({ shown: false, unreleased: true, kind: 'A dub once it is out' })
  })

  it('wrong remake: the pair goes, stays gone when it is found again, and frees the dub', async () => {
    const pair = { original_tmdb_id: DUB, original_title: 'Vyfilm A', original_year: 2021, original_language: 'te', remake_tmdb_id: TAMIL, remake_title: 'Vyfilm B', remake_year: 2022, remake_language: 'ta' }
    await saveRemakeLinks(DUB, [pair])
    await db.update(dubDetections).set({ signals: { ...FILM, tamil_remake: { tmdb_id: TAMIL, title: 'Vyfilm B' } }, score: 0 }).where(eq(dubDetections.id, id(DUB)))
    const before = await open(DUB)
    expect(before.remakes).toMatchObject([{ remake: { id: TAMIL, title: 'Vyfilm B', language: 'Tamil' } }])
    expect(before.dub).toMatchObject({ shown: false, reason: 'Remade in Tamil as Vyfilm B, so the Tamil version is another film.' })
    expect((await post('titles', { q: `vyfilm ${TAMIL}` })).data.titles[0].remake).toBe('Remake')

    expect((await correct({ id: id(TAMIL), action: 'not-remake', remake: { original: DUB, remake: TAMIL } })).status).toBe(200)
    await saveRemakeLinks(DUB, [pair])
    const after = await open(DUB)
    expect(after.remakes).toEqual([])
    expect(after.dub.shown).toBe(true)
    // both films list the correction
    expect(after.corrections).toHaveLength(1)
    expect((await open(TAMIL)).corrections).toHaveLength(1)
    // someone else's films, or a made-up pair
    expect((await correct({ id: id(LOW), action: 'not-remake', remake: { original: DUB, remake: TAMIL } })).status).toBe(409)

    await correct({ action: 'undo', correction: `remake:${DUB}:${TAMIL}` })
    await saveRemakeLinks(DUB, [pair])
    expect((await open(DUB)).remakes).toHaveLength(1)
    expect((await db.select().from(dubDetections).where(eq(dubDetections.id, id(DUB))))[0].signals).not.toHaveProperty('tamil_remake')
  })

  it('hidden: out of the library, the details page and TMDB’s matches, and never stored again until taken back', async () => {
    const answer = { tmdb_id: LOW, title: 'Vyfilm back', original_title: 'x', release_date: '2021-05-01', original_language: 'te', media_type: 'movie', genres: [] }
    const ask = vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue(answer)
    const match = { id: LOW, title: 'Vyfilm', original_language: 'te', poster_path: '/a.jpg', release_date: '2021-05-01', genre_ids: [] }
    vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([match, { ...match, id: 995099 }])
    expect((await correct({ id: id(LOW), action: 'hide' })).data).toMatchObject({ gone: true })
    expect(await TMDBService.syncMovie(LOW)).toBeNull()
    expect(await CatalogEngine.getTitleMeta(`tmdb:${LOW}`, 'movie')).toBeNull()
    expect(ask).not.toHaveBeenCalled()
    expect((await post('titles', { id: id(LOW) })).status).toBe(404)
    const found = await searchFallbackMetas({ query: 'vyfilm hidden test', mediaType: 'movie', catalogId: 'ta_search_movies' })
    expect(found.map((meta) => meta.id)).toEqual(['tmdb:995099'])

    expect((await correct({ action: 'undo', correction: `hide:${id(LOW)}` })).data.message).toMatch(/It is back/)
    expect((await open(LOW)).title.title).toBe('Vyfilm back')
  })

  it('refuses what it does not know, and says when the cache was not cleared', async () => {
    expect((await correct({ id: id(DUB), action: 'delete everything' })).status).toBe(409)
    expect((await correct({ id: 'person_1', action: 'hide' })).status).toBe(409)
    setRuntime({ purgeTags: async () => { throw new Error('no') } })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { status, data } = await correct({ id: id(DUB), action: 'not-dub' })
    expect(status).toBe(200)
    expect(data.message).toMatch(/old answer for a few hours/)
    expect(await db.select().from(corrections).where(like(corrections.id, `dub:${id(DUB)}`))).toHaveLength(1)
  })
})
