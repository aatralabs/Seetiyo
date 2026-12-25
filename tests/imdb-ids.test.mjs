// The IMDb ids TMDB does not have, from Wikidata (src/tmdb/imdb-ids.js)
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles } from '../src/db/schema.js'
import { fillImdbIds, imdbIdsEnabled } from '../src/tmdb/imdb-ids.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { WikimediaBusyError } from '../src/language/remake-links.js'

const FILMS = [998001, 998002, 998003, 998004, 998005]
const SERIES = 998006
const OTHER = 998007
const quiet = { log: () => {}, warn: () => {} }
const stored = async (tmdbId) => (await db.select().from(titles).where(eq(titles.tmdb_id, tmdbId)))[0]
const film = (tmdbId, more = {}) => ({ id: `movie_tmdb_${tmdbId}`, tmdb_id: tmdbId, title: `Film ${tmdbId}`, media_type: 'movie', tmdb_language: 'ta', imdb_id: '', poster_path: '/p.jpg', ...more })
// Wikidata's answer: [[TMDB id, IMDb id]]
const wikidata = (pairs) => vi.fn(async (ids) => pairs.filter(([tmdbId]) => ids.includes(tmdbId)))
const nobody = vi.fn(async () => ({ movie: null, tv: null }))
const fill = (options) => fillImdbIds({ findByImdbId: nobody, pauseMs: 0, log: quiet, ...options })

const clean = () => db.delete(titles).where(inArray(titles.tmdb_id, [...FILMS, SERIES, OTHER]))
beforeAll(clean)
beforeEach(async () => {
  await clean()
  await db.insert(titles).values([...FILMS.map((id) => film(id)), film(SERIES, { id: `tv_tmdb_${SERIES}`, media_type: 'tv' }), film(OTHER, { imdb_id: 'tt9980070' })])
})
afterAll(clean)

describe('the IMDb ids TMDB does not have', () => {
  it('are taken from Wikidata for films, and marked as its', async () => {
    const ask = wikidata([[FILMS[0], 'tt9980010'], [SERIES, 'tt9980060'], [OTHER, 'tt9980071']])
    expect(await fill({ ask })).toMatchObject({ filled: 1 })
    expect(await stored(FILMS[0])).toMatchObject({ imdb_id: 'tt9980010', imdb_source: 'wikidata' })
    expect(await stored(FILMS[1])).toMatchObject({ imdb_id: '', imdb_source: null })
    // a series, whose episodes go by TMDB's id, and a film whose id TMDB has are not asked about
    const asked = ask.mock.calls.flatMap(([ids]) => ids)
    expect(asked).toEqual(expect.arrayContaining(FILMS))
    expect(asked).not.toContain(SERIES)
    expect(asked).not.toContain(OTHER)
    expect(await stored(OTHER)).toMatchObject({ imdb_id: 'tt9980070', imdb_source: null })
  })

  it('are not used when there is a doubt: two for one film, one for two films, another title\'s, or no IMDb title', async () => {
    const ask = wikidata([
      [FILMS[0], 'tt9980010'], [FILMS[0], 'tt9980011'], // two for one film
      [FILMS[1], 'tt9980020'], [FILMS[2], 'tt9980020'], // one for two films
      [FILMS[3], 'tt9980070'], // the id of a title stored here
      [FILMS[4], 'nm0000001'],
    ])
    expect(await fill({ ask })).toMatchObject({ asked: 5, filled: 0, doubtful: 1 })
    for (const id of FILMS) expect(await stored(id), String(id)).toMatchObject({ imdb_id: '', imdb_source: null })
  })

  it('are not used when TMDB gives the id to another title', async () => {
    const ask = wikidata([[FILMS[0], 'tt9980010'], [FILMS[1], 'tt9980020'], [FILMS[2], 'tt9980030']])
    const findByImdbId = vi.fn(async (id) => ({ tt9980010: { movie: 555, tv: null }, tt9980020: { movie: null, tv: 556 }, tt9980030: { movie: FILMS[2], tv: null } })[id])
    expect(await fill({ ask, findByImdbId })).toMatchObject({ filled: 1, doubtful: 2 })
    expect((await stored(FILMS[0])).imdb_id).toBe('')
    expect((await stored(FILMS[1])).imdb_id).toBe('')
    expect((await stored(FILMS[2])).imdb_id).toBe('tt9980030')
  })

  it('leave a film as it is when TMDB cannot be asked, and stop when Wikidata is busy', async () => {
    const ask = wikidata([[FILMS[0], 'tt9980010']])
    expect(await fill({ ask, findByImdbId: async () => { throw new Error('TMDB is down') } })).toMatchObject({ asked: 5, filled: 0 })
    expect((await stored(FILMS[0])).imdb_id).toBe('')
    // never an error: the update it is part of goes on
    expect(await fill({ ask: async () => { throw new WikimediaBusyError('slow down') } })).toMatchObject({ filled: 0 })
  })

  it('can be turned off', async () => {
    expect(imdbIdsEnabled({})).toBe(true)
    expect(imdbIdsEnabled({ WIKIDATA_IMDB_IDS: 'off' })).toBe(false)
  })
})

describe('TMDB, which gets ids later', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is asked again after a week for the titles without one, the longest ago first, and no others', async () => {
    const fetched = (tmdbId, days) => db.update(titles).set({ updated_at: new Date(Date.now() - days * 86_400_000), extras_synced_at: new Date(), logo_path: '', is_adult: false }).where(eq(titles.tmdb_id, tmdbId))
    await fetched(FILMS[0], 9)
    await fetched(FILMS[1], 20)
    await fetched(FILMS[2], 2) // asked this week
    await fetched(OTHER, 30) // has its id
    await db.update(titles).set({ poster_path: null }).where(inArray(titles.tmdb_id, [FILMS[3], FILMS[4], SERIES]))
    const asked = []
    vi.spyOn(TMDBService, 'syncTitle').mockImplementation(async (mediaType, tmdbId) => { asked.push(tmdbId); return { id: tmdbId } })
    expect(await TMDBService.syncTitlesWithoutImdbId()).toMatchObject({ succeeded: 2, failed: 0, total: 2 })
    expect(asked).toEqual([FILMS[1], FILMS[0]])
    asked.length = 0
    await TMDBService.syncTitlesWithoutImdbId(1)
    expect(asked).toEqual([FILMS[1]])
  })
})

describe('a film fetched again from TMDB', () => {
  const key = tmdbClient.serverApiKey
  afterEach(() => {
    vi.restoreAllMocks()
    tmdbClient.serverApiKey = key
    titleCache.clear?.()
  })
  const fetchAgain = (imdbId) => {
    tmdbClient.serverApiKey = 'server-key'
    vi.spyOn(tmdbClient, 'getMovieDetails').mockResolvedValue({ tmdb_id: FILMS[0], imdb_id: imdbId, title: 'Film Again', original_title: 'Film Again', release_date: '1993-04-14', media_type: 'movie', original_language: 'ta', genres: [], is_adult: false })
    return TMDBService.refreshStored('movie', FILMS[0])
  }

  it('keeps the id from Wikidata while TMDB has none, and takes TMDB\'s once it has one', async () => {
    await fill({ ask: wikidata([[FILMS[0], 'tt9980010']]) })
    expect(await fetchAgain(null)).toMatchObject({ title: 'Film Again', imdb_id: 'tt9980010' })
    expect(await stored(FILMS[0])).toMatchObject({ imdb_id: 'tt9980010', imdb_source: 'wikidata' })
    expect(await fetchAgain('tt9980099')).toMatchObject({ imdb_id: 'tt9980099' })
    expect(await stored(FILMS[0])).toMatchObject({ imdb_id: 'tt9980099', imdb_source: null })
    // an id TMDB itself takes back is gone, as before
    expect(await fetchAgain(null)).toMatchObject({ imdb_id: '' })
  })
})
