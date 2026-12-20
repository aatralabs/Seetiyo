// Search reads only the first few hundred matches from the database (searchCatalogMatches):
// whatever it gives must be exactly what ranking every match gives, for every page
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, dubDetections } from '../src/db/schema.js'
import { dubThresholds } from '../src/language/dub-signals.js'
import { clearClassifications } from './setup/fixtures.mjs'

const BASE = 996000
// More matches than the window the database sends for a first page (20 + 100)
const ENGLISH = 260
const TAMIL = 30

async function cleanup() {
  await db.delete(dubDetections)
  await clearClassifications(db)
  await db.delete(titles)
}

const movie = (n, { title, language = 'en', popularity, voteAverage = 7, releaseDate = '2020-01-01' }) => ({
  id: `movie_tmdb_${BASE + n}`, tmdb_id: BASE + n, title, original_title: title, media_type: 'movie',
  release_date: releaseDate, status: 'Released', popularity, vote_average: voteAverage, vote_count: 100,
  tmdb_language: language, poster_path: '/p.jpg', genres: '["Drama"]', imdb_id: '',
})

beforeAll(async () => {
  await cleanup()
  const rows = []
  const states = []
  // English films, the most popular; every tenth has a low rating
  for (let n = 0; n < ENGLISH; n++) {
    rows.push(movie(n, { title: `Windowword English ${n}`, popularity: 1000 - n, voteAverage: n % 10 === 0 ? 3 : 7 }))
    states.push({ n, tamil_audio: 'english_fallback' })
  }
  // Tamil originals, less popular than every English film: they still come first
  for (let n = 0; n < TAMIL; n++) {
    rows.push(movie(1000 + n, { title: n === 7 ? 'Windowword' : `Tamil Windowword ${n}`, language: 'ta', popularity: 5 + n }))
    states.push({ n: 1000 + n, tamil_audio: 'original' })
  }
  // Films whose most popular matches all have a low rating, and a few good ones at the end
  for (let n = 0; n < 255; n++) {
    rows.push(movie(3000 + n, { title: `Lowrated ${n}`, popularity: 500 - n, voteAverage: n < 250 ? 3 : 8 }))
    states.push({ n: 3000 + n, tamil_audio: 'english_fallback' })
  }
  // Films not out yet whose dub scores are high: the database ranks them as dubs, ahead of the
  // English films, but no dub can exist before release, so they are left out after reading
  const future = Array.from({ length: 150 }, (_, n) => 4000 + n)
  for (const n of future) {
    rows.push(movie(n, { title: `Laterdub ${n}`, language: 'hi', popularity: 50, releaseDate: '2999-01-01' }))
    states.push({ n, tamil_audio: 'unknown' })
  }
  for (let n = 0; n < 5; n++) {
    rows.push(movie(5000 + n, { title: `Laterdub English ${n}`, popularity: 10 - n }))
    states.push({ n: 5000 + n, tamil_audio: 'english_fallback' })
  }
  // A Telugu film stored as not yet known, found to be dubbed into Tamil, and the least popular
  // of all: it becomes a dub, ahead of every English film
  rows.push(movie(2000, { title: 'Windowword Dubbed', language: 'te', popularity: 0.5 }))
  states.push({ n: 2000, tamil_audio: 'unknown' })
  await db.insert(titles).values(rows)
  await db.insert(languageClassifications).values(states.map(({ n, tamil_audio }) => ({
    id: `movie_tmdb_${BASE + n}-classification`, title_id: `movie_tmdb_${BASE + n}`, tamil_audio, is_verified: tamil_audio !== 'unknown',
  })))
  const dubScore = Math.min(1, dubThresholds().movie + 0.01)
  await db.insert(dubDetections).values([2000, ...future].map((n) => ({
    id: `movie_tmdb_${BASE + n}`, tmdb_id: BASE + n, media_type: 'movie', score: dubScore, signals: {}, model_version: 'test',
  })))
})

afterAll(cleanup)

const names = async (path) => (await (await app.request(path)).json()).metas.map((meta) => meta.name)

describe('search reads a window of the matches', () => {
  it('a first page is that of every match ranked, read from a window', async () => {
    const all = await CatalogEngine.searchCatalogAll('ta_search_movies', 'windowword')
    expect(all).toHaveLength(ENGLISH + TAMIL + 1)
    const window = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'windowword', {}, { upTo: 20 })
    expect(window.complete).toBe(false)
    expect(window.matches.length).toBeGreaterThanOrEqual(20)
    expect(window.matches.length).toBeLessThan(all.length)
    expect(window.matches).toEqual(all.slice(0, window.matches.length))
  })

  it('keeps the order: the title said in full, Tamil originals, the detected dub, then English', async () => {
    const first = await names('/catalog/movie/ta_search_movies/search=windowword.json')
    expect(first[0]).toBe('Windowword')
    // the other Tamil films, most popular first
    expect(first.slice(1)).toEqual(Array.from({ length: 19 }, (_, i) => `Tamil Windowword ${29 - i}`))
    const second = await names('/catalog/movie/ta_search_movies/search=windowword&skip=20.json')
    expect(second.slice(10)).toEqual(['Windowword Dubbed', 'Windowword English 0', 'Windowword English 1', 'Windowword English 2', 'Windowword English 3', 'Windowword English 4', 'Windowword English 5', 'Windowword English 6', 'Windowword English 7', 'Windowword English 8'])
  })

  it('every page, near and far, is the same slice of the whole ranking', async () => {
    const all = await CatalogEngine.searchCatalogAll('ta_search_movies', 'windowword')
    const allNames = (await CatalogEngine.previewsInOrder(all.map((match) => match.titleId))).map((meta) => meta.name)
    for (const skip of [0, 20, 40, 100, 200, 240, 280]) {
      const page = await names(`/catalog/movie/ta_search_movies/search=windowword&skip=${skip}.json`)
      expect(page, `skip ${skip}`).toEqual(allNames.slice(skip, skip + 20))
    }
  })

  it('with preferences that leave out titles from the window, the page is still exact', async () => {
    const prefs = { min_rating: 5 }
    const all = await CatalogEngine.searchCatalogAll('ta_search_movies', 'english', prefs)
    // the English films with a good rating, and the five "Laterdub English" ones
    expect(all).toHaveLength(ENGLISH - ENGLISH / 10 + 5)
    const window = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'english', prefs, { upTo: 20 })
    expect(window.complete).toBe(false)
    expect(window.matches).toEqual(all.slice(0, window.matches.length))
  })

  it('the preferences are applied as the matches are read: a window holds only titles that can be shown', async () => {
    const prefs = { min_rating: 5 }
    const found = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'lowrated', prefs, { upTo: 20 })
    expect(found.complete).toBe(true)
    expect(found.matches.map((match) => match.titleId)).toEqual([250, 251, 252, 253, 254].map((n) => `movie_tmdb_${BASE + 3000 + n}`))
  })

  it('when the whole window is left out after reading, every match is read', async () => {
    const found = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'laterdub', {}, { upTo: 20 })
    expect(found.complete).toBe(true)
    expect(found.matches.map((match) => match.titleId)).toEqual([0, 1, 2, 3, 4].map((n) => `movie_tmdb_${BASE + 5000 + n}`))
    expect(await names('/catalog/movie/ta_search_movies/search=laterdub.json')).toEqual([0, 1, 2, 3, 4].map((n) => `Laterdub English ${n}`))
  })

  it('a dub found by its score is not left out of the window for want of popularity', async () => {
    // stored as not yet known (below English), it ranks as a dub: right after the originals
    const window = await CatalogEngine.searchCatalogMatches('ta_search_movies', 'windowword', {}, { upTo: 40 })
    expect(window.complete).toBe(false)
    expect(window.matches[TAMIL].titleId).toBe(`movie_tmdb_${BASE + 2000}`)
  })
})
