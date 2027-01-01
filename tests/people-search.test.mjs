// Search by a person's name: their films and series are found, in English or Tamil letters, and
// a search for a title still gives its titles first
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { nameSounds } from '../src/catalog/name-sound.js'
import { meantBy, peopleNamed } from '../src/catalog/people-search.js'
import { STAR_NAMES } from '../src/catalog/star-names.js'
import { db, pool } from '../src/db/index.js'
import { derivedValue, forgetDerivedValues } from '../src/db/derived.js'
import { titles, languageClassifications, people, titlePeople } from '../src/db/schema.js'
import { clearClassifications } from './setup/fixtures.mjs'

const sound = (name) => nameSounds(name).join('')

describe('a name by its sound', () => {
  it.each([
    ['Vijay', 'விஜய்'], ['Ajith Kumar', 'அஜித் குமார்'], ['Kamal Haasan', 'கமல்ஹாசன்'], ['Rajinikanth', 'ரஜினிகாந்த்'],
    ['Ilaiyaraaja', 'இளையராஜா'], ['Sivakarthikeyan', 'சிவகார்த்திகேயன்'], ['Nayanthara', 'நயன்தாரா'], ['Vetrimaaran', 'வெற்றிமாறன்'],
    ['Lokesh Kanagaraj', 'லோகேஷ் கனகராஜ்'], ['Trisha Krishnan', 'திரிஷா கிருஷ்ணன்'], ['S. J. Suryah', 'எஸ்.ஜே.சூர்யா'], ['M. S. Bhaskar', 'எம்.எஸ்.பாஸ்கர்'],
    ['Thambi Ramaiah', 'தம்பி ராமையா'], ['N. Linguswamy', 'என்.லிங்குசாமி'], ['Priya Bhavani Shankar', 'பிரியா பவானி சங்கர்'], ['Mohan', 'மோகன்'],
  ])('%s is %s', (english, tamil) => expect(sound(tamil)).toBe(sound(english)))

  it.each([
    ['Suriya', 'surya'], ['Ilaiyaraaja', 'ilayaraja'], ['Kamal Haasan', 'kamal hassan'], ['Mani Ratnam', 'maniratnam'], ['Nayanthara', 'nayantara'],
    ['Jyotika', 'jothika'], ['Keerthy Suresh', 'keerthi suresh'], ['S.J. Suryah', 'sj surya'], ['A.R. Rahman', 'ar rahman'],
  ])('%s is also written %s', (name, other) => expect(sound(other)).toBe(sound(name)))

  it.each([['Karthi', 'Karthik'], ['Vijay', 'Vijaya'], ['Suriya', 'S. J. Suryah'], ['Raman', 'Rahman']])('%s is not %s', (one, other) => expect(sound(one)).not.toBe(sound(other)))

  it('nothing to say gives nothing', () => {
    for (const none of ['', null, '!!!', '...']) expect(nameSounds(none)).toEqual([])
  })

  it('every other name of a star says something', () => {
    for (const names of Object.values(STAR_NAMES)) for (const name of names) expect(sound(name).length, name).toBeGreaterThanOrEqual(3)
  })
})

describe('search by a person', () => {
  const BASE = 997000
  const VIJAY = 91547
  const people_ = [
    [VIJAY, 'Vijay'], [990001, 'Testrahman Orchestra'], [990002, 'Testrahman'], [990003, 'Kumaran Testsamy'], [990004, 'Twofilms Testman'],
  ]
  // n, title, what it is, popularity, people, adult certificate, media type
  const films = [
    [1, 'Ghost Story', { popularity: 10, cast: [VIJAY] }],
    [2, 'Blood Sport', { popularity: 90, cast: [VIJAY] }],
    [3, 'Harvest', { popularity: 50, cast: [VIJAY], age: 18 }],
    [4, 'Vijay', { popularity: 1 }],
    [5, 'Vijayam Nagar', { popularity: 40 }],
    [6, 'Kumara Vijayam', { popularity: 99 }],
    [7, 'Melody One', { popularity: 30, composer: [990001] }],
    [8, 'Melody Two', { popularity: 31, composer: [990001] }],
    [9, 'Melody Three', { popularity: 32, composer: [990001], votes: 5000 }],
    [10, 'Small Role One', { popularity: 5, cast: [990002], votes: 1 }],
    [11, 'Small Role Two', { popularity: 5, cast: [990002], votes: 1 }],
    [12, 'Small Role Three', { popularity: 5, cast: [990002], votes: 1 }],
    [13, 'Directed One', { popularity: 5, director: [990003] }],
    [14, 'Directed Two', { popularity: 6, director: [990003] }],
    [15, 'Directed Three', { popularity: 7, director: [990003] }],
    [16, 'Pair One', { popularity: 5, cast: [990004] }],
    [17, 'Pair Two', { popularity: 6, cast: [990004] }],
    [18, 'Home Serial', { popularity: 8, cast: [VIJAY], type: 'tv' }],
    [19, 'Not Known Yet', { popularity: 100, cast: [VIJAY], state: 'unknown', language: 'hi' }],
  ]
  const id = (n, type = 'movie') => `${type}_tmdb_${BASE + n}`

  async function cleanup() {
    await db.delete(titlePeople)
    await clearClassifications(db)
    await db.delete(titles)
    await db.delete(people)
    await forgetDerivedValues()
  }

  beforeAll(async () => {
    await cleanup()
    await db.insert(people).values(people_.map(([personId, name]) => ({ id: personId, name })))
    await db.insert(titles).values(films.map(([n, title, f]) => ({
      id: id(n, f.type), tmdb_id: BASE + n, title, original_title: title, media_type: f.type || 'movie', release_date: '2020-01-01', status: 'Released',
      popularity: f.popularity, vote_average: 7, vote_count: f.votes ?? 100, tmdb_language: f.language || 'ta', poster_path: '/p.jpg', genres: '["Drama"]', imdb_id: '', age_rating: f.age ?? 0,
    })))
    await db.insert(languageClassifications).values(films.map(([n, , f]) => ({
      id: `${id(n, f.type)}-classification`, title_id: id(n, f.type), tamil_audio: f.state || 'original', is_verified: !f.state,
    })))
    await db.insert(titlePeople).values(films.flatMap(([n, , f]) => ['cast', 'director', 'composer'].flatMap((role) => (f[role] || []).map((person) => ({
      id: `${id(n, f.type)}:${role}:${person}`, title_id: id(n, f.type), person_id: person, role, position: person === 990002 ? 9 : 0,
    })))))
    await forgetDerivedValues()
  })
  afterAll(cleanup)

  const found = async (query, { type = 'movie', prefs } = {}) => {
    const { matches } = await CatalogEngine.searchCatalogMatches(type === 'movie' ? 'ta_search_movies' : 'ta_search_series', query, prefs)
    const name = new Map(films.map(([n, title, f]) => [id(n, f.type), title]))
    return matches.map((match) => name.get(match.titleId))
  }

  it('the title said in full, then the star’s films and titles that start with it, then the rest', async () => {
    expect(await found('vijay')).toEqual(['Vijay', 'Blood Sport', 'Harvest', 'Vijayam Nagar', 'Ghost Story', 'Kumara Vijayam'])
  })

  it('in Tamil letters too, and by a name the star is known by', async () => {
    for (const query of ['விஜய்', 'Thalapathy Vijay']) expect(await found(query), query).toEqual(['Blood Sport', 'Harvest', 'Ghost Story'])
  })

  it('a series search gives the star’s series', async () => {
    expect(await found('vijay', { type: 'series' })).toEqual(['Home Serial'])
  })

  it('a title not known to be in Tamil stays out, as in every search', async () => {
    expect(await found('vijay')).not.toContain('Not Known Yet')
  })

  it('an age limit holds for a star’s films', async () => {
    const kids = await found('vijay', { prefs: { age_limit: 7 } })
    expect(kids).toContain('Blood Sport')
    expect(kids).not.toContain('Harvest')
  })

  it('directors and music directors are found, by a part of the name as well', async () => {
    expect(await found('kumaran testsami')).toEqual(['Directed Three', 'Directed Two', 'Directed One'])
    expect(await found('orchestra')).toEqual(['Melody Three', 'Melody Two', 'Melody One'])
  })

  it('who is better known counts, and a near namesake is meant as well', async () => {
    const meant = await peopleNamed('testrahman')
    expect(meant.ids[0]).toBe(990001)
    expect(meant.clear).toBe(false)
  })

  it('someone with two titles only, or a word too short, means nobody', async () => {
    expect(await peopleNamed('twofilms testman')).toBeNull()
    expect(await peopleNamed('vi')).toBeNull()
    expect(await peopleNamed('!!')).toBeNull()
  })

  it('the setup page finds the same people, for a row and for a tile', async () => {
    const find = async (query, media) => (await (await app.request('/api/config/people', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, media }),
    })).json()).results.map((person) => [person.name, person.role, person.titles])
    // in Tamil letters and by a name they are known by; a tile counts the films alone
    for (const query of ['விஜய்', 'Thalapathy Vijay']) {
      expect(await find(query), query).toEqual([['Vijay', 'Actor', 4]])
      expect(await find(query, 'm'), query).toEqual([['Vijay', 'Actor', 3]])
    }
    // in another spelling
    expect(await find('kumaran testsami')).toEqual([['Kumaran Testsamy', 'Director', 3]])
    // the better known first, though the other has the name in full; nobody twice
    expect(await find('testrahman')).toEqual([['Testrahman Orchestra', 'Music Director', 3], ['Testrahman', 'Actor', 3]])
    // someone with few titles is still found by the letters of the name
    expect(await find('twofilms')).toEqual([['Twofilms Testman', 'Actor', 2]])
  })

  it('pages follow one another through the app’s own address', async () => {
    const page = async (skip) => (await (await app.request(`/catalog/movie/ta_search_movies/search=vijay${skip ? `&skip=${skip}` : ''}.json`)).json()).metas.map((meta) => meta.name)
    const all = await page(0)
    expect(all.slice(0, 6)).toEqual(await found('vijay'))
    expect((await page(2)).slice(0, 4)).toEqual(all.slice(2, 6))
  })
})

describe('who a search may mean is picked in the database', () => {
  // [person, how well known, names by sound], best known first, as the list is kept: the first 600
  // count as well known, and the others are found by the whole name alone
  const names = ['visay|talapati visay', 'a r rahman|ala raka rahman', 'sivakartikeyan', 'yuvan sankar rasa', 'sankar', 'surya', 's s surya', 'anirut ravisantar']
  const list = Array.from({ length: 1500 }, (_, index) => [5000 + index, 3000 - index,
    names[index] ?? (index === 700 ? ['Rare Person', 'Other Rare'].map((name) => nameSounds(name).join(' ')).join('|') : index === 701 ? 'visay' : `filler${index} someone${index}`)])
  beforeAll(async () => {
    await forgetDerivedValues()
    await derivedValue('searched-people', async () => list)
  })
  afterAll(forgetDerivedValues)

  it.each(['Vijay', 'thalapathy vijay', 'ar rahman', 'rahman', 'ala rahman', 'siva', 'sivakarthi', 'karthikeyan', 'shankar', 'yuvan raja', 'raja yuvan', 'suriya', 'rare person', 'rare', 'other rare', 'anirudh', 'someone5', 'nobody at all', '100%', "o'neil_"])('%s: the same people as from the whole list', async (query) => {
    expect(await peopleNamed(query)).toEqual(meantBy([...list.entries()], query))
  })

  it('finds them at all: the star, a part of a name, and someone little known by the whole name only', async () => {
    // (and a namesake, by the whole name)
    expect(await peopleNamed('Vijay')).toEqual({ ids: [5000, 5701], clear: true })
    expect((await peopleNamed('yuvan raja')).ids).toEqual([5003])
    expect((await peopleNamed('other rare')).ids).toEqual([5700])
    expect(await peopleNamed('rare')).toBeNull()
  })

  it('the list itself is not sent', async () => {
    const asked = vi.spyOn(pool, 'query')
    await peopleNamed('vijay')
    const answers = await Promise.all(asked.mock.results.map(({ value }) => value))
    asked.mockRestore()
    expect(answers).toHaveLength(1)
    expect(JSON.stringify(answers[0].rows).length).toBeLessThan(1000)
  })
})
