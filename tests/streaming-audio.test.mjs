// Tamil audio on streaming services in India (src/language/streaming-audio.js): asked once a dub
// run for titles that only the estimate calls a dub
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { appSettings, dubDetections, titles } from '../src/db/schema.js'
import { dubLabel } from '../src/catalog/engine.js'
import { explainDub } from '../src/language/dub-changes.js'
import { detectTamilDubs } from '../src/language/dub-detector.js'
import { DUB_MODEL_VERSION, DUB_TV_MODEL_VERSION, scoreDubSignals, SHOWN_LEVELS } from '../src/language/dub-signals.js'
import { audioIn, checkStreamingAudio, fetchAudioPage, fetchStreamingAudio, findStreamingDubs } from '../src/language/streaming-audio.js'
import { isoDate, isoDateInDays } from '../src/helpers.js'

const option = (name, ...languages) => ({ service: { id: name.toLowerCase(), name }, audios: languages.map((language) => ({ language })) })
const show = (...options) => ({ streamingOptions: { in: options } })
const ANIME = { media_type: 'tv', original_language: 'ja', first_air_year: 2022, episode_count: 12, genres: ['Animation', 'Action & Adventure'], networks: ['tv tokyo'], listed_dub: false }
const HINDI = { media_type: 'tv', original_language: 'hi', first_air_year: 2023, episode_count: 8, genres: ['Drama', 'Crime'], networks: ['prime video'], streaming_original: true, india_rating: true, listed_dub: false }
const OUT = { media_type: 'tv', tmdb_language: 'ja', is_adult: false, release_date: '2022-01-01' }

describe('what a service says of a title', () => {
  it('names the service that has it with Tamil audio', () => {
    expect(audioIn(show(option('Netflix', 'jpn', 'eng'), option('SonyLiv', 'jpn', 'tam')))).toEqual({ audio_tamil: 'SonyLIV' })
    expect(audioIn(show(option('Zee5', 'tam')))).toEqual({ audio_tamil: 'ZEE5' })
  })

  it('says it streams without Tamil only when audio languages are given', () => {
    expect(audioIn(show(option('Netflix', 'jpn', 'eng')))).toEqual({ audio_without_tamil: true })
    expect(audioIn(show(option('Prime Video')))).toEqual({})
    for (const nothing of [show(), { streamingOptions: {} }, null]) expect(audioIn(nothing)).toEqual({})
  })

  it('asks for India, with the key in a header only, and takes a title it does not know for no answer', async () => {
    const asked = []
    const answer = (status, body) => async (url, options) => { asked.push([url, options.headers['X-API-Key']]); return { ok: status === 200, status, json: async () => body } }
    expect(await fetchStreamingAudio('tv', 5, { key: 'secret', fetchImpl: answer(200, show(option('Netflix', 'tam'))) })).toEqual({ audio_tamil: 'Netflix' })
    expect(asked).toEqual([['https://api.movieofthenight.com/v4/shows/tv/5?country=in', 'secret']])
    expect(await fetchStreamingAudio('movie', 6, { key: 'secret', retryMs: 0, fetchImpl: answer(404) })).toEqual({})
    await expect(fetchStreamingAudio('movie', 6, { key: 'secret', retryMs: 0, fetchImpl: answer(500) })).rejects.toThrow(/answered 500/)
  })
})

describe('Tamil audio in the score and in words', () => {
  const score = (signals) => scoreDubSignals(signals)

  it('found, it is evidence, and the details page says where', () => {
    const signals = { ...HINDI, audio_tamil: 'JioHotstar' }
    expect(score(signals)).toBeGreaterThan(SHOWN_LEVELS.strict)
    expect(dubLabel({ ...OUT, tmdb_language: 'hi' }, { score: score(signals), signals })).toBe('Tamil dub: Tamil audio on JioHotstar in India.')
    expect(explainDub('tv', { ...OUT, tmdb_language: 'hi' }, { score: score(signals), signals })).toMatchObject({ shown: true, source: 'JioHotstar', reason: expect.stringMatching(/^It has this with Tamil audio in India\. The estimate alone: \d+%\.$/) })
    expect(score({ ...signals, owner_dub: false })).toBe(0)
  })

  it('an anime series that streams without it is no dub on the estimate alone', () => {
    const signals = { ...ANIME, audio_without_tamil: true }
    expect(score(ANIME)).toBeGreaterThanOrEqual(SHOWN_LEVELS.balanced)
    expect(score(signals)).toBeLessThan(SHOWN_LEVELS.more)
    expect(explainDub('tv', OUT, { score: score(signals), signals })).toEqual({ shown: false, source: 'Streaming services', reason: 'It streams in India without Tamil audio, and no list of anime dubs names it.' })
    for (const evidence of [{ owner_dub: true }, { listed_dub: true }, { stated_dub: 'AniLumi' }, { wikipedia_tamil_dub: true }, { spoken_tamil: true }]) {
      expect(score({ ...signals, ...evidence })).toBeGreaterThan(SHOWN_LEVELS.strict)
    }
  })

  it('says nothing about cartoons, Indian series and films: many were dubbed for TV or cinemas only', () => {
    const cartoon = { ...ANIME, original_language: 'en' }
    const film = { original_language: 'ja', genres: ['Animation'], release_year: 2016, vote_count: 13000, translation_count: 60 }
    for (const signals of [cartoon, HINDI, film]) expect(score({ ...signals, audio_without_tamil: true })).toBe(score(signals))
  })
})

describe('the check in a dub run', () => {
  const [ONE, TWO, THREE, FOUR] = [995001, 995002, 995003, 995004]
  const ids = [ONE, TWO, THREE, FOUR].map((id) => `tv_tmdb_${id}`)
  const quiet = { log() {}, warn() {} }
  const cleanup = () => db.delete(dubDetections).where(inArray(dubDetections.id, ids))
  beforeEach(async () => { await db.delete(dubDetections) })
  afterAll(cleanup)
  const seed = (id, signals) => db.insert(dubDetections).values({ id: `tv_tmdb_${id}`, tmdb_id: id, media_type: 'tv', score: scoreDubSignals(signals), signals, model_version: DUB_TV_MODEL_VERSION })
  const now = async () => Object.fromEntries((await db.select().from(dubDetections).where(inArray(dubDetections.id, ids))).map((row) => [row.tmdb_id, row]))
  const reader = (answers) => { const asked = []; return { asked, read: async (type, id) => { asked.push(id); const answer = answers[id] ?? {}; if (answer instanceof Error) throw answer; return answer } } }
  const check = (read, extra = {}) => checkStreamingAudio({ limit: 25, read, log: quiet, pauseMs: 0, ...extra })

  it('asks only about titles that rest on the estimate, keeps the answer and scores it', async () => {
    await seed(ONE, HINDI)
    await seed(TWO, ANIME)
    await seed(THREE, { ...ANIME, stated_dub: 'AniLumi' })
    await seed(FOUR, { ...HINDI, wikipedia_tamil_dub: true })
    const { asked, read } = reader({ [ONE]: { audio_tamil: 'JioHotstar' }, [TWO]: { audio_without_tamil: true } })
    expect(await check(read)).toEqual({ audio_checks: 2, audio_dubs: 1, audio_problem: null })
    expect(asked.sort()).toEqual([ONE, TWO])
    const rows = await now()
    expect(rows[ONE]).toMatchObject({ signals: { ...HINDI, audio_tamil: 'JioHotstar', audio_checked: isoDate() } })
    expect(rows[ONE].score).toBeGreaterThan(SHOWN_LEVELS.strict)
    expect(rows[TWO].score).toBeLessThan(SHOWN_LEVELS.more)
  })

  it('asks again after 90 days, also about what it took out and what it found, those never asked first', async () => {
    const old = isoDateInDays(-91)
    await seed(ONE, { ...ANIME, audio_without_tamil: true, audio_checked: old })
    await seed(TWO, { ...HINDI, audio_checked: isoDateInDays(-89) })
    await seed(THREE, HINDI)
    await seed(FOUR, { ...HINDI, audio_tamil: 'Netflix', audio_checked: old })
    const { asked, read } = reader({ [ONE]: { audio_tamil: 'Crunchyroll' } })
    await check(read)
    expect(asked[0]).toBe(THREE)
    expect(asked.toSorted()).toEqual([ONE, THREE, FOUR])
    const rows = await now()
    expect(rows[ONE].signals).not.toHaveProperty('audio_without_tamil')
    expect(rows[ONE].score).toBeGreaterThan(SHOWN_LEVELS.strict)
    // left the service: that it was there with Tamil audio still proves the dub
    expect(rows[FOUR].signals).toMatchObject({ audio_tamil: 'Netflix', audio_checked: isoDate() })
  })

  it('asks no more than the limit, and nothing at 0', async () => {
    await seed(ONE, HINDI)
    await seed(TWO, HINDI)
    const { asked, read } = reader({})
    await check(read, { limit: 1 })
    expect(asked).toHaveLength(1)
    await check(read, { limit: 0 })
    expect(asked).toHaveLength(1)
  })

  it('stops at a refused key or a used-up month, and after failures in a row; nothing is written down', async () => {
    for (const id of [ONE, TWO, THREE]) await seed(id, HINDI)
    const refuse = (status) => Object.assign(new Error(`answered ${status}`), { status })
    for (const [status, words] of [[401, /key/], [403, /key/], [429, /requests/]]) {
      const { asked, read } = reader({ [ONE]: refuse(status), [TWO]: refuse(status), [THREE]: refuse(status) })
      expect((await check(read)).audio_problem).toMatch(words)
      expect(asked).toHaveLength(1)
    }
    const { asked, read } = reader({ [ONE]: new Error('down'), [TWO]: new Error('down'), [THREE]: new Error('down') })
    expect((await check(read)).audio_problem).toMatch(/3 titles could not be asked/)
    expect(asked).toHaveLength(3)
    for (const row of Object.values(await now())) expect(row.signals).not.toHaveProperty('audio_checked')
  })

  it('is part of the dub run, and a later check on TMDB keeps what it found', async () => {
    await seed(ONE, HINDI)
    const { read } = reader({ [ONE]: { audio_tamil: 'JioHotstar' } })
    const client = {
      discoverMoviesRaw: async () => ({ results: [], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [{ id: ONE, original_language: 'hi' }], total_pages: 1 }),
      getSeriesDubDetails: async (id) => ({ id, name: 'Series', original_language: 'hi', first_air_date: '2023-01-01', genres: [{ name: 'Drama' }], networks: [{ name: 'Prime Video' }], vote_count: 50 }),
    }
    const run = (extra = {}) => detectTamilDubs({ client, findRemake: null, wikipediaPerRun: 0, dubList: false, syncTitle: async () => true, syncSeries: async () => true, log: quiet, audio: { limit: 25, read, pauseMs: 0 }, ...extra })
    expect(await run()).toMatchObject({ audio_checks: 1, audio_dubs: 1, audio_problem: null })
    await run({ recheckDays: 0 })
    expect((await now())[ONE].signals).toMatchObject({ audio_tamil: 'JioHotstar', audio_checked: isoDate() })
  })
})

describe('one page of the Indian titles on streaming services', () => {
  const film = (tmdbId, ...options) => ({ tmdbId, showType: 'movie', ...show(...options) })
  const page = { shows: [film('movie/11', option('Netflix', 'tel', 'tam')), film('movie/12', option('Zee5', 'tel')), film('movie/13'), { showType: 'movie' }], hasMore: true, nextCursor: 'abc' }

  it('asks for films in one language, the best known first, and reads the audio of each', async () => {
    const asked = []
    const fetchImpl = async (url, options) => { asked.push([new URL(url), options]); return { ok: true, status: 200, json: async () => page } }
    expect(await fetchAudioPage({ mediaType: 'movie', language: 'te', orderBy: 'popularity_alltime', cursor: '9' }, { key: 'secret', fetchImpl })).toEqual({
      titles: new Map([[11, { audio_tamil: 'Netflix' }], [12, { audio_without_tamil: true }], [13, {}]]),
      next: 'abc',
    })
    const [url, options] = asked[0]
    expect(url.pathname).toBe('/v4/shows/search/filters')
    expect(Object.fromEntries(url.searchParams)).toEqual({ country: 'in', show_type: 'movie', show_original_language: 'te', order_by: 'popularity_alltime', order_direction: 'desc', cursor: '9' })
    expect(options.headers['X-API-Key']).toBe('secret')
  })

  it('has no next page at the end', async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ shows: [], hasMore: false, nextCursor: 'abc' }) })
    expect(await fetchAudioPage({ mediaType: 'movie', language: 'te', orderBy: 'popularity_1month' }, { key: 'k', fetchImpl })).toEqual({ titles: new Map(), next: null })
  })

  it('asks for series as whole shows, not with every episode', async () => {
    const asked = []
    const shows = [{ tmdbId: 'tv/21', ...show(option('SonyLiv', 'hin', 'tam')) }, { tmdbId: 'movie/22', ...show(option('Netflix', 'tam')) }]
    const fetchImpl = async (url) => { asked.push(new URL(url)); return { ok: true, status: 200, json: async () => ({ shows, hasMore: false }) } }
    expect(await fetchAudioPage({ mediaType: 'tv', language: 'hi', orderBy: 'popularity_alltime', cursor: null }, { key: 'k', fetchImpl })).toEqual({ titles: new Map([[21, { audio_tamil: 'SonyLIV' }]]), next: null })
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({ country: 'in', show_type: 'series', series_granularity: 'show', show_original_language: 'hi', order_by: 'popularity_alltime', order_direction: 'desc' })
  })
})

describe('a request that gets no answer', () => {
  const answered = (status, body = {}) => ({ ok: status === 200, status, json: async () => body })
  const asking = (...answers) => { let n = 0; const fetchImpl = async () => { const answer = answers[n++]; if (answer instanceof Error) throw answer; return answer }; return { fetchImpl, count: () => n } }

  it('is made once more; a refused one is not', async () => {
    const tamil = answered(200, show(option('Netflix', 'tam')))
    for (const first of [new Error('timeout'), answered(503)]) {
      const { fetchImpl, count } = asking(first, tamil)
      expect(await fetchStreamingAudio('movie', 1, { key: 'k', fetchImpl, retryMs: 0 })).toEqual({ audio_tamil: 'Netflix' })
      expect(count()).toBe(2)
    }
    const down = asking(answered(503), answered(503), tamil)
    await expect(fetchStreamingAudio('movie', 1, { key: 'k', fetchImpl: down.fetchImpl, retryMs: 0 })).rejects.toThrow('503')
    expect(down.count()).toBe(2)
    const refused = asking(answered(429), tamil)
    await expect(fetchStreamingAudio('movie', 1, { key: 'k', fetchImpl: refused.fetchImpl, retryMs: 0 })).rejects.toMatchObject({ status: 429 })
    expect(refused.count()).toBe(1)
  })
})

describe('looking for Indian films and series with Tamil audio', () => {
  const [ONE, TWO, THREE] = [995011, 995012, 995013]
  const ids = [ONE, TWO, THREE].flatMap((id) => [`movie_tmdb_${id}`, `tv_tmdb_${id}`])
  const quiet = { log() {}, warn() {} }
  const cleanup = async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
    await db.delete(appSettings).where(eq(appSettings.key, 'streaming_audio'))
  }
  beforeEach(cleanup)
  afterAll(cleanup)
  const TELUGU = { original_language: 'te', release_year: 2020, genres: ['Drama'], vote_count: 20 }
  const seed = (id, signals) => db.insert(dubDetections).values({ id: `movie_tmdb_${id}`, tmdb_id: id, media_type: 'movie', score: scoreDubSignals(signals), signals, model_version: DUB_MODEL_VERSION })
  const stored = async (id) => (await db.select().from(dubDetections).where(eq(dubDetections.id, `movie_tmdb_${id}`)))[0]
  const seedSeries = (id, signals) => db.insert(dubDetections).values({ id: `tv_tmdb_${id}`, tmdb_id: id, media_type: 'tv', score: scoreDubSignals(signals), signals, model_version: DUB_TV_MODEL_VERSION })
  const storedSeries = async (id) => (await db.select().from(dubDetections).where(eq(dubDetections.id, `tv_tmdb_${id}`)))[0]
  // answer: what each page says; asked: 'te popularity_1month', 'te popularity_alltime 3', 'series te popularity_alltime'
  const pager = (answer) => {
    const asked = []
    return { asked, readPage: async ({ mediaType, language, orderBy, cursor }) => {
      asked.push([mediaType === 'tv' && 'series', language, orderBy, cursor].filter(Boolean).join(' '))
      const page = answer({ mediaType, language, orderBy, cursor, count: asked.length })
      if (page instanceof Error) throw page
      return { titles: new Map(), next: null, ...page }
    } }
  }
  const films = { series: false }
  const find = (readPage, pages, extra = {}) => findStreamingDubs({ pages, readPage, log: quiet, pauseMs: 0, ...extra })

  it('reads what is popular now in each language, then goes on through all of them where it stopped', async () => {
    const { asked, readPage } = pager(({ cursor }) => ({ next: String(Number(cursor || 0) + 1) }))
    await find(readPage, 9, films)
    expect(asked).toEqual(['te popularity_1month', 'ml popularity_1month', 'hi popularity_1month', 'kn popularity_1month',
      'te popularity_alltime', 'ml popularity_alltime', 'hi popularity_alltime', 'kn popularity_alltime', 'te popularity_alltime 1'])
    asked.length = 0
    await find(readPage, 8, films)
    expect(asked.slice(4)).toEqual(['ml popularity_alltime 1', 'hi popularity_alltime 1', 'kn popularity_alltime 1', 'te popularity_alltime 2'])
  })

  it('starts a language again after its last page, or after as many as are worth reading', async () => {
    const { asked, readPage } = pager(({ language, cursor }) => ({ next: language === 'te' ? null : String(Number(cursor || 0) + 1) }))
    await find(readPage, 16, { ...films, deepPages: 2 })
    expect(asked.slice(4)).toEqual(['te popularity_alltime', 'ml popularity_alltime', 'hi popularity_alltime', 'kn popularity_alltime',
      'te popularity_alltime', 'ml popularity_alltime 1', 'hi popularity_alltime 1', 'kn popularity_alltime 1',
      'te popularity_alltime', 'ml popularity_alltime', 'hi popularity_alltime', 'kn popularity_alltime'])
  })

  it('gives the films with Tamil audio, and writes it into the checks there are', async () => {
    await seed(ONE, { ...TELUGU, audio_without_tamil: true, audio_checked: '2026-01-01' })
    await seed(TWO, TELUGU)
    const { readPage } = pager(({ count }) => (count === 1 ? { titles: new Map([[ONE, { audio_tamil: 'Netflix' }], [TWO, { audio_without_tamil: true }], [THREE, { audio_tamil: 'ZEE5' }]]) } : {}))
    const { found, stats } = await find(readPage, 4)
    expect(found).toEqual({ movie: new Map([[ONE, 'Netflix'], [THREE, 'ZEE5']]), tv: new Map() })
    expect(stats).toEqual({ audio_pages: 4, audio_films: 2, audio_series: 0, audio_pages_problem: null })
    const one = await stored(ONE)
    expect(one.signals).toEqual({ ...TELUGU, audio_tamil: 'Netflix', audio_checked: isoDate() })
    expect(one.score).toBeGreaterThan(SHOWN_LEVELS.strict)
    // without Tamil proves nothing for a film: left as it is
    expect((await stored(TWO)).signals).toEqual(TELUGU)
    expect(await stored(THREE)).toBeUndefined()
  })

  it('stops at a refused key, a used-up month or failures in a row, and goes on from there the next time', async () => {
    const refused = pager(() => Object.assign(new Error('no'), { status: 429 }))
    expect((await find(refused.readPage, 8)).stats.audio_pages_problem).toMatch(/requests/)
    expect(refused.asked).toHaveLength(1)
    const down = pager(({ count }) => (count > 4 ? new Error('down') : {}))
    expect((await find(down.readPage, 12)).stats).toMatchObject({ audio_pages: 4, audio_pages_problem: expect.stringMatching(/could not be read/) })
    expect(down.asked).toHaveLength(7)
    const { asked, readPage } = pager(() => ({}))
    await find(readPage, 6)
    expect(asked.slice(4)).toEqual(['series te popularity_alltime', 'te popularity_alltime'])
  })

  it('every third page after the popular ones is one of series, a language to its end before the next', async () => {
    const { asked, readPage } = pager(({ mediaType, language, cursor }) => ({ next: mediaType === 'tv' && language === 'te' && cursor ? null : String(Number(cursor || 0) + 1) }))
    await find(readPage, 10)
    expect(asked.slice(4)).toEqual(['series te popularity_alltime', 'te popularity_alltime', 'ml popularity_alltime',
      'series te popularity_alltime 1', 'hi popularity_alltime', 'kn popularity_alltime'])
    asked.length = 0
    await find(readPage, 14, { seriesPages: 2 })
    expect(asked.filter((page) => page.startsWith('series'))).toEqual(['series ml popularity_alltime', 'series ml popularity_alltime 1', 'series hi popularity_alltime', 'series hi popularity_alltime 1'])
    asked.length = 0
    await find(readPage, 14, { seriesPages: 1 })
    expect(asked.filter((page) => page.startsWith('series'))).toEqual(['series kn popularity_alltime', 'series te popularity_alltime', 'series ml popularity_alltime', 'series hi popularity_alltime'])
  })

  it('goes on with the films where a run without series left them', async () => {
    const value = JSON.stringify({ turn: 2, places: { hi: { cursor: '7', read: 7 } } })
    await db.insert(appSettings).values({ key: 'streaming_audio', value })
    const { asked, readPage } = pager(() => ({}))
    await find(readPage, 6)
    expect(asked.slice(4)).toEqual(['series te popularity_alltime', 'hi popularity_alltime 7'])
  })

  it('a page of series that fails is read again the next time', async () => {
    const down = pager(({ mediaType }) => (mediaType === 'tv' ? new Error('down') : {}))
    expect((await find(down.readPage, 5)).stats.audio_pages_problem).toMatch(/could not be read/)
    const { asked, readPage } = pager(() => ({}))
    await find(readPage, 5)
    expect(asked[4]).toBe('series te popularity_alltime')
  })

  it('writes the Tamil audio of a series into its check, not into a film with the same number', async () => {
    await seed(ONE, TELUGU)
    await seedSeries(ONE, HINDI)
    const { readPage } = pager(({ mediaType }) => (mediaType === 'tv' ? { titles: new Map([[ONE, { audio_tamil: 'JioHotstar' }], [TWO, { audio_without_tamil: true }]]) } : {}))
    const { found, stats } = await find(readPage, 5)
    expect(found).toEqual({ movie: new Map(), tv: new Map([[ONE, 'JioHotstar']]) })
    expect(stats).toMatchObject({ audio_films: 0, audio_series: 1 })
    const one = await storedSeries(ONE)
    expect(one.signals).toEqual({ ...HINDI, audio_tamil: 'JioHotstar', audio_checked: isoDate() })
    expect(one.score).toBeGreaterThan(SHOWN_LEVELS.strict)
    expect((await stored(ONE)).signals).toEqual(TELUGU)
  })

  it('reads nothing at 0 pages', async () => {
    const { asked, readPage } = pager(() => ({}))
    expect((await find(readPage, 0)).found).toEqual({ movie: new Map(), tv: new Map() })
    expect(asked).toEqual([])
  })

  it('in the dub run, a film found is checked and added, and one checked before is added too', async () => {
    await seed(ONE, TELUGU)
    const { readPage } = pager(({ count }) => (count === 1 ? { titles: new Map([[ONE, { audio_tamil: 'Netflix' }], [TWO, { audio_tamil: 'ZEE5' }], [THREE, { audio_tamil: 'Netflix' }]]) } : {}))
    const added = []
    const client = {
      discoverMoviesRaw: async () => ({ results: [], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
      getMovieDubDetails: async (id) => ({ id, title: `Film ${id}`, original_language: 'te', release_date: '2020-01-01', genres: [{ name: 'Drama' }], vote_count: 5 }),
    }
    // the last one was remade in Tamil: that film is the Tamil version, not a dub
    const findRemake = async (film) => (film.id === THREE ? { tmdb_id: 7, title: 'Remake' } : null)
    const stats = await detectTamilDubs({ client, findRemake, remakeBackfill: 0, wikipediaPerRun: 0, dubList: false, syncTitle: async (id) => added.push(id), syncSeries: async () => true, log: quiet, audio: { limit: 0 }, audioPages: { pages: 4, readPage, pauseMs: 0 } })
    expect(stats).toMatchObject({ audio_pages: 4, audio_films: 3, audio_series: 0, audio_pages_problem: null })
    expect([...new Set(added)].sort()).toEqual([ONE, TWO])
    expect((await stored(TWO)).signals).toMatchObject({ audio_tamil: 'ZEE5', audio_checked: isoDate() })
    expect((await stored(THREE)).score).toBe(0)
  })

  it('in the dub run, a series found is checked and added, but not a daily soap or a talk show', async () => {
    const shows = { [ONE]: { genres: [{ name: 'Drama' }], number_of_episodes: 8 }, [TWO]: { genres: [{ name: 'Soap' }], number_of_episodes: 900 }, [THREE]: { genres: [{ name: 'Talk' }], number_of_episodes: 20 } }
    const { asked, readPage } = pager(({ mediaType }) => (mediaType === 'tv' ? { titles: new Map(Object.keys(shows).map((id) => [Number(id), { audio_tamil: 'ZEE5' }])) } : {}))
    const added = []
    const client = {
      discoverMoviesRaw: async () => ({ results: [], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
      getSeriesDubDetails: async (id) => ({ id, name: `Series ${id}`, original_language: 'hi', first_air_date: '2023-01-01', vote_count: 3, ...shows[id] }),
    }
    const run = (extra) => detectTamilDubs({ client, findRemake: null, wikipediaPerRun: 0, dubList: false, syncTitle: async () => true, syncSeries: async (id) => added.push(id), log: quiet, audio: { limit: 0 }, audioPages: { pages: 5, readPage, pauseMs: 0 }, ...extra })
    expect(await run()).toMatchObject({ audio_films: 0, audio_series: 3, series: { checked: 3 } })
    expect([...new Set(added)]).toEqual([ONE])
    expect((await storedSeries(ONE)).signals).toMatchObject({ audio_tamil: 'ZEE5', audio_checked: isoDate() })
    for (const id of [TWO, THREE]) expect((await storedSeries(id)).score).toBe(0)
    // with the series' checks turned off, no page is spent on them
    asked.length = 0
    await run({ maxSeriesChecks: 0 })
    expect(asked.filter((page) => page.startsWith('series'))).toEqual([])
  })
})
