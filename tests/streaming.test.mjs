// Where titles stream: the lists by streaming service (on Discover, as a home row, and
// behind Nuvio's collections), the "Streaming on …" line of a details page, the day a title
// is first seen on a service, and the daily check of recent releases
// (src/catalog/streaming.js, src/catalog/browse.js, src/tmdb/extras-store.js)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, streamingProviders, titleStreaming } from '../src/db/schema.js'
import { CatalogEngine, ALL_CATALOGS } from '../src/catalog/engine.js'
import { serviceName, serviceGroups, serviceKey, streamingServices, streamingLine, streamingCountry, streamingArrival, streamingListDay, streamingListDaySql } from '../src/catalog/streaming.js'
import { streamingOffered, streamingRowChoices, filterRowInfo } from '../src/catalog/browse.js'
import { DEFAULT_ROW_IDS, encryptConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { mergeStreamingSince } from '../src/tmdb/extras-store.js'
import { storeTitleExtras } from './setup/fixtures.mjs'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'
import { SYNC_TASKS } from '../src/worker/tasks.js'
import { clearClassifications } from './setup/fixtures.mjs'

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

// TMDB's names, as it spells them
const SERVICES = [
  [8, 'Netflix'], [1796, 'Netflix Standard with Ads'], [119, 'Amazon Prime Video'], [2100, 'Amazon Prime Video with Ads'],
  [613, 'Amazon Prime Video Free with Ads'], [309, 'Sun Nxt'], [232, 'Zee5'], [237, 'Sony Liv'], [2792, 'Sonyliv Amazon Channel'],
  [2708, ' AP International South Cinema Amazon Channel'], [2074, 'Lionsgate Play Amazon Channel'], [2053, 'Lionsgate Play Apple TV Channel'],
  [515, 'MX Player'], [1898, 'Amazon MX Player'], [2336, 'JioHotstar'], [614, 'VI movies and tv'], [532, 'aha'],
]
const NAMES = new Map(SERVICES)
const flat = { kinds: ['flatrate'], since: null }
const ads = { kinds: ['ads'], since: null }

describe('the country', () => {
  it('is India unless STREAMING_COUNTRY names another', () => {
    expect(streamingCountry({})).toBe('IN')
    expect(streamingCountry({ STREAMING_COUNTRY: ' sg ' })).toBe('SG')
    for (const bad of ['', 'India', 'I', '12']) expect(streamingCountry({ STREAMING_COUNTRY: bad }), bad).toBe('IN')
  })
})

describe('the names of the services', () => {
  it('are the ones people know: plans and spellings tidied, channels told apart', () => {
    expect(serviceName('Sun Nxt')).toEqual({ name: 'Sun NXT', channel: null })
    expect(serviceName('Zee5').name).toBe('ZEE5')
    expect(serviceName('VI movies and tv').name).toBe('Vi Movies & TV')
    expect(serviceName('MX Player').name).toBe('Amazon MX Player')
    expect(serviceName('Amazon Prime Video with Ads').name).toBe('Amazon Prime Video')
    expect(serviceName('Amazon Prime Video Free with Ads').name).toBe('Amazon Prime Video')
    expect(serviceName('Netflix Standard with Ads').name).toBe('Netflix')
    expect(serviceName('Sonyliv Amazon Channel')).toEqual({ name: 'Sony LIV', channel: 'Amazon' })
    expect(serviceName(' AP International South Cinema Amazon Channel')).toEqual({ name: 'AP International South Cinema', channel: 'Amazon' })
    expect(serviceName('Lionsgate Play Apple TV Channel')).toEqual({ name: 'Lionsgate Play', channel: 'Apple TV' })
    expect(serviceName('aha')).toEqual({ name: 'aha', channel: null })
  })

  it('a title\'s services: each once, the best known first, a channel only when it is the only way in', () => {
    // two Prime plans are one service; the Sony LIV channel goes because Sony LIV is listed
    expect(streamingServices({ 309: flat, 2100: flat, 119: flat, 237: flat, 2792: flat, 8: flat }, NAMES))
      .toEqual({ subscription: ['Netflix', 'Amazon Prime Video', 'Sony LIV', 'Sun NXT'], free: [] })
    // only sold as channels: named as such, after services of their own, once per service
    expect(streamingServices({ 2792: flat, 2708: flat, 2074: flat, 2053: flat, 532: flat }, NAMES).subscription)
      .toEqual(['aha', 'Sony LIV (Amazon channel)', 'AP International South Cinema (Amazon channel)', 'Lionsgate Play (Amazon channel)'])
    // free with ads is its own group; a service with a subscription plan too is listed under that
    expect(streamingServices({ 2336: ads, 515: ads, 1898: ads, 232: { kinds: ['flatrate', 'ads'] } }, NAMES))
      .toEqual({ subscription: ['ZEE5'], free: ['JioHotstar', 'Amazon MX Player'] })
    expect(streamingServices({ 515: { kinds: ['free'] } }, NAMES).free).toEqual(['Amazon MX Player'])
    // a service whose name was never stored is left out
    expect(streamingServices({ 8: flat, 99999: flat }, NAMES).subscription).toEqual(['Netflix'])
    expect(streamingServices(undefined, NAMES)).toEqual({ subscription: [], free: [] })
  })
})

describe('a service in the lists', () => {
  it('is its plans and the channels that sell it, under one name', () => {
    const groups = serviceGroups(SERVICES.map(([id, name]) => ({ id, name })))
    expect(groups.get('amazonprimevideo')).toMatchObject({ label: 'Amazon Prime Video', ids: [119, 2100, 613] })
    expect(groups.get('netflix').ids).toEqual([8, 1796])
    expect(groups.get('amazonmxplayer')).toMatchObject({ label: 'Amazon MX Player', ids: [515, 1898] })
    // the Amazon channel is one more way to Sony LIV, whichever of the two TMDB lists first
    expect(groups.get('sonyliv')).toMatchObject({ label: 'Sony LIV', channel: null, ids: [237, 2792] })
    expect(serviceGroups([{ id: 2792, name: 'Sonyliv Amazon Channel' }, { id: 237, name: 'Sony Liv' }]).get('sonyliv')).toMatchObject({ label: 'Sony LIV', channel: null })
    // only sold as a channel: the label says in whose shop
    expect(groups.get('apinternationalsouthcinema')).toMatchObject({ name: 'AP International South Cinema', label: 'AP International South Cinema (Amazon channel)' })
    expect(groups.get('lionsgateplay')).toMatchObject({ label: 'Lionsgate Play (Amazon channel)', ids: [2074, 2053] })
    expect(serviceGroups(undefined).size).toBe(0)
  })

  it('is found by its name however it is spelt', () => {
    for (const name of ['Sun NXT', 'Sun Nxt', 'sunnxt']) expect(serviceKey(name), name).toBe('sunnxt')
    expect(serviceKey('AP International South Cinema (Amazon channel)')).toBe('apinternationalsouthcinema')
    expect(serviceKey('Amazon Prime Video with Ads')).toBe('amazonprimevideo')
    expect(serviceKey('MX Player')).toBe('amazonmxplayer')
  })
})

describe('the line on a details page', () => {
  it('names the services, the country and JustWatch as the source', () => {
    // subscription services first, then those listed as free with ads; which is which is not said
    expect(streamingLine({ 515: ads, 8: flat, 309: flat }, NAMES, 'IN'))
      .toBe('Streaming on Netflix, Sun NXT and Amazon MX Player. (India; source: JustWatch)')
    expect(streamingLine({ 119: flat }, NAMES, 'US')).toBe('Streaming on Amazon Prime Video. (United States; source: JustWatch)')
    expect(streamingLine({ 2336: ads }, NAMES, 'IN')).toBe('Streaming on JioHotstar. (India; source: JustWatch)')
  })

  it('stops at four names', () => {
    expect(streamingLine({ 8: flat, 119: flat, 232: flat, 237: flat, 309: flat, 532: flat }, NAMES, 'IN'))
      .toBe('Streaming on Netflix, Amazon Prime Video, ZEE5, Sony LIV and 2 more. (India; source: JustWatch)')
  })

  it('is left out when the title is on no service', () => {
    expect(streamingLine({}, NAMES, 'IN')).toBeNull()
    expect(streamingLine(undefined, NAMES, 'IN')).toBeNull()
    expect(streamingLine({ 99999: flat }, NAMES, 'IN')).toBeNull()
  })
})

describe('the day a title reached streaming in a country', () => {
  const today = '2026-12-08'
  const on = (id) => ({ [id]: { kinds: ['flatrate'], since: null } })

  it('is today when a title we had checked before turns up on a service', () => {
    expect(mergeStreamingSince({}, {}, { IN: { 8: ['flatrate'] } }, { today })).toEqual({ IN: today })
    // each country on its own
    expect(mergeStreamingSince({ IN: '2026-11-01' }, { IN: on(8) }, { IN: { 8: ['flatrate'] }, US: { 8: ['flatrate'] } }, { today }))
      .toEqual({ IN: '2026-11-01', US: today })
  })

  it('is not known for a title already streaming the first time we look', () => {
    expect(mergeStreamingSince(undefined, undefined, { IN: { 8: ['flatrate'] } }, { today, firstCheck: true })).toEqual({})
    // and stays unknown while it stays on a service
    expect(mergeStreamingSince({}, { IN: on(8) }, { IN: { 8: ['flatrate'], 119: ['flatrate'] } }, { today })).toEqual({})
  })

  it('survives a renamed service or a move to another one', () => {
    expect(mergeStreamingSince({ IN: '2026-11-01' }, { IN: on(122) }, { IN: { 2336: ['ads'] } }, { today })).toEqual({ IN: '2026-11-01' })
    expect(mergeStreamingSince({}, { IN: on(122) }, { IN: { 2336: ['ads'] } }, { today })).toEqual({})
  })

  it('goes when the title leaves every service, so coming back counts as new', () => {
    expect(mergeStreamingSince({ IN: '2026-11-01' }, { IN: on(8) }, {}, { today })).toEqual({})
    expect(mergeStreamingSince({}, {}, { IN: { 8: ['flatrate'] } }, { today: '2027-01-05' })).toEqual({ IN: '2027-01-05' })
  })
})

describe('the day a title reached the services', () => {
  const today = '2026-12-08'
  const film = (extra) => ({ release_date: '2026-10-30', ...extra })

  it('is the day we saw the title arrive', () => {
    expect(streamingArrival(film({ streaming_since: '2026-11-27' }), today)).toBe('2026-11-27')
    // a digital date that only repeats the cinema release says nothing
    expect(streamingArrival(film({ streaming_since: '2026-11-27', digital_date: '2026-10-30' }), today)).toBe('2026-11-27')
  })

  it('is TMDB\'s digital release date when we never saw the arrival, or noticed it late', () => {
    expect(streamingArrival(film({ digital_date: '2026-11-27' }), today)).toBe('2026-11-27')
    expect(streamingArrival(film({ streaming_since: '2026-12-05', digital_date: '2026-11-27' }), today)).toBe('2026-11-27')
  })

  it('is the release day otherwise; a digital date in the future or before the release is ignored', () => {
    expect(streamingArrival(film(), today)).toBe('2026-10-30')
    expect(streamingArrival(film({ digital_date: '2027-01-01' }), today)).toBe('2026-10-30')
    expect(streamingArrival(film({ digital_date: '2026-01-01' }), today)).toBe('2026-10-30')
    expect(streamingArrival({}, today)).toBeNull()
  })

  it('a list by streaming service has recent releases at that day, older titles at their release', () => {
    expect(streamingListDay(film({ streaming_since: '2026-11-27' }), today)).toBe('2026-11-27')
    expect(streamingListDay({ release_date: '2025-01-01', streaming_since: '2026-12-01' }, today)).toBe('2026-12-01')
    // an old film that turns up on a service is not news
    expect(streamingListDay({ release_date: '2024-12-31', streaming_since: '2026-12-01' }, today)).toBe('2024-12-31')
    expect(streamingListDay({ release_date: '1995-01-14', digital_date: '2023-05-05' }, today)).toBe('1995-01-14')
    expect(streamingListDay({}, today)).toBeNull()
  })

  it('the database works the day out as streamingListDay does (lists are ordered there)', async () => {
    const dates = [null, '', '1995-01-14', '2024-12-31', '2025-01-01', '2026-01-01', '2026-10-30', '2026-11-27', '2026-12-05', '2026-12-08', '2027-01-01']
    const rows = []
    for (const release_date of dates) for (const streaming_since of dates) for (const digital_date of dates) rows.push({ release_date, streaming_since, digital_date })
    const value = (text) => (text === null ? sql`NULL::text` : sql`${text}::text`)
    const { rows: found } = await db.execute(sql`SELECT n, ${streamingListDaySql({ release: sql`r`, since: sql`s`, digital: sql`d` }, today)} AS day
      FROM (VALUES ${sql.join(rows.map((row, n) => sql`(${n}::int, ${value(row.release_date)}, ${value(row.streaming_since)}, ${value(row.digital_date)})`), sql`, `)}) AS v(n, r, s, d)
      ORDER BY n`)
    const differ = rows.map((row, n) => ({ ...row, sql: found[n].day, js: streamingListDay(row, today) || '' })).filter((row) => row.sql !== row.js)
    expect(differ.slice(0, 5)).toEqual([])
  })
})

describe('with stored titles', () => {
  // [tmdb id, type, name, release day, services by country, other columns of the streaming row, other columns of the title]
  const TITLES = [
    [995001, 'movie', 'Seen Arriving', day(-60), { IN: { 8: flat } }, { streaming_since: { IN: day(-3) } }],
    [995002, 'movie', 'Dated Digital', day(-80), { IN: { 119: flat, 2100: flat } }, { digital_dates: { IN: day(-10) } }],
    [995003, 'movie', 'Straight To Streaming', day(-5), { IN: { 2336: ads } }],
    [995004, 'tv', 'Web Series', day(-7), { IN: { 237: flat, 2792: flat } }],
    // in cinemas only; streaming abroad only; an old film that has just come to a service;
    // not out yet; a reality show; a film that is not Tamil
    [995005, 'movie', 'Only In Cinemas', day(-2), {}],
    [995006, 'movie', 'Abroad Only', day(-1), { US: { 8: flat } }],
    [995007, 'movie', 'Old Film New Service', '2015-01-01', { IN: { 8: flat } }, { streaming_since: { IN: day(-1) } }],
    [995008, 'movie', 'Not Out Yet', day(10), { IN: { 8: flat } }],
    [995009, 'tv', 'Reality Show', day(-4), { IN: { 2336: ads } }, {}, { genres: JSON.stringify(['Reality']) }],
    [995010, 'movie', 'Hindi Film', day(-6), { IN: { 8: flat } }, {}, { tmdb_language: 'hi', tamil_audio: 'unknown', is_verified: false }],
  ]

  async function cleanup() {
    await clearClassifications(db)
    await db.delete(catalogResults)
    await db.delete(titles)
    clearManifestCache()
  }
  const names = async (path) => (await (await app.request(path)).json()).metas.map((meta) => meta.name)

  beforeAll(async () => {
    await cleanup()
    await db.insert(streamingProviders).values(SERVICES.map(([id, name]) => ({ id, name }))).onConflictDoNothing()
    for (const [tmdbId, type, title, date, providers, streaming = {}, extra = {}] of TITLES) {
      const id = `${type}_tmdb_${tmdbId}`
      const { tamil_audio = 'original', is_verified = true, ...columns } = extra
      await db.insert(titles).values({
        id, tmdb_id: tmdbId, title, media_type: type, release_date: date, genres: JSON.stringify(['Drama']), vote_count: 20, vote_average: 6,
        popularity: 1, tmdb_language: 'ta', poster_path: '/poster.jpg', status: 'Released', overview: 'The story.', ...columns,
      })
      await db.insert(languageClassifications).values({ id: `${id}-classification`, title_id: id, tamil_audio, is_verified })
      await db.insert(titleStreaming).values({ title_id: id, providers, digital_dates: {}, ...streaming })
    }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.STREAMING_COUNTRY
  })
  afterAll(async () => {
    await cleanup()
    await db.delete(streamingProviders)
  })

  const ottLists = async (base = '') => (await (await app.request(`${base}/manifest.json`)).json()).catalogs.filter((catalog) => catalog.id.startsWith('ta_browse_ott_'))
  async function linkWith(rows) {
    const config = { keys: { tmdb: null, mdblist: null }, rows, prefs: { hide_upcoming: true, hide_adult: false, min_rating: null, min_year: null, search: false, browse: true } }
    return `/${encryptConfig(config, await getConfigSecret())}`
  }

  it('every service together: the Tamil titles on a service in India, the newest arrival first', async () => {
    // recent releases by the day they reached streaming; the old film after them, at its release
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services.json'))
      .toEqual(['Seen Arriving', 'Straight To Streaming', 'Dated Digital', 'Old Film New Service'])
    expect(await names('/catalog/series/ta_browse_ott_series/genre=All%20services.json')).toEqual(['Reality Show', 'Web Series'])
    // paging, as the apps ask for it
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services&skip=1.json?limit=2')).toEqual(['Straight To Streaming', 'Dated Digital'])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services&skip=4.json')).toEqual([])
  })

  it('one service: its plans and channels count as that service', async () => {
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Netflix.json')).toEqual(['Seen Arriving', 'Old Film New Service'])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Amazon%20Prime%20Video.json')).toEqual(['Dated Digital'])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=JioHotstar.json')).toEqual(['Straight To Streaming'])
    expect(await names('/catalog/series/ta_browse_ott_series/genre=Sony%20LIV.json')).toEqual(['Web Series'])
    // a saved collection may spell a name as TMDB does, or name a service nobody is on
    expect(await names('/catalog/series/ta_browse_ott_series/genre=Sony%20Liv.json')).toEqual(['Web Series'])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Sun%20NXT.json')).toEqual([])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Nonsense.json')).toEqual([])
    // the query-string form
    expect(await names('/catalog/movie/ta_browse_ott_movies.json?genre=Netflix')).toEqual(['Seen Arriving', 'Old Film New Service'])
  })

  it('follows STREAMING_COUNTRY', async () => {
    process.env.STREAMING_COUNTRY = 'US'
    clearManifestCache()
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services.json')).toEqual(['Abroad Only'])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Netflix.json')).toEqual(['Abroad Only'])
    expect((await streamingOffered('ta')).all).toEqual({ movies: 1, series: 0 })
  })

  it('the services on offer: best known first, each with how many films and series', async () => {
    clearManifestCache()
    const { all, services } = await streamingOffered('ta')
    // counted before anyone's preferences: the film that is not out yet is one of Netflix's three
    expect(all).toEqual({ movies: 5, series: 2 })
    expect(services.map((service) => [service.label, service.movies, service.series])).toEqual([
      ['Netflix', 3, 0], ['Amazon Prime Video', 1, 0], ['JioHotstar', 1, 1], ['Sony LIV', 0, 1],
    ])
    expect(services[1].ids).toEqual([119, 613, 2100])
  })

  it('are lists on Discover, never on Home; a service is a choice once it has five titles', async () => {
    clearManifestCache()
    const lists = await ottLists()
    expect(lists.map((catalog) => [catalog.id, catalog.type, catalog.name])).toEqual([
      ['ta_browse_ott_movies', 'movie', 'Tamil Movies on OTT'],
      ['ta_browse_ott_series', 'series', 'Tamil Series on OTT'],
    ])
    for (const catalog of lists) {
      expect(catalog.extra.map((extra) => [extra.name, extra.isRequired]), catalog.id).toEqual([['genre', true], ['skip', false]])
      expect(catalog.extra[0].options, catalog.id).toEqual(['All services'])
    }
    // Sun NXT gets five films
    const extra = [1, 2, 3, 4, 5].map((n) => ({ id: `movie_tmdb_${995200 + n}`, tmdb_id: 995200 + n, title: `Sun Film ${n}` }))
    for (const film of extra) {
      await db.insert(titles).values({ ...film, media_type: 'movie', release_date: '2019-03-03', genres: '[]', popularity: film.tmdb_id - 995200, tmdb_language: 'ta', poster_path: '/poster.jpg', status: 'Released' })
      await db.insert(languageClassifications).values({ id: `${film.id}-classification`, title_id: film.id, tamil_audio: 'original', is_verified: true })
      await db.insert(titleStreaming).values({ title_id: film.id, providers: { IN: { 309: flat } }, digital_dates: {} })
    }
    clearManifestCache()
    expect((await ottLists())[0].extra[0].options).toEqual(['All services', 'Sun NXT'])
    // titles of the same day: the more popular first
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Sun%20NXT.json')).toEqual(['Sun Film 5', 'Sun Film 4', 'Sun Film 3', 'Sun Film 2', 'Sun Film 1'])
    // the configure page offers it as a row of its own
    expect((await streamingRowChoices()).map((choice) => [choice.id, choice.name, Boolean(choice.named)])).toEqual([
      ['ta_pick_ott_x_all', 'New on OTT: Tamil Movies & Series', false],
      ['ta_pick_ott_x_sunnxt', 'Tamil on Sun NXT', true],
    ])
    for (const film of extra) await db.delete(titles).where(eq(titles.id, film.id))
    clearManifestCache()
  })

  it('a service, or everything new on OTT, can be a home row: films and series together', async () => {
    expect(filterRowInfo('ta_pick_ott_x_all')).toMatchObject({ facet: 'ott', value: 'all', type: 'movie', group: 'Streaming', defaultName: 'New on OTT: Tamil Movies & Series' })
    expect(filterRowInfo('ta_pick_ott_x_netflix')).toMatchObject({ facet: 'ott', value: 'netflix', type: 'movie', named: true })
    expect(filterRowInfo('ta_pick_ott_s_sonyliv')).toMatchObject({ type: 'series' })
    expect(filterRowInfo('ta_pick_ott_x_sun-nxt')).toBeNull()

    const base = await linkWith([{ id: 'ta_pick_ott_x_all', name: null }, { id: 'ta_pick_ott_x_jiohotstar', name: 'Tamil on JioHotstar' }, { id: 'ta_pick_ott_x_nobody', name: 'Nobody' }])
    const manifest = await (await app.request(`${base}/manifest.json`)).json()
    const home = manifest.catalogs.filter((catalog) => !catalog.extra.some((extra) => extra.isRequired))
    expect(home.map((catalog) => [catalog.type, catalog.name])).toEqual([
      ['movie', 'New on OTT: Tamil Movies & Series'], ['movie', 'Tamil on JioHotstar'], ['movie', 'Nobody'],
    ])
    expect(await names(`${base}/catalog/movie/${home[0].id}.json`))
      .toEqual(['Seen Arriving', 'Reality Show', 'Straight To Streaming', 'Web Series', 'Dated Digital', 'Old Film New Service'])
    expect(await names(`${base}/catalog/movie/${home[1].id}.json`)).toEqual(['Reality Show', 'Straight To Streaming'])
    expect(await names(`${base}/catalog/movie/${home[2].id}.json`)).toEqual([])
  })

  it('the home rows are the set they were: "New on OTT" is not one, and a link made with it still works', async () => {
    expect(ALL_CATALOGS.map((catalog) => catalog.id)).not.toContain('ta_mixed_ott')
    expect(DEFAULT_ROW_IDS).toHaveLength(17)
    expect(DEFAULT_ROW_IDS).not.toContain('ta_mixed_ott')
    const plain = await (await app.request('/manifest.json')).json()
    expect(plain.catalogs.map((catalog) => catalog.name)).not.toContain('New on OTT: Tamil Movies & Series')
    // a link from the days the row existed: the row is dropped, the rest stays
    const old = await linkWith([{ id: 'ta_mixed_ott', name: null }, { id: 'ta_pick_ott_x_all', name: null }])
    const manifest = await (await app.request(`${old}/manifest.json`)).json()
    expect(manifest.catalogs.filter((catalog) => !catalog.extra.some((extra) => extra.isRequired)).map((catalog) => catalog.name)).toEqual(['New on OTT: Tamil Movies & Series'])
  })

  it('a details page says where the title streams, below the story', async () => {
    vi.spyOn(TMDBService, 'getDetailsExtras').mockResolvedValue(null)
    vi.spyOn(TMDBService, 'getSeriesVideos').mockResolvedValue([])
    expect((await CatalogEngine.getTitleMeta('tmdb:995002', 'movie')).description)
      .toBe('The story.\n\nStreaming on Amazon Prime Video. (India; source: JustWatch)')
    expect((await CatalogEngine.getTitleMeta('tmdb:995004', 'series')).description)
      .toBe('The story.\n\nStreaming on Sony LIV. (India; source: JustWatch)')
    expect((await CatalogEngine.getTitleMeta('tmdb:995003', 'movie')).description)
      .toBe('The story.\n\nStreaming on JioHotstar. (India; source: JustWatch)')
    // on no service in India: nothing is said
    expect((await CatalogEngine.getTitleMeta('tmdb:995005', 'movie')).description).toBe('The story.')
    expect((await CatalogEngine.getTitleMeta('tmdb:995006', 'movie')).description).toBe('The story.')
    process.env.STREAMING_COUNTRY = 'US'
    expect((await CatalogEngine.getTitleMeta('tmdb:995006', 'movie')).description)
      .toBe('The story.\n\nStreaming on Netflix. (United States; source: JustWatch)')
  })

  it('a sync keeps the day a title reached streaming', async () => {
    const extras = (streaming) => ({
      people: [], providers: [{ id: 8, name: 'Netflix', logo_path: null }, { id: 119, name: 'Amazon Prime Video', logo_path: null }],
      streaming, digitalDates: {}, translations: [],
    })
    const since = async (id) => (await db.select({ since: titleStreaming.streaming_since }).from(titleStreaming).where(eq(titleStreaming.title_id, id)))[0].since

    // in cinemas only when last checked; yesterday it was on Netflix
    await storeTitleExtras('movie_tmdb_995005', extras({ IN: { 8: ['flatrate'] } }), { today: day(-1) })
    expect(await since('movie_tmdb_995005')).toEqual({ IN: day(-1) })
    // today it has moved to Prime Video: the day stays
    await storeTitleExtras('movie_tmdb_995005', extras({ IN: { 119: ['flatrate'] } }), { today: day(0) })
    expect(await since('movie_tmdb_995005')).toEqual({ IN: day(-1) })
    // and it now leads what is new on OTT
    clearManifestCache()
    expect((await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services.json'))[0]).toBe('Only In Cinemas')

    // a title seen for the first time while already streaming: the day is not known
    await db.delete(titleStreaming).where(eq(titleStreaming.title_id, 'movie_tmdb_995006'))
    await storeTitleExtras('movie_tmdb_995006', extras({ IN: { 8: ['flatrate'] } }), { today: '2026-12-08' })
    expect(await since('movie_tmdb_995006')).toEqual({})
  })
})

describe('the daily check of recent releases', () => {
  const ids = { due: 'movie_tmdb_995101', fresh: 'movie_tmdb_995102' }
  const cleanup = async () => {
    await db.delete(titles).where(eq(titles.id, ids.due))
    await db.delete(titles).where(eq(titles.id, ids.fresh))
  }
  const stored = (id, hoursAgo) => ({
    id, tmdb_id: Number(id.split('_').pop()), title: id, media_type: 'movie', tmdb_language: 'ta', imdb_id: '', logo_path: '', is_adult: false,
    extras_synced_at: new Date(), updated_at: new Date(Date.now() - hoursAgo * 3600000),
  })

  beforeAll(cleanup)
  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanup()
  })

  it('asks for the last 120 days and fetches again what was last fetched a day ago', async () => {
    await db.insert(titles).values([stored(ids.due, 21), stored(ids.fresh, 2)])
    const discover = vi.spyOn(tmdbClient, 'discoverMovies').mockResolvedValue({ results: [{ id: 995101 }, { id: 995102 }], total_pages: 1 })
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const result = await TMDBService.syncRecentTamilReleases('movie')
    expect(discover).toHaveBeenCalledTimes(1)
    expect(discover.mock.calls[0][0]).toMatchObject({
      with_original_language: 'ta', sort_by: 'primary_release_date.desc',
      primary_release_date_gte: day(-120), primary_release_date_lte: day(0), page: 1,
    })
    // a title stored within the week is normally left alone; here a day is enough
    expect(sync.mock.calls.map(([id]) => id)).toEqual([995101])
    expect(result).toMatchObject({ succeeded: 2, failed: 0, fetched: 1 })
  })

  it('series are asked for by their first episode', async () => {
    const discover = vi.spyOn(tmdbClient, 'discoverSeries').mockResolvedValue({ results: [], total_pages: 1 })
    await TMDBService.syncRecentTamilReleases('tv')
    expect(discover.mock.calls[0][0]).toMatchObject({ with_original_language: 'ta', first_air_date_gte: day(-120), first_air_date_lte: day(0) })
  })

  it('is off with STREAMING_WATCH_DAYS=0', async () => {
    const discover = vi.spyOn(tmdbClient, 'discoverMovies')
    expect(await TMDBService.syncRecentTamilReleases('movie', { days: 0 })).toMatchObject({ succeeded: 0, failed: 0, total: 0 })
    expect(discover).not.toHaveBeenCalled()
  })

  it('runs with every sync, after the latest releases', async () => {
    const done = { succeeded: 0, failed: 0, total: 0, errors: [] }
    const lists = vi.spyOn(TMDBService, 'syncList').mockResolvedValue(done)
    const recent = vi.spyOn(TMDBService, 'syncRecentTamilReleases').mockResolvedValue(done)
    vi.spyOn(TMDBService, 'syncFilmsInCinemas').mockResolvedValue(done)
    await SYNC_TASKS.latest.run()
    expect(lists.mock.calls.map(([key]) => key)).toEqual(['latest_movies', 'latest_series', 'airing_series'])
    expect(recent.mock.calls.map(([mediaType]) => mediaType)).toEqual(['movie', 'tv'])
  })
})
