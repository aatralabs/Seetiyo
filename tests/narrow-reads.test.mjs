// The update jobs run far from the database, which may count what it sends: what they ask for over
// the whole library comes counted or cut to what is needed, not as every title's row
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { like, inArray } from 'drizzle-orm'
import { advertisedBrowseCatalogs, clearBrowseCache, streamingOffered } from '../src/catalog/browse.js'
import { db, pool } from '../src/db/index.js'
import { dubDetections, languageClassifications, streamingProviders, titles, titleStreaming } from '../src/db/schema.js'
import { detectTamilDubs } from '../src/language/dub-detector.js'
import { DUB_MODEL_VERSION, scoreDubSignals } from '../src/language/dub-signals.js'

const PROVIDERS = [9987001, 9987002]
const cleanup = async () => {
  await db.delete(titles).where(like(titles.id, '%_tmdb_9987%'))
  await db.delete(dubDetections).where(like(dubDetections.id, '%_tmdb_9987%'))
  await db.delete(streamingProviders).where(inArray(streamingProviders.id, PROVIDERS))
  clearBrowseCache()
}
let read
beforeEach(async () => {
  await cleanup()
  read = [] // every row the database sent
  const query = pool.query.bind(pool)
  vi.spyOn(pool, 'query').mockImplementation(async (...asked) => {
    const answer = await query(...asked)
    read.push({ text: asked[0].text ?? asked[0], rows: answer.rows })
    return answer
  })
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(cleanup)

describe('the whole library', () => {
  const store = async (type, from, count, genres, services) => {
    const rows = Array.from({ length: count }, (_, at) => ({ id: `${type}_tmdb_${from + at}`, tmdb_id: from + at, title: `Vynarrow ${from + at}`, media_type: type, tmdb_language: 'ta', release_date: '2018-02-02', status: 'Released', poster_path: '/p.jpg', genres: JSON.stringify(genres), vote_count: 20 }))
    await db.insert(titles).values(rows)
    await db.insert(languageClassifications).values(rows.map(({ id }) => ({ id: `c:${id}`, title_id: id, tamil_audio: 'original', is_verified: true })))
    await db.insert(titleStreaming).values(rows.map(({ id }, at) => ({ title_id: id, digital_dates: {}, providers: { IN: Object.fromEntries((at % 2 ? services : [...services].reverse()).map((service) => [service, ['flatrate']])) } })))
  }
  beforeEach(async () => {
    await db.insert(streamingProviders).values([{ id: PROVIDERS[0], name: 'Vyone' }, { id: PROVIDERS[1], name: 'Vytwo', logo_path: '/l.png' }])
    await store('movie', 998700, 20, ['Western', 'Music'], PROVIDERS)
    await store('movie', 998730, 10, ['Western'], PROVIDERS.slice(0, 1))
    await store('tv', 998750, 6, ['Kids'], PROVIDERS.slice(1))
    read = []
  })

  it('the services on offer are counted by the database', async () => {
    const { all, services } = await streamingOffered('ta')
    const mine = Object.fromEntries(services.filter((service) => service.name.startsWith('Vy')).map((service) => [service.name, [service.movies, service.series, service.logo_path]]))
    expect(mine).toEqual({ Vyone: [30, 0, null], Vytwo: [20, 6, '/l.png'] })
    expect(all.movies).toBeGreaterThanOrEqual(30)
    const sent = read.filter(({ text }) => /title_streaming/.test(text)).flatMap(({ rows }) => rows)
    expect(sent.length).toBeLessThan(10) // not one for each of the 36
  })

  it('the genres on offer come once each, not with every title', async () => {
    const offered = new Map((await advertisedBrowseCatalogs()).map((catalog) => [catalog.id, catalog.options]))
    expect(offered.get('ta_browse_genre_movies')).toEqual(expect.arrayContaining(['Music', 'Western']))
    expect(offered.get('ta_browse_genre_series')).toEqual(expect.arrayContaining(['Kids']))
    const sent = read.filter(({ text }) => /"genres" from "titles"/.test(text))
    expect(sent.length).toBeGreaterThan(0)
    for (const { rows } of sent) expect(rows.length).toBeLessThan(10)
  })
})

describe('the dub checks', () => {
  const SIGNALS = { original_language: 'te', genres: ['Action'], spoken_tamil: false, vote_count: 500, release_year: 2021 }
  const LISTED = 998770
  const MANY = Array.from({ length: 12 }, (_, at) => LISTED + at)
  const imdb = (n) => `tt${String(9100000 + n)}`
  const file = Object.fromEntries(Array.from({ length: 1200 }, (_, n) => [`T${n}|2004`, [`T${n}`, '2004', imdb(n)]]))
  const client = {
    discoverMoviesRaw: async () => ({ results: MANY.map((id) => ({ id, original_language: 'te' })), total_pages: 1 }),
    discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
    getMovieDubDetails: async () => { throw new Error('checked lately') },
    findByImdbId: async (id) => ({ movie: id === imdb(3) ? LISTED : 1, tv: null }),
  }
  const run = () => detectTamilDubs({
    client, findRemake: null, wikipediaPerRun: 0, dubList: true, readList: async () => file, readAnime: async () => [], checked: new Map(), listLookups: 5000,
    syncTitle: async () => true, syncSeries: async () => true, log: { log() {}, warn() {} },
  })

  it('are read whole only where something changes', async () => {
    await db.insert(dubDetections).values(MANY.map((id) => ({ id: `movie_tmdb_${id}`, tmdb_id: id, media_type: 'movie', score: scoreDubSignals(SIGNALS), signals: SIGNALS, model_version: DUB_MODEL_VERSION })))
    process.env.DUB_LIST = 'on'
    try {
      read = []
      expect(await run()).toMatchObject({ list_changed: 1, checked: 0, failed: 0 })
      const whole = () => read.flatMap(({ rows }) => rows ?? []).filter((row) => JSON.stringify(row).includes('spoken_tamil'))
      expect(whole()).toHaveLength(1)
      const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [`movie_tmdb_${LISTED}`]))
      expect(row.signals).toEqual({ ...SIGNALS, listed_dub: true })
      expect(row.score).toBeCloseTo(scoreDubSignals(row.signals))
      read = []
      expect(await run()).toMatchObject({ list_changed: 0, checked: 0 })
      expect(whole()).toHaveLength(0)
    } finally {
      process.env.DUB_LIST = 'off'
      await db.execute("DELETE FROM app_settings WHERE key = 'dub_list'")
    }
  })
})
