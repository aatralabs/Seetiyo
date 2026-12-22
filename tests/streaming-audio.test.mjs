// Tamil audio on streaming services in India (src/language/streaming-audio.js): asked once a dub
// run for titles that only the estimate calls a dub
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { dubDetections } from '../src/db/schema.js'
import { dubLabel } from '../src/catalog/engine.js'
import { explainDub } from '../src/language/dub-changes.js'
import { detectTamilDubs } from '../src/language/dub-detector.js'
import { DUB_TV_MODEL_VERSION, scoreDubSignals, SHOWN_LEVELS } from '../src/language/dub-signals.js'
import { audioIn, checkStreamingAudio, fetchStreamingAudio } from '../src/language/streaming-audio.js'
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
    expect(await fetchStreamingAudio('movie', 6, { key: 'secret', fetchImpl: answer(404) })).toEqual({})
    await expect(fetchStreamingAudio('movie', 6, { key: 'secret', fetchImpl: answer(500) })).rejects.toThrow(/answered 500/)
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
