// TV channels' serials (Sun TV, STAR Vijay, Zee Tamil …) stay out of the rows and the lists;
// series made for a streaming service stay in, however many episodes they have
import { describe, it, expect, beforeEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { CatalogEngine, applyCatalogFilters } from '../src/catalog/engine.js'
import { eligibleConditions } from '../src/catalog/browse.js'
import { isTvSerial, TV_SERIAL } from '../src/catalog/tv-serials.js'
import { clearClassifications } from './setup/fixtures.mjs'

const series = (networks, { genres = ['Drama'], type = 'Scripted', first = '2024-01-22', id = 1, language = 'ta' } = {}) => ({
  id, name: 'Series', original_language: language, type, first_air_date: first,
  genres: genres.map((name) => ({ name })), networks: networks.map((name) => ({ name })),
})

describe('which series are a TV channel\'s serials', () => {
  it('a Tamil series made for a TV channel is one, also when the channel\'s own service streams it', () => {
    for (const channels of [['Sun TV'], ['STAR Vijay'], ['Zee Tamil'], ['Colors Tamil'], ['Jaya tv'], ['SonyLIV', 'Sony VIZHA'], ['STAR Vijay', 'Disney+ Hotstar']]) {
      expect(isTvSerial(series(channels)), channels.join()).toBe(true)
    }
    expect(isTvSerial(series(['Sony VIZHA', 'SonyLIV'], { genres: ['Crime', 'Action & Adventure'] }))).toBe(true)
  })

  it('a series made for a streaming service is not, whatever its genre', () => {
    for (const service of ['JioHotstar', 'Disney+ Hotstar', 'aha', 'ZEE5', 'SonyLIV', 'Sun NXT', 'Netflix', 'YouTube']) {
      expect(isTvSerial(series([service], { genres: ['Drama', 'Comedy', 'Soap'] })), service).toBe(false)
    }
  })

  it('without a channel on TMDB, the Soap genre or the list of known serials says so', () => {
    expect(isTvSerial(series([], { genres: ['Soap', 'Drama'] }))).toBe(true)
    expect(isTvSerial(series([]))).toBe(false)
    expect(isTvSerial(series([], { id: 235372 }))).toBe(true) // Siragadikka Aasai
  })

  it('old channel series, comedies, miniseries and reality shows are not serials; Chithi is', () => {
    expect(isTvSerial(series(['Sun TV'], { first: '1996-05-01', genres: ['Mystery'] }))).toBe(false)
    expect(isTvSerial(series(['STAR Vijay'], { genres: ['Comedy'] }))).toBe(false)
    expect(isTvSerial(series(['Sun TV'], { type: 'Miniseries' }))).toBe(false)
    expect(isTvSerial(series(['STAR Vijay'], { type: 'Reality' }))).toBe(false)
    expect(isTvSerial(series(['STAR Vijay'], { genres: ['Reality'] }))).toBe(false)
    expect(isTvSerial(series(['Sun TV'], { id: 40252, first: '1999-12-20' }))).toBe(true)
  })

  it('only Tamil series are judged, and missing data is no reason', () => {
    expect(isTvSerial(series(['Sun TV'], { language: 'hi' }))).toBe(false)
    expect(isTvSerial({ id: 5, original_language: 'ta' })).toBe(false)
    expect(isTvSerial(series(['Sun TV'], { first: '' }))).toBe(true)
  })

  it('the show type stored for one is ours; any other keeps TMDB\'s', () => {
    const client = new TMDBClient('k')
    expect(client.normalizeSeriesData(series(['Zee Tamil'])).series_type).toBe(TV_SERIAL)
    expect(client.normalizeSeriesData(series(['ZEE5'])).series_type).toBe('Scripted')
    expect(client.normalizeSeriesData(series(['ZEE5'], { type: '' })).series_type).toBe('')
  })
})

describe('where a TV serial is shown', () => {
  beforeEach(async () => {
    await clearClassifications(db)
    await db.delete(catalogResults)
    await db.delete(titles)
  })

  it('in no row, not in the reality row either; only a rule that includes everything keeps it', () => {
    const rows = [{ id: 'serial', series_type: TV_SERIAL }, { id: 'series', series_type: 'Scripted' }, { id: 'show', series_type: 'Reality' }]
    const ids = (filter) => applyCatalogFilters(rows, filter).map((row) => row.id)
    expect(ids({})).toEqual(['series'])
    expect(ids({ unscripted: 'search' })).toEqual(['series'])
    expect(ids({ unscripted: 'only' })).toEqual(['show'])
    expect(ids({ unscripted: 'include' })).toEqual(['serial', 'series', 'show'])
  })

  it('not in the search row or a Discover list, but a search by name finds it', async () => {
    const stored = { 7101: ['Evening Serial', TV_SERIAL], 7102: ['Evening Series', 'Scripted'], 7103: ['Evening Unknown', null] }
    for (const [tmdbId, [title, seriesType]] of Object.entries(stored)) {
      const id = `tv_tmdb_${tmdbId}`
      await db.insert(titles).values({ id, tmdb_id: Number(tmdbId), title, media_type: 'tv', tmdb_language: 'ta', release_date: '2024-01-22', popularity: 5, genres: '["Drama"]', poster_path: '/p.jpg', series_type: seriesType })
      await db.insert(languageClassifications).values({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })
    }

    const browsed = (await CatalogEngine.buildCatalogCandidates('ta_search_series')).map((row) => row.id).sort()
    expect(browsed).toEqual(['tv_tmdb_7102', 'tv_tmdb_7103'])
    const listed = await db.select({ id: titles.id }).from(titles)
      .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
      .where(and(...eligibleConditions({ language: 'ta', media: 's' })))
    expect(listed.map((row) => row.id).sort()).toEqual(['tv_tmdb_7102', 'tv_tmdb_7103'])
    const found = await CatalogEngine.searchCatalogAll('ta_search_series', 'evening')
    expect(found.map((match) => match.titleId)).toContain('tv_tmdb_7101')
  })
})
