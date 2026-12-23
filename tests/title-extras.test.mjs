// What a sync keeps about a title beyond its own row: its main cast, directors, creators and
// composers, where it streams in each country, its certificate and its Tamil text. It all
// comes with the one details request, and existing titles are filled in by the next syncs.
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import pg from 'pg'
import { db } from '../src/db/index.js'
import { titles, people, titlePeople, streamingProviders, titleStreaming, titleTranslations, languageClassifications, titleDetails } from '../src/db/schema.js'
import { TMDBClient, normalizeStoredExtras, clearOpenings } from '../src/tmdb/client.js'
import { mergeStreaming } from '../src/tmdb/extras-store.js'
import { storeTitleExtras } from './setup/fixtures.mjs'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { pruneUnusedTitles } from '../src/worker/tasks.js'

// A film as TMDB answers with every part a sync asks for
const FILM = {
  id: 997001, title: 'Sample Film', original_title: 'மாதிரி படம்', original_language: 'ta', status: 'Released',
  release_date: '2022-06-03', genres: [{ id: 28, name: 'Action' }],
  images: { logos: [] }, keywords: { keywords: [] },
  credits: {
    cast: [
      { id: 9701, name: 'Second Lead', order: 1, popularity: 3, known_for_department: 'Acting' },
      { id: 9700, name: 'Lead Actor', order: 0, popularity: 9.5, profile_path: '/lead.jpg', known_for_department: 'Acting' },
      { id: 9700, name: 'Lead Actor', order: 2, character: 'His double role' },
      { name: 'No Id', order: 3 },
    ],
    crew: [
      { id: 9710, name: 'The Director', job: 'Director', known_for_department: 'Directing' },
      { id: 9720, name: 'The Composer', job: 'Original Music Composer', department: 'Sound' },
      { id: 9730, name: 'The Editor', job: 'Editor' },
    ],
  },
  release_dates: { results: [
    { iso_3166_1: 'US', release_dates: [{ type: 3, certification: 'R', release_date: '2022-06-03T00:00:00.000Z' }, { type: 4, certification: '', release_date: '2025-09-13T00:00:00.000Z' }] },
    { iso_3166_1: 'IN', release_dates: [
      { type: 4, certification: 'UA', release_date: '2022-09-13T00:00:00.000Z', note: 'ZEE5' },
      { type: 3, certification: 'UA', release_date: '2022-06-03T00:00:00.000Z' },
      { type: 4, certification: 'UA', release_date: '2022-07-08T00:00:00.000Z', note: 'Disney+ Hotstar' },
      { type: 6, certification: 'UA', release_date: '2022-09-11T00:00:00.000Z', note: 'Star Maa' },
    ] },
  ] },
  'watch/providers': { results: {
    IN: {
      link: 'https://www.themoviedb.org/movie/997001/watch?locale=IN',
      flatrate: [{ provider_id: 119, provider_name: 'Amazon Prime Video', logo_path: '/prime.jpg' }],
      ads: [{ provider_id: 2336, provider_name: 'JioHotstar', logo_path: '/hotstar.jpg' }],
      free: [{ provider_id: 119, provider_name: 'Amazon Prime Video', logo_path: '/prime.jpg' }],
      rent: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: '/apple.jpg' }],
    },
    US: { rent: [{ provider_id: 2, provider_name: 'Apple TV' }], buy: [{ provider_id: 2, provider_name: 'Apple TV' }] },
  } },
  translations: { translations: [
    { iso_639_1: 'ta', iso_3166_1: 'IN', data: { title: '', overview: '' } },
    { iso_639_1: 'hi', iso_3166_1: 'IN', data: { title: 'नमूना', overview: 'कहानी' } },
  ] },
}

describe('what TMDB\'s answer is read into', () => {
  it('a film: people in billing order, its age rating, streaming without rent or buy', () => {
    const extras = normalizeStoredExtras(FILM, 'movie')
    // India's UA and the US R: the stricter, 18
    expect(extras.ageRating).toBe(18)
    // the lead once (not again for a double role), in billing order; people without an id left out
    expect(extras.people.filter((entry) => entry.role === 'cast').map((entry) => [entry.position, entry.person.name])).toEqual([[0, 'Lead Actor'], [1, 'Second Lead']])
    expect(extras.people.find((entry) => entry.role === 'cast').person).toEqual({ id: 9700, name: 'Lead Actor', profile_path: '/lead.jpg', known_for: 'Acting', popularity: 9.5 })
    expect(extras.people.filter((entry) => entry.role === 'director').map((entry) => entry.person.name)).toEqual(['The Director'])
    expect(extras.people.filter((entry) => entry.role === 'composer').map((entry) => entry.person.name)).toEqual(['The Composer'])
    expect(extras.people.some((entry) => entry.person.name === 'The Editor')).toBe(false)
    // subscription, free and with-ads services; rent and buy are not kept, so the US has none
    expect(extras.streaming).toEqual({ IN: { 119: ['flatrate', 'free'], 2336: ['ads'] } })
    expect(extras.providers).toEqual([
      { id: 119, name: 'Amazon Prime Video', logo_path: '/prime.jpg' },
      { id: 2336, name: 'JioHotstar', logo_path: '/hotstar.jpg' },
    ])
    // the first digital release in each country
    expect(extras.digitalDates).toEqual({ IN: '2022-07-08', US: '2025-09-13' })
    // TMDB's Tamil translation is empty (same as the original), so nothing is kept for it
    expect(extras.translations).toEqual([])
  })

  it('a film with no Indian certificate takes the US one; a Tamil translation with text is kept', () => {
    const extras = normalizeStoredExtras({
      ...FILM,
      release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, certification: 'PG-13', release_date: '2020-01-01T00:00:00.000Z' }] }] },
      translations: { translations: [{ iso_639_1: 'ta', iso_3166_1: 'IN', data: { title: ' தமிழ் பெயர் ', overview: '' } }] },
    }, 'movie')
    expect(extras.ageRating).toBe(13)
    expect(extras.digitalDates).toEqual({})
    expect(extras.translations).toEqual([{ language: 'ta', title: 'தமிழ் பெயர்', overview: null }])
  })

  it('a series: creators, the most-credited directors first, its content rating', () => {
    const extras = normalizeStoredExtras({
      id: 997002, name: 'Sample Series', original_language: 'ta',
      created_by: [{ id: 9740, name: 'Show Creator', profile_path: '/creator.jpg' }],
      aggregate_credits: {
        cast: [{ id: 9700, name: 'Lead Actor', order: 0, roles: [{ character: 'Hero', episode_count: 8 }] }],
        crew: [
          { id: 9711, name: 'One Episode', jobs: [{ job: 'Director', episode_count: 1 }], total_episode_count: 1 },
          { id: 9710, name: 'The Director', jobs: [{ job: 'Director', episode_count: 7 }], total_episode_count: 7 },
          { id: 9720, name: 'The Composer', jobs: [{ job: 'Original Music Composer', episode_count: 8 }], total_episode_count: 8 },
        ],
      },
      content_ratings: { results: [{ iso_3166_1: 'BR', rating: '14' }] },
      'watch/providers': { results: { IN: { flatrate: [{ provider_id: 119, provider_name: 'Amazon Prime Video' }] } } },
      translations: { translations: [{ iso_639_1: 'ta', data: { name: 'மாதிரி தொடர்', overview: 'கதை.' } }] },
    }, 'tv')
    expect(extras.people.map((entry) => `${entry.role}:${entry.person.name}`)).toEqual([
      'cast:Lead Actor', 'director:The Director', 'director:One Episode', 'composer:The Composer', 'creator:Show Creator',
    ])
    // neither India nor the US rates it
    expect(extras.ageRating).toBe(null)
    expect(extras.digitalDates).toEqual({})
    expect(extras.translations).toEqual([{ language: 'ta', title: 'மாதிரி தொடர்', overview: 'கதை.' }])
  })

  it('an answer without every part stores nothing (list results, narrower requests)', () => {
    expect(normalizeStoredExtras({ id: 1, title: 'From a list' }, 'movie')).toBeUndefined()
    const without = (part) => Object.fromEntries(Object.entries(FILM).filter(([key]) => key !== part))
    expect(normalizeStoredExtras(without('translations'), 'movie')).toBeUndefined()
    expect(normalizeStoredExtras(without('watch/providers'), 'movie')).toBeUndefined()
    expect(normalizeStoredExtras(without('credits'), 'movie')).toBeUndefined()
    // a film answer read as a series has no aggregate credits
    expect(normalizeStoredExtras(FILM, 'tv')).toBeUndefined()
    const client = new TMDBClient('k')
    expect(client.normalizeMovieData({ id: 1, title: 'From a list' }).extras).toBeUndefined()
    expect(client.normalizeMovieData(FILM).extras.ageRating).toBe(18)
  })
})

describe('the day a title was first seen on a service', () => {
  it('is unknown on the first check, today for a service added later, and kept after that', () => {
    const first = mergeStreaming(undefined, { IN: { 119: ['flatrate'] } }, { today: '2026-12-01', firstCheck: true })
    expect(first).toEqual({ IN: { 119: { kinds: ['flatrate'], since: null } } })

    const later = mergeStreaming(first, { IN: { 119: ['flatrate', 'ads'], 2336: ['ads'] }, US: { 8: ['flatrate'] } }, { today: '2026-12-08' })
    expect(later).toEqual({
      IN: { 119: { kinds: ['flatrate', 'ads'], since: null }, 2336: { kinds: ['ads'], since: '2026-12-08' } },
      US: { 8: { kinds: ['flatrate'], since: '2026-12-08' } },
    })

    // a week on: the days stay, and a service the title left is gone
    expect(mergeStreaming(later, { IN: { 2336: ['ads'] } }, { today: '2026-12-15' })).toEqual({ IN: { 2336: { kinds: ['ads'], since: '2026-12-08' } } })
    // a title checked before it was on any service: the first service gets its day
    expect(mergeStreaming({}, { IN: { 119: ['flatrate'] } }, { today: '2026-12-20' })).toEqual({ IN: { 119: { kinds: ['flatrate'], since: '2026-12-20' } } })
  })
})

describe('stored with the title', () => {
  const ids = { film: 'movie_tmdb_997001', other: 'movie_tmdb_997003', foreign: 'movie_tmdb_997004' }
  const all = Object.values(ids)
  const personIds = [9700, 9701, 9710, 9720, 9750, 9760]
  const cleanup = async () => {
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, all))
    await db.delete(titles).where(inArray(titles.id, all)) // takes title_people, streaming and translations with it
    await db.delete(people).where(inArray(people.id, personIds))
    await db.delete(streamingProviders).where(inArray(streamingProviders.id, [119, 2336, 9990]))
    for (const id of [997001, 997003, 997004]) titleCache.delete(`movie_${id}`)
    clearOpenings()
  }
  const film = (id, extra = {}) => ({ id, tmdb_id: Number(id.split('_').pop()), title: id, media_type: 'movie', tmdb_language: 'ta', ...extra })

  beforeEach(cleanup)
  afterEach(() => vi.restoreAllMocks())
  afterAll(cleanup)

  it('people, services, certificate and the marker are written; a second sync replaces them', async () => {
    await db.insert(titles).values(film(ids.film))
    expect((await db.select().from(titles).where(eq(titles.id, ids.film)))[0].extras_synced_at).toBeNull()

    await storeTitleExtras(ids.film, normalizeStoredExtras(FILM, 'movie'), { today: '2026-12-01' })
    const [row] = await db.select().from(titles).where(eq(titles.id, ids.film))
    expect(row.age_rating).toBe(18)
    expect(row.extras_synced_at).toBeInstanceOf(Date)
    const credited = await db.select().from(titlePeople).where(eq(titlePeople.title_id, ids.film)).orderBy(titlePeople.role, titlePeople.position)
    expect(credited.map((entry) => `${entry.role}:${entry.person_id}:${entry.position}`)).toEqual(['cast:9700:0', 'cast:9701:1', 'composer:9720:0', 'director:9710:0'])
    expect((await db.select().from(people).where(eq(people.id, 9700)))[0]).toMatchObject({ name: 'Lead Actor', profile_path: '/lead.jpg', known_for: 'Acting' })
    const [streaming] = await db.select().from(titleStreaming).where(eq(titleStreaming.title_id, ids.film))
    expect(streaming.providers).toEqual({ IN: { 119: { kinds: ['flatrate', 'free'], since: null }, 2336: { kinds: ['ads'], since: null } } })
    expect(streaming.digital_dates).toEqual({ IN: '2022-07-08', US: '2025-09-13' })
    expect((await db.select().from(streamingProviders).where(eq(streamingProviders.id, 2336)))[0].name).toBe('JioHotstar')

    // a week later the cast list changed, a service was added, and TMDB has a Tamil description
    const changed = normalizeStoredExtras({
      ...FILM,
      credits: { cast: [{ id: 9750, name: 'New Lead', order: 0 }], crew: [] },
      'watch/providers': { results: { IN: { flatrate: [{ provider_id: 119, provider_name: 'Prime Video' }, { provider_id: 9990, provider_name: 'New Service' }] } } },
      translations: { translations: [{ iso_639_1: 'ta', data: { title: '', overview: 'தமிழ் கதை.' } }] },
    }, 'movie')
    await storeTitleExtras(ids.film, changed, { today: '2026-12-08' })
    expect((await db.select().from(titlePeople).where(eq(titlePeople.title_id, ids.film))).map((entry) => entry.person_id)).toEqual([9750])
    const [after] = await db.select().from(titleStreaming).where(eq(titleStreaming.title_id, ids.film))
    expect(after.providers).toEqual({ IN: { 119: { kinds: ['flatrate'], since: null }, 9990: { kinds: ['flatrate'], since: '2026-12-08' } } })
    expect((await db.select().from(streamingProviders).where(eq(streamingProviders.id, 119)))[0].name).toBe('Prime Video')
    expect(await db.select({ language: titleTranslations.language, title: titleTranslations.title, overview: titleTranslations.overview }).from(titleTranslations).where(eq(titleTranslations.title_id, ids.film)))
      .toEqual([{ language: 'ta', title: null, overview: 'தமிழ் கதை.' }])
  })

  it('a sync asks TMDB for it in the same request and stores it, with what the details page shows', async () => {
    const urls = []
    const trailer = { site: 'YouTube', key: 'abc123', type: 'Trailer', name: 'Official Trailer', iso_639_1: 'ta', official: true }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      urls.push(decodeURIComponent(String(url)))
      return new Response(JSON.stringify({ ...FILM, runtime: 142, videos: { results: [trailer] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const original = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    try {
      const stored = await TMDBService.syncMovie(997001)
      expect(urls).toHaveLength(1)
      expect(urls[0]).toContain('append_to_response=images,keywords,release_dates,credits,videos,translations,watch/providers')
      expect(urls[0]).toContain('include_video_language=ta,en,null')
      expect(stored).toMatchObject({ id: ids.film, age_rating: 18 })
      expect(stored.extras_synced_at).toBeInstanceOf(Date)
      expect(await db.select().from(titlePeople).where(eq(titlePeople.title_id, ids.film))).toHaveLength(4)

      // a film out since 2022 is settled: the details page's extras are kept until the
      // six-month step fetches it again, with the time they were fetched
      const [kept] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, ids.film))
      expect(kept.extras).toMatchObject({ runtime: '142 min', trailers: [{ key: 'abc123', type: 'Trailer' }] })
      expect(kept.extras.credits.cast.length).toBeGreaterThan(0)
      const days = (kept.extras_fresh_until.getTime() - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(149.9)
      expect(days).toBeLessThan(150.1)
      expect(Math.abs(kept.extras_fetched_at.getTime() - Date.now())).toBeLessThan(60_000)
      // and a details page reads them instead of asking TMDB
      titleCache.clear()
      expect(await TMDBService.getDetailsExtras(997001, 'movie')).toEqual(kept.extras)
      expect(urls).toHaveLength(1)
    } finally {
      tmdbClient.serverApiKey = original
    }
  })

  it('a sync keeps a new film\u2019s extras a little over a week, until its next sync', async () => {
    const released = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ ...FILM, release_date: released, runtime: 142, videos: { results: [] } }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const original = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    try {
      titleCache.clear()
      await TMDBService.syncMovie(997001)
      const [kept] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, ids.film))
      const days = (kept.extras_fresh_until.getTime() - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(7.9)
      expect(days).toBeLessThan(8.1)
    } finally {
      tmdbClient.serverApiKey = original
    }
  })

  // Update jobs may run far from the database, where each
  // statement waits a fifth of a second: a title is its row, its extras and its language
  // in 11 statements here, the transaction's BEGIN and COMMIT included (14 before they were
  // merged); a new one in 8, having nothing to clear or compare with
  it('a title fetched in full is stored in 8 database statements when it is new, in 11 when it is stored already', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ ...FILM, runtime: 142 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const original = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    const statements = vi.spyOn(pg.Client.prototype, 'query')
    try {
      for (const [round, count] of [['new', 8], ['stored', 11]]) {
        titleCache.clear()
        statements.mockClear()
        await TMDBService.syncMovie(997001)
        expect(statements.mock.calls.length, round).toBe(count)
      }
    } finally {
      tmdbClient.serverApiKey = original
    }
  })

  it('a details page asks TMDB for the extras when none are kept; stale ones show at once and are asked for again', async () => {
    await db.insert(titles).values(film(ids.film))
    const urls = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      urls.push(String(url))
      return new Response(JSON.stringify({ ...FILM, runtime: 99 }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const original = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    try {
      titleCache.clear()
      expect((await TMDBService.getDetailsExtras(997001, 'movie')).runtime).toBe('99 min')
      expect(urls).toHaveLength(1)
      // kept for three days, written after the answer
      await vi.waitFor(async () => expect((await db.select().from(titleDetails).where(eq(titleDetails.title_id, ids.film)))).toHaveLength(1))
      const [kept] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, ids.film))
      expect(kept.extras.runtime).toBe('99 min')
      // the film's own row has its running time too
      await vi.waitFor(async () => expect((await db.select({ runtime: titles.runtime }).from(titles).where(eq(titles.id, ids.film)))[0].runtime).toBe(99))
      expect(Math.round((kept.extras_fresh_until.getTime() - Date.now()) / 86_400_000)).toBe(3)

      // gone stale: given as they are, and asked for again meanwhile; a film out since 2022 is settled, and keeps them until the
      // six-month step
      await db.update(titleDetails).set({ extras: { ...kept.extras, runtime: '98 min' }, extras_fresh_until: sql`now() - interval '1 minute'` }).where(eq(titleDetails.title_id, ids.film))
      titleCache.clear()
      const onStale = vi.fn()
      expect((await TMDBService.getDetailsExtras(997001, 'movie', { releaseDate: '2022-06-03', onStale })).runtime).toBe('98 min')
      expect(onStale).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(urls).toHaveLength(2))
      await vi.waitFor(async () => {
        const [again] = await db.select().from(titleDetails).where(eq(titleDetails.title_id, ids.film))
        expect(Math.round((again.extras_fresh_until.getTime() - Date.now()) / 86_400_000)).toBe(150)
      })
      // the next opening has the new ones
      const next = vi.fn()
      expect((await TMDBService.getDetailsExtras(997001, 'movie', { onStale: next })).runtime).toBe('99 min')
      expect(next).not.toHaveBeenCalled()
      expect(urls).toHaveLength(2)
    } finally {
      tmdbClient.serverApiKey = original
    }
  })

  it('a stored title that has none yet is fetched in full by the next list sync, once', async () => {
    await db.insert(titles).values([
      film(ids.film, { imdb_id: 'tt997001', logo_path: '', is_adult: false }),
      film(ids.other, { imdb_id: 'tt997003', logo_path: '', is_adult: false, extras_synced_at: sql`now()` }),
    ])
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const list = () => Promise.resolve({ results: [{ id: 997001, popularity: 5 }, { id: 997003, popularity: 6 }] })
    await TMDBService.syncDiscovered('test films', list(), TMDBService.syncMovie, 10)
    expect(sync.mock.calls.map(([id]) => id)).toEqual([997001])

    // and titles no list reaches are picked up by the library task
    sync.mockClear()
    await TMDBService.syncIncompleteTitles(10)
    expect(sync.mock.calls.map(([id]) => id)).toContain(997001)
    expect(sync.mock.calls.map(([id]) => id)).not.toContain(997003)
  })

  it('goes when the title goes; people left on no title are cleared with it', async () => {
    const old = sql`now() - interval '200 days'`
    await db.insert(titles).values([film(ids.film), film(ids.foreign, { tmdb_language: 'ko', updated_at: old })])
    await storeTitleExtras(ids.film, normalizeStoredExtras(FILM, 'movie'))
    await storeTitleExtras(ids.foreign, normalizeStoredExtras({
      ...FILM,
      credits: { cast: [{ id: 9700, name: 'Lead Actor', order: 0 }, { id: 9750, name: 'Only In The Foreign Film', order: 1 }], crew: [] },
    }, 'movie'))
    // storing the extras touched the row; make the foreign film old again
    await db.update(titles).set({ updated_at: old }).where(eq(titles.id, ids.foreign))

    expect(await pruneUnusedTitles({ days: 90 })).toBeGreaterThanOrEqual(1)
    expect(await db.select().from(titlePeople).where(eq(titlePeople.title_id, ids.foreign))).toEqual([])
    expect(await db.select().from(titleStreaming).where(eq(titleStreaming.title_id, ids.foreign))).toEqual([])
    // the actor who is also in the Tamil film stays; the one credited nowhere else goes
    expect((await db.select({ id: people.id }).from(people).where(inArray(people.id, [9700, 9750]))).map((row) => row.id)).toEqual([9700])
  })

  it('clears people a new cast list left on no title, even when no title goes', async () => {
    await db.insert(titles).values([film(ids.film)])
    await storeTitleExtras(ids.film, normalizeStoredExtras({
      ...FILM,
      credits: { cast: [{ id: 9700, name: 'Lead Actor', order: 0 }, { id: 9760, name: 'Recast Later', order: 1 }], crew: [] },
    }, 'movie'))
    // TMDB drops the second actor from the cast
    await storeTitleExtras(ids.film, normalizeStoredExtras({
      ...FILM,
      credits: { cast: [{ id: 9700, name: 'Lead Actor', order: 0 }], crew: [] },
    }, 'movie'))

    expect(await pruneUnusedTitles({ days: 90 })).toBe(0)
    expect((await db.select({ id: people.id }).from(people).where(inArray(people.id, [9700, 9760]))).map((row) => row.id)).toEqual([9700])
  })
})
