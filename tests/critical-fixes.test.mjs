// Regression tests for the critical fixes:
// CORS, meta artwork, series episodes
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import app from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications } from '../src/db/schema.js'
import TMDBService from '../src/tmdb/service.js'
import { clearClassifications } from './setup/fixtures.mjs'


async function cleanup() {
  await clearClassifications(db)
  await db.delete(titles)
}

async function insertTitle(tmdbId, mediaType, extra = {}) {
  const id = `${mediaType}_tmdb_${tmdbId}`
  await db.insert(titles).values({
    id,
    tmdb_id: tmdbId,
    title: `Title ${tmdbId}`,
    media_type: mediaType,
    release_date: '2024-01-01',
    genres: JSON.stringify(['drama']),
    ...extra,
  })
  await db.insert(languageClassifications).values({
    id: `${id}-classification`,
    title_id: id,
    tamil_audio: 'unverified',
    is_verified: false,
  })
  return id
}

beforeEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
})

afterAll(cleanup)

describe('CORS', () => {
  it('what apps read allows any origin: apps on other origins read it', async () => {
    const origin = { origin: 'https://example.com' }
    // a stored title, so its details page asks TMDB nothing
    await insertTitle(990020, 'movie')
    for (const path of ['/manifest.json', '/catalog/movie/ta_latest.json', '/meta/movie/tmdb:990020.json', '/collections.json', '/health']) {
      expect((await app.request(path, { headers: origin })).headers.get('access-control-allow-origin'), path).toBe('*')
    }
  })

  it('the API of the server\u2019s own pages is closed to other sites', async () => {
    const origin = { origin: 'https://example.com' }
    const preflight = await app.request('/api/owner/status', { method: 'OPTIONS', headers: { ...origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    expect(preflight.headers.get('access-control-allow-origin')).toBe(null)
    const post = await app.request('/api/config/saved/find', { method: 'POST', headers: { ...origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'x' }) })
    expect(post.headers.get('access-control-allow-origin')).toBe(null)
    expect((await app.request('/api/status', { headers: origin })).headers.get('access-control-allow-origin')).toBe(null)
  })
})

describe('GET /meta artwork and episodes', () => {
  it('movie meta served from the database includes poster and background', async () => {
    await insertTitle(990020, 'movie', { poster_path: '/p.jpg', backdrop_path: '/b.jpg' })
    const res = await app.request('/meta/movie/tmdb:990020.json')
    const { meta } = await res.json()
    expect(meta.poster).toBe('https://image.tmdb.org/t/p/w500/p.jpg')
    expect(meta.background).toBe('https://image.tmdb.org/t/p/w1280/b.jpg')
    expect(meta.videos).toBeUndefined()
  })

  it('series meta includes the episode list', async () => {
    await insertTitle(990021, 'tv')
    const videos = [{ id: 'tmdb:990021:1:1', title: 'Pilot', season: 1, episode: 1 }]
    const spy = vi.spyOn(TMDBService, 'getSeriesVideos').mockResolvedValue(videos)
    const res = await app.request('/meta/series/tmdb:990021.json')
    expect(res.status).toBe(200)
    const { meta } = await res.json()
    expect(spy).toHaveBeenCalledWith(990021, expect.anything())
    expect(meta.videos).toEqual(videos)
  })

  it('series meta still returns when the episode list cannot be fetched', async () => {
    await insertTitle(990022, 'tv')
    vi.spyOn(TMDBService, 'getSeriesVideos').mockRejectedValue(new Error('TMDB down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await app.request('/meta/series/tmdb:990022.json')
    expect(res.status).toBe(200)
    const { meta } = await res.json()
    expect(meta.id).toBe('tmdb:990022')
    expect(meta.videos).toBeUndefined()
  })
})
