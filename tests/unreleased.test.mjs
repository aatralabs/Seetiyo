// Titles that are not out yet: hidden from rows and search while "hide unreleased" is on, and
// whenever one is opened (from an actor's page, or with hiding off) its details page starts
// by saying so (the app shows its Play button regardless)
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { inArray, sql } from 'drizzle-orm'
import app from '../src/api/index.js'
import { CatalogEngine, releaseNotice } from '../src/catalog/engine.js'
import TMDBService from '../src/tmdb/service.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications } from '../src/db/schema.js'
import { normalizeConfig, encryptConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'

const TODAY = '2026-12-07'

describe('the "yet to release" line', () => {
  const film = (extra) => ({ media_type: 'movie', ...extra })
  const series = (extra) => ({ media_type: 'tv', ...extra })

  it('gives the date and the stage when TMDB has them', () => {
    expect(releaseNotice(film({ release_date: '2026-12-24', status: 'Post Production' }), TODAY))
      .toBe('Yet to release. Releases on 24 December 2026 (in post-production).')
    expect(releaseNotice(film({ release_date: '2027-01-01', status: 'Released' }), TODAY))
      .toBe('Yet to release. Releases on 1 January 2027.')
    expect(releaseNotice(series({ release_date: '2027-03-05', status: 'In Production' }), TODAY))
      .toBe('Yet to release. First episode on 5 March 2027 (in production).')
  })

  it('says so when no date is announced', () => {
    expect(releaseNotice(film({ release_date: '', status: 'In Production' }), TODAY)).toBe('Yet to release. Date not announced (in production).')
    expect(releaseNotice(film({ release_date: null, status: 'Planned' }), TODAY)).toBe('Yet to release. Date not announced (planned).')
    expect(releaseNotice(film({ release_date: null, status: 'Rumored' }), TODAY)).toBe('Yet to release. Date not announced (rumoured).')
    expect(releaseNotice(series({ release_date: '', status: null, last_aired: null }), TODAY)).toBe('Yet to release. Date not announced.')
    expect(releaseNotice(film({ release_date: '', status: 'Canceled' }), TODAY)).toBe('Not released: this title was cancelled.')
  })

  it('says nothing about a title that is out', () => {
    expect(releaseNotice(film({ release_date: '2026-12-07', status: 'Released' }), TODAY)).toBeNull() // out today
    expect(releaseNotice(film({ release_date: '2001-05-01' }), TODAY)).toBeNull()
    expect(releaseNotice(film({ release_date: '', status: 'Released' }), TODAY)).toBeNull() // old film with no date on TMDB
    expect(releaseNotice(series({ release_date: '', status: 'Returning Series', last_aired: '2026-11-16' }), TODAY)).toBeNull()
    expect(releaseNotice(null, TODAY)).toBeNull()
  })
})

describe('an unreleased title', () => {
  const ids = { soon: 'movie_tmdb_996101', stale: 'movie_tmdb_996102', out: 'movie_tmdb_996103' }
  const all = Object.values(ids)
  const cleanup = async () => {
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, all))
    await db.delete(titles).where(inArray(titles.id, all))
  }
  const film = (id, extra) => ({ id, tmdb_id: Number(id.split('_').pop()), title: `Film ${id.slice(-3)}`, media_type: 'movie', tmdb_language: 'ta', overview: 'The story.', poster_path: '/p.jpg', ...extra })

  beforeEach(async () => {
    await cleanup()
    // the page's other parts are not what is tested here
    vi.spyOn(TMDBService, 'getDetailsExtras').mockResolvedValue(null)
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(cleanup)

  it('opens with the notice before the story, and is not fetched again while its copy is fresh', async () => {
    await db.insert(titles).values(film(ids.soon, { title: 'Varum Padam', release_date: '2999-01-01', status: 'Post Production' }))
    const refresh = vi.spyOn(TMDBService, 'refreshTitle')
    const meta = await CatalogEngine.getTitleMeta('tmdb:996101', 'movie')
    expect(meta.description).toBe('Yet to release. Releases on 1 January 2999 (in post-production).\n\nThe story.')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('a copy older than a day opens at once and is fetched again meanwhile, and the answer is not kept', async () => {
    await db.insert(titles).values(film(ids.stale, { release_date: '', status: 'In Production', updated_at: sql`now() - interval '2 days'` }))
    // TMDB never answers: the page does not wait for it
    const refresh = vi.spyOn(TMDBService, 'refreshTitle').mockReturnValue(new Promise(() => {}))
    const onIncomplete = vi.fn()
    const meta = await CatalogEngine.getTitleMeta('tmdb:996102', 'movie', { onIncomplete })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith(996102, 'movie')
    expect(meta.description).toBe('Yet to release. Date not announced (in production).\n\nThe story.')
    expect(onIncomplete).toHaveBeenCalled()
  })

  it('one older than two weeks waits for the new copy, so the line never outlives the release by long', async () => {
    await db.insert(titles).values(film(ids.stale, { release_date: '', status: 'In Production', updated_at: sql`now() - interval '15 days'` }))
    vi.spyOn(TMDBService, 'refreshTitle').mockResolvedValue(film(ids.stale, { release_date: '2020-01-01', status: 'Released' }))
    expect((await CatalogEngine.getTitleMeta('tmdb:996102', 'movie')).description).toBe('The story.')
  })

  it('when TMDB cannot be asked, the stored copy is shown with its notice', async () => {
    await db.insert(titles).values(film(ids.stale, { release_date: '', status: 'In Production', updated_at: sql`now() - interval '2 days'` }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const refresh = vi.spyOn(TMDBService, 'refreshTitle').mockRejectedValue(new Error('TMDB down'))
    expect((await CatalogEngine.getTitleMeta('tmdb:996102', 'movie')).description).toBe('Yet to release. Date not announced (in production).\n\nThe story.')

    // a rate limit refuses the TMDB request: TMDB is not asked at all
    refresh.mockClear()
    const refused = () => { const error = new Error('Too many metadata lookups'); error.isRateLimited = true; throw error }
    expect((await CatalogEngine.getTitleMeta('tmdb:996102', 'movie', { beforeCacheFill: refused })).description).toContain('Yet to release.')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('a title that is out is never fetched again for this, however old its copy', async () => {
    await db.insert(titles).values(film(ids.out, { release_date: '2001-05-01', status: 'Released', updated_at: sql`now() - interval '400 days'` }))
    const refresh = vi.spyOn(TMDBService, 'refreshTitle')
    expect((await CatalogEngine.getTitleMeta('tmdb:996103', 'movie')).description).toBe('The story.')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('search hides it with "hide unreleased" on (the default) and finds it with it off; its page says when', async () => {
    await db.insert(titles).values(film(ids.soon, { title: 'Varum Padam', release_date: '2999-01-01', status: 'Post Production' }))
    await db.insert(languageClassifications).values({ id: `${ids.soon}-c`, title_id: ids.soon, tamil_audio: 'original', is_verified: true })
    vi.spyOn(TMDBService, 'refreshTitle')
    const search = async (base) => (await (await app.request(`${base}/catalog/movie/ta_search_movies/search=varum%20padam.json`)).json()).metas
    expect(await search('')).toEqual([])

    process.env.CONFIG_SECRET = process.env.CONFIG_SECRET || 'a-test-secret-that-is-long-enough-123'
    const token = encryptConfig(normalizeConfig({ rows: ['ta_latest'], prefs: { hide_upcoming: false } }), await getConfigSecret())
    const found = await search(`/${token}`)
    expect(found.map((m) => m.name)).toEqual(['Varum Padam'])
    // opened from that result, or from anywhere else, its page says when it comes out
    const page = await (await app.request(`/meta/movie/${found[0].id}.json`)).json()
    expect(page.meta.description.startsWith('Yet to release. Releases on 1 January 2999')).toBe(true)
  })
})
