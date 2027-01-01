// How many times an answer asks the database: a hosted database counts (and may limit) every
// question, and each one is a wait. What is shown must stay the same with fewer of them.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, inArray, like, sql } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import pg from 'pg'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { searchFallbackMetas, clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { db } from '../src/db/index.js'
import { appSettings, corrections, derivedValues, dubDetections, languageClassifications, people, remakeLinks, streamingProviders, titleDetails, titlePeople, titles, titleStreaming, titleTranslations } from '../src/db/schema.js'
import { derivedValue, forgetDerived } from '../src/db/derived.js'
import { forgetCorrections } from '../src/db/corrections.js'
import { clearOpenings } from '../src/tmdb/client.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'

const film = (n) => `movie_tmdb_${n}`
const FILM = 998001, REMAKE = 998002, PLAIN = 998003, NEW = 998010, HIDDEN = 998011
const SERIES = 998020
const NETFLIX = 9980001, PRIME = 9980002
const episode = { id: 'tt9980020:1:1', title: 'Pilot', season: 1, episode: 1 }
const extras = (more = {}) => ({ runtime: '142 min', status: 'Released', credits: { cast: [{ name: 'Lead Actor' }], directors: [{ name: 'The Director' }], writers: [] }, ...more })

let statements
const texts = () => statements.mock.calls.map(([query]) => (typeof query === 'string' ? query : query.text).replace(/\s+/g, ' ').trim())
// The statements one piece of work makes
async function trips(work) {
  statements.mockClear()
  const result = await work()
  return { result, made: texts() }
}
const open = (path) => app.request(`/meta/${path}.json`).then(async (res) => ({ status: res.status, cache: res.headers.get('cache-control'), meta: (await res.json()).meta }))

async function cleanup() {
  await db.delete(corrections).where(like(corrections.title_id, '%_tmdb_9980%'))
  await db.delete(remakeLinks).where(inArray(remakeLinks.original_tmdb_id, [FILM, REMAKE, PLAIN]))
  await db.delete(dubDetections).where(like(dubDetections.id, '%_tmdb_9980%'))
  await db.delete(titles).where(like(titles.id, '%_tmdb_9980%'))
  await db.delete(streamingProviders).where(inArray(streamingProviders.id, [NETFLIX, PRIME]))
  await db.delete(people).where(inArray(people.id, [9980100, 9980101, 9980102]))
  await db.delete(derivedValues).where(like(derivedValues.key, 'test:trips%'))
  forgetCorrections()
  titleCache.clear()
  clearOpenings()
  clearSearchFallbackCache()
}

const serverKey = tmdbClient.serverApiKey
beforeEach(async () => {
  await cleanup()
  tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('TMDB is not to be asked'))
  await db.insert(streamingProviders).values([{ id: NETFLIX, name: 'Netflix' }, { id: PRIME, name: 'Amazon Prime Video' }])
  await db.insert(titles).values([
    { id: film(FILM), tmdb_id: FILM, imdb_id: 'tt9980001', title: 'Pokiri Copy', media_type: 'movie', tmdb_language: 'te', overview: 'The story.', release_date: '2006-04-28', status: 'Released', is_adult: false },
    { id: film(REMAKE), tmdb_id: REMAKE, imdb_id: 'tt9980002', title: 'Pokkiri Copy', media_type: 'movie', tmdb_language: 'ta', overview: 'Again.', release_date: '2007-01-12', status: 'Released', is_adult: false },
    { id: film(PLAIN), tmdb_id: PLAIN, title: 'Plain', media_type: 'movie', tmdb_language: 'ta', overview: 'Only this.', release_date: '2001-01-12', status: 'Released' },
    { id: `tv_tmdb_${SERIES}`, tmdb_id: SERIES, imdb_id: 'tt9980020', title: 'A Series', media_type: 'tv', tmdb_language: 'ko', overview: 'Long.', release_date: '2020-01-12', status: 'Ended', is_adult: false },
  ])
  const later = sql`now() + interval '5 days'`
  await db.insert(titleDetails).values([
    { title_id: film(FILM), extras: extras(), extras_fresh_until: later, extras_fetched_at: sql`now()` },
    { title_id: film(REMAKE), extras: extras(), extras_fresh_until: later, extras_fetched_at: sql`now()` },
    { title_id: `tv_tmdb_${SERIES}`, extras: extras({ status: 'Ended' }), extras_fresh_until: later, extras_fetched_at: sql`now()`, videos: [episode], videos_fresh_until: later, videos_fetched_at: sql`now()` },
  ])
  await db.insert(titleStreaming).values([
    // (a service number that is none is passed over)
    { title_id: film(FILM), providers: { IN: { [NETFLIX]: { kinds: ['flatrate'] }, [PRIME]: { kinds: ['flatrate'] }, odd: { kinds: ['free'] } }, US: { [PRIME]: { kinds: ['ads'] } } }, digital_dates: {} },
    { title_id: `tv_tmdb_${SERIES}`, providers: { US: { [NETFLIX]: { kinds: ['flatrate'] } } }, digital_dates: {} },
  ])
  await db.insert(dubDetections).values([
    { id: film(FILM), tmdb_id: FILM, media_type: 'movie', score: 0.99, signals: { original_language: 'te', wikipedia_tamil_dub: true }, model_version: 'test' },
  ])
  // Pokkiri is stored: its name is ours; the other remake isn't, so its name is the link's
  await db.insert(remakeLinks).values([
    { original_tmdb_id: FILM, remake_tmdb_id: REMAKE, original_title: 'Old name', original_year: 2006, original_language: 'te', remake_title: 'Pokkiri (film)', remake_year: 2007, remake_language: 'ta', source_tmdb_id: FILM },
    { original_tmdb_id: FILM, remake_tmdb_id: 998099, original_title: 'Old name', original_year: 2006, original_language: 'te', remake_title: 'Wanted Copy', remake_year: 2009, remake_language: 'hi', source_tmdb_id: FILM },
  ])
  statements = vi.spyOn(pg.Client.prototype, 'query')
})
afterEach(() => {
  vi.restoreAllMocks()
  tmdbClient.serverApiKey = serverKey
})
afterAll(cleanup)

describe('the page of a stored title is read in one trip', () => {
  const DESCRIPTION = 'The story.\n\nStreaming on Netflix and Amazon Prime Video. (India; source: JustWatch)'

  it('a film with everything a page can show, by its IMDb id and by its TMDB id', async () => {
    for (const id of ['tt9980001', `tmdb:${FILM}`]) {
      titleCache.clear()
      const { result, made } = await trips(() => open(`movie/${id}`))
      expect(made, id).toHaveLength(1)
      expect(result.status).toBe(200)
      expect(result.meta).toMatchObject({ id: 'tt9980001', name: 'Pokiri Copy', runtime: '142 min', cast: ['Lead Actor'], director: ['The Director'] })
      expect(result.meta.description.startsWith(DESCRIPTION)).toBe(true)
      expect(result.meta.description).toContain('Tamil dub')
      expect(result.meta.description).toContain('Remade as Pokkiri Copy (2007, Tamil) and Wanted Copy (2009, Hindi).')
      expect(result.meta.links.filter((link) => link.category === 'Remade as').map((link) => link.name)).toEqual(['Pokkiri Copy (2007, Tamil)', 'Wanted Copy (2009, Hindi)'])
      expect(result.cache).not.toContain('no-store')
    }
  })

  it('a remake names its original as we store it', async () => {
    expect((await open('movie/tt9980002')).meta.description).toBe('Again.\n\nRemake of Pokiri Copy (2006, Telugu).')
  })

  it('a series with its episodes', async () => {
    const { result, made } = await trips(() => open('series/tt9980020'))
    expect(made).toHaveLength(1)
    expect(result.meta.videos).toEqual([episode])
    expect(result.meta.description).toBe('Long.') // on no service in India
  })

  it('a very long episode list is read on its own, and only by a process that does not have it', async () => {
    // (text that does not compress: the size that counts is the stored one)
    const videos = Array.from({ length: 3000 }, (_, index) => ({ ...episode, id: `tt9980020:1:${index + 1}`, episode: index + 1, title: createHash('sha256').update(String(index)).digest('hex') }))
    await db.update(titleDetails).set({ videos }).where(eq(titleDetails.title_id, `tv_tmdb_${SERIES}`))
    const first = await trips(() => open('series/tt9980020'))
    expect(first.result.meta.videos).toEqual(videos)
    expect(first.made).toHaveLength(2)
    const again = await trips(() => open('series/tt9980020'))
    expect(again.result.meta.videos).toEqual(videos)
    expect(again.made).toHaveLength(1)
    // the page's own read never carries it
    expect((await CatalogEngine.storedPage('tt9980020', 'series')).videos.text).toBeUndefined()
  })

  // (text that does not compress: what counts for a long one is the stored size)
  const longList = (episodes) => Array.from({ length: episodes }, (_, index) => ({ ...episode, id: `tt9980020:1:${index + 1}`, episode: index + 1, title: `அத்தியாயம் "${index + 1}" ${createHash('sha256').update(String(index)).digest('hex')}` }))
  const keepList = (videos, more = {}) => db.update(titleDetails).set({ videos, ...more }).where(eq(titleDetails.title_id, `tv_tmdb_${SERIES}`))
  const hoursAgo = (hours) => ({ videos_fresh_until: sql`now() - interval '1 hour'`, videos_fetched_at: sql`now() - ${`${hours} hours`}::interval` })

  it('a very long episode list goes out as it is kept: it is not taken apart and put together again', async () => {
    const videos = longList(3000)
    await keepList(videos)
    const parse = vi.spyOn(JSON, 'parse')
    const stringify = vi.spyOn(JSON, 'stringify')
    const answers = [await app.request('/meta/series/tt9980020.json'), await app.request('/meta/series/tt9980020.json')]
    const largest = [Math.max(...parse.mock.calls.map(([text]) => String(text).length)), Math.max(0, ...stringify.mock.results.map(({ value }) => value?.length ?? 0))]
    vi.mocked(parse).mockRestore()
    vi.mocked(stringify).mockRestore()
    expect(Math.max(...largest)).toBeLessThan(100_000)
    for (const answer of answers) {
      expect(answer.headers.get('content-type')).toBe('application/json')
      expect(answer.headers.get('cache-control')).toBe('public, max-age=300')
      const { meta } = await answer.json()
      expect(meta).toMatchObject({ id: 'tt9980020', name: 'A Series', description: 'Long.' })
      expect(meta.videos).toEqual(videos)
    }
  })

  it('a list of thousands of episodes, which the daily update fetches again, is not fetched by opening its page', async () => {
    const fetched = vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: [episode], written: Promise.resolve(true) })
    const huge = longList(4000)
    await keepList(huge, hoursAgo(30))
    const page = await open('series/tt9980020')
    expect(page.meta.videos).toHaveLength(4000)
    expect(page.cache).toBe('public, max-age=300')
    expect(fetched).not.toHaveBeenCalled()
    // the update has missed it: the page has it fetched
    titleCache.clear()
    await keepList(huge, hoursAgo(40))
    const late = await open('series/tt9980020')
    expect(late.meta.videos).toHaveLength(4000)
    expect(late.cache).toBe('no-store')
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1))
  })

  it('a daily show of a thousand episodes still has new ones the same day', async () => {
    const fetched = vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: [episode], written: Promise.resolve(true) })
    await keepList(longList(1000), hoursAgo(7))
    expect((await open('series/tt9980020')).meta.videos).toHaveLength(1000)
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1))
  })

  it('an IMDb id under the other type is not this title', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({ movie_results: [], tv_results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect((await open('series/tt9980001')).status).toBe(404)
  })

  it('details read with the page are not read again when none are kept: TMDB is asked', async () => {
    vi.spyOn(tmdbClient, 'getDetailsExtras').mockResolvedValue(extras({ runtime: '99 min' }))
    const { result, made } = await trips(() => open(`movie/tmdb:${PLAIN}`))
    expect(result.meta).toMatchObject({ runtime: '99 min', description: 'Only this.' })
    expect(made.filter((text) => /^select/i.test(text))).toHaveLength(1)
  })

  it('stale details are shown at once and asked for again', async () => {
    await db.update(titleDetails).set({ extras_fresh_until: sql`now() - interval '1 minute'` }).where(eq(titleDetails.title_id, film(FILM)))
    const ask = vi.spyOn(tmdbClient, 'getDetailsExtras').mockResolvedValue(extras({ runtime: '99 min' }))
    const page = await open('movie/tt9980001')
    expect(page.meta.runtime).toBe('142 min')
    expect(page.cache).toContain('no-store')
    await vi.waitFor(async () => {
      const [kept] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, film(FILM)))
      expect(kept.extras.runtime).toBe('99 min')
    })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('after a refresh the page waited for, everything on it is from after the refresh', async () => {
    await db.update(titles).set({ release_date: '', status: 'In Production', updated_at: sql`now() - interval '20 days'` }).where(eq(titles.id, film(FILM)))
    vi.spyOn(TMDBService, 'refreshTitle').mockImplementation(async () => {
      await db.update(titleDetails).set({ extras: extras({ runtime: '150 min' }) }).where(eq(titleDetails.title_id, film(FILM)))
      await db.update(titleStreaming).set({ providers: { IN: { [NETFLIX]: { kinds: ['flatrate'] } } } }).where(eq(titleStreaming.title_id, film(FILM)))
      return (await db.update(titles).set({ release_date: '2020-01-01', status: 'Released' }).where(eq(titles.id, film(FILM))).returning())[0]
    })
    const { meta } = await open('movie/tt9980001')
    expect(meta).toMatchObject({ releaseInfo: '2020-01-01', runtime: '150 min' })
    expect(meta.description).toContain('Streaming on Netflix. (India')
  })
})

describe('a title new to us', () => {
  const answer = {
    id: NEW, title: 'Brand New', original_title: 'Brand New', original_language: 'ta', status: 'Released', release_date: '2022-06-03', imdb_id: 'tt9980010', overview: 'Fresh.', runtime: 121,
    genres: [], images: { logos: [] }, keywords: { keywords: [] }, videos: { results: [] },
    credits: { cast: [{ id: 9980100, name: 'First', order: 0 }, { id: 9980101, name: 'Second', order: 1 }], crew: [{ id: 9980102, name: 'Maker', job: 'Director' }] },
    release_dates: { results: [] },
    'watch/providers': { results: { IN: { flatrate: [{ provider_id: NETFLIX, provider_name: 'Netflix' }] } } },
    translations: { translations: [{ iso_639_1: 'ta', iso_3166_1: 'IN', data: { title: 'புதியது', overview: 'கதை' } }] },
  }
  const fromTmdb = (body) => vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
  const stored = async () => ({
    people: (await db.select().from(titlePeople).where(eq(titlePeople.title_id, film(NEW))).orderBy(titlePeople.role, titlePeople.position)).map((row) => [row.role, row.person_id]),
    translations: (await db.select().from(titleTranslations).where(eq(titleTranslations.title_id, film(NEW)))).map((row) => row.title),
    streaming: (await db.select().from(titleStreaming).where(eq(titleStreaming.title_id, film(NEW))))[0],
  })

  it('is stored in one trip, and its page is then read in one', async () => {
    fromTmdb(answer)
    const { result, made } = await trips(() => open(`movie/tmdb:${NEW}`))
    expect(result.meta).toMatchObject({ name: 'Brand New', runtime: '121 min', cast: ['First', 'Second'] })
    expect(result.meta.description).toBe('Fresh.\n\nStreaming on Netflix. (India; source: JustWatch)')
    // looked for; hidden?; stored with its people, services, Tamil text, details and language; the page
    expect(made).toHaveLength(4)
    expect(made[2]).toMatch(/^WITH /)
    expect(await stored()).toMatchObject({ people: [['cast', 9980100], ['cast', 9980101], ['director', 9980102]], translations: ['புதியது'], streaming: { providers: { IN: { [NETFLIX]: { kinds: ['flatrate'], since: null } } } } })
  })

  // Everything stored of the title but the times, by table
  const everything = async () => {
    const without = (row, ...keys) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
    const of = async (table, order, ...keys) => (await db.select().from(table).where(eq(table.title_id, film(NEW))).orderBy(order)).map((row) => without(row, ...keys))
    const [row] = await db.select().from(titles).where(eq(titles.id, film(NEW)))
    expect(row.created_at).toBeInstanceOf(Date)
    return {
      title: row && without(row, 'created_at', 'updated_at', 'extras_synced_at'),
      cast: await of(titlePeople, titlePeople.id),
      people: (await db.select().from(people).where(inArray(people.id, [9980100, 9980101, 9980102])).orderBy(people.id)).map((person) => without(person, 'updated_at', 'created_at')),
      streaming: await of(titleStreaming, titleStreaming.title_id, 'checked_at'),
      translations: await of(titleTranslations, titleTranslations.id, 'created_at', 'updated_at'),
      language: await of(languageClassifications, languageClassifications.id, 'last_verified', 'created_at', 'updated_at'),
      details: await of(titleDetails, titleDetails.title_id, 'extras_fresh_until', 'extras_fetched_at'),
    }
  }

  it('stored in one trip, it is what an update stores', async () => {
    fromTmdb(answer)
    const row = await TMDBService.getTitleByTmdbId(NEW)
    const opened = await everything()
    expect(row).toEqual((await db.select().from(titles).where(eq(titles.id, film(NEW))))[0])
    const [kept] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, film(NEW)))
    expect(kept.extras_fresh_until.getTime()).toBeGreaterThan(kept.extras_fetched_at.getTime())
    await db.delete(titles).where(eq(titles.id, film(NEW)))
    titleCache.clear()
    clearOpenings()
    await TMDBService.syncMovie(NEW)
    expect(await everything()).toEqual(opened)
    expect(opened).toMatchObject({ title: { title: 'Brand New', runtime: 121 }, language: [{ tamil_audio: 'original', is_verified: true }] })
    expect([opened.cast.length, opened.people.length, opened.streaming.length, opened.translations.length, opened.details.length]).toEqual([3, 3, 1, 1, 1])
  })

  it('stored by someone else in the same moment, it is brought up to date like a stored one', async () => {
    fromTmdb(answer)
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      await db.insert(titles).values({ id: film(NEW), tmdb_id: NEW, title: 'Older name', media_type: 'movie', tmdb_language: 'ta' })
      await db.insert(people).values({ id: 9980102, name: 'Maker' })
      await db.insert(titlePeople).values({ id: `${film(NEW)}:composer:9980102`, title_id: film(NEW), person_id: 9980102, role: 'composer', position: 0 })
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    expect(await TMDBService.getTitleByTmdbId(NEW)).toMatchObject({ title: 'Brand New' })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(await stored()).toMatchObject({ people: [['cast', 9980100], ['cast', 9980101], ['director', 9980102]], translations: ['புதியது'] })
  })

  it('is stored whole or not at all', async () => {
    fromTmdb({ ...answer, credits: { cast: [{ id: 9980100, name: 'First', order: 0 }, { id: 99801000000000, name: 'No such number', order: 1 }], crew: [] } })
    await expect(TMDBService.getTitleByTmdbId(NEW)).rejects.toMatchObject({ isDB: true })
    expect(await db.select().from(titles).where(eq(titles.id, film(NEW)))).toEqual([])
    expect(await db.select().from(people).where(eq(people.id, 9980100))).toEqual([])
  })

  it('from abroad, its dub check takes one trip to read what is known of it and one to store', async () => {
    const list = await db.select().from(appSettings).where(eq(appSettings.key, 'dub_list'))
    await db.insert(appSettings).values({ key: 'dub_list', value: JSON.stringify({ looked: {}, complete: true, films: [NEW], series: [] }) })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: sql`excluded.value` } })
    vi.stubEnv('DUB_ON_OPEN', 'on')
    vi.stubEnv('DUB_LIST', 'on')
    try {
      fromTmdb({ ...answer, original_language: 'en', translations: { translations: [] } })
      const { result, made } = await trips(() => open(`movie/tmdb:${NEW}`))
      expect(made).toHaveLength(6)
      const [check] = await db.select().from(dubDetections).where(eq(dubDetections.id, film(NEW)))
      expect(check.signals).toMatchObject({ listed_dub: true, original_language: 'en' })
      expect(result.meta.description).toContain('Tamil dub: named in a public list')
    } finally {
      vi.unstubAllEnvs()
      await db.delete(appSettings).where(eq(appSettings.key, 'dub_list'))
      if (list.length) await db.insert(appSettings).values(list)
    }
  })

  it('fetched again, what it no longer has goes, and the day it reached a service stays', async () => {
    fromTmdb(answer)
    await TMDBService.syncMovie(NEW)
    await db.update(titleStreaming).set({ providers: { IN: { [NETFLIX]: { kinds: ['flatrate'], since: '2026-01-02' } } }, streaming_since: { IN: '2026-01-02' } }).where(eq(titleStreaming.title_id, film(NEW)))
    titleCache.clear()
    clearOpenings()
    fromTmdb({ ...answer, credits: { cast: [{ id: 9980101, name: 'Second', order: 0 }], crew: [] }, translations: { translations: [] } })
    await TMDBService.syncMovie(NEW)
    expect(await stored()).toMatchObject({ people: [['cast', 9980101]], translations: [], streaming: { streaming_since: { IN: '2026-01-02' }, providers: { IN: { [NETFLIX]: { since: '2026-01-02' } } } } })
  })

  it('a page whose parts cannot be read after it was stored still opens, and is not kept', async () => {
    fromTmdb(answer)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const read = CatalogEngine.storedPage
    let reads = 0
    vi.spyOn(CatalogEngine, 'storedPage').mockImplementation(function (...args) {
      if (++reads > 1) throw new Error('database gone')
      return read.apply(this, args)
    })
    const page = await open(`movie/tmdb:${NEW}`)
    expect(reads).toBe(2)
    expect(page.status).toBe(200)
    expect(page.meta).toMatchObject({ name: 'Brand New', runtime: '121 min', description: 'Fresh.' })
    expect(page.cache).toContain('no-store')
  })
})

describe('TMDB’s matches of a search', () => {
  const match = (id, title) => ({ id, title, original_language: 'ta', poster_path: '/p.jpg', release_date: '2001-05-01', vote_average: 6, genre_ids: [], overview: '' })
  const hide = (n) => db.insert(corrections).values({ id: `hide:${film(n)}`, title_id: film(n), value: true, title: 'Hidden' })

  it('which of them we store and which are hidden is one question', async () => {
    await hide(HIDDEN)
    vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([match(FILM, 'TMDB name'), match(HIDDEN, 'Hidden'), match(998012, 'Unknown')])
    const { result, made } = await trips(() => searchFallbackMetas({ query: 'trips', mediaType: 'movie', catalogId: 'ta_search_movies' }))
    expect(result.map((meta) => meta.name)).toEqual(['Pokiri Copy', 'Unknown'])
    expect(made).toHaveLength(1)
  })

  it('a hidden one stays out also when we store none of the others', async () => {
    await hide(HIDDEN)
    vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([match(HIDDEN, 'Hidden'), match(998012, 'Unknown')])
    expect((await searchFallbackMetas({ query: 'trips', mediaType: 'movie', catalogId: 'ta_search_movies' })).map((meta) => meta.name)).toEqual(['Unknown'])
  })
})

describe('values worked out from the whole library', () => {
  it('requests joining a working out at the same moment share one look at the revision', async () => {
    forgetDerived()
    await derivedValue('test:trips-warm', async () => 1)
    const { result, made } = await trips(() => Promise.all(Array.from({ length: 8 }, () => derivedValue('test:trips', async () => ({ n: 1 })))))
    expect(result).toEqual(Array.from({ length: 8 }, () => ({ n: 1 })))
    // the value read, the shared look, and the value kept
    expect(made).toHaveLength(3)
  })
})
