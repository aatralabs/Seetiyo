// Unit tests for TMDB Client - URL construction, error handling, pagination
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TMDBClient, clearOpenings } from '../src/tmdb/client.js'

// Mock fetch
const originalFetch = global.fetch
let fetchMock
let fetchCalls

beforeEach(() => {
  fetchCalls = []
  fetchMock = vi.fn(async (url) => {
    fetchCalls.push(url)
    return {
      ok: true,
      status: 200,
      json: async () => ({
        results: [],
        page: 1,
        total_pages: 1,
        total_results: 0,
      }),
    }
  })
  global.fetch = fetchMock
})

afterEach(() => {
  global.fetch = originalFetch
})

describe('TMDB Client - discoverMovies URL construction', () => {
  it('includes sort_by and page by default', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverMovies({ sort_by: 'popularity.desc', page: 1 })
    expect(fetchCalls[0]).toContain('sort_by=popularity.desc')
    expect(fetchCalls[0]).toContain('page=1')
  })

  it('includes with_genres filter', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverMovies({ with_genres: '28', sort_by: 'popularity.desc', page: 1 })
    expect(fetchCalls[0]).toContain('with_genres=28')
  })

  it('includes with_original_language filter', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverMovies({ with_original_language: 'ta', sort_by: 'popularity.desc', page: 1 })
    expect(fetchCalls[0]).toContain('with_original_language=ta')
  })

  it('includes vote_count_gte filter', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverMovies({ vote_count_gte: 100, sort_by: 'vote_average.desc', page: 1 })
    expect(fetchCalls[0]).toContain('vote_count.gte=100')
  })

  it('includes release date filters', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverMovies({
      primary_release_date_gte: '2026-01-01',
      primary_release_date_lte: '2026-12-31',
      sort_by: 'release_date.desc',
      page: 1,
    })
    expect(fetchCalls[0]).toContain('primary_release_date.gte=2026-01-01')
    expect(fetchCalls[0]).toContain('primary_release_date.lte=2026-12-31')
  })

  it('includes api_key and language', async () => {
    const client = new TMDBClient('test-key-123')
    await client.discoverMovies({ sort_by: 'popularity.desc', page: 1 })
    expect(fetchCalls[0]).toContain('api_key=test-key-123')
    expect(fetchCalls[0]).toContain('language=en-US')
  })
})

describe('TMDB Client - discoverSeries URL construction', () => {
  it('includes with_genres and with_original_language for TV', async () => {
    const client = new TMDBClient('test-key')
    await client.discoverSeries({ with_genres: '16', with_original_language: 'ko', sort_by: 'popularity.desc', page: 1 })
    expect(fetchCalls[0]).toContain('with_genres=16')
    expect(fetchCalls[0]).toContain('with_original_language=ko')
  })
})

describe('TMDB Client - response validation', () => {
  it('throws on non-2xx response', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    }))
    const client = new TMDBClient('test-key')
    await expect(client.discoverMovies({ sort_by: 'popularity.desc', page: 1 })).rejects.toThrow()
  })

  it('throws on TMDB error payload', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: false, status_message: 'Invalid API key' }),
    }))
    const client = new TMDBClient('test-key')
    await expect(client.discoverMovies({ sort_by: 'popularity.desc', page: 1 })).rejects.toThrow('Invalid API key')
  })
})

describe('TMDB Client - pagination metadata', () => {
  it('returns page metadata', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        results: [{ id: 1 }],
        page: 2,
        total_pages: 10,
        total_results: 200,
      }),
    }))
    const client = new TMDBClient('test-key')
    const result = await client.discoverMovies({ sort_by: 'popularity.desc', page: 2 })
    expect(result.page).toBe(2)
    expect(result.total_pages).toBe(10)
    expect(result.total_results).toBe(200)
    expect(result.results).toHaveLength(1)
  })
})

describe('TMDB Client - genre normalization', () => {
  it('maps genre IDs to names', async () => {
    const client = new TMDBClient('test-key')
    client.genreMap.set(28, 'Action')
    client.genreMap.set(35, 'Comedy')
    const data = { id: 1, genre_ids: [28, 35] }
    const normalized = client.normalizeMovieData(data)
    expect(normalized.genres).toEqual(['Action', 'Comedy'])
    expect(normalized.genre_ids).toEqual([28, 35])
  })

  it('handles missing genres gracefully', async () => {
    const client = new TMDBClient('test-key')
    const data = { id: 1, genre_ids: [] }
    const normalized = client.normalizeMovieData(data)
    expect(normalized.genres).toEqual([])
  })
})

describe('TMDB Client - API Key or Read Access Token', () => {
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0In0.c2lnbmF0dXJl'

  afterEach(() => vi.restoreAllMocks())

  it('accepts either credential and nothing else', async () => {
    const { isTmdbCredential } = await import('../src/tmdb/client.js')
    expect(isTmdbCredential('0123456789abcdef0123456789abcdef')).toBe(true)
    expect(isTmdbCredential(TOKEN)).toBe(true)
    expect(isTmdbCredential('eyJ.only-two')).toBe(false)
    expect(isTmdbCredential('not-a-key')).toBe(false)
  })

  it('sends a Read Access Token as a Bearer header, never in the URL', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    expect(await TMDBClient.verifyApiKey(TOKEN)).toBe(true)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(String(url)).not.toContain('api_key')
    expect(String(url)).not.toContain(TOKEN)
    expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps sending an API Key as api_key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    await TMDBClient.verifyApiKey('0123456789abcdef0123456789abcdef')
    const [url, init] = fetchSpy.mock.calls[0]
    expect(String(url)).toContain('api_key=0123456789abcdef0123456789abcdef')
    expect(init.headers).toBeUndefined()
  })
})

describe('one TMDB request for the opening of a details page', () => {
  const answers = (bodyFor) => {
    const urls = []
    global.fetch = vi.fn(async (url) => {
      urls.push(String(url))
      const body = bodyFor(String(url))
      return body === null
        ? { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) }
        : { ok: true, status: 200, json: async () => body }
    })
    return urls
  }
  const film = {
    id: 603, title: 'The Matrix', original_language: 'en', runtime: 136,
    images: { logos: [{ file_path: '/logo.png', iso_639_1: 'en', vote_average: 5 }] },
    keywords: { keywords: [] },
    release_dates: { results: [] },
    credits: { cast: [{ id: 1, name: 'Keanu Reeves', character: 'Neo', order: 0 }], crew: [] },
    videos: { results: [] },
    translations: { translations: [{ iso_639_1: 'ta' }] },
    alternative_titles: { titles: [] },
  }

  beforeEach(clearOpenings)
  afterEach(clearOpenings)

  it('a film being opened is fetched once, and every part reads that answer', async () => {
    const urls = answers(() => film)
    const client = new TMDBClient('k')
    client.expectOpening(603, 'movie')
    const [stored, extras, dubClues] = await Promise.all([client.getMovieDetails(603), client.getDetailsExtras(603, 'movie'), client.getMovieDubDetails(603)])
    expect(urls).toHaveLength(1)
    expect(decodeURIComponent(urls[0])).toContain('append_to_response=images,keywords,release_dates,credits,videos,translations,alternative_titles,watch/providers')
    expect(stored).toMatchObject({ tmdb_id: 603, title: 'The Matrix', logo_path: '/logo.png' })
    expect(extras.runtime).toBe('136 min')
    expect(extras.credits.cast[0].name).toBe('Keanu Reeves')
    expect(dubClues.translations.translations).toHaveLength(1)
  })

  it('without an opening each part makes its own smaller request (the worker)', async () => {
    const urls = answers(() => film)
    const client = new TMDBClient('k')
    await client.getMovieDetails(603)
    await client.getDetailsExtras(603, 'movie')
    await client.getMovieDubDetails(603)
    expect(urls).toHaveLength(3)
    expect(urls.every((url) => !decodeURIComponent(url).includes('credits,videos,translations'))).toBe(true)
  })

  it('a series brings its first seasons along; later ones come in a request of their own', async () => {
    const urls = answers((url) => (decodeURIComponent(url).includes('append_to_response=season/13') ? { 'season/13': { season_number: 13, episodes: [{ episode_number: 1 }] } } : {
      id: 7, name: 'Long Show', original_language: 'hi', seasons: [{ season_number: 1 }, { season_number: 13 }],
      'season/1': { season_number: 1, episodes: [{ episode_number: 1 }, { episode_number: 2 }] },
    }))
    const client = new TMDBClient('k')
    client.expectOpening(7, 'tv')
    expect((await client.getSeriesDetails(7)).name).toBe('Long Show')
    expect((await client.getSeasons(7, [1]))[0].episodes).toHaveLength(2)
    expect(urls).toHaveLength(1)
    expect(decodeURIComponent(urls[0])).toContain('season/1,season/2')
    // TMDB allows 20 parts: 9 for the series itself, then its first 11 seasons
    expect(decodeURIComponent(urls[0])).toContain('season/11')
    expect(decodeURIComponent(urls[0])).not.toContain('season/12')
    expect((await client.getSeasons(7, [13]))[0].season_number).toBe(13)
    expect(urls).toHaveLength(2)
  })

  it('a long-running series asks for its later seasons twenty to a request', async () => {
    const seasons = Array.from({ length: 45 }, (_, i) => ({ season_number: i + 1 }))
    const urls = answers((url) => {
      const asked = [...decodeURIComponent(url).matchAll(/season\/(\d+)/g)].map((m) => Number(m[1]))
      return { id: 8, name: 'Daily', seasons, ...Object.fromEntries(asked.map((n) => [`season/${n}`, { season_number: n, episodes: [{ episode_number: 1 }] }])) }
    })
    const client = new TMDBClient('k')
    client.expectOpening(8, 'tv')
    const found = await client.getSeasons(8, seasons.map((s) => s.season_number))
    expect(found.map((season) => season.season_number)).toEqual(seasons.map((s) => s.season_number))
    // the opening (seasons 1-11), then 12-31 and 32-45
    expect(urls).toHaveLength(3)
  })

  it('a title TMDB does not have is asked for once', async () => {
    const urls = answers(() => null)
    const client = new TMDBClient('k')
    client.expectOpening(999, 'movie')
    expect(await client.getMovieDetails(999)).toBeNull()
    expect(await client.getDetailsExtras(999, 'movie')).toBeNull()
    expect(urls).toHaveLength(1)
  })

  it('when the one request fails, each part falls back to its own', async () => {
    let calls = 0
    global.fetch = vi.fn(async () => {
      calls++
      // the opening request is refused (a 400 is not retried); later requests work
      if (calls === 1) return { ok: false, status: 400, statusText: 'Bad Request', json: async () => ({}) }
      return { ok: true, status: 200, json: async () => film }
    })
    const client = new TMDBClient('k')
    client.expectOpening(603, 'movie')
    expect((await client.getMovieDetails(603)).title).toBe('The Matrix')
    expect(calls).toBe(2) // the failed opening request, then the film's own
    // and the failed opening is forgotten: the next part asks for itself too
    expect((await client.getDetailsExtras(603, 'movie')).runtime).toBe('136 min')
    expect(calls).toBe(3)
  })
})
