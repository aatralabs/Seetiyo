// Nuvio collections: the file the server writes for Nuvio to import, and the chooser on the
// configure page (src/catalog/collections.js)
import { Buffer } from 'node:buffer'
import { deflateRawSync } from 'node:zlib'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import pg from 'pg'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, people, titlePeople, catalogResults, streamingProviders, titleStreaming } from '../src/db/schema.js'
import {
  COLLECTION_KINDS, collectionKeys, collectionChoices, normalizeCollections, packCollections, unpackCollections, parseTile, CollectionsError,
  MAX_OWN_COLLECTIONS, MAX_TILES, MAX_CHOSEN_TILES, workOutTiles,
} from '../src/catalog/collections.js'
import { BROWSE_CATALOGS, discoverKey, clearBrowseCache } from '../src/catalog/browse.js'
import { forgetDerivedValues } from '../src/db/derived.js'
import { todayInIndia } from '../src/helpers.js'
import { deepavaliDate } from '../src/catalog/festivals.js'
import { ADDON_ID } from '../src/version.js'
import { clearClassifications } from './setup/fixtures.mjs'

const STAR = 9701, NO_PHOTO = 9702, NAMESAKE = 9703, DIRECTOR = 9710, COMPOSER = 9720
const PEOPLE = [
  { id: STAR, name: 'The Star', profile_path: '/star.jpg' },
  // less known than the star, whose name they share
  { id: NAMESAKE, name: 'The Star', profile_path: '/namesake.jpg' },
  { id: NO_PHOTO, name: 'Camera Shy' },
  { id: DIRECTOR, name: 'The Director', profile_path: '/director.jpg' },
  { id: COMPOSER, name: 'The Composer', profile_path: '/composer.jpg' },
]
const flat = { kinds: ['flatrate'], since: null }
const FILMS = 22

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(titles)
  await db.delete(people).where(inArray(people.id, PEOPLE.map((person) => person.id)))
  await db.delete(streamingProviders)
  clearManifestCache()
}

async function insertTitle({ tmdbId, type, title, date, genres, votes, backdrop = null, services = null, credits = [] }) {
  const id = `${type}_tmdb_${tmdbId}`
  await db.insert(titles).values({
    id, tmdb_id: tmdbId, title, media_type: type, release_date: date, genres: JSON.stringify(genres), vote_count: votes, vote_average: 7,
    popularity: votes, tmdb_language: 'ta', poster_path: '/poster.jpg', backdrop_path: backdrop, status: 'Released',
  })
  await db.insert(languageClassifications).values({ id: `${id}-classification`, title_id: id, tamil_audio: 'original', is_verified: true })
  if (services) await db.insert(titleStreaming).values({ title_id: id, providers: { IN: services }, digital_dates: {} })
  if (credits.length) await db.insert(titlePeople).values(credits.map(([personId, role, position]) => ({ id: `${id}:${role}:${personId}`, title_id: id, person_id: personId, role, position })))
}

const collectionsOf = async (query = '') => (await app.request(`/collections.json${query}`)).json()

// What Nuvio's two apps check before they take a file (their import validation, December 2026)
function importProblems(collections) {
  const problems = []
  const shapes = ['POSTER', 'LANDSCAPE', 'SQUARE']
  if (!Array.isArray(collections) || collections.length === 0) return ['not a list of collections']
  const ids = new Set()
  for (const collection of collections) {
    if (typeof collection.id !== 'string' || !collection.id.trim() || ids.has(collection.id)) problems.push(`collection id ${collection.id}`)
    ids.add(collection.id)
    if (typeof collection.title !== 'string' || !collection.title.trim()) problems.push(`collection title ${collection.id}`)
    if (typeof collection.pinToTop !== 'boolean') problems.push(`pinToTop ${collection.id}`)
    if (!['TABBED_GRID', 'ROWS', 'FOLLOW_LAYOUT'].includes(collection.viewMode)) problems.push(`viewMode ${collection.id}`)
    if (!Array.isArray(collection.folders) || collection.folders.length === 0) problems.push(`folders ${collection.id}`)
    const folderIds = new Set()
    for (const folder of collection.folders || []) {
      if (typeof folder.id !== 'string' || !folder.id.trim() || folderIds.has(folder.id)) problems.push(`folder id ${folder.id}`)
      folderIds.add(folder.id)
      if (typeof folder.title !== 'string' || !folder.title.trim()) problems.push(`folder title ${folder.id}`)
      if (!shapes.includes(folder.tileShape)) problems.push(`tileShape ${folder.id}`)
      if (!folder.coverImageUrl && !folder.coverEmoji) problems.push(`cover ${folder.id}`)
      if (!Array.isArray(folder.sources) || folder.sources.length === 0) problems.push(`sources ${folder.id}`)
      for (const source of folder.sources || []) {
        if (source.provider !== 'addon' || [source.addonId, source.type, source.catalogId, source.genre].some((value) => typeof value !== 'string' || !value)) problems.push(`source ${folder.id}`)
      }
    }
  }
  return problems
}

describe('before the library has anything', () => {
  beforeAll(cleanup)

  it('the file is an empty list', async () => {
    const res = await app.request('/collections.json')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })
})

describe('the collections file', () => {
  beforeAll(async () => {
    await cleanup()
    await db.insert(people).values(PEOPLE)
    await db.insert(streamingProviders).values([
      { id: 309, name: 'Sun Nxt', logo_path: '/sun.png' }, { id: 8, name: 'Netflix', logo_path: '/netflix.png' },
      { id: 1796, name: 'Netflix Standard with Ads', logo_path: '/netflix-ads.png' }, { id: 2792, name: 'Sonyliv Amazon Channel', logo_path: '/sony-channel.png' },
    ])
    // 22 action dramas of the 2020s on Sun NXT, the first the best known; all with the same
    // lead, director and composer, and an actor nobody has a photo of
    for (let n = 1; n <= FILMS; n++) {
      await insertTitle({
        tmdbId: 997000 + n, type: 'movie', title: `Film ${n}`, date: `202${n % 5}-06-0${(n % 9) + 1}`, genres: ['Action', 'Drama'], votes: 1000 - n,
        backdrop: n <= 3 ? `/backdrop${n}.jpg` : null,
        // all of them are in the Sony LIV channel of another shop as well; Netflix has three,
        // on two of its plans
        services: n <= 3 ? { 309: flat, 2792: flat, 8: flat, 1796: flat } : { 309: flat, 2792: flat },
        credits: [[STAR, 'cast', 0], [NO_PHOTO, 'cast', 1], [DIRECTOR, 'director', 0], [COMPOSER, 'composer', 0]],
      })
    }
    // too few for a folder of their own: three comedies of the 1990s, on no service, with the
    // star's namesake in the lead
    for (let n = 1; n <= 3; n++) await insertTitle({ tmdbId: 997100 + n, type: 'movie', title: `Old Comedy ${n}`, date: '1995-01-01', genres: ['Comedy'], votes: 5, backdrop: '/old.jpg', credits: [[NAMESAKE, 'cast', 0]] })
    // a series of the 2020s on Sun NXT, and one only in the Sony LIV channel
    await insertTitle({ tmdbId: 997201, type: 'tv', title: 'Action Show', date: '2022-02-02', genres: ['Action & Adventure'], votes: 50, services: { 309: flat } })
    await insertTitle({ tmdbId: 997202, type: 'tv', title: 'Channel Show', date: '2023-02-02', genres: ['Drama'], votes: 40, services: { 2792: flat } })
    // twenty films that came out for Diwali, 2021 to 2025, the latest with a backdrop of its
    // own; four genres of five films each, too few for a genre tile
    for (let n = 1; n <= 20; n++) {
      const year = 2021 + (n % 5)
      const genre = ['Family', 'Fantasy', 'Music', 'History'][n % 4]
      await insertTitle({ tmdbId: 997300 + n, type: 'movie', title: `Diwali Film ${n}`, date: deepavaliDate(year), genres: [genre], votes: n, backdrop: year === 2025 ? '/diwali2025.jpg' : '/diwali.jpg' })
    }
    // the star's birthday is today
    await db.update(people).set({ birthday: `1970-${todayInIndia().slice(5)}` }).where(eq(people.id, STAR))
    clearManifestCache()
  })
  afterAll(cleanup)

  // On Cloudflare a new process starts every few minutes: none should go through the whole library
  // for one request
  it('the tiles are worked out once for every process: a new one reads what was kept, not the library', async () => {
    await forgetDerivedValues()
    await workOutTiles()
    const before = await collectionsOf()
    expect(before).toHaveLength(7)
    vi.resetModules()
    const { default: newProcess } = await import('../src/api/index.js')
    const asked = vi.spyOn(pg.Client.prototype, 'query')
    try {
      expect(await (await newProcess.request('/collections.json')).json()).toEqual(before)
      const tiles = await (await newProcess.request('/api/config/tiles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()
      expect(tiles.readyMade.streaming).toEqual(['ott:all', 'ott:sunnxt'])
      const statements = asked.mock.calls.map(([query]) => (typeof query === 'string' ? query : query.text))
      expect(statements.filter((text) => /\btitles\b/.test(text))).toEqual([])
      expect(statements.length).toBeLessThanOrEqual(2)
    } finally {
      asked.mockRestore()
    }
  })

  it('holds the seven collections, the streaming one pinned to the top, in a form both Nuvio apps accept', async () => {
    const res = await app.request('/collections.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    const collections = await res.json()
    expect(collections.map((collection) => [collection.id, collection.title, collection.pinToTop])).toEqual([
      ['ta-streaming', 'Tamil on OTT', true], ['ta-occasions', 'Tamil Festivals & Birthdays', false], ['ta-stars', 'Tamil Stars', false], ['ta-directors', 'Tamil Directors', false],
      ['ta-composers', 'Tamil Music Directors', false], ['ta-genres', 'Tamil by Genre', false], ['ta-decades', 'Tamil by Decade', false],
    ])
    expect(importProblems(collections)).toEqual([])
    // the tiles of a row are all of one shape: Nuvio sizes each tile by its own
    for (const collection of collections) expect(new Set(collection.folders.map((folder) => folder.tileShape)).size, collection.id).toBeLessThanOrEqual(1)
    // every collection the code offers is in the file, and is what the configure page offers
    expect(collections.map((collection) => collection.id)).toEqual(COLLECTION_KINDS.map((kind) => `ta-${kind.key}`))
    expect(collectionChoices().map((choice) => [choice.key, choice.pinned])).toEqual(COLLECTION_KINDS.map((kind) => [kind.key, kind.key === 'streaming']))
    // with the Discover lists each needs, so the page can say when one cannot be had
    expect(collectionChoices().map((choice) => [choice.key, choice.lists])).toEqual([
      ['streaming', ['ott']], ['occasions', ['festival', 'birthday']], ['stars', ['cast']], ['directors', ['director']],
      ['composers', ['composer']], ['genres', ['genre']], ['decades', ['year']],
    ])
  })

  it('every folder opens lists this addon has, and each has titles', async () => {
    const manifest = await (await app.request('/manifest.json')).json()
    const lists = new Map(manifest.catalogs.map((catalog) => [`${catalog.type}:${catalog.id}`, catalog]))
    const collections = await collectionsOf()
    let sources = 0
    for (const collection of collections) {
      const needs = COLLECTION_KINDS.find((kind) => `ta-${kind.key}` === collection.id).lists
      for (const folder of collection.folders) {
        for (const source of folder.sources) {
          sources += 1
          // only lists the collection says it needs (a link without them gets nothing)
          expect(needs, `${folder.id} ${source.catalogId}`).toContain(discoverKey(BROWSE_CATALOGS.find((catalog) => catalog.id === source.catalogId)))
          expect(source.addonId, folder.id).toBe(manifest.id)
          expect(source.addonId).toBe(ADDON_ID)
          const list = lists.get(`${source.type}:${source.catalogId}`)
          expect(list, `${folder.id} ${source.catalogId}`).toBeTruthy()
          // a list with a choice to make, so it is never a row on Home
          expect(list.extra[0]).toMatchObject({ name: 'genre', isRequired: true })
          const page = await (await app.request(`/catalog/${source.type}/${source.catalogId}/genre=${encodeURIComponent(source.genre)}.json`)).json()
          expect(page.metas.length, `${folder.id} ${source.type} ${source.genre}`).toBeGreaterThan(0)
        }
      }
    }
    expect(sources).toBeGreaterThan(8)
  })

  it('festivals and birthdays: the birthday stars, then a tile per festival with enough releases', async () => {
    const [occasions] = await collectionsOf('?only=occasions')
    expect(occasions.folders.map((folder) => [folder.id, folder.title, folder.tileShape])).toEqual([
      ['ta-occasions-birthdays', 'Birthday Stars', 'LANDSCAPE'], ['ta-occasions-diwali', 'Diwali Releases', 'LANDSCAPE'],
    ])
    const [birthdays, diwali] = occasions.folders
    // one list, so the folder has no tabs: this month's stars, which start with this week's
    // a picture that follows the stars (see below), the emoji for a file made without it
    expect(birthdays).toMatchObject({ coverEmoji: '🎂', coverImageUrl: 'http://localhost/covers/ta/birthdays/tile.jpg', heroBackdropUrl: 'http://localhost/covers/ta/birthdays/hero.jpg' })
    expect(birthdays.sources.map((entry) => [entry.catalogId, entry.genre])).toEqual([['ta_browse_birthday_movies', 'This month']])
    // a recent release's backdrop; Pongal and Tamil New Year have no releases here, so no tile
    expect(diwali.coverImageUrl).toContain('/diwali2025.jpg')
    expect(diwali.sources.map((entry) => [entry.catalogId, entry.genre])).toEqual([['ta_browse_festival_movies', 'Diwali']])
  })

  it('streaming: everything new on OTT, then a tile per service with enough titles, logo and all', async () => {
    const [streaming] = await collectionsOf('?only=streaming')
    expect(streaming.viewMode).toBe('TABBED_GRID')
    // no "All" tab: a tile opens on its first list
    expect(streaming.showAllTab).toBe(false)
    expect(streaming.folders.map((folder) => [folder.id, folder.title])).toEqual([['ta-streaming-all', 'New on OTT'], ['ta-streaming-sunnxt', 'Sun NXT']])
    const [everything, sun] = streaming.folders
    expect(everything).toMatchObject({ coverEmoji: '🆕', coverImageUrl: 'http://localhost/covers/ta/new-on-ott/tile.svg', heroBackdropUrl: 'http://localhost/covers/ta/new-on-ott/hero.jpg', tileShape: 'SQUARE', hideTitle: false })
    // films and series each get a tab
    expect(everything.sources).toEqual([
      { provider: 'addon', addonId: ADDON_ID, type: 'movie', catalogId: 'ta_browse_ott_movies', genre: 'All services' },
      { provider: 'addon', addonId: ADDON_ID, type: 'series', catalogId: 'ta_browse_ott_series', genre: 'All services' },
    ])
    expect(sun).toMatchObject({ coverImageUrl: 'https://image.tmdb.org/t/p/original/sun.png', tileShape: 'SQUARE' })
    expect(sun.sources.map((source) => [source.type, source.catalogId, source.genre])).toEqual([
      ['movie', 'ta_browse_ott_movies', 'Sun NXT'], ['series', 'ta_browse_ott_series', 'Sun NXT'],
    ])
    // no tile for Netflix (three films are too few) or for Sony LIV (here only a channel in
    // another shop); both are still choices on Discover, and their titles are in "New on OTT"
    const manifest = await (await app.request('/manifest.json')).json()
    expect(manifest.catalogs.find((catalog) => catalog.id === 'ta_browse_ott_movies').extra[0].options).toEqual(['All services', 'Sony LIV (Amazon channel)', 'Sun NXT'])
  })

  it('Birthday Stars and New on OTT: a picture served by this server, which follows what the tile opens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(`picture at ${url}`, { status: 200 }))
    try {
      // the star whose birthday it is today, in their best-known film with a backdrop
      const birthdays = await app.request('/covers/ta/birthdays/tile.jpg')
      expect(birthdays.status).toBe(200)
      expect(birthdays.headers.get('content-type')).toBe('image/jpeg')
      expect(birthdays.headers.get('cache-control')).toBe('public, max-age=3600')
      expect(await birthdays.text()).toBe('picture at https://image.tmdb.org/t/p/w780/backdrop1.jpg')
      // asked again with its ETag: unchanged, so nothing is sent or fetched
      const fetched = fetchMock.mock.calls.length
      const again = await app.request('/covers/ta/birthdays/tile.jpg', { headers: { 'if-none-match': birthdays.headers.get('etag') } })
      expect(again.status).toBe(304)
      expect(fetchMock.mock.calls.length).toBe(fetched)

      // New on OTT is a square tile: an SVG with the backdrop cut to a square in its middle
      // (Nuvio TV stretches a picture to fill its tile); the best known of the latest arrivals
      const square = await app.request('/covers/ta/new-on-ott/tile.svg')
      expect(square.headers.get('content-type')).toBe('image/svg+xml')
      const svg = await square.text()
      expect(svg).toContain('viewBox="0 0 600 600"')
      expect(svg).toContain('preserveAspectRatio="xMidYMid slice"')
      expect(svg).toContain(`data:image/jpeg;base64,${Buffer.from('picture at https://image.tmdb.org/t/p/w780/backdrop1.jpg').toString('base64')}`)
      const hero = await app.request('/covers/ta/new-on-ott/hero.jpg')
      expect(await hero.text()).toBe('picture at https://image.tmdb.org/t/p/w1280/backdrop1.jpg')

      // a new choice is a new picture with a new ETag; never an adult title, as every profile sees it
      await db.update(titles).set({ is_adult: true }).where(eq(titles.id, 'movie_tmdb_997001'))
      clearBrowseCache()
      // TMDB out of reach: the app is told to try again later
      fetchMock.mockRejectedValueOnce(new Error('offline'))
      const failed = await app.request('/covers/ta/new-on-ott/hero.jpg')
      expect(failed.status).toBe(503)
      expect(failed.headers.get('cache-control')).toBe('no-store')
      const changed = await app.request('/covers/ta/new-on-ott/hero.jpg', { headers: { 'if-none-match': hero.headers.get('etag') } })
      expect(changed.status).toBe(200)
      expect(changed.headers.get('etag')).not.toBe(hero.headers.get('etag'))
      expect(await changed.text()).toBe('picture at https://image.tmdb.org/t/p/w1280/backdrop2.jpg')

      for (const path of ['/covers/ta/nope/tile.jpg', '/covers/ta/birthdays/tile.gif', '/covers/xx/birthdays/tile.jpg']) {
        expect((await app.request(path)).status, path).toBe(404)
      }
    } finally {
      fetchMock.mockRestore()
      await db.update(titles).set({ is_adult: false }).where(eq(titles.id, 'movie_tmdb_997001'))
      clearBrowseCache()
    }
  })

  it('people: the best known with a photo, each opening their films', async () => {
    const [stars, directors, composers] = await collectionsOf('?only=stars,directors,composers')
    expect(stars.folders).toEqual([{
      hideTitle: false, id: `ta-stars-${STAR}`, title: 'The Star', coverImageUrl: 'https://image.tmdb.org/t/p/h632/star.jpg', tileShape: 'POSTER',
      sources: [{ provider: 'addon', addonId: ADDON_ID, type: 'movie', catalogId: 'ta_browse_actors', genre: 'The Star' }],
    }])
    expect(directors.folders.map((folder) => [folder.id, folder.sources[0].catalogId, folder.sources[0].genre])).toEqual([[`ta-directors-${DIRECTOR}`, 'ta_browse_directors', 'The Director']])
    expect(composers.folders.map((folder) => [folder.id, folder.sources[0].catalogId, folder.sources[0].genre])).toEqual([[`ta-composers-${COMPOSER}`, 'ta_browse_composers', 'The Composer']])
  })

  it('genres and decades: those with twenty films, a different film on each tile, series alongside', async () => {
    const [genres, decades] = await collectionsOf('?only=genres,decades')
    expect(genres.folders.map((folder) => [folder.id, folder.title, folder.tileShape, folder.coverImageUrl])).toEqual([
      ['ta-genres-action', 'Action', 'LANDSCAPE', 'https://image.tmdb.org/t/p/w780/backdrop1.jpg'],
      ['ta-genres-drama', 'Drama', 'LANDSCAPE', 'https://image.tmdb.org/t/p/w780/backdrop2.jpg'],
    ])
    expect(genres.folders[0].heroBackdropUrl).toBe('https://image.tmdb.org/t/p/w1280/backdrop1.jpg')
    // films of the genre, and the series of the genre TMDB names differently
    expect(genres.folders[0].sources.map((source) => [source.type, source.catalogId, source.genre])).toEqual([
      ['movie', 'ta_browse_genre_movies', 'Action'], ['series', 'ta_browse_genre_series', 'Action & Adventure'],
    ])
    expect(genres.folders[1].sources.map((source) => [source.type, source.genre])).toEqual([['movie', 'Drama'], ['series', 'Drama']])
    expect(decades.folders.map((folder) => [folder.id, folder.title, folder.coverImageUrl])).toEqual([
      ['ta-decades-2020s', '2020s', 'https://image.tmdb.org/t/p/w780/backdrop1.jpg'],
    ])
    expect(decades.folders[0].sources.map((source) => [source.type, source.catalogId, source.genre])).toEqual([
      ['movie', 'ta_browse_year_movies', '2020s'], ['series', 'ta_browse_year_series', '2020s'],
    ])
  })

  it('the link says which collections, and which are pinned', async () => {
    expect((await collectionsOf('?only=stars,genres')).map((collection) => collection.id)).toEqual(['ta-stars', 'ta-genres'])
    expect((await collectionsOf('?only=genres,stars,nonsense')).map((collection) => collection.id)).toEqual(['ta-stars', 'ta-genres'])
    const pinned = async (query) => (await collectionsOf(query)).filter((collection) => collection.pinToTop).map((collection) => collection.id)
    expect(await pinned('')).toEqual(['ta-streaming'])
    expect(await pinned('?pin=none')).toEqual([])
    expect(await pinned('?pin=stars')).toEqual(['ta-stars'])
    expect(await pinned('?pin=streaming,decades')).toEqual(['ta-streaming', 'ta-decades'])
    expect(await pinned('?only=stars&pin=stars')).toEqual(['ta-stars'])
    // asking only for what does not exist is a mistake, not "everything"
    const res = await app.request('/collections.json?only=nonsense')
    expect(res.status).toBe(400)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect((await res.json()).error).toContain('streaming, occasions, stars, directors, composers, genres, decades')
    expect(collectionKeys(undefined)).toBeNull()
    expect([...collectionKeys(' Stars , GENRES ,x')]).toEqual(['stars', 'genres'])
  })

  it('is the same for a configured link, whose lists the folders then open', async () => {
    const created = await (await app.request('/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { rows: ['ta_latest'], prefs: { hide_adult: true } } }),
    })).json()
    const base = new URL(created.manifest_url).pathname.replace('/manifest.json', '')
    const manifest = await (await app.request(`${base}/manifest.json`)).json()
    expect(manifest.id).toBe(ADDON_ID)
    const ids = new Set(manifest.catalogs.map((catalog) => catalog.id))
    for (const collection of await collectionsOf()) {
      for (const folder of collection.folders) for (const source of folder.sources) expect(ids.has(source.catalogId), source.catalogId).toBe(true)
    }
    const page = await (await app.request(`${base}/catalog/movie/ta_browse_ott_movies/genre=Sun%20NXT.json`)).json()
    expect(page.metas).toHaveLength(FILMS)
  })

  it('the configure page offers them, with the link to import', async () => {
    const html = await (await app.request('http://addon.test/configure')).text()
    expect(html).toContain('Collections for Nuvio')
    // one way in for every device: the text to paste, with no link and no QR code
    expect(html).toContain('id="copy-collections-text">Copy my collections</button>')
    expect(html).toContain('Manage from phone')
    expect(html).not.toContain('id="colls-where"')
    expect(html).not.toContain('id="collections-link"')
    expect(html).not.toContain('QR code')
    // the builder: a new collection of one's own, and the editor that opens under a collection
    expect(html).toContain('id="new-collection"')
    expect(html).toContain('id="coll-editor"')
    expect(html).toContain('id="tile-input"')
    const data = JSON.parse(/<script type="application\/json" id="setup-data">(.*?)<\/script>/s.exec(html)[1])
    expect(data.collections.limits).toEqual({ own: MAX_OWN_COLLECTIONS, tiles: MAX_TILES, chosen: MAX_CHOSEN_TILES })
    // the page names and draws tiles as the server does
    expect(data.collections.personFacets).toEqual(['cast', 'director', 'composer'])
    expect(data.collections.groups.year).toBe('Decade')
    expect(data.collections.emoji.cast).toBe('🎭')
    // the ready-made ones as they come, until a person changes them
    expect(data.initial.collections).toBeNull()
    expect(data.collections.choices.map((choice) => [choice.key, choice.title, choice.pinned])).toEqual([
      ['streaming', 'Tamil on OTT', true], ['occasions', 'Tamil Festivals & Birthdays', false], ['stars', 'Tamil Stars', false], ['directors', 'Tamil Directors', false],
      ['composers', 'Tamil Music Directors', false], ['genres', 'Tamil by Genre', false], ['decades', 'Tamil by Decade', false],
    ])
    // and a streaming service as a home row, for apps without collections
    expect(data.filterChoices.filter((choice) => choice.group === 'Streaming').map((choice) => choice.id)).toEqual(['ta_pick_ott_x_all', 'ta_pick_ott_x_sonyliv', 'ta_pick_ott_x_sunnxt'])
  })

  // ============ The builder on the configure page ============

  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const make = async (body) => {
    const res = await post('/api/config/collections', body)
    const json = await res.json()
    expect(res.status, json.error).toBe(200)
    return json
  }
  // these collections, and the other ready-made ones switched off
  const just = (...entries) => [...entries, ...COLLECTION_KINDS.filter((kind) => !entries.some((entry) => entry.key === kind.key)).map((kind) => ({ key: kind.key, on: false }))]
  const titlesIn = async (source) => (await (await app.request(`/catalog/${source.type}/${source.catalogId}/genre=${encodeURIComponent(source.genre)}.json`)).json()).metas.map((meta) => meta.name)
  const OURS = { key: 'stars', name: 'Our Stars', tiles: [`cast:${NAMESAKE}`, `cast:${STAR}`, `cast:${NO_PHOTO}`] }
  const WEEKEND = { id: 'weekend1', name: 'Weekend', pinned: true, tiles: ['ott:sunnxt', 'genre:comedy', 'year:1990s', 'festival:diwali', 'birthday:month', `director:${DIRECTOR}`, 'ott:netflix'] }

  it('a ready-made collection changed by hand, and one of a person\'s own, in a form both Nuvio apps accept', async () => {
    const made = await make({ collections: just(OURS, WEEKEND) })
    expect(made.collections.map((collection) => [collection.id, collection.title, collection.pinToTop])).toEqual([['ta-stars', 'Our Stars', false], ['ta-mine-weekend1', 'Weekend', true]])
    expect(importProblems(made.collections)).toEqual([])
    const [stars, weekend] = made.collections
    // the tiles chosen, in their order. The namesake's tile names them with their id, so it
    // opens their films and not the better-known star's; someone with no photo gets an emoji
    expect(stars.folders.map((folder) => [folder.id, folder.title, folder.tileShape, folder.coverImageUrl || folder.coverEmoji, folder.sources[0].genre])).toEqual([
      [`ta-stars-${NAMESAKE}`, 'The Star', 'POSTER', 'https://image.tmdb.org/t/p/h632/namesake.jpg', `The Star (${NAMESAKE})`],
      [`ta-stars-${STAR}`, 'The Star', 'POSTER', 'https://image.tmdb.org/t/p/h632/star.jpg', 'The Star'],
      [`ta-stars-${NO_PHOTO}`, 'Camera Shy', 'POSTER', '🎭', 'Camera Shy'],
    ])
    expect(await titlesIn(stars.folders[0].sources[0])).toEqual(['Old Comedy 1', 'Old Comedy 2', 'Old Comedy 3'])
    expect(await titlesIn(stars.folders[1].sources[0])).toHaveLength(FILMS)
    // tiles of every kind, each keeping its shape; Netflix, with three films, is too small
    // to be a tile and is left out
    expect(weekend.folders.map((folder) => [folder.id, folder.title, folder.tileShape])).toEqual([
      ['ta-mine-weekend1-sunnxt', 'Sun NXT', 'SQUARE'],
      ['ta-mine-weekend1-comedy', 'Comedy', 'LANDSCAPE'],
      ['ta-mine-weekend1-1990s', '1990s', 'LANDSCAPE'],
      ['ta-mine-weekend1-diwali', 'Diwali Releases', 'LANDSCAPE'],
      ['ta-mine-weekend1-birthdays', 'Birthday Stars', 'LANDSCAPE'],
      [`ta-mine-weekend1-${DIRECTOR}`, 'The Director', 'POSTER'],
    ])
    // a genre or decade with few films still has its picture, and a tile with two lists a tab for each
    expect(weekend.folders[1]).toMatchObject({ coverImageUrl: 'https://image.tmdb.org/t/p/w780/old.jpg', heroBackdropUrl: 'https://image.tmdb.org/t/p/w1280/old.jpg' })
    expect(weekend.folders[0].sources.map((source) => [source.catalogId, source.genre])).toEqual([['ta_browse_ott_movies', 'Sun NXT'], ['ta_browse_ott_series', 'Sun NXT']])
    expect(weekend.folders[4]).toMatchObject({ coverEmoji: '🎂', coverImageUrl: 'http://localhost/covers/ta/birthdays/tile.jpg' })
    for (const folder of weekend.folders) {
      for (const source of folder.sources) expect((await titlesIn(source)).length, `${folder.id} ${source.catalogId}`).toBeGreaterThan(0)
    }
  })

  it('a link carries the choice, and opens the same collections', async () => {
    const made = await make({ collections: just(OURS, WEEKEND) })
    expect(made.url).toMatch(/^http:\/\/localhost\/collections\.json\?c=[A-Za-z0-9_-]+$/)
    const res = await app.request(made.url.replace('http://localhost', ''))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    expect(await res.json()).toEqual(made.collections)

    // the ready-made ones as they come are said in a few words
    expect((await make({ collections: null })).url).toBe('http://localhost/collections.json')
    expect((await make({ collections: just({ key: 'stars', pinned: true }, { key: 'genres' }) })).url).toBe('http://localhost/collections.json?only=stars,genres&pin=stars')
    // in another order they are the choice itself
    const reordered = await make({ collections: just({ key: 'genres' }, { key: 'stars' }) })
    expect(reordered.url).toContain('?c=')
    expect(reordered.collections.map((collection) => collection.id)).toEqual(['ta-genres', 'ta-stars'])

    // with a Discover list off, the tiles that open it are left out, and the link says so
    const lists = ['genre', 'ott', 'year', 'festival', 'birthday', 'director', 'composer']
    const withoutActors = await make({ collections: just(OURS, WEEKEND), discover: lists })
    expect(withoutActors.collections.map((collection) => collection.id)).toEqual(['ta-mine-weekend1'])
    expect(withoutActors.collections[0].folders).toHaveLength(6)
    expect(await (await app.request(withoutActors.url.replace('http://localhost', ''))).json()).toEqual(withoutActors.collections)
    const withoutGenres = await make({ collections: just(WEEKEND), discover: ['ott', 'year', 'festival', 'birthday', 'cast', 'director', 'composer'] })
    expect(withoutGenres.collections[0].folders.map((folder) => folder.title)).not.toContain('Comedy')
    // nothing left to show: no link
    const nothing = await make({ collections: just(OURS), discover: lists })
    expect(nothing).toMatchObject({ url: null, collections: [] })

    // a link that is not one is refused, never read as "everything"
    const packed = (body) => deflateRawSync(JSON.stringify(body)).toString('base64url')
    expect((await app.request(`/collections.json?c=${packed({ v: 1, c: [{ k: 'stars' }] })}`)).status).toBe(200)
    for (const code of ['nonsense', packed({ v: 1, c: [] }), packed({ v: 1, c: [{ k: 'nonsense' }] }), packed({ v: 2, c: [{ k: 'stars' }] }), '***', 'a'.repeat(7000)]) {
      const bad = await app.request(`/collections.json?c=${code}`)
      expect(bad.status, code.slice(0, 20)).toBe(400)
      expect(bad.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('refuses a choice it cannot make, with a reason a person can read; a link made earlier keeps the rest', () => {
    const bad = [
      ['stars', 'list'],
      [[{ key: 'nonsense' }], 'no collection "nonsense"'],
      [[{ id: 'SHOUTING' }], 'id of 8'],
      [[{ id: 'nameless', tiles: [] }], 'a name'],
      [[{ id: 'mine0001', name: 'Mine', tiles: ['cast:abc'] }], 'Unknown tile: cast:abc'],
      [[{ key: 'stars', name: 7 }], 'must be text'],
      [Array.from({ length: MAX_OWN_COLLECTIONS + 1 }, (_, n) => ({ id: `mine${String(n).padStart(4, '0')}`, name: 'Mine', tiles: [] })), `At most ${MAX_OWN_COLLECTIONS} collections`],
      [[{ id: 'mine0001', name: 'Mine', tiles: Array.from({ length: MAX_TILES + 1 }, (_, n) => `cast:${n + 1}`) }], `At most ${MAX_TILES} tiles`],
      [Array.from({ length: 6 }, (_, c) => ({ id: `mine000${c}`, name: 'Mine', tiles: Array.from({ length: MAX_TILES }, (_, n) => `cast:${c * 100 + n + 1}`) })), `At most ${MAX_CHOSEN_TILES} tiles chosen`],
    ]
    for (const [input, message] of bad) {
      expect(() => normalizeCollections(input), message).toThrow(CollectionsError)
      expect(() => normalizeCollections(input)).toThrow(message)
    }
    // the tiles there can be
    for (const id of ['ott:all', 'ott:sunnxt', 'cast:1', 'director:42', 'composer:7', 'genre:science-fiction', 'genre:reality', 'year:1930s', 'year:2020s', 'festival:pongal', 'birthday:month']) expect(parseTile(id), id).not.toBeNull()
    for (const id of ['ott:sun-nxt', 'cast:0', 'cast:abc', 'genre:nope', 'year:1995', 'year:2090s', 'year:1890s', 'festival:christmas', 'birthday:week', 'actor:1', 'cast:1:2', '', null, 7]) expect(parseTile(id), String(id)).toBeNull()

    // from a link made earlier: what is not accepted is dropped, the rest kept
    const stored = normalizeCollections([{ key: 'nonsense' }, { key: 'stars', tiles: ['cast:1', 'cast:x', 'cast:1'] }, { id: 'BAD' }, { id: 'mine0001', tiles: ['genre:comedy'] }], { stored: true })
    expect(stored.slice(0, 2)).toEqual([
      { key: 'stars', on: true, pinned: false, name: null, tiles: ['cast:1'] },
      { id: 'mine0001', on: true, pinned: false, name: 'My collection', tiles: ['genre:comedy'] },
    ])
    // the ready-made collections it does not name come after, on: one added since the link was made shows up
    expect(stored.slice(2).map((entry) => [entry.key, entry.on, entry.tiles])).toEqual(COLLECTION_KINDS.filter((kind) => kind.key !== 'stars').map((kind) => [kind.key, true, null]))
    // as they come, and named as they are, is no choice at all
    expect(normalizeCollections(COLLECTION_KINDS.map((kind) => ({ key: kind.key, name: collectionChoices().find((choice) => choice.key === kind.key).title })))).toBeNull()
    expect(normalizeCollections(null)).toBeNull()
    // packed short for a link, and back
    const choice = normalizeCollections(just(OURS, WEEKEND))
    expect(unpackCollections(packCollections(choice))).toEqual(choice)
    expect(JSON.stringify(packCollections(choice)).length).toBeLessThan(500)
  })

  it('the page is told why a choice is refused', async () => {
    const res = await post('/api/config/collections', { collections: [{ id: 'mine0001', name: 'Mine', tiles: ['genre:nope'] }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Unknown tile: genre:nope')
    const link = await post('/api/config', { settings: { rows: ['ta_latest'], collections: [{ id: 'mine0001', tiles: [] }] } })
    expect(link.status).toBe(400)
    expect((await link.json()).error).toBe('Give each of your collections a name')
  })

  it('is kept in the install link, and shown again when the link is edited', async () => {
    const created = await (await post('/api/config', { settings: { rows: ['ta_latest'], collections: just(OURS, WEEKEND) } })).json()
    const base = new URL(created.manifest_url).pathname.replace('/manifest.json', '')
    const html = await (await app.request(`${base}/configure`)).text()
    const data = JSON.parse(/<script type="application\/json" id="setup-data">(.*?)<\/script>/s.exec(html)[1])
    expect(data.initial.collections).toEqual(normalizeCollections(just(OURS, WEEKEND)))
    // the manifest is not changed by them
    const plain = await (await post('/api/config', { settings: { rows: ['ta_latest'] } })).json()
    const manifest = async (url) => (await app.request(new URL(url).pathname)).json()
    expect((await manifest(created.manifest_url)).catalogs).toEqual((await manifest(plain.manifest_url)).catalogs)
  })

  it('a saved link has a collections link of its own, which never changes and gives what was last saved', async () => {
    const lists = ['genre', 'ott', 'year', 'festival', 'birthday', 'director', 'composer']
    const created = await (await post('/api/config', { settings: { rows: ['ta_latest'], collections: just(OURS, WEEKEND), prefs: { discover: lists } } })).json()
    expect(created.collections_url).toMatch(/^http:\/\/localhost\/collections\/[A-Za-z0-9_-]{16}\.json$/)
    // it does not give the install link away
    expect(created.collections_url).not.toContain(created.link)
    const file = async () => {
      const res = await app.request(new URL(created.collections_url).pathname)
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-cache')
      return res.json()
    }
    // the collections the page makes, with the Discover lists that are off left out
    expect(await file()).toEqual((await make({ collections: just(OURS, WEEKEND), discover: lists })).collections)
    // a save changes what the same link gives
    const saved = await post('/api/config/saved/save', { link: created.link, code: created.edit_code, settings: { rows: ['ta_latest'], collections: just(WEEKEND), prefs: { discover: lists } } })
    expect(saved.status).toBe(200)
    expect(await file()).toEqual((await make({ collections: just(WEEKEND), discover: lists })).collections)
    // and it goes with the link
    expect((await post('/api/config/saved/delete', { link: created.link, code: created.edit_code })).status).toBe(200)
    const gone = await app.request(new URL(created.collections_url).pathname)
    expect(gone.status).toBe(404)
    expect(gone.headers.get('cache-control')).toBe('no-store')
    for (const path of ['/collections/AAAAAAAAAAAAAAAA.json', '/collections/short.json', '/collections/AAAAAAAAAAAAAAAA']) expect((await app.request(path)).status, path).toBe(404)
  })

  it('the editor is told every tile the library has, and the ready-made collections\' tiles in their order', async () => {
    const res = await post('/api/config/tiles', { ids: [`cast:${NAMESAKE}`, 'cast:999999', 'nonsense', `cast:${STAR}`] })
    expect(res.status).toBe(200)
    const { tiles, readyMade } = await res.json()
    // the same tiles, in the same order, as the ready-made collections in the file
    const file = await collectionsOf()
    expect(Object.keys(readyMade)).toEqual(COLLECTION_KINDS.map((kind) => kind.key))
    expect(readyMade).toMatchObject({ streaming: ['ott:all', 'ott:sunnxt'], occasions: ['birthday:month', 'festival:diwali'], stars: [`cast:${STAR}`], genres: ['genre:action', 'genre:drama'], decades: ['year:2020s'] })
    for (const collection of file) expect(readyMade[collection.id.slice(3)].length, collection.id).toBe(collection.folders.length)
    const byId = new Map(tiles.map((tile) => [tile.id, tile]))
    // more than the ready-made ones offer: a service that is only a channel, a genre or decade
    // with few films, and the people asked for (one nobody knows is left out)
    expect(byId.get('ott:sonyliv')).toMatchObject({ title: 'Sony LIV (Amazon channel)', group: 'Streaming', shape: 'SQUARE', picture: 'https://image.tmdb.org/t/p/w92/sony-channel.png' })
    expect(byId.get('genre:comedy')).toMatchObject({ title: 'Comedy', group: 'Genre', shape: 'LANDSCAPE', picture: 'https://image.tmdb.org/t/p/w300/old.jpg' })
    expect(byId.get('year:1990s')).toMatchObject({ title: '1990s', group: 'Decade' })
    expect(byId.get('festival:diwali')).toMatchObject({ title: 'Diwali Releases', group: 'Festival' })
    expect(byId.get('ott:all')).toMatchObject({ title: 'New on OTT', picture: '/covers/ta/new-on-ott/tile.jpg', emoji: '🆕' })
    expect(byId.get(`cast:${NAMESAKE}`)).toMatchObject({ title: 'The Star', group: 'Actor', shape: 'POSTER', picture: 'https://image.tmdb.org/t/p/w185/namesake.jpg' })
    expect(byId.has('cast:999999')).toBe(false)
    expect(byId.has('ott:netflix')).toBe(false)
    expect(tiles.filter((tile) => tile.id === `cast:${STAR}`)).toHaveLength(1)
    // people are found for a tile by their films
    const found = (await (await post('/api/config/people', { query: 'the star', media: 'm' })).json()).results
    expect(found.map((person) => [person.facet, person.person, person.titles])).toEqual([['cast', STAR, FILMS], ['cast', NAMESAKE, 3]])
  })
})
