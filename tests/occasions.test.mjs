// Festival releases and birthday stars: the Discover lists, the rows a person can add, and
// the birthdays the sync looks up (src/catalog/festivals.js, src/catalog/browse.js,
// src/catalog/birthday-sync.js)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, people, titlePeople, catalogResults } from '../src/db/schema.js'
import { FESTIVALS, deepavaliDate, festivalNamed, festivalWindow, isFestivalRelease, movingFestivalDates } from '../src/catalog/festivals.js'
import { birthdayDays, filterRowChoices, filterRowInfo, clearBrowseCache } from '../src/catalog/browse.js'
import { todayInIndia } from '../src/helpers.js'
import { syncBirthdays } from '../src/catalog/birthday-sync.js'
import { ConfigError, normalizeConfig } from '../src/config/user-config.js'
import { tmdbClient } from '../src/tmdb/service.js'
import { clearClassifications } from './setup/fixtures.mjs'

const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = async (res) => res.json()
const names = async (path) => (await json(await app.request(path))).metas.map((meta) => meta.name)

async function createLink(settings) {
  const res = await post('/api/config', { settings })
  const body = await json(res)
  expect(res.status, body.error).toBe(200)
  return new URL(body.manifest_url).pathname.replace('/manifest.json', '')
}

describe('festival dates', () => {
  it('has Deepavali as Tamil Nadu kept it, for every year it was checked against', () => {
    // the day the big films opened, year after year
    const known = {
      1944: '10-16', 1963: '11-15', 1982: '11-14', 1990: '10-17', 1991: '11-05', 1995: '10-23', 1999: '11-07',
      2000: '10-26', 2001: '11-14', 2002: '11-04', 2003: '10-24', 2004: '11-11', 2005: '11-01', 2006: '10-21', 2007: '11-08',
      2008: '10-27', 2009: '10-17', 2010: '11-05', 2011: '10-26', 2012: '11-13', 2013: '11-02', 2014: '10-22', 2015: '11-10',
      2016: '10-29', 2017: '10-18', 2018: '11-06', 2019: '10-27', 2020: '11-14', 2021: '11-04', 2022: '10-24', 2023: '11-12',
      2024: '10-31', 2025: '10-20', 2026: '11-08', 2028: '10-17', 2029: '11-05',
    }
    for (const [year, day] of Object.entries(known)) expect(deepavaliDate(Number(year)), year).toBe(`${year}-${day}`)
    // every year of the table falls in the weeks it can
    for (let year = 1940; year <= 2040; year++) expect(deepavaliDate(year).slice(5), String(year)).toMatch(/^(10-(1[6-9]|2\d|3[01])|11-(0\d|1[0-5]))$/)
    expect(deepavaliDate(1939)).toBe(null)
    expect(deepavaliDate(2041)).toBe(null)
  })

  it('counts a film by its release date', () => {
    const [pongal, newYear, diwali] = FESTIVALS
    expect(FESTIVALS.map((festival) => festival.label)).toEqual(['Pongal', 'Tamil New Year', 'Diwali'])
    expect(festivalWindow(pongal, 2024)).toEqual({ from: '2024-01-09', to: '2024-01-15' })
    expect(festivalWindow(newYear, 2022)).toEqual({ from: '2022-04-09', to: '2022-04-14' })
    // the four days up to Deepavali and the day after
    expect(festivalWindow(diwali, 2019)).toEqual({ from: '2019-10-23', to: '2019-10-28' })
    expect(festivalWindow(diwali, 1939)).toBe(null)
    expect(isFestivalRelease(diwali, '2019-10-25')).toBe(true) // Bigil, on the Friday
    expect(isFestivalRelease(diwali, '2019-10-22')).toBe(false)
    expect(isFestivalRelease(pongal, '2023-01-11')).toBe(true) // Varisu and Thunivu
    expect(isFestivalRelease(pongal, '2023-01-16')).toBe(false)
    // the evening before, abroad: Good Bad Ugly opened in India on 10 April 2025
    expect(isFestivalRelease(newYear, '2025-04-09')).toBe(true)
    expect(isFestivalRelease(newYear, '2025-04-08')).toBe(false)
    expect(isFestivalRelease(pongal, '')).toBe(false)
    expect(isFestivalRelease(pongal, null)).toBe(false)
    expect(movingFestivalDates(diwali, 2025)).toHaveLength((2025 - 1940 + 1) * 6)
  })

  it('knows a festival by its key and by its other names', () => {
    expect(festivalNamed('Diwali').key).toBe('diwali')
    expect(festivalNamed('deepavali').key).toBe('diwali')
    expect(festivalNamed('Tamil New Year').key).toBe('newyear')
    expect(festivalNamed('puthandu').key).toBe('newyear')
    expect(festivalNamed('pongal').key).toBe('pongal')
    expect(festivalNamed('Christmas')).toBe(null)
    expect(festivalNamed('')).toBe(null)
  })
})

describe('the days of a birthday list', () => {
  it('is the week from Monday to Sunday, or the month, from today on', () => {
    // a Wednesday
    expect(birthdayDays('week', '2026-12-09')).toEqual(['12-09', '12-10', '12-11', '12-12', '12-13', '12-07', '12-08'])
    // a week across the new year
    expect(birthdayDays('week', '2026-12-31')).toEqual(['12-31', '01-01', '01-02', '01-03', '12-28', '12-29', '12-30'])
    // a Sunday ends its week; a Monday starts one
    expect(birthdayDays('week', '2026-12-13')[0]).toBe('12-13')
    expect(birthdayDays('week', '2026-12-13').slice(1)).toEqual(['12-07', '12-08', '12-09', '12-10', '12-11', '12-12'])
    expect(birthdayDays('week', '2026-12-07')).toEqual(['12-07', '12-08', '12-09', '12-10', '12-11', '12-12', '12-13'])
    const december = birthdayDays('month', '2026-12-09')
    expect(december).toHaveLength(31)
    expect(december.slice(0, 2)).toEqual(['12-09', '12-10'])
    expect(december.slice(-2)).toEqual(['12-07', '12-08'])
    expect(birthdayDays('month', '2028-02-10')).toHaveLength(29)
    expect(birthdayDays('year', '2026-12-09')).toEqual([])
  })

  it('takes today as it is in India', () => {
    expect(todayInIndia(Date.parse('2026-12-09T18:00:00Z'))).toBe('2026-12-09')
    expect(todayInIndia(Date.parse('2026-12-09T18:30:00Z'))).toBe('2026-12-10')
  })
})

// Today is fixed at Wednesday 9 December 2026, in India
const NOW = Date.parse('2026-12-09T06:00:00Z')
const TODAY = 9801, FRIDAY = 9802, MONDAY = 9803, MONTH_END = 9804, MONTH_START = 9805, JUNE = 9806, NO_BIRTHDAY = 9807, NOT_LOOKED_UP = 9808, FEW_FILMS = 9809, ALSO_TODAY = 9810, SMALL_PART = 9811, DIRECTOR = 9812, ONE_FILM = 9813
const PEOPLE = [
  { id: TODAY, name: 'Star Today', birthday: '1975-12-09', popularity: 10 },
  { id: FRIDAY, name: 'Star Friday', birthday: '1980-12-11', popularity: 5 },
  { id: MONDAY, name: 'Star Monday', birthday: '1982-12-07', popularity: 5 },
  { id: MONTH_END, name: 'Star Month End', birthday: '1960-12-25', popularity: 5 },
  { id: MONTH_START, name: 'Star Month Start', birthday: '1965-12-02', popularity: 5 },
  { id: JUNE, name: 'Star June', birthday: '1970-06-15', popularity: 5 },
  { id: NO_BIRTHDAY, name: 'No Birthday', birthday: '', popularity: 5 },
  { id: NOT_LOOKED_UP, name: 'Not Looked Up', birthday: null, popularity: 5 },
  { id: FEW_FILMS, name: 'Few Films', birthday: null, popularity: 5 },
  // born today too, and more popular on TMDB this week, but the least known of the stars
  { id: ALSO_TODAY, name: 'Also Today', birthday: '1990-12-09', popularity: 50 },
  // two lead roles in small films, and the tenth name in a very big one
  { id: SMALL_PART, name: 'Small Part', birthday: '1985-12-10', popularity: 5 },
  { id: DIRECTOR, name: 'Director Star', birthday: '1955-12-12', popularity: 5 },
  // one film, however well known, is not enough to be a star
  { id: ONE_FILM, name: 'One Film', birthday: '1988-12-10', popularity: 90 },
]

// [tmdb id, name, release date, votes, credits as [person, role, place in the credits]]
const lead = (person) => [[person, 'cast', 0]]
const FILMS = [
  [998001, 'Together', '2010-06-01', 1000, [[TODAY, 'cast', 0], [FRIDAY, 'cast', 1]]],
  ...Array.from({ length: 12 }, (_, i) => [998010 + i, `Today Film ${i + 1}`, '2011-06-01', 100 + i, lead(TODAY)]),
  [998030, 'Friday Film 1', '2012-06-01', 301, lead(FRIDAY)],
  [998031, 'Friday Film 2', '2012-06-01', 300, lead(FRIDAY)],
  ...[1, 2, 3].map((n) => [998031 + n, `Monday Film ${n}`, '2012-06-01', 43 - n, lead(MONDAY)]),
  ...[1, 2, 3].map((n) => [998034 + n, `Month End Film ${n}`, '2012-06-01', 1003 - n, lead(MONTH_END)]),
  ...[1, 2, 3].map((n) => [998037 + n, `Month Start Film ${n}`, '2012-06-01', 23 - n, lead(MONTH_START)]),
  ...[1, 2, 3].map((n) => [998040 + n, `June Film ${n}`, '2012-06-01', 8 - n, lead(JUNE)]),
  ...[1, 2, 3].map((n) => [998043 + n, `No Birthday Film ${n}`, '2012-06-01', 8 - n, lead(NO_BIRTHDAY)]),
  ...[1, 2, 3].map((n) => [998046 + n, `Lookup Film ${n}`, '2013-06-01', 13 - n, lead(NOT_LOOKED_UP)]),
  [998050, 'Few Films Film', '2013-06-01', 5, lead(FEW_FILMS)],
  ...[1, 2, 3].map((n) => [998050 + n, `Also Today Film ${n}`, '2014-06-01', 11 - n, lead(ALSO_TODAY)]),
  [998054, 'Small Lead 1', '2015-06-01', 31, lead(SMALL_PART)],
  [998055, 'Small Lead 2', '2015-06-01', 30, lead(SMALL_PART)],
  [998056, 'Big Ensemble', '2015-06-01', 5000, [[SMALL_PART, 'cast', 9]]],
  ...[1, 2, 3].map((n) => [998056 + n, `Directed ${n}`, '2016-06-01', 13 - n, [[DIRECTOR, 'director', 0]]]),
  [998060, 'One Film Film', '2016-06-01', 500, lead(ONE_FILM)],
  // festival releases
  [998100, 'Pongal Old', '1999-01-14', 500, []],
  [998101, 'Pongal New', '2024-01-12', 5, []],
  [998102, 'Pongal New Big', '2024-01-15', 50, []],
  [998103, 'Puthandu Hit', '2022-04-14', 80, []],
  [998104, 'Diwali Hit', '2019-10-25', 90, []],
  [998105, 'After Diwali', '2019-10-30', 95, []],
]

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(titles)
  await db.delete(people).where(inArray(people.id, PEOPLE.map((person) => person.id)))
  clearManifestCache()
  clearBrowseCache()
}

describe('festival releases and birthday stars', () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await cleanup()
    // a birthday stored was looked up just now
    await db.insert(people).values(PEOPLE.map((person) => ({ ...person, birthday_checked_at: person.birthday === null ? null : sql`now()` })))
    for (const [tmdbId, title, date, votes, credits] of FILMS) {
      const id = `movie_tmdb_${tmdbId}`
      const overview = title === 'Friday Film 1' ? 'A story.' : null
      await db.insert(titles).values({ id, tmdb_id: tmdbId, title, overview, media_type: 'movie', release_date: date, vote_count: votes, vote_average: 7, popularity: votes, tmdb_language: 'ta', poster_path: '/p.jpg', genres: '["Drama"]', status: 'Released' })
      await db.insert(languageClassifications).values({ id: `${id}-c`, title_id: id, tamil_audio: 'original', is_verified: true })
      if (credits.length) await db.insert(titlePeople).values(credits.map(([personId, role, position]) => ({ id: `${id}:${role}:${personId}`, title_id: id, person_id: personId, role, position })))
    }
    clearManifestCache()
    clearBrowseCache()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    await cleanup()
    vi.useRealTimers()
  })

  const manifestList = async (id) => (await json(await app.request('/manifest.json'))).catalogs.find((catalog) => catalog.id === id)

  it('offers the festivals that have releases, and lists them the latest year first', async () => {
    expect((await manifestList('ta_browse_festival_movies')).extra[0].options).toEqual(['Pongal', 'Tamil New Year', 'Diwali'])
    // this Pongal's films, best known first, then an older Pongal's
    expect(await names('/catalog/movie/ta_browse_festival_movies/genre=Pongal.json')).toEqual(['Pongal New Big', 'Pongal New', 'Pongal Old'])
    expect(await names('/catalog/movie/ta_browse_festival_movies/genre=Tamil%20New%20Year.json')).toEqual(['Puthandu Hit'])
    // a film that opened after the festival is not one of its releases
    expect(await names('/catalog/movie/ta_browse_festival_movies/genre=Diwali.json')).toEqual(['Diwali Hit'])
    expect(await names('/catalog/movie/ta_browse_festival_movies/genre=Deepavali.json')).toEqual(['Diwali Hit'])
    expect(await names('/catalog/movie/ta_browse_festival_movies/genre=Christmas.json')).toEqual([])
  })

  it('offers this week, this month and this month\'s stars by name, in the order of the calendar', async () => {
    expect((await manifestList('ta_browse_birthday_movies')).extra[0].options).toEqual([
      'This week', 'This month',
      'Star Month Start (2 Dec)', 'Star Monday (7 Dec)', 'Star Today (9 Dec)', 'Also Today (9 Dec)', 'Small Part (10 Dec)', 'Star Friday (11 Dec)', 'Director Star (12 Dec)', 'Star Month End (25 Dec)',
    ])
  })

  // the films of each star, as the lists show them
  const TODAYS = ['Together', ...Array.from({ length: 9 }, (_, i) => `Today Film ${12 - i}`)]
  const ALSO_TODAYS = ['Also Today Film 1', 'Also Today Film 2', 'Also Today Film 3']
  const DIRECTORS = ['Directed 1', 'Directed 2', 'Directed 3']
  const FRIDAYS = ['Friday Film 1', 'Friday Film 2'] // Together is listed under Star Today
  const MONDAYS = ['Monday Film 1', 'Monday Film 2', 'Monday Film 3']
  // lead roles first: the big film where Small Part is the tenth name comes last
  const SMALL_PARTS = ['Small Lead 1', 'Small Lead 2', 'Big Ensemble']
  const MONTH_ENDS = ['Month End Film 1', 'Month End Film 2', 'Month End Film 3']
  const MONTH_STARTS = ['Month Start Film 1', 'Month Start Film 2', 'Month Start Film 3']

  it('lists the stars of the week, today\'s first and then the best known, ten films each', async () => {
    const week = [...TODAYS, ...ALSO_TODAYS, ...DIRECTORS, ...FRIDAYS, ...MONDAYS, ...SMALL_PARTS]
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=This%20week.json')).toEqual(week)
    // the month starts with the week; then the rest, the best known first: Star Month End,
    // born on the 25th, is better known than Star Month Start
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=This%20month.json')).toEqual([...week, ...MONTH_ENDS, ...MONTH_STARTS])
    // paging
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=This%20week&skip=20.json')).toEqual(week.slice(20))
  })

  it('says on each film whose birthday it is', async () => {
    const metas = (await json(await app.request('/catalog/movie/ta_browse_birthday_movies/genre=This%20week.json'))).metas
    const described = (name) => metas.find((meta) => meta.name === name).description
    expect(described('Together')).toBe('🎂 Star Today\'s birthday today.')
    expect(described('Friday Film 1')).toBe('🎂 Star Friday\'s birthday, 11 Dec.\n\nA story.')
    expect(described('Directed 1')).toBe('🎂 Director Star\'s birthday, 12 Dec.')
    // a star's own list, opened by name, is their films as they are
    const own = (await json(await app.request('/catalog/movie/ta_browse_birthday_movies/genre=Star%20Friday%20(11%20Dec).json'))).metas
    expect(own.find((meta) => meta.name === 'Friday Film 1').description).toBe('A story.')
  })

  it('opens all of a star\'s films by name, also a name from another month\'s drop-down', async () => {
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=Star%20Today%20(9%20Dec).json')).toHaveLength(13)
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=Star%20June%20(15%20Jun).json')).toEqual(['June Film 1', 'June Film 2', 'June Film 3'])
    expect(await names('/catalog/movie/ta_browse_birthday_movies/genre=Nobody%20(1%20Jan).json')).toEqual([])
  })

  it('can be home rows, and the configure page offers them before the genres', async () => {
    const choices = filterRowChoices()
    expect(choices.slice(0, 5).map((choice) => [choice.id, choice.name, choice.group])).toEqual([
      ['ta_pick_birthday_m_week', 'Birthday Stars This Week', 'Birthdays'],
      ['ta_pick_birthday_m_month', 'Birthday Stars This Month', 'Birthdays'],
      ['ta_pick_festival_m_pongal', 'Pongal Releases', 'Festival'],
      ['ta_pick_festival_m_newyear', 'Tamil New Year Releases', 'Festival'],
      ['ta_pick_festival_m_diwali', 'Diwali Releases', 'Festival'],
    ])
    expect(choices[5].group).toBe('Genre')
    for (const id of ['ta_pick_birthday_s_week', 'ta_pick_birthday_m_year', 'ta_pick_festival_m_christmas', 'ta_pick_festival_x_pongal']) {
      expect(filterRowInfo(id), id).toBe(null)
      expect(() => normalizeConfig({ rows: [id] }), id).toThrow(ConfigError)
    }
    const base = await createLink({ rows: ['ta_pick_birthday_m_week', 'ta_pick_festival_m_pongal'], prefs: { search: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    const home = manifest.catalogs.filter((catalog) => catalog.id.startsWith('ta_pick_'))
    expect(home.map((catalog) => catalog.name)).toEqual(['Birthday Stars This Week', 'Pongal Releases'])
    expect(await names(`${base}/catalog/movie/${home[0].id}.json`)).toHaveLength(20)
    expect(await names(`${base}/catalog/movie/${home[0].id}/skip=20.json`)).toEqual(['Monday Film 3', ...SMALL_PARTS])
    expect(await names(`${base}/catalog/movie/${home[1].id}.json`)).toEqual(['Pongal New Big', 'Pongal New', 'Pongal Old'])
  })

  it('looks up the birthdays of the best-known people once, and nobody else\'s', async () => {
    const asked = vi.spyOn(tmdbClient, 'getPersonBirthday').mockImplementation(async (id) => (id === NOT_LOOKED_UP ? '1990-03-03' : ''))
    const result = await syncBirthdays()
    // offered people (three films or more) whose birthday is not stored: one. Few Films has one film.
    expect(asked.mock.calls.map(([id]) => id)).toEqual([NOT_LOOKED_UP])
    expect(result).toMatchObject({ succeeded: 1, failed: 0, total: 1 })
    const stored = async (id) => (await db.select({ birthday: people.birthday }).from(people).where(eq(people.id, id)))[0].birthday
    expect(await stored(NOT_LOOKED_UP)).toBe('1990-03-03')
    expect(await stored(FEW_FILMS)).toBe(null)
    // nothing left to ask
    asked.mockClear()
    expect((await syncBirthdays()).total).toBe(0)
    expect(asked).not.toHaveBeenCalled()
  })

  it('looks a birthday up again once it is 150 days old (TMDB allows six months)', async () => {
    const asked = vi.spyOn(tmdbClient, 'getPersonBirthday').mockResolvedValue('1975-12-09')
    await db.update(people).set({ birthday_checked_at: sql`now() - interval '151 days'` }).where(eq(people.id, TODAY))
    await db.update(people).set({ birthday_checked_at: sql`now() - interval '149 days'` }).where(eq(people.id, FRIDAY))
    expect((await syncBirthdays()).total).toBe(1)
    expect(asked.mock.calls.map(([id]) => id)).toEqual([TODAY])
    // the clock is faked: ask the database
    const [row] = await db.select({ fresh: sql`${people.birthday_checked_at} > now() - interval '1 day'` }).from(people).where(eq(people.id, TODAY))
    expect(row.fresh).toBe(true)
  })

  it('stops asking when TMDB keeps failing, and asks again next time', async () => {
    await db.update(people).set({ birthday: null }).where(inArray(people.id, [TODAY, NOT_LOOKED_UP]))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const asked = vi.spyOn(tmdbClient, 'getPersonBirthday').mockRejectedValue(new Error('TMDB down'))
    const result = await syncBirthdays()
    expect(result.failed).toBe(2)
    expect(result.errors[0]).toContain('TMDB down')
    expect(asked).toHaveBeenCalledTimes(2)
    asked.mockResolvedValue('1975-12-09')
    expect((await syncBirthdays()).succeeded).toBe(2)
  })
})
