// The public list of titles with Tamil audio (src/language/dub-list.js): what is read from it,
// how it decides which series from abroad are shown as dubs, and what happens when it fails
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { appSettings, dubDetections, titles } from '../src/db/schema.js'
import { dubLabel } from '../src/catalog/engine.js'
import { detectTamilDubs, detectTitleDub } from '../src/language/dub-detector.js'
import { dubListEnabled, listedIds, listedSignal, updateDubList } from '../src/language/dub-list.js'
import { DUB_LEVELS, DUB_TV_LEVELS, DUB_TV_MODEL_VERSION, extractDubSignals, lacksDubEvidence, scoreDubSignals } from '../src/language/dub-signals.js'

const STREAMING = {
  media_type: 'tv', original_language: 'en', first_air_year: 2026, episode_count: 8, vote_count: 200,
  genres: ['Mystery', 'Drama'], networks: ['netflix'], streaming_original: true, kids_channel: false,
  india_rating: true, spoken_tamil: false, tamil_title: false, tamil_overview: false, tamil_alt_title: false, adult: false,
}

describe('the list’s file', () => {
  it('gives its IMDb ids, once each, and leaves out what is none', () => {
    const data = { 'A|2024': ['A', '2024', 'tt1234567'], 'A again|2024': ['A', '2024', 'tt1234567'], 'B|2020': [null, null, null], 'C|2020': ['C', '2020', 'nm1234567'], D: 'tt7654321', 'E|1999': ['E', '1999', 'tt0000009'] }
    expect([...listedIds(data)]).toEqual([['tt1234567', 2024], ['tt0000009', 1999]])
    expect(listedIds(null).size).toBe(0)
  })

  it('is used unless DUB_LIST is off', () => {
    expect(dubListEnabled({})).toBe(true)
    expect(dubListEnabled({ DUB_LIST: ' OFF ' })).toBe(false)
  })

  it('says yes, no, or nothing while some of it was never looked up', () => {
    const list = { series: new Set([5]), films: new Set([7]), complete: false }
    expect(listedSignal(list, 'tv', 5)).toEqual({ listed_dub: true })
    expect(listedSignal(list, 'tv', 6)).toEqual({})
    expect(listedSignal({ ...list, complete: true }, 'tv', 6)).toEqual({ listed_dub: false })
    expect(listedSignal(null, 'tv', 5)).toEqual({})
    // a film and a series can share a TMDB id; a film it doesn't name keeps its estimate
    expect(listedSignal(list, 'movie', 7)).toEqual({ listed_dub: true })
    expect(listedSignal({ ...list, complete: true }, 'movie', 5)).toEqual({})
  })
})

describe('the list in the score of a series', () => {
  const score = (extra) => scoreDubSignals({ ...STREAMING, ...extra })

  it('a series it names is a dub, one it does not name is not, and nothing changes while it can’t tell', () => {
    expect(score({})).toBeGreaterThan(DUB_TV_LEVELS.strict)
    expect(score({ listed_dub: false })).toBeLessThan(DUB_TV_LEVELS.more)
    // an old network drama, which the model alone would never show
    const network = { networks: ['cbs'], streaming_original: false, genres: ['Drama'], first_air_year: 2004, india_rating: false }
    expect(score(network)).toBeLessThan(DUB_TV_LEVELS.more)
    expect(score({ ...network, listed_dub: true })).toBeGreaterThan(DUB_TV_LEVELS.strict)
  })

  it('a Tamil sign of its own keeps a series the list does not name', () => {
    for (const sign of ['tamil_title', 'tamil_overview', 'tamil_alt_title', 'spoken_tamil', 'wikipedia_tamil_dub']) {
      expect(score({ listed_dub: false, [sign]: true })).toBeGreaterThan(DUB_TV_LEVELS.balanced)
    }
  })

  it('says nothing against what the list hardly covers: Indian series, cartoons, anime and kids’ shows', () => {
    for (const kind of [{ original_language: 'hi' }, { genres: ['Animation', 'Action & Adventure'] }, { genres: ['Kids'] }, { kids_channel: true }]) {
      expect(lacksDubEvidence({ ...STREAMING, ...kind, listed_dub: false })).toBe(false)
      expect(score({ ...kind, listed_dub: false })).toBe(score(kind))
    }
    // films have their own evidence
    expect(lacksDubEvidence({ media_type: 'movie', original_language: 'en', genres: ['Drama'], listed_dub: false })).toBe(false)
  })

  it('never makes a dub of a reality show, an adult series or a Tamil original', () => {
    expect(score({ listed_dub: true, genres: ['Reality'] })).toBe(0)
    expect(score({ listed_dub: true, adult: true })).toBe(0)
    expect(score({ listed_dub: true, original_language: 'ta' })).toBe(0)
  })

  it('is named as the reason on the details page', () => {
    const series = { media_type: 'tv', tmdb_language: 'en', is_adult: false, release_date: '2024-01-01' }
    expect(dubLabel(series, { score: 0.9, signals: { listed_dub: true } }, { movie: 0.5, tv: 0.55 })).toBe('Tamil dub: named in a public list of Tamil dubs.')
    // the list comes first, then Wikipedia
    expect(dubLabel(series, { score: 0.98, signals: { listed_dub: true, wikipedia_tamil_dub: true } }, { movie: 0.5, tv: 0.55 })).toBe('Tamil dub: named in a public list of Tamil dubs.')
    expect(dubLabel(series, { score: 0.97, signals: { listed_dub: false, wikipedia_tamil_dub: true } }, { movie: 0.5, tv: 0.55 })).toBe('Tamil dub: confirmed by Wikipedia.')
  })
})

describe('the list in the dub run', () => {
  const LISTED_NEW = 993001
  const LISTED_LOW = 993002
  const UNNAMED = 993003
  const KNOWN_FILM = 993011
  const RECENT_FILM = 993012
  const LITTLE_FILM = 993013
  const LOW_FILM = 993014
  const FILMS = [KNOWN_FILM, RECENT_FILM, LITTLE_FILM, LOW_FILM]
  const ids = [...[LISTED_NEW, LISTED_LOW, UNNAMED].map((id) => `tv_tmdb_${id}`), ...FILMS.map((id) => `movie_tmdb_${id}`)]
  const quiet = { log() {}, warn() {} }
  const cleanup = async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
    await db.delete(appSettings).where(eq(appSettings.key, 'dub_list'))
  }
  beforeEach(cleanup)
  afterEach(() => { process.env.DUB_LIST = 'off' })
  afterAll(cleanup)

  // 1,200 titles: two series, one TMDB doesn't know, and films
  const imdb = (n) => `tt${String(9000000 + n)}`
  const file = Object.fromEntries(Array.from({ length: 1200 }, (_, n) => [`T${n}|2004`, [`T${n}`, '2004', imdb(n)]]))
  const SERIES = { [imdb(3)]: LISTED_NEW, [imdb(4)]: LISTED_LOW }
  const details = (id) => ({
    id, name: `Series ${id}`, original_language: 'en', first_air_date: '2004-01-01', genres: [{ name: 'Drama' }], networks: [{ name: 'CBS' }],
    number_of_episodes: 20, vote_count: 50,
  })
  const client = (extra = {}) => {
    const calls = { find: 0 }
    return {
      calls,
      discoverMoviesRaw: async () => ({ results: [], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
      getSeriesDubDetails: async (id) => details(id),
      findByImdbId: async (id) => {
        calls.find++
        if (id === imdb(7)) return { movie: null, tv: null }
        return SERIES[id] ? { movie: null, tv: SERIES[id] } : { movie: 1, tv: null }
      },
      ...extra,
    }
  }
  const run = (tmdb, options = {}) => detectTamilDubs({
    client: tmdb, findRemake: null, wikipediaPerRun: 0, dubList: true, readList: async () => file, readAnime: async () => [], checked: new Map(), listLookups: 5000,
    syncTitle: async () => true, syncSeries: async () => true, log: quiet, ...options,
  })
  const seed = () => db.insert(dubDetections).values([LISTED_LOW, UNNAMED].map((id) => {
    const signals = id === UNNAMED ? STREAMING : { ...STREAMING, streaming_original: false, networks: ['cbs'], genres: ['Drama'], first_air_year: 2004 }
    return { id: `tv_tmdb_${id}`, tmdb_id: id, media_type: 'tv', score: scoreDubSignals(signals), signals, model_version: DUB_TV_MODEL_VERSION }
  }))
  const scores = async () => Object.fromEntries((await db.select().from(dubDetections).where(inArray(dubDetections.id, ids))).map((row) => [row.tmdb_id, row]))

  it('adds the series it names, lifts those checked before, and takes out one with no evidence', async () => {
    await seed()
    const added = []
    const tmdb = client()
    const stats = await run(tmdb, { syncSeries: async (id) => added.push(id) })
    expect(stats).toMatchObject({ list_titles: 1200, list_series: 2, list_left: 0, list_changed: 2, list_problem: null, failed: 0 })
    const now = await scores()
    expect(now[LISTED_NEW]).toMatchObject({ signals: { listed_dub: true } })
    expect(now[LISTED_NEW].score).toBeGreaterThan(DUB_TV_LEVELS.strict)
    expect(now[LISTED_LOW].score).toBeGreaterThan(DUB_TV_LEVELS.strict)
    expect(now[UNNAMED].signals).toMatchObject({ listed_dub: false, networks: ['netflix'] })
    expect(now[UNNAMED].score).toBeLessThan(DUB_TV_LEVELS.more)
    // (both are asked for the library; the test's sync stores nothing)
    expect(new Set(added)).toEqual(new Set([LISTED_NEW, LISTED_LOW]))

    // The next run looks up only what TMDB didn't know, and changes nothing
    tmdb.calls.find = 0
    expect(await run(tmdb)).toMatchObject({ list_changed: 0, checked: 0 })
    expect(tmdb.calls.find).toBe(1)
  })

  it('rules nothing out before all of it was looked up', async () => {
    await seed()
    const before = (await scores())[UNNAMED].score
    expect(await run(client(), { listLookups: 100 })).toMatchObject({ list_series: 2, list_left: 1100 })
    const now = await scores()
    expect(now[UNNAMED].score).toBeCloseTo(before)
    expect(now[UNNAMED].signals).not.toHaveProperty('listed_dub')
    expect(now[LISTED_LOW].score).toBeGreaterThan(DUB_TV_LEVELS.strict)
  })

  it('keeps the last list when the file can’t be read, is broken or has shrunk, and says so', async () => {
    await seed()
    await run(client())
    const good = await scores()
    const short = Object.fromEntries(Object.entries(file).slice(100, 200))
    for (const readList of [async () => { throw new Error('GitHub answered 404') }, async () => ({}), async () => short]) {
      const stats = await run(client(), { readList })
      expect(stats.list_problem).toMatch(/could not be read/)
      expect(stats).toMatchObject({ list_changed: 0, list_series: 2 })
      expect((await scores())[UNNAMED].score).toBeCloseTo(good[UNNAMED].score)
    }
  })

  it('changes nothing when it was never read', async () => {
    await seed()
    const before = await scores()
    const stats = await run(client(), { readList: async () => { throw new Error('no network') } })
    expect(stats.list_problem).toMatch(/no network/)
    expect((await scores())[UNNAMED].score).toBeCloseTo(before[UNNAMED].score)
  })

  it('a few new titles that can’t be looked up bring nothing back', async () => {
    await seed()
    await run(client())
    const longer = { 'New|2026': ['New', '2026', 'tt9999999'], ...file }
    const down = client({ findByImdbId: async () => { throw new Error('TMDB is down') } })
    const stats = await run(down, { readList: async () => longer })
    expect(stats.list_problem).toMatch(/could not be looked up/)
    expect((await scores())[UNNAMED].score).toBeLessThan(DUB_TV_LEVELS.more)
  })

  it('turned off, what it said is taken out again', async () => {
    await seed()
    await run(client())
    await run(client(), { dubList: false })
    const now = await scores()
    expect(now[UNNAMED].signals).not.toHaveProperty('listed_dub')
    expect(now[UNNAMED].score).toBeGreaterThan(DUB_TV_LEVELS.strict)
    expect(now[LISTED_LOW].score).toBeLessThan(DUB_TV_LEVELS.more)
  })

  it('counts for a series opened for the first time too', async () => {
    process.env.DUB_LIST = 'on'
    const opened = client({ getSeriesDubDetails: async (id) => ({ ...details(id), networks: [{ name: 'Netflix' }], genres: [{ name: 'Mystery' }], first_air_date: '2026-01-01' }) })
    const open = async (id) => {
      await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
      return detectTitleDub('tv', id, { client: opened, wikipedia: false, log: quiet })
    }
    // no list read yet: the estimate alone
    expect(await open(UNNAMED)).toBeGreaterThan(DUB_TV_LEVELS.strict)
    await run(client())
    expect(await open(UNNAMED)).toBeLessThan(DUB_TV_LEVELS.more)
    expect(await open(LISTED_NEW)).toBeGreaterThan(DUB_TV_LEVELS.strict)
  })

  // --- films ---
  const thisYear = String(new Date().getUTCFullYear())
  const FILM_IDS = { [imdb(11)]: [KNOWN_FILM, 900], [imdb(12)]: [RECENT_FILM, 60], [imdb(13)]: [LITTLE_FILM, 60], [imdb(14)]: [LOW_FILM, 900] }
  const withRecent = { ...file, 'T12|2004': ['T12', thisYear, imdb(12)] }
  const filmDetails = (id) => ({ id, title: `Film ${id}`, original_language: 'en', release_date: '2004-01-01', genres: [{ name: 'Drama' }], vote_count: 5 })
  const filmClient = (votes = {}) => client({
    getMovieDubDetails: async (id) => filmDetails(id),
    findByImdbId: async (id) => (FILM_IDS[id] ? { movie: FILM_IDS[id][0], tv: null, votes: votes[id] ?? FILM_IDS[id][1] } : { movie: 1, tv: null, votes: 0 }),
  })

  it('takes in the films people know, a recent one sooner, and leaves out the little-known', async () => {
    const added = []
    const stats = await run(filmClient(), { readList: async () => withRecent, syncTitle: async (id) => added.push(id) })
    expect(stats).toMatchObject({ list_problem: null, failed: 0 })
    const now = await scores()
    for (const id of [KNOWN_FILM, RECENT_FILM, LOW_FILM]) {
      expect(now[id].signals).toMatchObject({ listed_dub: true })
      expect(now[id].score).toBeGreaterThan(DUB_LEVELS.strict)
    }
    expect(now[LITTLE_FILM]).toBeUndefined()
    expect(new Set(added)).toEqual(new Set([KNOWN_FILM, RECENT_FILM, LOW_FILM]))
  })

  it('a recent film nobody knew yet is asked for again, and taken in once people do', async () => {
    await run(filmClient({ [imdb(12)]: 3 }), { readList: async () => withRecent })
    expect((await scores())[RECENT_FILM]).toBeUndefined()
    await run(filmClient(), { readList: async () => withRecent })
    expect((await scores())[RECENT_FILM].score).toBeGreaterThan(DUB_LEVELS.strict)
  })

  it('a little-known film counts as a dub once someone opens it; one it does not name keeps its estimate', async () => {
    process.env.DUB_LIST = 'on'
    const estimate = scoreDubSignals(extractDubSignals(filmDetails(1)))
    expect(estimate).toBeLessThan(DUB_LEVELS.more)
    await run(filmClient(), { readList: async () => withRecent })
    const open = (id) => detectTitleDub('movie', id, { client: filmClient(), wikipedia: false, findRemake: null, log: quiet })
    expect(await open(LITTLE_FILM)).toBeGreaterThan(DUB_LEVELS.strict)
    await db.delete(dubDetections).where(eq(dubDetections.id, `movie_tmdb_${LOW_FILM}`))
    await db.update(appSettings).set({ value: JSON.stringify({ looked: {}, complete: true, series: [], films: [] }) }).where(eq(appSettings.key, 'dub_list'))
    expect(await open(LOW_FILM)).toBeCloseTo(estimate)
  })

  it('a film remade in Tamil stays no dub, whatever the list says', () => {
    expect(scoreDubSignals({ ...extractDubSignals(filmDetails(1)), listed_dub: true, tamil_remake: { tmdb_id: 5 } })).toBe(0)
  })

  it('keeps the day its titles last changed', async () => {
    const changed = async () => JSON.parse((await db.select().from(appSettings).where(eq(appSettings.key, 'dub_list')))[0].value).changed
    const update = (data, today) => updateDubList({ client: client(), readList: async () => data, limit: 5000, log: quiet, today })
    await update(file, '2026-12-01')
    expect(await changed()).toBe('2026-12-01')
    await update(file, '2026-12-02')
    expect(await changed()).toBe('2026-12-01')
    await update({ 'New|2026': ['New', '2026', 'tt9999999'], ...file }, '2026-12-03')
    expect(await changed()).toBe('2026-12-03')
    // one title taken out again
    await update(file, '2026-12-04')
    expect(await changed()).toBe('2026-12-04')
  })
})
