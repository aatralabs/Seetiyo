// Tamil dubs on the streaming services: tabs in the tiles of the "Tamil on OTT" collection,
// from a choice of the lists by streaming service that Discover never offers, and lists of
// their own on Discover for a person who asks for them (src/catalog/browse.js,
// src/catalog/collections.js)
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inArray } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, streamingProviders, titleStreaming, dubDetections } from '../src/db/schema.js'
import { clearBrowseCache } from '../src/catalog/browse.js'
import { clearCollectionsCache } from '../src/catalog/collections.js'
import { clearClassifications } from './setup/fixtures.mjs'

const flat = { kinds: ['flatrate'], since: null }
const NETFLIX = 8, CRUNCHYROLL = 283, PRIME = 119
const json = async (res) => res.json()
const names = async (path) => (await json(await app.request(path))).metas.map((meta) => meta.name)
const catalogOf = async (id, path = '/manifest.json') => (await json(await app.request(path))).catalogs.find((catalog) => catalog.id === id)
async function createLink(settings) {
  const res = await app.request('/api/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) })
  return new URL((await json(res)).manifest_url).pathname.replace('/manifest.json', '')
}

// [tmdb id, type, name, release date, original language, services, Tamil audio, dub score, more]
const TITLES = [
  // Tamil originals on Netflix
  [996001, 'movie', 'Tamil Film 1', '2024-05-01', 'ta', [NETFLIX], 'original', null],
  [996002, 'movie', 'Tamil Film 2', '2023-05-01', 'ta', [NETFLIX], 'original', null],
  [996003, 'tv', 'Tamil Show', '2024-02-01', 'ta', [NETFLIX], 'original', null],
  // a Tamil original that the dub model happens to score high: never a dub
  [996004, 'movie', 'Tamil Film Scored', '2022-05-01', 'ta', [NETFLIX], 'original', 0.95],
  // dubs found by the dub model
  [996010, 'movie', 'Dub Hit', '2025-01-01', 'en', [NETFLIX, PRIME], 'unverified', 0.9],
  ...Array.from({ length: 18 }, (_, i) => [996020 + i, 'movie', `Dub Film ${i + 1}`, `2010-01-${String(28 - i).padStart(2, '0')}`, 'en', [NETFLIX], 'english_fallback', 0.9]),
  [996011, 'tv', 'Dub Show', '2024-03-01', 'ko', [NETFLIX], 'unverified', 0.9],
  // a title whose stored state is dubbed, with no score: shown as the home rows show it
  [996012, 'movie', 'Marked Dub', '2024-06-01', 'te', [NETFLIX], 'dubbed', null, { is_verified: true }],
  // not dubs: a score under the threshold, an adult film, one not out yet
  [996013, 'movie', 'Dub Low', '2024-01-01', 'en', [NETFLIX], 'unverified', 0.4],
  [996014, 'movie', 'Dub Adult', '2024-01-01', 'en', [NETFLIX], 'unverified', 0.9, { is_adult: true }],
  [996015, 'movie', 'Dub Future', '2099-01-01', 'en', [NETFLIX], 'unverified', 0.9],
  // anime dubs on a service with no Tamil originals
  ...Array.from({ length: 20 }, (_, i) => [996100 + i, 'tv', `Anime ${i + 1}`, `2015-03-${String(28 - i).padStart(2, '0')}`, 'ja', [CRUNCHYROLL], 'unverified', 0.9]),
]

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, TITLES.map(([tmdbId]) => tmdbId)))
  await db.delete(titles)
  await db.delete(streamingProviders)
  clearManifestCache()
  clearBrowseCache()
  clearCollectionsCache()
}

describe('Tamil dubs on the streaming services', () => {
  beforeAll(async () => {
    await cleanup()
    await db.insert(streamingProviders).values([
      { id: NETFLIX, name: 'Netflix', logo_path: '/netflix.png' }, { id: CRUNCHYROLL, name: 'Crunchyroll', logo_path: '/crunchyroll.png' },
      { id: PRIME, name: 'Amazon Prime Video', logo_path: '/prime.png' },
    ])
    for (const [tmdbId, type, name, date, language, services, audio, score, more = {}] of TITLES) {
      const id = `${type}_tmdb_${tmdbId}`
      await db.insert(titles).values({ id, tmdb_id: tmdbId, title: name, media_type: type, release_date: date, tmdb_language: language, genres: '["Drama"]', vote_count: 10, popularity: 10, poster_path: '/p.jpg', status: 'Released', is_adult: Boolean(more.is_adult) })
      await db.insert(languageClassifications).values({ id: `${id}-c`, title_id: id, tamil_audio: audio, is_verified: audio === 'original' || Boolean(more.is_verified) })
      await db.insert(titleStreaming).values({ title_id: id, providers: { IN: Object.fromEntries(services.map((service) => [service, flat])) }, digital_dates: {} })
      if (score !== null) await db.insert(dubDetections).values({ id, tmdb_id: tmdbId, media_type: type, score, signals: {}, model_version: 'test' })
    }
    clearManifestCache()
    clearBrowseCache()
    clearCollectionsCache()
  })
  afterAll(cleanup)

  it('are not on Discover unless a person asks: the lists there keep to Tamil titles, and offer no dubbed choice', async () => {
    const manifest = await json(await app.request('/manifest.json'))
    const lists = manifest.catalogs.filter((catalog) => catalog.id.startsWith('ta_browse_'))
    expect(lists.filter((catalog) => catalog.id.includes('dubbed') || catalog.name.includes('Dubbed'))).toEqual([])
    expect(lists.flatMap((catalog) => catalog.extra[0].options || []).filter((option) => option.includes('dubbed'))).toEqual([])
    // the Tamil lists count Tamil titles only: Netflix has three Tamil films, too few for a choice
    expect((await catalogOf('ta_browse_ott_movies')).extra[0].options).toEqual(['All services'])
    expect((await catalogOf('ta_browse_ott_series')).extra[0].options).toEqual(['All services'])
  })

  it('are a choice the drop-down never offers, "Netflix (dubbed)": the dubs the home rows would show, newest first', async () => {
    const dubs = ['Dub Hit', 'Marked Dub', ...Array.from({ length: 18 }, (_, i) => `Dub Film ${i + 1}`)]
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Netflix%20(dubbed).json')).toEqual(dubs)
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=All%20services%20(dubbed).json')).toEqual(dubs)
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Amazon%20Prime%20Video%20(dubbed).json')).toEqual(['Dub Hit'])
    expect(await names('/catalog/series/ta_browse_ott_series/genre=All%20services%20(dubbed).json')).toEqual(['Dub Show', ...Array.from({ length: 20 }, (_, i) => `Anime ${i + 1}`)])
    expect(await names('/catalog/series/ta_browse_ott_series/genre=Crunchyroll%20(dubbed).json')).toHaveLength(20)
    // without "(dubbed)" the lists keep to Tamil titles: no dub, and the Tamil film the dub
    // model scores high is never a dub
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Netflix.json')).toEqual(['Tamil Film 1', 'Tamil Film 2', 'Tamil Film Scored'])
    expect(await names('/catalog/series/ta_browse_ott_series/genre=Crunchyroll.json')).toEqual([])
    expect(await names('/catalog/movie/ta_browse_ott_movies/genre=Nowhere%20(dubbed).json')).toEqual([])
  })

  it('give a service\'s tile a tab for each kind of title it has, Tamil first, and no "All" tab', async () => {
    const collections = await json(await app.request('/collections.json'))
    for (const collection of collections) expect(collection.showAllTab, collection.id).toBe(false)
    const streaming = collections.find((collection) => collection.id === 'ta-streaming')
    const tabs = (folder) => folder.sources.map((source) => `${source.catalogId} · ${source.genre}`)
    expect(streaming.folders.map((folder) => folder.title)).toEqual(['New on OTT', 'Netflix', 'Crunchyroll'])
    const [everything, netflix, crunchyroll] = streaming.folders
    expect(tabs(everything)).toEqual(['ta_browse_ott_movies · All services', 'ta_browse_ott_series · All services', 'ta_browse_ott_movies · All services (dubbed)', 'ta_browse_ott_series · All services (dubbed)'])
    expect(tabs(netflix)).toEqual(['ta_browse_ott_movies · Netflix', 'ta_browse_ott_series · Netflix', 'ta_browse_ott_movies · Netflix (dubbed)', 'ta_browse_ott_series · Netflix (dubbed)'])
    // a service with dubs only has a tile too, with the tab it has titles for
    expect(tabs(crunchyroll)).toEqual(['ta_browse_ott_series · Crunchyroll (dubbed)'])
    expect(crunchyroll.coverImageUrl).toBe('https://image.tmdb.org/t/p/original/crunchyroll.png')
  })

  it('are lists of their own on Discover for a link that ticks them, by service', async () => {
    const base = await createLink({ rows: ['ta_latest'], prefs: { discover: ['ott', 'ott_dubbed'] } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    const lists = manifest.catalogs.filter((catalog) => catalog.id.startsWith('ta_browse_'))
    expect(lists.map((catalog) => [catalog.id, catalog.name])).toEqual([
      ['ta_browse_ott_movies', 'Tamil Movies on OTT'],
      ['ta_browse_ott_dubbed_movies', 'Tamil Dubbed Movies on OTT'],
      ['ta_browse_ott_series', 'Tamil Series on OTT'],
      ['ta_browse_ott_dubbed_series', 'Tamil Dubbed Series on OTT'],
    ])
    // a service is offered once it has enough dubs of the kind
    expect(lists[1].extra[0].options).toEqual(['All services', 'Netflix'])
    expect(lists[3].extra[0].options).toEqual(['All services', 'Crunchyroll'])
    expect(await names(`${base}/catalog/movie/ta_browse_ott_dubbed_movies/genre=Netflix.json`)).toEqual(['Dub Hit', 'Marked Dub', ...Array.from({ length: 18 }, (_, i) => `Dub Film ${i + 1}`)])
    expect(await names(`${base}/catalog/series/ta_browse_ott_dubbed_series/genre=Crunchyroll.json`)).toHaveLength(20)
    // a link that did not tick them cannot open them; its streaming tiles still have the dubs
    const plain = await createLink({ rows: ['ta_latest'] })
    expect((await app.request(`${plain}/catalog/movie/ta_browse_ott_dubbed_movies/genre=Netflix.json`)).status).toBe(404)
    expect(await names(`${plain}/catalog/movie/ta_browse_ott_movies/genre=Netflix%20(dubbed).json`)).toHaveLength(20)
  })

  it('follow an install link\'s preferences', async () => {
    const base = await createLink({ rows: ['ta_latest'], prefs: { min_year: 2020 } })
    expect(await names(`${base}/catalog/movie/ta_browse_ott_movies/genre=Netflix%20(dubbed).json`)).toEqual(['Dub Hit', 'Marked Dub'])
  })
})
