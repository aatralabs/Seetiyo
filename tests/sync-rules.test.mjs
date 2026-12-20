// Rules applied while syncing from TMDB: the language classification follows TMDB's original
// language, and an episode list survives a bad date
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { titles, titleDetails, languageClassifications } from '../src/db/schema.js'
import { classifyFromPrimaryLanguage } from '../src/language/classification-service.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'

const ID = 'movie_tmdb_993301'

describe('classification from the TMDB original language', () => {
  const stored = async () => (await db.select().from(languageClassifications).where(eq(languageClassifications.title_id, ID)))[0]

  afterAll(async () => {
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, [ID]))
    await db.delete(titles).where(inArray(titles.id, [ID]))
  })

  it('follows TMDB when it corrects the language, and writes nothing when nothing changed', async () => {
    await db.insert(titles).values({ id: ID, tmdb_id: 993301, title: 'Entered As Tamil', media_type: 'movie', tmdb_language: 'ta' })

    await classifyFromPrimaryLanguage(ID, 'ta')
    const first = await stored()
    expect(first).toMatchObject({ tamil_audio: 'original', is_verified: true })

    // the same answer again: the row is left exactly as it was
    await classifyFromPrimaryLanguage(ID, 'ta')
    expect((await stored()).last_verified).toEqual(first.last_verified)

    // TMDB corrects the film to Telugu: no longer a Tamil original
    await classifyFromPrimaryLanguage(ID, 'te')
    expect(await stored()).toMatchObject({ tamil_audio: 'unverified', is_verified: false })

    // and to English: an English title
    await classifyFromPrimaryLanguage(ID, 'en')
    expect(await stored()).toMatchObject({ tamil_audio: 'english_fallback', is_verified: true })

    // and back to Tamil
    await classifyFromPrimaryLanguage(ID, 'ta')
    expect(await stored()).toMatchObject({ tamil_audio: 'original', is_verified: true })
  })
})

describe('episode list', () => {
  const key = tmdbClient.serverApiKey
  afterEach(() => {
    vi.restoreAllMocks()
    tmdbClient.serverApiKey = key
    titleCache.clear?.()
  })

  it('lists an episode whose date TMDB has wrong, without a date', async () => {
    tmdbClient.serverApiKey = 'server-key'
    titleCache.clear?.()
    vi.spyOn(tmdbClient, 'getSeriesDetails').mockResolvedValue({ imdb_id: 'tt9933020', seasons: [{ season_number: 1 }] })
    vi.spyOn(tmdbClient, 'getSeasons').mockResolvedValue([{ season_number: 1, episodes: [
      { episode_number: 1, name: 'Pilot', air_date: '2024-01-05' },
      { episode_number: 2, name: 'Bad Date', air_date: '0000-00-00' },
      { episode_number: 3, name: 'No Date', air_date: null },
    ] }])

    const videos = await TMDBService.getSeriesVideos(993302)
    expect(videos.map((video) => video.id)).toEqual(['tt9933020:1:1', 'tt9933020:1:2', 'tt9933020:1:3'])
    expect(videos[0].released).toBe('2024-01-05T00:00:00.000Z')
    expect(videos[1].released).toBeUndefined()
    expect(videos[2].released).toBeUndefined()
  })

  it('an episode list gone stale shows at once while a new one is fetched; one days old waits for it', async () => {
    const id = 'tv_tmdb_993303'
    await db.insert(titles).values({ id, tmdb_id: 993303, title: 'Serial', media_type: 'tv', tmdb_language: 'ta' })
    const key = tmdbClient.serverApiKey
    tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
    const fetched = vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: [{ id: 'new' }], written: Promise.resolve(true) })
    try {
      const keptFor = (age) => db.insert(titleDetails).values({ title_id: id, videos: [{ id: 'old' }], videos_fresh_until: sql`now() - interval '1 hour'`, videos_fetched_at: age })
        .onConflictDoUpdate({ target: titleDetails.title_id, set: { videos_fetched_at: age } })
      const open = async () => { titleCache.clear(); const onStale = vi.fn(); const [video] = await TMDBService.getSeriesVideos(993303, { onStale }); return [video.id, onStale.mock.calls.length] }
      await keptFor(sql`now() - interval '1 day'`)
      expect(await open()).toEqual(['old', 1])
      await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1))
      await keptFor(sql`now() - interval '4 days'`)
      expect(await open()).toEqual(['new', 0])
    } finally {
      tmdbClient.serverApiKey = key
      await db.delete(titles).where(eq(titles.id, id))
    }
  })
})
