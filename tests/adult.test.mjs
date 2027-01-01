// Adult (erotic) titles: never shown as Tamil dubs, and hidden from every row when the
// install link's "Hide adult titles" preference is on.
import { describe, it, expect, afterAll } from 'vitest'
import { generateCatalog } from './setup/fixtures.mjs'
import { inArray } from 'drizzle-orm'
import { isAdultTitle } from '../src/language/adult.js'
import { extractDubSignals, extractTvDubSignals, scoreDubSignals } from '../src/language/dub-signals.js'
import { applyDetectedDubs, passesUserFilters, CatalogEngine } from '../src/catalog/engine.js'
import { normalizeConfig, encryptConfig, decryptConfig } from '../src/config/user-config.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'

// TMDB payloads as seen on 2026-12-07 (trimmed)
const MASTRAM = {
  id: 102823, name: 'Mastram', original_language: 'hi', adult: false, genres: [{ name: 'Drama' }, { name: 'Comedy' }],
  networks: [{ id: 2964, name: 'MX Player' }], keywords: { results: [] },
  overview: 'An aspiring author living in the heartland of 1980s India discovers that sex sells when the addition of erotic content to his book finally results in sales.',
}
const CHARMSUKH = { id: 97072, name: 'Charmsukh', adult: false, networks: [{ id: 2902, name: 'ullu' }], keywords: { results: [{ name: 'web series' }] }, overview: 'Each episode has a unique storyline.' }
const GANDII_BAAT = { id: 79273, name: 'Gandii Baat', adult: false, networks: [{ name: 'ZEE5' }, { name: 'ALTBalaji' }], keywords: { results: [{ name: 'softcore' }, { name: 'sex' }] }, overview: 'Stories from rural India.' }
const FAMILY_MAN = { id: 93352, name: 'The Family Man', adult: false, networks: [{ name: 'Prime Video' }], keywords: { results: [{ name: 'terrorism' }] }, overview: 'A middle-class man secretly works for a special cell.' }

describe('adult check', () => {
  it('catches erotic titles TMDB does not flag, by network, keyword or description', () => {
    expect(isAdultTitle(MASTRAM)).toBe(true) // description
    expect(isAdultTitle(CHARMSUKH)).toBe(true) // network
    expect(isAdultTitle(GANDII_BAAT)).toBe(true) // keyword
    expect(isAdultTitle({ adult: true })).toBe(true) // TMDB's own flag
    expect(isAdultTitle({ title: 'RRR', keywords: { keywords: [{ name: 'sex' }] }, overview: 'A fearless revolutionary.' })).toBe(false)
    expect(isAdultTitle(FAMILY_MAN)).toBe(false)
    // a mainstream show TMDB tags 'erotic thriller' among thirty keywords
    expect(isAdultTitle({ name: 'American Horror Story', keywords: { results: [{ name: 'haunted house' }, { name: 'erotic thriller' }] }, overview: 'An anthology horror drama series.' })).toBe(false)
    expect(isAdultTitle(null)).toBe(false)
  })

  it('also uses stronger keywords, description and title words, and the US NC-17 rating', () => {
    const film = (extra) => ({ title: 'A Film', overview: 'A story.', keywords: { keywords: [] }, ...extra })
    expect(isAdultTitle(film({ keywords: { keywords: [{ name: 'pink film' }] } }))).toBe(true)
    expect(isAdultTitle(film({ overview: 'A steamy affair at a seaside villa.' }))).toBe(true)
    expect(isAdultTitle(film({ title: 'Emmanuelle in Bangkok' }))).toBe(true)
    expect(isAdultTitle(film({ original_title: 'Erotik im Beruf' }))).toBe(true)
    expect(isAdultTitle(film({ release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'NC-17' }] }] } }))).toBe(true)
    // R and other countries' adult ratings cover violent mainstream films (Kill Bill is 18 in Germany)
    expect(isAdultTitle(film({ release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'R' }] }, { iso_3166_1: 'DE', release_dates: [{ certification: '18' }] }] } }))).toBe(false)
  })

  it('leaves mainstream titles whose descriptions mention sex alone (from this addon\'s catalogue)', () => {
    for (const [title, overview] of [
      ['Boys', 'The film conveys a message about the importance of a good education and career over other distractions, such as romance and sex.'],
      ['Good Wife', 'Her husband becomes embroiled in a high-profile sex and political corruption scandal.'],
      ['Inji Iduppazhagi', "An overweight young woman learns to accept her 'Size Sexy' figure."],
      ['Must Date the Playboy!', 'A shy girl and a notorious playboy enter a dangerous game of love.'],
      ['Sexy Durga', 'A couple hitchhikes through the night in Kerala.'],
    ]) expect(isAdultTitle({ title, overview, keywords: { keywords: [{ name: 'nudity' }, { name: 'eroticism' }] } }), title).toBe(false)
  })

  it('makes dub detection score an adult title 0', () => {
    const tv = extractTvDubSignals({ ...MASTRAM, first_air_date: '2020-04-30', number_of_episodes: 10 })
    expect(tv.adult).toBe(true)
    expect(scoreDubSignals(tv)).toBe(0)
    expect(scoreDubSignals({ ...tv, adult: false })).toBeGreaterThan(0)
    const film = extractDubSignals({ original_language: 'hi', overview: 'A softcore comedy.', keywords: { keywords: [] } })
    expect(film.adult).toBe(true)
    expect(scoreDubSignals(film)).toBe(0)
  })

  it('keeps a stored adult title out of the dub rows, whatever its old score', () => {
    const row = { id: 'tv_tmdb_102823', media_type: 'tv', tmdb_language: 'hi', release_date: '2020-04-30', tamil_audio: 'unverified', is_verified: false, dub_score: 0.64 }
    const filter = { media_type: 'tv', tamil_audio: 'dubbed' }
    expect(applyDetectedDubs([row], filter, { movie: 0.65, tv: 0.55 })[0].tamil_audio).toBe('dubbed')
    expect(applyDetectedDubs([{ ...row, is_adult: true }], filter, { movie: 0.65, tv: 0.55 })[0].tamil_audio).toBe('unverified')
  })

  it('is stored from a details response with keywords, and left alone without one', () => {
    const client = new TMDBClient('k')
    expect(client.normalizeSeriesData(MASTRAM).is_adult).toBe(true)
    expect(client.normalizeSeriesData(FAMILY_MAN).is_adult).toBe(false)
    const { keywords: _k, ...listResult } = FAMILY_MAN
    void _k
    expect(client.normalizeSeriesData(listResult).is_adult).toBeUndefined()
    expect(client.normalizeMovieData({ id: 1, title: 'X', overview: 'An erotic thriller.', keywords: { keywords: [] } }).is_adult).toBe(true)
  })
})

describe('"Hide adult titles" preference', () => {
  const ids = ['movie_tmdb_993101', 'movie_tmdb_993102', 'movie_tmdb_993103']
  afterAll(async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, ids))
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  })

  it('is on by default, and a link keeps what it was made with', () => {
    expect(normalizeConfig({ rows: ['ta_latest'] }).prefs.hide_adult).toBe(true)
    process.env.CONFIG_SECRET = process.env.CONFIG_SECRET || 'a-test-secret-that-is-long-enough-123'
    const on = normalizeConfig({ rows: ['ta_latest'] })
    expect(decryptConfig(encryptConfig(on)).prefs.hide_adult).toBe(true)
    // turned off: adult titles show
    const off = normalizeConfig({ rows: ['ta_latest'], prefs: { hide_adult: false } })
    expect(off.prefs.hide_adult).toBe(false)
    expect(decryptConfig(encryptConfig(off)).prefs.hide_adult).toBe(false)
  })

  it('filters rows and search; titles not checked yet stay', async () => {
    expect(passesUserFilters({ is_adult: true }, 'ta_latest', { hide_adult: true })).toBe(false)
    expect(passesUserFilters({ is_adult: null }, 'ta_latest', { hide_adult: true })).toBe(true)
    expect(passesUserFilters({ is_adult: true }, 'ta_latest', {})).toBe(true)

    // last year's films are in the row too, and out on every day the tests run
    const year = new Date().getFullYear() - 1
    await db.insert(titles).values([
      { id: ids[0], tmdb_id: 993101, title: 'Adult Film', media_type: 'movie', tmdb_language: 'ta', release_date: `${year}-01-02`, poster_path: '/a.jpg', is_adult: true },
      { id: ids[1], tmdb_id: 993102, title: 'Family Film', media_type: 'movie', tmdb_language: 'ta', release_date: `${year}-01-03`, poster_path: '/b.jpg', is_adult: false },
      { id: ids[2], tmdb_id: 993103, title: 'Unchecked Film', media_type: 'movie', tmdb_language: 'ta', release_date: `${year}-01-04`, poster_path: '/c.jpg' },
    ])
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `${id}-c`, title_id: id, tamil_audio: 'original', is_verified: true })))
    await generateCatalog('ta_latest')
    const names = async (prefs) => (await CatalogEngine.getCatalogResults('ta_latest', 100, 1, null, prefs)).map((m) => m.name).filter((n) => n.endsWith(' Film'))
    expect((await names({})).sort()).toEqual(['Adult Film', 'Family Film', 'Unchecked Film'])
    expect((await names({ hide_adult: true })).sort()).toEqual(['Family Film', 'Unchecked Film'])
  })
})
