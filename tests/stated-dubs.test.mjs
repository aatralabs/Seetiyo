// Dubs a named source states (src/language/stated-dubs.js): AniLumi's list of official anime dubs,
// read at each dub run, and the titles checked one by one (checked-dubs.json)
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { appSettings, dubDetections, titles } from '../src/db/schema.js'
import { dubLabel } from '../src/catalog/engine.js'
import { detectTamilDubs, detectTitleDub } from '../src/language/dub-detector.js'
import { explainDub } from '../src/language/dub-changes.js'
import { CHECKED_DUBS, matchAnime, officialAnimeDubs, statedSignal } from '../src/language/stated-dubs.js'
import censorFile from '../src/language/censor-dubs.json' with { type: 'json' }
import checkedFile from '../src/language/checked-dubs.json' with { type: 'json' }
import { DUB_TV_MODEL_VERSION, lacksDubEvidence, scoreDubSignals, SHOWN_LEVELS } from '../src/language/dub-signals.js'

const row = (anime_slug, title, extra = {}) => ({ anime_slug, title, language: 'Tamil', status: 'official_dub', confidence: 'high', platforms: 'Crunchyroll (Season 1)', ...extra })
const anime = (id, name, extra = {}) => ({ id, name, original_name: name, genre_ids: [16], first_air_date: '2020-01-01', vote_count: 100, original_language: 'ja', ...extra })

describe('AniLumi’s file', () => {
  it('gives the official Tamil dubs, with the year when the name has one', () => {
    const dubs = officialAnimeDubs([
      row('haikyuu', 'Haikyuu!!'),
      row('doraemon-2005', 'Doraemon'),
      row('one-piece', 'One Piece', { language: 'Hindi' }),
      row('bleach', 'Bleach', { status: 'none_found' }),
      // the dub is of another series than the one the row is named after
      row('trigun', 'Trigun', { platforms: 'Crunchyroll (Trigun Stargaze (2026) only)' }),
      { title: 'No slug', language: 'Tamil', status: 'official_dub' },
      null,
    ])
    expect([...dubs]).toEqual([
      ['haikyuu', { names: ['Haikyuu!!', 'haikyuu'], year: null }],
      ['doraemon-2005', { names: ['Doraemon', 'doraemon'], year: 2005 }],
    ])
    expect(officialAnimeDubs({ not: 'a list' }).size).toBe(0)
  })
})

describe('finding an anime on TMDB', () => {
  const client = (series, movies = {}) => ({ searchSeries: async (name) => series[name] ?? [], searchMovie: async (name) => movies[name] ?? [] })
  const find = (names, series, movies, year = null) => matchAnime(client(series, movies), { names, year })

  it('takes the one with exactly that name, whatever its punctuation, also in the original', async () => {
    expect(await find(['Spy x Family'], { 'Spy x Family': [anime(1, 'SPY x FAMILY'), anime(2, 'Spy x Family: Extra')] })).toBe('s1')
    expect(await find(['Buta'], { Buta: [anime(3, 'Pig', { original_name: 'BUTA!' })] })).toBe('s3')
    expect(await find(['Scarlet'], {}, { Scarlet: [{ id: 4, title: 'Scarlet', genre_ids: [16], release_date: '2025-01-01', vote_count: 50 }] })).toBe('f4')
  })

  it('never takes a live-action series, or an entry hardly anyone has seen', async () => {
    expect(await find(['One Piece'], { 'One Piece': [anime(5, 'ONE PIECE', { genre_ids: [10759] }), anime(6, 'One Piece')] })).toBe('s6')
    expect(await find(['Shangri-La Frontier'], { 'Shangri-La Frontier': [anime(7, 'Shangri-La Frontier', { vote_count: 0 })] })).toBeNull()
  })

  it('of two with the same name takes the one by year, or by far the better known, or none', async () => {
    const both = { Doraemon: [anime(8, 'Doraemon', { first_air_date: '1979-04-02', vote_count: 600 }), anime(9, 'Doraemon', { first_air_date: '2005-04-15', vote_count: 270 })] }
    expect(await find(['Doraemon'], both, {}, 2005)).toBe('s9')
    expect(await find(['Doraemon'], both)).toBeNull()
    expect(await find(['Mob'], { Mob: [anime(10, 'Mob', { vote_count: 900 }), anime(11, 'Mob', { vote_count: 9 })] })).toBe('s10')
  })

  it('without the exact name, takes one that both of its names find first', async () => {
    const konosuba = anime(12, 'KONOSUBA - God’s blessing')
    expect(await find(['KonoSuba', 'kono subarashii'], { KonoSuba: [konosuba], 'kono subarashii': [konosuba] })).toBe('s12')
    expect(await find(['KonoSuba', 'kono subarashii'], { KonoSuba: [konosuba], 'kono subarashii': [anime(13, 'Another')] })).toBeNull()
    expect(await find(['KonoSuba', 'kono subarashii'], { KonoSuba: [konosuba] })).toBeNull()
    expect(await find(['KonoSuba'], { KonoSuba: [konosuba] })).toBeNull()
  })
})

describe('the titles checked one by one', () => {
  it('each has a TMDB id, a name, a source and a link to it, and is there once', () => {
    expect(checkedFile.length).toBeGreaterThan(100)
    for (const entry of checkedFile) {
      expect(entry, entry.title).toMatchObject({ type: expect.stringMatching(/^(tv|movie)$/), id: expect.any(Number), title: expect.stringMatching(/\S/), source: expect.stringMatching(/\S/) })
      expect(new URL(entry.url).protocol, entry.title).toBe('https:')
    }
    expect(new Set(checkedFile.map(({ type, id }) => `${type}_tmdb_${id}`)).size).toBe(checkedFile.length)
    // said not to be dubbed only by the service that made it: it alone has every audio track
    for (const entry of checkedFile.filter((one) => 'dub' in one)) expect(entry).toMatchObject({ dub: false, source: 'Netflix' })
  })
})

describe('the films certified in Tamil', () => {
  it('each has a TMDB id, a name and its certificate, and is there once; the file says whose they are', () => {
    expect(censorFile).toMatchObject({ source: expect.stringContaining('censor-board-cuts'), license: expect.stringContaining('ODbL') })
    expect(censorFile.dubs.length).toBeGreaterThan(300)
    for (const dub of censorFile.dubs) expect(dub, dub.title).toEqual({ id: expect.any(Number), title: expect.stringMatching(/\S/), year: expect.any(Number), certificate: expect.stringMatching(/\S/) })
    expect(new Set(censorFile.dubs.map((dub) => dub.id)).size).toBe(censorFile.dubs.length)
  })

  it('are stated by the censor board, or by whoever a check by hand found', () => {
    const byHand = new Set(checkedFile.filter((entry) => entry.type === 'movie').map((entry) => entry.id))
    const only = censorFile.dubs.find((dub) => !byHand.has(dub.id))
    const both = censorFile.dubs.find((dub) => byHand.has(dub.id))
    expect(CHECKED_DUBS.get(`movie_tmdb_${only.id}`)).toEqual({ stated_dub: 'India’s film censor board' })
    expect(CHECKED_DUBS.get(`movie_tmdb_${both.id}`).stated_dub).not.toBe('India’s film censor board')
  })
})

describe('a stated dub in the score and in words', () => {
  const SERIES = { media_type: 'tv', original_language: 'ja', first_air_year: 2004, genres: ['Drama'], networks: ['tv tokyo'], listed_dub: false }
  const OUT = { media_type: 'tv', tmdb_language: 'ja', is_adult: false, release_date: '2004-01-01' }

  it('is evidence: above every level, below the public list and above Wikipedia', () => {
    const score = (extra) => scoreDubSignals({ ...SERIES, ...extra })
    expect(score({})).toBeLessThan(SHOWN_LEVELS.more)
    expect(score({ stated_dub: 'AniLumi' })).toBeGreaterThan(score({ wikipedia_tamil_dub: true }))
    expect(score({ stated_dub: 'AniLumi' })).toBeLessThan(score({ listed_dub: true }))
    expect(lacksDubEvidence({ ...SERIES, stated_dub: 'AniLumi' })).toBe(false)
    // the rules that come before all evidence still do
    expect(score({ stated_dub: 'DubDB', owner_dub: false })).toBe(0)
    expect(score({ stated_dub: 'DubDB', adult: true })).toBe(0)
  })

  it('names its source on the details page and the owner page', () => {
    const signals = { ...SERIES, stated_dub: 'DubDB', wikipedia_tamil_dub: true }
    const detection = { score: scoreDubSignals(signals), signals }
    expect(dubLabel(OUT, detection)).toBe('Tamil dub: stated by DubDB.')
    expect(explainDub('tv', OUT, detection)).toMatchObject({ shown: true, source: 'DubDB', reason: expect.stringMatching(/^It states a Tamil dub\. The estimate alone: \d+%\.$/) })
  })

  it('says which service has the Tamil audio when that is known too: people can watch it there', () => {
    const signals = { ...SERIES, stated_dub: 'DubDB', audio_tamil: 'JioHotstar' }
    const detection = { score: scoreDubSignals(signals), signals }
    expect(dubLabel(OUT, detection)).toBe('Tamil dub: Tamil audio on JioHotstar in India.')
    expect(explainDub('tv', OUT, detection)).toMatchObject({ shown: true, source: 'JioHotstar' })
  })

  it('a service that lists no Tamil audio for its own show outweighs the estimate, never evidence', () => {
    const show = { media_type: 'tv', original_language: 'en', first_air_year: 2021, episode_count: 18, genres: ['Animation', 'Action & Adventure'], networks: ['netflix'], streaming_original: true }
    const score = (extra) => scoreDubSignals({ ...show, ...extra })
    expect(score({})).toBeGreaterThanOrEqual(SHOWN_LEVELS.balanced)
    expect(score({ no_tamil_audio: 'Netflix' })).toBeLessThan(SHOWN_LEVELS.more)
    for (const evidence of [{ owner_dub: true }, { listed_dub: true }, { wikipedia_tamil_dub: true }, { spoken_tamil: true }]) {
      expect(score({ no_tamil_audio: 'Netflix', ...evidence })).toBeGreaterThan(SHOWN_LEVELS.strict)
    }
    const signals = { ...show, no_tamil_audio: 'Netflix' }
    expect(explainDub('tv', OUT, { score: scoreDubSignals(signals), signals })).toEqual({ shown: false, source: 'Netflix', reason: 'It lists the audio languages of this title, and Tamil is not one of them.' })
  })

  it('says nothing of a title no source names', () => {
    const stated = new Map([['tv_tmdb_5', { stated_dub: 'AniLumi' }]])
    expect(statedSignal(stated, 'tv', 5)).toEqual({ stated_dub: 'AniLumi' })
    // a film and a series can share a TMDB id
    expect(statedSignal(stated, 'movie', 5)).toEqual({})
    expect(statedSignal(null, 'tv', 5)).toEqual({})
  })
})

describe('stated dubs in the dub run', () => {
  const NEW = 994001
  const LOW = 994002
  const HAND = 994003
  const NOT = 994004
  const ids = [NEW, LOW, HAND, NOT].map((id) => `tv_tmdb_${id}`)
  const quiet = { log() {}, warn() {} }
  const cleanup = async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
    await db.delete(appSettings).where(inArray(appSettings.key, ['dub_list', 'anime_dubs']))
  }
  beforeEach(cleanup)
  afterEach(() => { process.env.DUB_LIST = 'off' })
  afterAll(cleanup)

  // 60 anime: two known to TMDB, the rest not
  const file = Array.from({ length: 60 }, (_, n) => row(`anime-${n}`, `Anime ${n}`))
  const FOUND = { 'Anime 1': [anime(NEW, 'Anime 1')], 'Anime 2': [anime(LOW, 'Anime 2')] }
  const client = (extra = {}) => {
    const calls = { search: 0 }
    return {
      calls,
      discoverMoviesRaw: async () => ({ results: [], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
      findByImdbId: async () => ({ movie: 1, tv: null, votes: 0 }),
      getSeriesDubDetails: async (id) => ({ id, name: `Series ${id}`, original_language: 'ja', first_air_date: '2004-01-01', genres: [{ name: 'Drama' }], networks: [{ name: 'TV Tokyo' }], vote_count: 50 }),
      searchSeries: async (name) => { calls.search++; return FOUND[name] ?? [] },
      searchMovie: async () => [],
      ...extra,
    }
  }
  const run = (tmdb, options = {}) => detectTamilDubs({
    client: tmdb, findRemake: null, wikipediaPerRun: 0, dubList: true, readList: async () => { throw new Error('not in this test') }, readAnime: async () => file,
    checked: new Map([[`tv_tmdb_${HAND}`, { stated_dub: 'DubDB' }], [`tv_tmdb_${NOT}`, { no_tamil_audio: 'Netflix' }]]), syncTitle: async () => true, syncSeries: async () => true, log: quiet, ...options,
  })
  // with episode_count: a series stored without it is always checked again
  const LOW_SIGNALS = { original_language: 'ja', first_air_year: 2004, episode_count: 12, genres: ['Drama'], networks: ['tv tokyo'] }
  const seed = () => db.insert(dubDetections).values({ id: `tv_tmdb_${LOW}`, tmdb_id: LOW, media_type: 'tv', score: 0.1, signals: LOW_SIGNALS, model_version: DUB_TV_MODEL_VERSION })
  const now = async () => Object.fromEntries((await db.select().from(dubDetections).where(inArray(dubDetections.id, ids))).map((one) => [one.tmdb_id, one]))

  it('adds what is named, lifts what was checked before, and asks TMDB for a name once', async () => {
    await seed()
    const added = []
    const tmdb = client()
    const stats = await run(tmdb, { syncSeries: async (id) => added.push(id) })
    expect(stats).toMatchObject({ anime_dubs: 60, anime_found: 2, anime_problem: null, failed: 0 })
    const rows = await now()
    expect(rows[NEW]).toMatchObject({ signals: { stated_dub: 'AniLumi' } })
    expect(rows[LOW]).toMatchObject({ signals: { stated_dub: 'AniLumi', networks: ['tv tokyo'] } })
    expect(rows[HAND]).toMatchObject({ signals: { stated_dub: 'DubDB' } })
    for (const one of Object.values(rows)) expect(one.score).toBeGreaterThan(SHOWN_LEVELS.strict)
    expect(new Set(added)).toEqual(new Set([NEW, LOW, HAND]))
    // those found are not looked up again
    const first = tmdb.calls.search
    await run(tmdb)
    expect(tmdb.calls.search - first).toBe(first - 2)
  })

  it('takes out a show its own service has without Tamil audio, and does not check one nobody asked for', async () => {
    const cartoon = { original_language: 'en', first_air_year: 2021, episode_count: 18, genres: ['Animation', 'Action & Adventure'], networks: ['netflix'], streaming_original: true }
    await run(client())
    expect((await now())[NOT]).toBeUndefined()
    await db.insert(dubDetections).values({ id: `tv_tmdb_${NOT}`, tmdb_id: NOT, media_type: 'tv', score: 0.92, signals: cartoon, model_version: DUB_TV_MODEL_VERSION })
    await run(client())
    expect((await now())[NOT]).toMatchObject({ signals: { ...cartoon, no_tamil_audio: 'Netflix' } })
    expect((await now())[NOT].score).toBeLessThan(SHOWN_LEVELS.more)
  })

  it('takes back what is no longer named', async () => {
    await run(client())
    await run(client(), { readAnime: async () => file.filter((one) => one.anime_slug !== 'anime-1'), checked: new Map() })
    const rows = await now()
    expect(rows[NEW].signals).not.toHaveProperty('stated_dub')
    expect(rows[HAND].signals).not.toHaveProperty('stated_dub')
    expect(rows[NEW].score).toBeLessThan(SHOWN_LEVELS.more)
  })

  it('keeps what it knew when the file can’t be read, is broken or has shrunk, and says so', async () => {
    await seed()
    await run(client())
    for (const readAnime of [async () => { throw new Error('GitHub answered 404') }, async () => ({}), async () => file.slice(0, 20)]) {
      expect((await run(client(), { readAnime })).anime_problem).toMatch(/could not be read/)
      expect((await now())[LOW].signals.stated_dub).toBe('AniLumi')
    }
  })

  it('a name TMDB could not be asked about waits for the next run', async () => {
    const down = client({ searchSeries: async () => { throw new Error('TMDB is down') } })
    expect((await run(down)).anime_problem).toMatch(/could not be looked up/)
    expect(await run(client())).toMatchObject({ anime_found: 2, anime_problem: null })
  })

  it('turned off, what was stated is taken out again', async () => {
    await run(client())
    await run(client(), { dubList: false })
    for (const one of Object.values(await now())) expect(one.signals).not.toHaveProperty('stated_dub')
  })

  it('counts for a series opened for the first time too', async () => {
    process.env.DUB_LIST = 'on'
    await run(client())
    await db.delete(dubDetections).where(eq(dubDetections.id, `tv_tmdb_${NEW}`))
    expect(await detectTitleDub('tv', NEW, { client: client(), wikipedia: false, log: quiet })).toBeGreaterThan(SHOWN_LEVELS.strict)
  })
})
