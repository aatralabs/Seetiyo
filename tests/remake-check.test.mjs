// Tamil remake check: title matching, TMDB story credits, Wikipedia confirmation
import { describe, it, expect } from 'vitest'
import { normalizeTitle, mentionsRemakeOf, tamilStoryCredits, findTamilRemake } from '../src/language/remake-check.js'
import { WikimediaBusyError, wikimediaForOpening, resetWikimediaPacing } from '../src/language/remake-links.js'

const POKIRI = { id: 23381, title: 'Pokiri', original_title: 'పోకిరి', release_date: '2006-04-28' }

// Puri Jagannadh directed and wrote Pokiri; two Tamil films credit him for the story
const fakeClient = (overrides = {}) => ({
  getMovieCrew: async () => [
    { id: 1, job: 'Director', name: 'Puri Jagannadh' },
    { id: 1, job: 'Writer', name: 'Puri Jagannadh' },
    { id: 2, job: 'Music', name: 'Composer' },
  ],
  getPersonMovieCrew: async (personId) => (personId !== 1 ? [] : [
    { id: 59872, title: 'Pokkiri', job: 'Original Story', original_language: 'ta', release_date: '2007-01-12' },
    { id: 281397, title: 'Thavam', job: 'Original Story', original_language: 'ta', release_date: '2007-03-01' },
    { id: 900, title: 'Old Tamil Film', job: 'Story', original_language: 'ta', release_date: '2001-01-01' },
    { id: 901, title: 'Tamil Film He Directed', job: 'Director', original_language: 'ta', release_date: '2010-01-01' },
    { id: 902, title: 'Idiot', job: 'Story', original_language: 'te', release_date: '2002-01-01' },
  ]),
  ...overrides,
})

const INTROS = {
  Pokkiri: 'Pokkiri is a 2007 Indian Tamil-language action film. A remake of the 2006 Telugu film Pokiri directed by Puri Jagannadh, the film stars Vijay.',
  Thavam: 'Thavam is a 2007 Tamil film. A remake of the Telugu film Itlu Sravani Subramanyam, it stars Arun Vijay.',
}

// Wikidata answers with the article for each TMDB id; Wikipedia with its intro
function fakeFetch(requests = []) {
  return async (url, options) => {
    requests.push({ url: String(url), options })
    const json = (body) => ({ ok: true, status: 200, json: async () => body })
    if (String(url).includes('query.wikidata.org')) {
      return json({ results: { bindings: [
        { tmdb: { value: '59872' }, article: { value: 'https://en.wikipedia.org/wiki/Pokkiri' } },
        { tmdb: { value: '281397' }, article: { value: 'https://en.wikipedia.org/wiki/Thavam_(2007_film)' } },
      ] } })
    }
    const page = decodeURIComponent(String(url).split('/summary/')[1])
    const extract = page === 'Pokkiri' ? INTROS.Pokkiri : INTROS.Thavam
    return json({ extract })
  }
}

describe('Remake title matching', () => {
  it('normalizes accents and punctuation', () => {
    expect(normalizeTitle('Bāhubali: The Beginning')).toBe('bahubali the beginning')
    expect(normalizeTitle(null)).toBe('')
  })

  it('finds "remake of <title>" in one sentence, as whole words', () => {
    expect(mentionsRemakeOf(INTROS.Pokkiri, ['Pokiri'])).toBe(true)
    expect(mentionsRemakeOf(INTROS.Thavam, ['Pokiri'])).toBe(false)
    // the title outside the remake sentence does not count
    expect(mentionsRemakeOf('It stars Pokiri Raja. It is a remake of a Kannada film.', ['Pokiri'])).toBe(false)
    // part of a word does not count
    expect(mentionsRemakeOf('It is a remake of the Hindi film Pinkerton.', ['Pink'])).toBe(false)
    expect(mentionsRemakeOf('It is a remake of the Hindi film Pink (2016).', ['Pink'])).toBe(true)
    expect(mentionsRemakeOf('', ['Pink'])).toBe(false)
  })
})

describe('Tamil story credits on TMDB', () => {
  it('lists later Tamil films crediting the film\'s director or writer for the story', async () => {
    const found = await tamilStoryCredits(POKIRI, fakeClient())
    expect(found).toEqual([{ tmdb_id: 59872, title: 'Pokkiri' }, { tmdb_id: 281397, title: 'Thavam' }])
  })
})

describe('findTamilRemake', () => {
  it('confirms the remake on Wikipedia, naming the right original', async () => {
    const requests = []
    expect(await findTamilRemake(POKIRI, { client: fakeClient(), fetchImpl: fakeFetch(requests) })).toEqual({ tmdb_id: 59872, title: 'Pokkiri' })
    expect(requests[0].options.headers['User-Agent']).toMatch(/Seetiyo/)
  })

  it('a director\'s other remakes do not count', async () => {
    const otherFilm = { id: 5, title: 'Badri', original_title: 'Badri', release_date: '2000-04-20' }
    expect(await findTamilRemake(otherFilm, { client: fakeClient(), fetchImpl: fakeFetch() })).toBeNull()
  })

  it('makes no Wikipedia requests when no Tamil film credits the story', async () => {
    const requests = []
    const client = fakeClient({ getPersonMovieCrew: async () => [] })
    expect(await findTamilRemake(POKIRI, { client, fetchImpl: fakeFetch(requests) })).toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('throws when Wikipedia cannot be reached, so the check is retried later', async () => {
    const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) })
    await expect(findTamilRemake(POKIRI, { client: fakeClient(), fetchImpl })).rejects.toThrow(/503/)
  })

  it('a "slow down" from Wikimedia pauses the reads made for people opening titles', async () => {
    resetWikimediaPacing()
    const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) })
    await expect(findTamilRemake(POKIRI, { client: fakeClient(), fetchImpl })).rejects.toBeInstanceOf(WikimediaBusyError)
    expect(await wikimediaForOpening(async () => 'read')).toBeNull()
    resetWikimediaPacing()
    expect(await wikimediaForOpening(async () => 'read')).toBe('read')
  })

  it('identifies itself to Wikimedia on every request', async () => {
    const requests = []
    await findTamilRemake(POKIRI, { client: fakeClient(), fetchImpl: fakeFetch(requests) })
    expect(requests.length).toBeGreaterThan(1)
    for (const { options } of requests) expect(options.headers['User-Agent']).toMatch(/^Seetiyo\//)
  })
})
