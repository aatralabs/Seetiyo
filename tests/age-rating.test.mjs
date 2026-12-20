// The age a title is certified for, and the age limit of an install link: a kids profile
// (src/catalog/age-rating.js)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'
import { AGE_LIMITS, KIDS_AGE_LIMIT, certificateAge, ageRating, parseAgeLimit, nearestStricterAgeLimit, withinAgeLimit, genresHiddenUnder, hasHiddenGenre } from '../src/catalog/age-rating.js'
import { passesUserFilters, CatalogEngine } from '../src/catalog/engine.js'
import { filterRowInfo } from '../src/catalog/browse.js'
import { PRESETS, ROWS, DEFAULT_PREFS, ConfigError, normalizeConfig, decryptConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { readSavedLink } from '../src/config/saved-links.js'
import { normalizeStoredExtras } from '../src/tmdb/client.js'
import { storeTitleExtras } from './setup/fixtures.mjs'
import { clearListRowCache } from '../src/mdblist/list-rows.js'

const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = (res) => res.json()

// keep: 'server' for a saved link (/s1.<id>), 'link' for one holding its settings (/u1.<token>)
async function createLink(settings, keep = 'server') {
  const res = await post('/api/config', { settings, keep })
  const body = await json(res)
  expect(res.status, body.error).toBe(200)
  return new URL(body.manifest_url).pathname.replace('/manifest.json', '')
}

describe('the age a certificate stands for', () => {
  it('reads India\'s certificates in every spelling TMDB uses', () => {
    expect(certificateAge('IN', 'U')).toBe(0)
    for (const spelling of ['U/A 7+', 'UA 7+', 'ua7+', ' U/A  7+ ']) expect(certificateAge('IN', spelling), spelling).toBe(7)
    // the UA of before 2024 had no age: it stands with U/A 13+, past a kids profile
    expect(certificateAge('IN', 'UA')).toBe(13)
    expect(certificateAge('IN', 'U/A')).toBe(13)
    expect(certificateAge('IN', 'U/A 13+')).toBe(13)
    expect(certificateAge('IN', 'U/A 16+')).toBe(16)
    expect(certificateAge('IN', 'A')).toBe(18)
    expect(certificateAge('IN', 'S')).toBe(18)
  })

  it('reads the US film and television ratings', () => {
    for (const rating of ['G', 'TV-Y', 'TV-G']) expect(certificateAge('US', rating), rating).toBe(0)
    for (const rating of ['PG', 'TV-Y7', 'TV-Y7-FV']) expect(certificateAge('US', rating), rating).toBe(7)
    // TV-PG covers sitcoms and talk shows made for adults: not for a child of 7
    for (const rating of ['PG-13', 'TV-PG']) expect(certificateAge('US', rating), rating).toBe(13)
    expect(certificateAge('US', 'TV-14')).toBe(16)
    for (const rating of ['R', 'NC-17', 'TV-MA']) expect(certificateAge('US', rating), rating).toBe(18)
  })

  it('has no age for a certificate it does not know', () => {
    expect(certificateAge('US', 'NR')).toBe(null)
    expect(certificateAge('IN', 'G')).toBe(null) // a US letter filed under India
    expect(certificateAge('IN', '')).toBe(null)
    expect(certificateAge('IN', null)).toBe(null)
    expect(certificateAge('DE', '12')).toBe(null)
  })

  it('takes the stricter of the Indian and the US certificate', () => {
    // TMDB lists these as U in India
    expect(ageRating({ IN: 'U', US: 'TV-14' })).toBe(16) // Law & Order: Special Victims Unit
    expect(ageRating({ IN: 'U', US: 'R' })).toBe(18) // The Shawshank Redemption
    expect(ageRating({ IN: 'U', US: 'PG-13' })).toBe(13) // Avengers: Age of Ultron
    expect(ageRating({ IN: 'UA', US: 'G' })).toBe(13) // the stricter one, whichever country it is
    expect(ageRating({ IN: 'U', US: 'PG' })).toBe(7)
    expect(ageRating({ IN: 'U' })).toBe(0)
    expect(ageRating({ US: 'TV-Y7' })).toBe(7)
    // one readable certificate is enough; none gives no age
    expect(ageRating({ IN: 'U', US: 'NR' })).toBe(0)
    expect(ageRating({ US: 'NR' })).toBe(null)
    expect(ageRating({})).toBe(null)
    expect(ageRating(null)).toBe(null)
  })

  // India's censor board has certified horror films U
  it('leaves horror out under the two youngest limits, whatever the certificate', () => {
    expect(genresHiddenUnder(0)).toEqual(['Horror'])
    expect(genresHiddenUnder(7)).toEqual(['Horror'])
    for (const limit of [13, 16, null, undefined]) expect(genresHiddenUnder(limit), String(limit)).toEqual([])
    // genres as stored (a JSON list in text) and as a list
    expect(hasHiddenGenre('["Horror","Thriller"]', 7)).toBe(true)
    expect(hasHiddenGenre(['Comedy', 'Horror'], 0)).toBe(true)
    expect(hasHiddenGenre('["Horror","Thriller"]', 13)).toBe(false)
    expect(hasHiddenGenre('["Horror"]', null)).toBe(false)
    expect(hasHiddenGenre('["Comedy","Family"]', 7)).toBe(false)
    expect(hasHiddenGenre(null, 7)).toBe(false)
    expect(hasHiddenGenre('', 0)).toBe(false)
  })

  it('shows a title only when it has an age within the limit', () => {
    expect(withinAgeLimit(7, 7)).toBe(true)
    expect(withinAgeLimit(0, 7)).toBe(true)
    expect(withinAgeLimit(13, 7)).toBe(false)
    expect(withinAgeLimit(0, 0)).toBe(true)
    expect(withinAgeLimit(7, 0)).toBe(false)
    // unknown is not the same as suitable
    expect(withinAgeLimit(null, 16)).toBe(false)
    expect(withinAgeLimit(undefined, 16)).toBe(false)
    // no limit: everything, certified or not
    expect(withinAgeLimit(18, null)).toBe(true)
    expect(withinAgeLimit(null, null)).toBe(true)
    expect(withinAgeLimit(null, undefined)).toBe(true)
  })
})

describe('the age worked out when a title is fetched', () => {
  const id = 'movie_tmdb_995090'
  afterAll(async () => {
    await db.delete(titles).where(eq(titles.id, id))
  })

  // every part a sync asks TMDB for; without them nothing is stored
  const parts = { 'watch/providers': { results: {} }, translations: { translations: [] } }
  const film = (certificates) => ({
    id: 995090, title: 'Sample', original_language: 'en', ...parts, credits: { cast: [], crew: [] },
    release_dates: { results: Object.entries(certificates).map(([country, certification]) => ({ iso_3166_1: country, release_dates: [{ type: 3, certification, release_date: '2020-01-01T00:00:00.000Z' }] })) },
  })
  const series = (ratings) => ({ id: 995091, name: 'Sample', original_language: 'en', ...parts, aggregate_credits: { cast: [], crew: [] }, content_ratings: { results: Object.entries(ratings).map(([country, rating]) => ({ iso_3166_1: country, rating })) } })

  it('comes from both countries: the stricter certificate counts', () => {
    const shawshank = normalizeStoredExtras(film({ US: 'R', IN: 'U' }), 'movie')
    expect(shawshank.ageRating).toBe(18)
    const svu = normalizeStoredExtras(series({ IN: 'U', US: 'TV-14', DE: '16' }), 'tv')
    expect(svu.ageRating).toBe(16)
    expect(normalizeStoredExtras(film({ IN: 'U/A 7+' }), 'movie').ageRating).toBe(7)
    expect(normalizeStoredExtras(series({ US: 'TV-Y' }), 'tv').ageRating).toBe(0)
    // no certificate in either country, or one that says nothing
    expect(normalizeStoredExtras(film({ DE: '12' }), 'movie').ageRating).toBe(null)
    expect(normalizeStoredExtras(series({ US: 'NR' }), 'tv').ageRating).toBe(null)
  })

  it('is stored with the title, and cleared when the certificates go', async () => {
    await db.insert(titles).values({ id, tmdb_id: 995090, title: 'Sample', media_type: 'movie', tmdb_language: 'en' })
    const age = async () => (await db.select({ age_rating: titles.age_rating }).from(titles).where(eq(titles.id, id)))[0].age_rating
    expect(await age()).toBe(null)
    await storeTitleExtras(id, normalizeStoredExtras(film({ IN: 'U', US: 'PG-13' }), 'movie'))
    expect(await age()).toBe(13)
    await storeTitleExtras(id, normalizeStoredExtras(film({ IN: 'U' }), 'movie'))
    expect(await age()).toBe(0)
    await storeTitleExtras(id, normalizeStoredExtras(film({}), 'movie'))
    expect(await age()).toBe(null)
  })
})

describe('an install link\'s age limit', () => {
  it('is off unless chosen, and is one of the limits offered', () => {
    expect(DEFAULT_PREFS.age_limit).toBe(null)
    expect(normalizeConfig({ rows: ['ta_latest'] }).prefs.age_limit).toBe(null)
    expect(AGE_LIMITS.map((limit) => limit.age)).toEqual([0, 7, 13, 16])
    expect(KIDS_AGE_LIMIT).toBe(7)
    // the configure page's drop-down sends text
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: '7' } }).prefs.age_limit).toBe(7)
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: 0 } }).prefs.age_limit).toBe(0)
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: '' } }).prefs.age_limit).toBe(null)
    for (const bad of [5, '12', 18, 'kids', true, false, {}]) {
      expect(parseAgeLimit(bad), String(bad)).toBeUndefined()
      expect(() => normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: bad } }), String(bad)).toThrow(ConfigError)
    }
  })

  it('hides adult titles too, whatever that box says', () => {
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: 16, hide_adult: false } }).prefs.hide_adult).toBe(true)
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { hide_adult: false } }).prefs.hide_adult).toBe(false)
  })

  it('survives the link, and a limit this version does not know becomes the nearest stricter one', async () => {
    // kept on the server, or in the link itself
    const settingsOf = async (base) => base.startsWith('/s1.') ? (await readSavedLink(base.slice(4))).config : decryptConfig(base.slice(1), await getConfigSecret())
    for (const keep of ['server', 'link']) {
      for (const limit of [0, 7, 13, 16]) {
        const base = await createLink({ rows: ['ta_latest'], prefs: { age_limit: limit } }, keep)
        expect(base.startsWith(keep === 'server' ? '/s1.' : '/u1.')).toBe(true)
        expect((await settingsOf(base)).prefs.age_limit, `${keep} ${limit}`).toBe(limit)
      }
      const none = await createLink({ rows: ['ta_latest'] }, keep)
      expect((await settingsOf(none)).prefs.age_limit).toBe(null)
    }
    // a link made by another version: never read as "no limit"
    expect(nearestStricterAgeLimit(10)).toBe(7)
    expect(nearestStricterAgeLimit(18)).toBe(16)
    expect(nearestStricterAgeLimit(3)).toBe(0)
    expect(nearestStricterAgeLimit('nonsense')).toBe(0)
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: { age_limit: 10 } }, { stored: true }).prefs).toMatchObject({ age_limit: 7, hide_adult: true })
  })

  it('has a Kids preset: the limit, and rows that stay full under it', () => {
    const builtIn = new Set(ROWS.map((row) => row.id))
    expect(PRESETS.kids.prefs).toEqual({ hide_adult: true, age_limit: 7 })
    // animation first; the genre rows read the whole library, so the limit leaves them full
    expect(PRESETS.kids.rows.slice(0, 3)).toEqual(['ta_mixed_animation', 'ta_mixed_dubbed_animation', 'en_animation'])
    const genreRows = PRESETS.kids.rows.filter((id) => !builtIn.has(id))
    expect(genreRows).toEqual(['ta_pick_genre_m_family', 'ta_pick_genre_m_comedy'])
    for (const id of genreRows) expect(filterRowInfo(id)?.facet, id).toBe('genre')
    const config = normalizeConfig({ rows: PRESETS.kids.rows, prefs: PRESETS.kids.prefs })
    expect(config.rows.map((row) => row.id)).toEqual(PRESETS.kids.rows)
    expect(config.prefs).toMatchObject({ age_limit: 7, hide_adult: true, hide_upcoming: true })
  })
})

describe('a kids profile', () => {
  // seven Tamil family films, alike except for the age they are certified for
  const FILMS = [
    { n: 1, title: 'Agetest Everyone', age_rating: 0 },
    { n: 2, title: 'Agetest Seven', age_rating: 7 },
    { n: 3, title: 'Agetest Thirteen', age_rating: 13 },
    { n: 4, title: 'Agetest Sixteen', age_rating: 16 },
    { n: 5, title: 'Agetest Grown', age_rating: 18 },
    { n: 6, title: 'Agetest Uncertified', age_rating: null },
    // certified U by mistake, and caught by the adult check
    { n: 7, title: 'Agetest Mislabelled', age_rating: 0, is_adult: true },
    // a horror film the censor board certified U: not for the two youngest limits
    { n: 8, title: 'Agetest Spooky', age_rating: 0, genres: '["Family","Horror"]' },
  ]
  const ids = FILMS.map((film) => `movie_tmdb_${995000 + film.n}`)
  const SHOWN = { none: FILMS.map((film) => film.title), 0: ['Agetest Everyone'], 7: ['Agetest Everyone', 'Agetest Seven'], 13: ['Agetest Everyone', 'Agetest Seven', 'Agetest Thirteen', 'Agetest Spooky'], 16: ['Agetest Everyone', 'Agetest Seven', 'Agetest Thirteen', 'Agetest Sixteen', 'Agetest Spooky'] }

  beforeAll(async () => {
    await db.insert(titles).values(FILMS.map((film, index) => ({
      id: ids[index], tmdb_id: 995000 + film.n, title: film.title, original_title: film.title, media_type: 'movie', tmdb_language: 'ta',
      release_date: '1995-03-01', vote_average: 7, vote_count: 500 - film.n, popularity: 10, poster_path: '/p.jpg', genres: film.genres || '["Family"]',
      age_rating: film.age_rating, is_adult: film.is_adult ?? false,
    })))
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })))
    await db.insert(catalogResults).values(ids.map((id, index) => ({ id: `age_${id}`, catalog_id: 'ta_classics', title_id: id, position: 500 + index })))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearManifestCache()
    clearListRowCache()
  })

  afterAll(async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, ids))
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  })

  const names = async (path) => {
    const res = await app.request(path)
    expect(res.status, path).toBe(200)
    return (await json(res)).metas.map((meta) => meta.name).filter((name) => name.startsWith('Agetest')).sort()
  }
  const sorted = (list) => [...list].sort()

  it('judges one title the same way in the database and in code', async () => {
    for (const limit of [null, 0, 7, 13, 16]) {
      const prefs = { age_limit: limit }
      const fromSql = (await CatalogEngine.getCatalogResults('ta_classics', 100, 1, null, prefs)).map((meta) => meta.name).filter((name) => name.startsWith('Agetest')).sort()
      const fromJs = FILMS.filter((film) => passesUserFilters({ ...film, release_date: '1995-03-01' }, 'ta_classics', prefs)).map((film) => film.title).sort()
      expect(fromSql, String(limit)).toEqual(sorted(SHOWN[limit ?? 'none']))
      expect(fromJs, String(limit)).toEqual(sorted(SHOWN[limit ?? 'none']))
    }
    // a title that is not in the database has no age: it is left out
    expect(passesUserFilters({ title: 'From TMDB only', release_date: '1995-03-01' }, 'ta_search_movies', { age_limit: 16 })).toBe(false)
    expect(passesUserFilters({ title: 'From TMDB only', release_date: '1995-03-01' }, 'ta_search_movies', {})).toBe(true)
  })

  it('shows only titles within its limit in rows, genre rows, Discover lists and search', async () => {
    for (const limit of [0, 7, 13, 16]) {
      const base = await createLink({ rows: ['ta_classics', 'ta_pick_genre_m_family'], prefs: { age_limit: limit } })
      const expected = sorted(SHOWN[limit])
      expect(await names(`${base}/catalog/movie/ta_classics.json`), `row at ${limit}`).toEqual(expected)
      expect(await names(`${base}/catalog/movie/ta_pick_genre_m_family.json`), `genre row at ${limit}`).toEqual(expected)
      expect(await names(`${base}/catalog/movie/ta_browse_genre_movies/genre=Family.json`), `list at ${limit}`).toEqual(expected)
      expect(await names(`${base}/catalog/movie/ta_search_movies/search=agetest.json`), `search at ${limit}`).toEqual(expected)
    }
    // a link without a limit that turned "Hide adult titles" off shows them all
    const open = await createLink({ rows: ['ta_classics', 'ta_pick_genre_m_family'], prefs: { hide_adult: false } })
    expect(await names(`${open}/catalog/movie/ta_classics.json`)).toEqual(sorted(SHOWN.none))
    expect(await names(`${open}/catalog/movie/ta_search_movies/search=agetest.json`)).toEqual(sorted(SHOWN.none))
    // the plain addon, and a link that does not say, leave out only the adult film
    const notAdult = SHOWN.none.filter((title) => title !== 'Agetest Mislabelled')
    const plain = await createLink({ rows: ['ta_classics'] })
    expect(await names(`${plain}/catalog/movie/ta_classics.json`)).toEqual(sorted(notAdult))
    expect(await names('/catalog/movie/ta_classics.json')).toEqual(sorted(notAdult))
  })

  // An app reaches a title's page from other places than this addon's rows: its own
  // recommendations, another addon's search
  it('does not open the page of a title over its limit, or of one with no certificate', async () => {
    const kids = await createLink({ rows: ['ta_classics'], prefs: { age_limit: 7 } })
    const open = await createLink({ rows: ['ta_classics'] })
    const page = (base, n) => app.request(`${base}/meta/movie/tmdb:${995000 + n}.json`)
    for (const n of [1, 2]) {
      const res = await page(kids, n)
      expect(res.status, String(n)).toBe(200)
      expect((await json(res)).meta.name).toBe(FILMS[n - 1].title)
    }
    for (const n of [3, 4, 5, 6, 7, 8]) {
      const res = await page(kids, n)
      expect(res.status, String(n)).toBe(404)
      expect(await json(res)).toEqual({ meta: null })
    }
    // a link without a limit, and the plain addon, open them all
    for (const n of [1, 5, 6]) {
      expect((await page(open, n)).status, String(n)).toBe(200)
      expect((await page('', n)).status, String(n)).toBe(200)
    }
  })

  it('says its limit in the add-on\'s description, so a parent can tell the links apart', async () => {
    const kids = await createLink({ rows: PRESETS.kids.rows, prefs: PRESETS.kids.prefs })
    expect((await json(await app.request(`${kids}/manifest.json`))).description).toContain('age limit: 7 to 12, U and U/A 7+')
    const open = await createLink({ rows: ['ta_classics'] })
    expect((await json(await app.request(`${open}/manifest.json`))).description).not.toContain('age limit')
  })

  it('leaves out the titles of an MDBList list that are not in the library: their certificate is not known', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      if (url.hostname !== 'api.mdblist.com') throw new Error(`unexpected fetch ${url.hostname}`)
      const body = url.pathname === '/lists/95/items'
        ? [
            { id: 995001, ids: { tmdb: 995001 }, mediatype: 'movie', title: 'Agetest Everyone' },
            { id: 995005, ids: { tmdb: 995005 }, mediatype: 'movie', title: 'Agetest Grown' },
            { id: 995099, ids: { tmdb: 995099 }, mediatype: 'movie', title: 'Agetest Not Stored', release_year: 2001 },
          ]
        : {}
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const row = async (prefs) => {
      clearListRowCache()
      const base = await createLink({ keys: { mdblist: 'abc123def456ghi789' }, rows: [{ id: 'mdbl_m_95', name: 'Picks' }], prefs: { search: false, hide_adult: false, ...prefs } })
      const manifest = await json(await app.request(`${base}/manifest.json`))
      const entry = manifest.catalogs.find((catalog) => catalog.id.startsWith('mdbl_m_95'))
      return names(`${base}/catalog/movie/${entry.id}.json`)
    }
    expect(await row({})).toEqual(['Agetest Everyone', 'Agetest Grown', 'Agetest Not Stored'])
    expect(await row({ age_limit: 7 })).toEqual(['Agetest Everyone'])
  })

  it('is offered on the configure page, and shown again when the link is edited', async () => {
    const page = await (await app.request('/configure')).text()
    expect(page).toContain('<div class="chip-set" id="ages"></div>')
    expect(page).toContain('"kids"')
    expect(page).toContain('"ageLimits":[{"age":0,"label":"Under 7","allows":"U only, no horror"}')
    expect(page).toContain('"age_limit":null')
    const kids = await createLink({ rows: PRESETS.kids.rows, prefs: PRESETS.kids.prefs })
    const edited = await (await app.request(`${kids}/configure`)).text()
    expect(edited).toContain('"age_limit":7')
    expect(edited).toContain('ta_pick_genre_m_family')
    // choosing a limit that is not offered is an error the person sees
    const res = await post('/api/config', { settings: { rows: ['ta_classics'], prefs: { age_limit: 10 } } })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain('age limits')
  })
})
