// Browsing the library by genre, year and person: the lists on the apps' Discover screens,
// and one person, genre or decade as a home row (src/catalog/browse.js)
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { inArray } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, people, titlePeople, catalogResults } from '../src/db/schema.js'
import { BROWSE_CATALOGS, DEFAULT_DISCOVER, yearRange, filterRowInfo, filterRowId, filterRowChoices, MAX_FILTER_ROWS } from '../src/catalog/browse.js'
import { ConfigError, normalizeConfig, encryptConfig, decryptConfig } from '../src/config/user-config.js'
import { clearClassifications } from './setup/fixtures.mjs'

const THIS_YEAR = new Date().getUTCFullYear()
const SECRET = 'a-test-secret-that-is-long-enough-123'

const STAR = 9601, COMEDIAN = 9602, NEWCOMER = 9603, LEGEND = 9604, NAMESAKE = 9605
const DIRECTOR = 9610, OTHER_DIRECTOR = 9611, COMPOSER = 9620, OTHER_COMPOSER = 9621
const PEOPLE = [
  { id: STAR, name: 'The Star' }, { id: COMEDIAN, name: 'The Comedian' }, { id: NEWCOMER, name: 'A Newcomer' },
  { id: LEGEND, name: 'Screen Legend' }, { id: NAMESAKE, name: 'The Star' },
  { id: DIRECTOR, name: 'The Director' }, { id: OTHER_DIRECTOR, name: 'Second Director' },
  { id: COMPOSER, name: 'The Composer', profile_path: '/composer.jpg' }, { id: OTHER_COMPOSER, name: 'Second Composer' },
]

// [tmdb id, type, name, date, genres, votes, rating, people as [person, role, position], other columns]
const TITLES = [
  [996001, 'movie', 'Big Action', '1995-01-14', ['Action', 'Drama'], 900, 7.5, [[STAR, 'cast', 0], [COMEDIAN, 'cast', 4], [DIRECTOR, 'director', 0], [COMPOSER, 'composer', 0]]],
  [996002, 'movie', 'Small Action', '1995-06-01', ['Action'], 10, 5, [[NEWCOMER, 'cast', 0], [NAMESAKE, 'cast', 1], [COMEDIAN, 'cast', 3], [DIRECTOR, 'director', 0], [COMPOSER, 'composer', 0]], { poster_path: null }],
  [996003, 'movie', 'Horror Night', '1998-03-03', ['Horror', 'Thriller'], 300, 6.5, [[STAR, 'cast', 0], [COMEDIAN, 'cast', 5], [OTHER_DIRECTOR, 'director', 0], [COMPOSER, 'composer', 0]]],
  [996004, 'movie', 'Old Classic', '1965-05-05', ['Drama'], 50, 8, [[LEGEND, 'cast', 0], [NAMESAKE, 'cast', 1]]],
  [996005, 'movie', 'Not Out Yet', '2999-01-01', ['Action'], 0, 0, [[STAR, 'cast', 0]]],
  [996006, 'movie', 'Adult Film', '2024-02-02', ['Drama', 'Romance'], 5, 4, [[COMEDIAN, 'cast', 0], [NAMESAKE, 'cast', 1]], { is_adult: true }],
  // the first day of the year, so that it is out on every day the tests run
  [996007, 'movie', 'New Hit', `${THIS_YEAR}-01-01`, ['Comedy'], 500, 7, [[STAR, 'cast', 0], [COMEDIAN, 'cast', 1], [DIRECTOR, 'director', 0], [OTHER_COMPOSER, 'composer', 0]]],
  // never listed: a short film, a Hindi film, and a Tamil one whose classification is not verified
  [996010, 'movie', 'Short Film', '2020-01-01', ['Action'], 3, 8, [[STAR, 'cast', 0], [DIRECTOR, 'director', 0]], { runtime: 12 }],
  [996008, 'movie', 'Hindi Film', '2020-01-01', ['Action'], 999, 8, [[STAR, 'cast', 0]], { tmdb_language: 'hi', tamil_audio: 'unknown', is_verified: false }],
  [996009, 'movie', 'Unverified Film', '2020-01-01', ['Action'], 999, 8, [[STAR, 'cast', 0]], { is_verified: false }],
  [996101, 'tv', 'Crime Show', '2022-04-04', ['Crime', 'Action & Adventure'], 80, 7.8, [[STAR, 'cast', 0], [DIRECTOR, 'creator', 0]]],
  [996102, 'tv', 'Reality Fun', '2023-08-08', ['Reality'], 20, 6, []],
]
const titleIds = TITLES.map(([tmdbId, type]) => `${type}_tmdb_${tmdbId}`)

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(titles)
  await db.delete(people).where(inArray(people.id, PEOPLE.map((person) => person.id)))
  clearManifestCache()
}

const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = async (res) => res.json()
const names = async (path) => (await json(await app.request(path))).metas.map((meta) => meta.name)
const manifestOf = async (base = '') => json(await app.request(`${base}/manifest.json`))
const browseOf = (manifest) => manifest.catalogs.filter((catalog) => catalog.id.startsWith('ta_browse_'))
// The lists by streaming service are only offered once a title is on one, and the birthday
// stars once someone's birthday is known: neither is here (tests/streaming.test.mjs and
// tests/occasions.test.mjs have them)
const LISTS = BROWSE_CATALOGS.filter((catalog) => catalog.facet !== 'ott' && catalog.facet !== 'birthday')

async function createLink(settings) {
  const res = await post('/api/config', { settings })
  const body = await json(res)
  expect(res.status, body.error).toBe(200)
  return new URL(body.manifest_url).pathname.replace('/manifest.json', '')
}

beforeAll(async () => {
  await cleanup()
  await db.insert(people).values(PEOPLE)
  for (const [tmdbId, type, title, date, genres, votes, rating, credits, extra = {}] of TITLES) {
    const id = `${type}_tmdb_${tmdbId}`
    const { tamil_audio = 'original', is_verified = true, ...columns } = extra
    await db.insert(titles).values({
      id, tmdb_id: tmdbId, title, media_type: type, release_date: date, genres: JSON.stringify(genres), vote_count: votes,
      vote_average: rating, popularity: 1, tmdb_language: 'ta', poster_path: '/poster.jpg', status: 'Released', ...columns,
    })
    await db.insert(languageClassifications).values({ id: `${id}-classification`, title_id: id, tamil_audio, is_verified })
    if (credits.length) {
      await db.insert(titlePeople).values(credits.map(([personId, role, position]) => ({ id: `${id}:${role}:${personId}`, title_id: id, person_id: personId, role, position })))
    }
  }
})

afterAll(cleanup)

describe('what a filter can be', () => {
  it('a year, or a decade', () => {
    expect(yearRange('1995', 2026)).toEqual({ from: '1995-01-01', to: '1995-12-31', decade: false })
    expect(yearRange('1990s', 2026)).toEqual({ from: '1990-01-01', to: '1999-12-31', decade: true })
    expect(yearRange('2027', 2026)).not.toBeNull()
    for (const bad of ['1995s', '95', '1899', '2028', 'abcd', '', undefined]) expect(yearRange(bad, 2026), String(bad)).toBeNull()
  })

  it('a row id says what the row holds', () => {
    expect(filterRowInfo('ta_pick_genre_m_science-fiction')).toMatchObject({ language: 'ta', facet: 'genre', value: 'Science Fiction', type: 'movie', defaultName: 'Tamil Science Fiction Movies' })
    expect(filterRowInfo('ta_pick_genre_s_action-adventure')).toMatchObject({ value: 'Action & Adventure', type: 'series', defaultName: 'Tamil Action & Adventure Series' })
    expect(filterRowInfo('ta_pick_year_m_1990s')).toMatchObject({ facet: 'year', value: '1990s', group: 'Decade', defaultName: 'Tamil Movies of the 1990s' })
    expect(filterRowInfo('ta_pick_year_s_2024')).toMatchObject({ group: 'Year', type: 'series', defaultName: 'Tamil Series of 2024' })
    // a person's films and series together, announced to the app as films
    expect(filterRowInfo('ta_pick_cast_x_91555')).toMatchObject({ facet: 'cast', value: 91555, type: 'movie', group: 'Actor' })
    expect(filterRowInfo('ta_pick_composer_x_5288')).toMatchObject({ group: 'Music Director' })
    // not rows: a series genre asked of films, nobody, a language not served, a decade of both kinds
    for (const bad of ['ta_pick_genre_m_soap', 'ta_pick_cast_x_0', 'te_pick_genre_m_horror', 'ta_pick_year_x_1990s', 'ta_pick_year_m_1995s', 'ta_latest', 'mdbl_m_5', undefined]) {
      expect(filterRowInfo(bad), String(bad)).toBeNull()
    }
    expect(filterRowId({ facet: 'genre', media: 's', value: 'Sci-Fi & Fantasy' })).toBe('ta_pick_genre_s_sci-fi-fantasy')
    expect(filterRowInfo(filterRowId({ facet: 'genre', media: 's', value: 'Sci-Fi & Fantasy' })).value).toBe('Sci-Fi & Fantasy')
  })

  it('the configure page offers every genre and decade, each a valid row', () => {
    const choices = filterRowChoices('ta', 2026)
    expect(choices.map((choice) => choice.id)).toContain('ta_pick_genre_m_horror')
    expect(choices.map((choice) => choice.id)).toContain('ta_pick_genre_s_reality')
    expect(choices.filter((choice) => choice.group === 'Decade').map((choice) => choice.name)).toEqual([
      '2020s', '2010s', '2000s', '1990s', '1980s', '1970s', '1960s', '1950s', '1940s', '1930s',
    ].map((decade) => `Tamil Movies of the ${decade}`))
    for (const choice of choices) expect(filterRowInfo(choice.id), choice.id).not.toBeNull()
  })
})

describe('the lists on Discover', () => {
  it('are in the manifest with their choices, and never on Home', async () => {
    const browse = browseOf(await manifestOf())
    expect(browse.map((catalog) => [catalog.id, catalog.type, catalog.name])).toEqual(LISTS.map((catalog) => [catalog.id, catalog.type, catalog.name]))
    // a required filter with options is what puts a catalog on Discover and keeps it off Home
    for (const catalog of browse) {
      expect(catalog.extra.map((extra) => [extra.name, extra.isRequired]), catalog.id).toEqual([['genre', true], ['skip', false]])
      expect(catalog.extra[0].options.length, catalog.id).toBeGreaterThan(0)
    }
    const options = Object.fromEntries(browse.map((catalog) => [catalog.id, catalog.extra[0].options]))
    // genres that have titles, in TMDB's order
    expect(options.ta_browse_genre_movies).toEqual(['Action', 'Comedy', 'Drama', 'Horror', 'Romance', 'Thriller'])
    expect(options.ta_browse_genre_series).toEqual(['Action & Adventure', 'Crime', 'Reality'])
    // years newest first, then older decades; nothing after this year
    expect(options.ta_browse_year_movies).toEqual([String(THIS_YEAR), '2024', '1998', '1995', '1960s'])
    expect(options.ta_browse_year_series).toEqual(['2023', '2022'])
    // festivals with releases: two films came out for Pongal (14 January 1995, 10 January this year)
    expect(options.ta_browse_festival_movies).toEqual(['Pongal'])
    // people with three films or more, the lead of the bigger films first. Two actors share
    // a name: it is offered once.
    expect(options.ta_browse_actors).toEqual(['The Star', 'The Comedian'])
    expect(options.ta_browse_directors).toEqual(['The Director'])
    expect(options.ta_browse_composers).toEqual(['The Composer'])
  })

  it('a genre lists its films, best known first', async () => {
    expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Action.json')).toEqual(['Big Action', 'Small Action'])
    // the adult film is left out: "Hide adult titles" is on unless a link turns it off
    expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Drama.json')).toEqual(['Big Action', 'Old Classic'])
    expect(await names('/catalog/series/ta_browse_genre_series/genre=Action%20%26%20Adventure.json')).toEqual(['Crime Show'])
    expect(await names('/catalog/series/ta_browse_genre_series/genre=Reality.json')).toEqual(['Reality Fun'])
    // the query-string form works too
    expect(await names('/catalog/movie/ta_browse_genre_movies.json?genre=Horror')).toEqual(['Horror Night'])
    // a genre that does not exist
    expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Nonsense.json')).toEqual([])
  })

  it('a year or a decade lists what came out then', async () => {
    expect(await names('/catalog/movie/ta_browse_year_movies/genre=1995.json')).toEqual(['Big Action', 'Small Action'])
    expect(await names('/catalog/movie/ta_browse_year_movies/genre=1990s.json')).toEqual(['Big Action', 'Horror Night', 'Small Action'])
    expect(await names('/catalog/movie/ta_browse_year_movies/genre=1960s.json')).toEqual(['Old Classic'])
    expect(await names('/catalog/series/ta_browse_year_series/genre=2022.json')).toEqual(['Crime Show'])
    expect(await names('/catalog/movie/ta_browse_year_movies/genre=19955.json')).toEqual([])
  })

  it('a person lists their films', async () => {
    // the better known of the two called The Star
    expect(await names('/catalog/movie/ta_browse_actors/genre=The%20Star.json')).toEqual(['Big Action', 'New Hit', 'Horror Night'])
    expect(await names('/catalog/movie/ta_browse_directors/genre=The%20Director.json')).toEqual(['Big Action', 'New Hit', 'Small Action'])
    expect(await names('/catalog/movie/ta_browse_composers/genre=The%20Composer.json')).toEqual(['Big Action', 'Horror Night', 'Small Action'])
    // someone the drop-down does not offer (one film) is still found: an app's saved
    // collection keeps working when a name drops off the list
    expect(await names('/catalog/movie/ta_browse_actors/genre=Screen%20Legend.json')).toEqual(['Old Classic'])
    expect(await names('/catalog/movie/ta_browse_actors/genre=Nobody%20At%20All.json')).toEqual([])
    // a director is not an actor
    expect(await names('/catalog/movie/ta_browse_actors/genre=The%20Director.json')).toEqual([])
  })

  it('pages with skip, and answers only for its own type', async () => {
    expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Drama&skip=1.json?limit=1')).toEqual(['Old Classic'])
    expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Drama&skip=3.json')).toEqual([])
    expect((await app.request('/catalog/series/ta_browse_genre_movies/genre=Action.json')).status).toBe(404)
  })

  it('comes 100 titles at a time, and the same films as a home row 20 at a time', async () => {
    const ids = Array.from({ length: 105 }, (_, index) => `movie_tmdb_${995000 + index}`)
    await db.insert(titles).values(ids.map((id, index) => ({
      id, tmdb_id: 995000 + index, title: `War Film ${index}`, media_type: 'movie', release_date: '1985-01-01', genres: '["War"]',
      vote_count: 200 - index, tmdb_language: 'ta', poster_path: '/poster.jpg', status: 'Released',
    })))
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `${id}-classification`, title_id: id, tamil_audio: 'original', is_verified: true })))
    try {
      const first = await names('/catalog/movie/ta_browse_genre_movies/genre=War.json')
      expect(first).toHaveLength(100)
      expect(first.slice(0, 2)).toEqual(['War Film 0', 'War Film 1'])
      // the app asks for the next page from where the first ended
      expect(await names('/catalog/movie/ta_browse_genre_movies/genre=War&skip=100.json')).toEqual([100, 101, 102, 103, 104].map((index) => `War Film ${index}`))
      const row = await names('/catalog/movie/ta_pick_genre_m_war.json')
      expect(row).toHaveLength(20)
      expect(row).toEqual(first.slice(0, 20))
    } finally {
      await db.delete(titles).where(inArray(titles.id, ids))
    }
  })

  it('leaves out titles without a poster, like the home rows', async () => {
    process.env.ROW_REQUIRE_POSTER = 'true'
    clearManifestCache()
    try {
      expect(await names('/catalog/movie/ta_browse_genre_movies/genre=Action.json')).toEqual(['Big Action'])
      // The Director has two films with posters left: no longer offered
      expect(browseOf(await manifestOf()).map((catalog) => catalog.id)).not.toContain('ta_browse_directors')
    } finally {
      process.env.ROW_REQUIRE_POSTER = 'false'
      clearManifestCache()
    }
  })
})

describe('an install link\'s preferences', () => {
  it('apply to the lists', async () => {
    const action = '/catalog/movie/ta_browse_genre_movies/genre=Action.json'
    const drama = '/catalog/movie/ta_browse_genre_movies/genre=Drama.json'
    const unreleasedShown = await createLink({ rows: ['ta_latest'], prefs: { hide_upcoming: false } })
    expect(await names(unreleasedShown + action)).toEqual(['Big Action', 'Small Action', 'Not Out Yet'])
    const adultShown = await createLink({ rows: ['ta_latest'], prefs: { hide_adult: false } })
    expect(await names(adultShown + drama)).toEqual(['Big Action', 'Old Classic', 'Adult Film'])
    const byDefault = await createLink({ rows: ['ta_latest'] })
    expect(await names(byDefault + drama)).toEqual(['Big Action', 'Old Classic'])
    const wellRated = await createLink({ rows: ['ta_latest'], prefs: { min_rating: 7 } })
    expect(await names(wellRated + action)).toEqual(['Big Action'])
  })

  it('"released in or after" narrows a person\'s list, but a year chosen by hand wins', async () => {
    const recent = await createLink({ rows: ['ta_latest'], prefs: { min_year: 2000 } })
    expect(await names(`${recent}/catalog/movie/ta_browse_actors/genre=The%20Star.json`)).toEqual(['New Hit'])
    expect(await names(`${recent}/catalog/movie/ta_browse_year_movies/genre=1995.json`)).toEqual(['Big Action', 'Small Action'])
  })

  it('the lists can be turned off, and keep the same ids whatever the rows', async () => {
    const off = await createLink({ rows: ['ta_latest'], prefs: { browse: false } })
    expect(browseOf(await manifestOf(off))).toEqual([])
    expect((await app.request(`${off}/catalog/movie/ta_browse_genre_movies/genre=Action.json`)).status).toBe(404)

    // a list's id never changes, so a collection saved in the app keeps pointing at it
    const one = await manifestOf(await createLink({ rows: ['ta_latest'] }))
    const other = await manifestOf(await createLink({ rows: ['ta_classics', 'ta_latest'] }))
    expect(browseOf(one).map((catalog) => catalog.id)).toEqual(LISTS.map((catalog) => catalog.id))
    expect(browseOf(other).map((catalog) => catalog.id)).toEqual(LISTS.map((catalog) => catalog.id))
    // they come first, so Discover opens on them and lists them above the home rows;
    // the home rows and search follow in their own order
    const count = LISTS.length
    expect(one.catalogs.slice(0, count).map((catalog) => catalog.id)).toEqual(LISTS.map((catalog) => catalog.id))
    expect(one.catalogs.slice(count).map((catalog) => catalog.id)).toEqual(['ta_latest', 'ta_search_movies', 'ta_search_series'])
    const plain = await manifestOf()
    expect(plain.catalogs.slice(0, count).map((catalog) => catalog.id)).toEqual(LISTS.map((catalog) => catalog.id))
    expect(plain.catalogs.slice(count).some((catalog) => catalog.id.startsWith('ta_browse_'))).toBe(false)
  })

  it('a person picks them one by one, and the link keeps the choice', async () => {
    const some = await createLink({ rows: ['ta_latest'], prefs: { discover: ['year', 'genre', 'cast'] } })
    const picked = LISTS.filter((catalog) => ['genre', 'year', 'cast'].includes(catalog.facet)).map((catalog) => catalog.id)
    expect(picked).toHaveLength(5)
    expect(browseOf(await manifestOf(some)).map((catalog) => catalog.id)).toEqual(picked)
    expect((await app.request(`${some}/catalog/movie/ta_browse_genre_movies/genre=Action.json`)).status).toBe(200)
    expect((await app.request(`${some}/catalog/movie/ta_browse_directors/genre=The%20Director.json`)).status).toBe(404)

    const prefsOf = (prefs, options) => normalizeConfig({ rows: ['ta_latest'], prefs }, options).prefs
    // kept in the configure page's order; none at all is the same as the lists turned off
    expect(prefsOf({ discover: ['year', 'genre'] })).toMatchObject({ browse: true, discover: ['genre', 'year'] })
    expect(prefsOf({ discover: [] })).toMatchObject({ browse: false, discover: [] })
    // a link made before they could be picked says only whether it has them
    expect(prefsOf({}).discover).toEqual(DEFAULT_DISCOVER)
    expect(DEFAULT_DISCOVER).not.toContain('ott_dubbed')
    expect(prefsOf({ browse: false }).discover).toEqual([])
    expect(() => prefsOf({ discover: ['nope'] })).toThrow(ConfigError)
    expect(() => prefsOf({ discover: 'genre' })).toThrow(ConfigError)
    // a list that has gone away is dropped from a stored link
    expect(prefsOf({ discover: ['nope', 'genre'] }, { stored: true }).discover).toEqual(['genre'])
    for (const discover of [['genre', 'ott_dubbed'], [], DEFAULT_DISCOVER]) {
      const config = normalizeConfig({ rows: ['ta_latest'], prefs: { discover } })
      expect(decryptConfig(encryptConfig(config, SECRET), SECRET)).toEqual(config)
    }
  })
})

describe('a person, genre or decade as a home row', () => {
  it('is shown with its name and serves its titles', async () => {
    const base = await createLink({
      rows: [{ id: `ta_pick_cast_x_${STAR}`, name: 'The Star' }, 'ta_pick_genre_m_horror', { id: 'ta_pick_year_m_1990s', name: 'Nineties' }, 'ta_classics', { id: `ta_pick_director_x_${DIRECTOR}`, name: 'The Director' }],
      prefs: { search: false, browse: false },
    })
    const manifest = await manifestOf(base)
    expect(manifest.catalogs.map((catalog) => [catalog.id, catalog.type, catalog.name])).toEqual([
      [`ta_pick_cast_x_${STAR}`, 'movie', 'The Star'],
      ['ta_pick_genre_m_horror', 'movie', 'Tamil Horror Movies'],
      ['ta_pick_year_m_1990s', 'movie', 'Nineties'],
      ['ta_classics', 'movie', 'Tamil Classics'],
      [`ta_pick_director_x_${DIRECTOR}`, 'movie', 'The Director'],
    ])
    // home rows: no required filter, paging declared
    for (const catalog of manifest.catalogs) expect(catalog.extra, catalog.id).toEqual([{ name: 'skip', isRequired: false }])
    const row = (id) => manifest.catalogs.find((catalog) => catalog.id === id)
    const items = (id, extra = '') => names(`${base}/catalog/movie/${row(id).id}${extra}.json`)
    // a person's films and series together, best known first
    expect(await items(`ta_pick_cast_x_${STAR}`)).toEqual(['Big Action', 'New Hit', 'Horror Night', 'Crime Show'])
    // a series they created counts as directing it
    expect(await items(`ta_pick_director_x_${DIRECTOR}`)).toEqual(['Big Action', 'New Hit', 'Crime Show', 'Small Action'])
    expect(await items('ta_pick_genre_m_horror')).toEqual(['Horror Night'])
    expect(await items('ta_pick_year_m_1990s')).toEqual(['Big Action', 'Horror Night', 'Small Action'])
    expect(await items('ta_pick_year_m_1990s', '/skip=2')).toEqual(['Small Action'])
    // a row the link did not choose
    expect((await app.request(`${base}/catalog/movie/ta_pick_genre_m_action.json`)).status).toBe(404)
  })

  it('is checked like any other row in the settings', async () => {
    const config = normalizeConfig({ rows: [`ta_pick_cast_x_${STAR}`, { id: 'ta_pick_genre_m_horror', name: 'Tamil Horror Movies' }, { id: 'ta_pick_year_m_1990s', name: ' Nineties ' }] })
    expect(config.rows).toEqual([
      // a person row always carries a name: only the configure page knows whose it is
      { id: `ta_pick_cast_x_${STAR}`, name: 'Tamil Movies & Series' },
      // a genre or decade row keeps a name only when it was changed
      { id: 'ta_pick_genre_m_horror', name: null },
      { id: 'ta_pick_year_m_1990s', name: 'Nineties' },
    ])
    expect(decryptConfig(encryptConfig(config, SECRET), SECRET)).toEqual(config)
    expect(decryptConfig(encryptConfig({ ...config, prefs: { ...config.prefs, browse: false } }, SECRET), SECRET).prefs.browse).toBe(false)

    expect(() => normalizeConfig({ rows: ['ta_pick_genre_m_nonsense'] })).toThrow(ConfigError)
    const tooMany = Array.from({ length: MAX_FILTER_ROWS + 1 }, (_, index) => `ta_pick_cast_x_${index + 1}`)
    expect(() => normalizeConfig({ rows: tooMany })).toThrow(`At most ${MAX_FILTER_ROWS}`)
    // in a link made earlier, what is no longer accepted is dropped and the rest kept
    expect(normalizeConfig({ rows: ['ta_latest', 'ta_pick_genre_m_nonsense', ...tooMany] }, { stored: true }).rows).toHaveLength(1 + MAX_FILTER_ROWS)
  })

  it('the configure page finds people by name', async () => {
    const find = async (query) => (await json(await post('/api/config/people', { query }))).results
    // the name typed in full first (both of them, better known first), each with a row id
    expect((await find('the star')).map((person) => [person.id, person.name, person.role, person.titles])).toEqual([
      [`ta_pick_cast_x_${STAR}`, 'The Star', 'Actor', 5],
      [`ta_pick_cast_x_${NAMESAKE}`, 'The Star', 'Actor', 3],
    ])
    // spaces, dots and capitals do not matter; a name that starts with the text comes before one that contains it
    expect((await find('  DIRECT.or')).map((person) => [person.name, person.role, person.titles])).toEqual([
      ['The Director', 'Director', 4],
      ['Second Director', 'Director', 1],
    ])
    expect((await find('composer')).map((person) => [person.name, person.photo])).toEqual([
      ['The Composer', 'https://image.tmdb.org/t/p/w185/composer.jpg'],
      ['Second Composer', null],
    ])
    expect(await find('zzzz')).toEqual([])
    expect((await post('/api/config/people', { query: 'x' })).status).toBe(400)
    expect((await post('/api/config/people', {})).status).toBe(400)
  })

  it('the configure page carries the genre and decade choices and one search for new rows', async () => {
    const html = await (await app.request('/configure')).text()
    expect(html).toContain('ta_pick_genre_m_horror')
    // one box finds people, services, festivals, genres, decades and MDBList lists
    expect(html).toContain('id="add-input"')
    expect(html).toContain('id="add-results"')
    expect(html).toContain('id="discover"')
  })
})

describe('before a sync has stored who worked on what', () => {
  it('the people lists are left out, and the rest stay', async () => {
    await db.delete(titlePeople).where(inArray(titlePeople.title_id, titleIds))
    clearManifestCache()
    expect(browseOf(await manifestOf()).map((catalog) => catalog.id)).toEqual([
      'ta_browse_genre_movies', 'ta_browse_year_movies', 'ta_browse_festival_movies', 'ta_browse_genre_series', 'ta_browse_year_series',
    ])
  })
})
