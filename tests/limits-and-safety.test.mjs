// Limits and safety: rate limits, request limits, health check, manifest caching, TMDB
// timeouts and retries, bounded and negative caching, schema constraints
import { renderProblemPage } from '../src/api/problem-page.js'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, like } from 'drizzle-orm'
import app, { rateLimiters, clearManifestCache } from '../src/api/index.js'
import { createRateLimiter, rateLimitingDisabled } from '../src/api/rate-limit.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, attemptCounts } from '../src/db/schema.js'
import { createSharedRateLimiter } from '../src/api/shared-limits.js'
import TMDBService, { titleCache } from '../src/tmdb/service.js'
import { TMDBClient } from '../src/tmdb/client.js'


async function cleanup() {
  await db.delete(catalogResults)
  await db.delete(languageClassifications)
  await db.delete(titles)
}

async function insertTitle(tmdbId, mediaType = 'movie') {
  const id = `${mediaType}_tmdb_${tmdbId}`
  await db.insert(titles).values({ id, tmdb_id: tmdbId, title: `Title ${tmdbId}`, media_type: mediaType })
  return id
}

async function enableRateLimits() {
  process.env.RATE_LIMIT_DISABLED = 'false'
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
}

beforeEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
})

afterEach(async () => {
  process.env.RATE_LIMIT_DISABLED = 'true'
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
})

afterAll(cleanup)

describe('rate limiter', () => {
  it('can be switched off only in the tests: a running server ignores RATE_LIMIT_DISABLED', () => {
    expect(rateLimitingDisabled({ VITEST: 'true', RATE_LIMIT_DISABLED: 'true' })).toBe(true)
    expect(rateLimitingDisabled({ RATE_LIMIT_DISABLED: 'true' })).toBe(false)
    expect(rateLimitingDisabled({ VITEST: 'true' })).toBe(false)
  })

  it('allows up to the limit per key, then reports retry-after', () => {
    const limiter = createRateLimiter({ name: 't', limit: 2, windowMs: 60_000 })
    expect(limiter.take('a').allowed).toBe(true)
    expect(limiter.take('a').allowed).toBe(true)
    const third = limiter.take('a')
    expect(third.allowed).toBe(false)
    expect(third.retryAfterSec).toBeGreaterThan(0)
    expect(limiter.take('b').allowed).toBe(true) // keys are independent
  })

  it('stays bounded when many distinct keys arrive', () => {
    const limiter = createRateLimiter({ name: 't', limit: 1, windowMs: 60_000, maxKeys: 100 })
    for (let i = 0; i < 1000; i++) limiter.take(`k${i}`)
    // Oldest keys were evicted, so an early key starts a fresh window
    expect(limiter.take('k0').allowed).toBe(true)
  })
})

describe('limits counted in the database', () => {
  const limiter = createSharedRateLimiter({ name: 'testShared', limit: 2, windowMs: 60_000 })
  afterAll(() => limiter.reset())

  it('counts by address without storing the address', async () => {
    await limiter.reset()
    expect((await limiter.take('testShared:203.0.113.7')).allowed).toBe(true)
    expect((await limiter.take('testShared:203.0.113.7')).allowed).toBe(true)
    expect((await limiter.take('testShared:203.0.113.7')).allowed).toBe(false)
    expect(await limiter.exhausted('testShared:203.0.113.7')).toBeGreaterThan(0)
    // another address has its own count
    expect(await limiter.exhausted('testShared:198.51.100.1')).toBe(0)
    const rows = await db.select({ key: attemptCounts.key }).from(attemptCounts).where(like(attemptCounts.key, 'testShared:%'))
    expect(rows).toHaveLength(1)
    expect(rows[0].key).not.toContain('203.0.113')
    expect(rows[0].key).toMatch(/^testShared:[\w-]{32}$/)
  })

  it('counts a burst of guesses sent at once: no more than the limit get through', async () => {
    await limiter.reset()
    const tries = await Promise.all(Array.from({ length: 12 }, () => limiter.take('testShared:burst')))
    expect(tries.filter((t) => t.allowed)).toHaveLength(2)
  })

  it('gives back a guess that was right', async () => {
    await limiter.reset()
    for (let i = 0; i < 5; i++) {
      expect((await limiter.take('testShared:right')).allowed).toBe(true)
      await limiter.giveBack('testShared:right')
    }
    expect((await limiter.take('testShared:right')).allowed).toBe(true)
    expect((await limiter.take('testShared:right')).allowed).toBe(true)
    expect((await limiter.take('testShared:right')).allowed).toBe(false)
  })
})

describe('meta cache-fill limits', () => {
  it('limits TMDB lookups for titles missing from the database', async () => {
    await enableRateLimits()
    const spy = vi.spyOn(TMDBService, 'getTitleByTmdbId').mockResolvedValue(null)
    const statuses = []
    for (let i = 0; i < 31; i++) {
      statuses.push((await app.request(`/meta/movie/tmdb:${880000 + i}.json`)).status)
    }
    // TMDB doesn't know them: 404, each one a lookup that counts
    expect(statuses.slice(0, 30).every(s => s === 404)).toBe(true)
    expect(statuses[30]).toBe(429)
    expect(spy).toHaveBeenCalledTimes(30)
  })

  it('does not count titles served from the database', async () => {
    await enableRateLimits()
    await insertTitle(7101)
    const spy = vi.spyOn(TMDBService, 'getTitleByTmdbId')
    for (let i = 0; i < 40; i++) {
      expect((await app.request('/meta/movie/tmdb:7101.json')).status).toBe(200)
    }
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('errors, health and manifest', () => {
  it('unknown routes return JSON 404', async () => {
    const res = await app.request('/no/such/route')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('an unknown address opened in a browser shows a page, without the address; under /api it stays JSON', async () => {
    const headers = { accept: 'text/html,application/xhtml+xml' }
    const res = await app.request('/no/such/route', { headers })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    const html = await res.text()
    expect(html).toContain('<title>Page not found - Seetiyo</title>')
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(html).toContain('href="/help">Open Help</a>')
    expect(html).not.toContain('no/such/route')
    expect(await (await app.request('/api/no-such', { headers })).json()).toEqual({ error: 'Not found' })
  })

  it('a person over the limit gets the page that says wait, an app the JSON; below it, the page asked for with its own headers', async () => {
    await enableRateLimits()
    const headers = { accept: 'text/html' }
    const page = await app.request('/help', { headers })
    expect(page.status).toBe(200)
    expect(page.headers.get('cache-control')).toBe('private, no-cache')
    vi.spyOn(rateLimiters.global, 'take').mockReturnValue({ allowed: false, retryAfterSec: 30 })
    const busy = await app.request('/help', { headers })
    expect(busy.status).toBe(429)
    expect(busy.headers.get('cache-control')).toBe('no-store')
    expect(await busy.text()).toContain('Wait a minute, then load this page again.')
    const toApp = await app.request('/manifest.json')
    expect(toApp.status).toBe(429)
    expect(toApp.headers.get('content-type')).toContain('application/json')
  })

  it('a page that cannot be made says so to a person, with the right status and no detail', () => {
    const parts = { attribution: 'TMDB', assets: { css: '/x.css' } }
    const failed = renderProblemPage('failed', parts)
    expect(failed.status).toBe(500)
    expect(failed.html).toContain('href="/status">See the server status</a>')
    const busy = renderProblemPage('busy', parts)
    expect(busy.status).toBe(429)
    expect(busy.html).toContain('Wait a minute, then load this page again.')
    expect(busy.html).not.toContain('lost-ways')
  })

  it('/health reports database status', async () => {
    const res = await app.request('/health')
    expect(res.status).toBe(200)
    expect((await res.json()).database).toBe('ok')
  })

  it('/health says so when the database takes the question and never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(db, 'execute').mockReturnValue(new Promise(() => {}))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const asked = app.request('/health')
      await vi.advanceTimersByTimeAsync(5000)
      const res = await asked
      expect(res.status).toBe(503)
      expect((await res.json()).database).toBe('unavailable')
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('manifest advertises the configuration page, without requiring it', async () => {
    const { behaviorHints } = await (await app.request('/manifest.json')).json()
    expect(behaviorHints).toEqual({ configurable: true, configurationRequired: false })
  })

  it('the old operations and search routes are gone', async () => {
    for (const path of ['/refresh/status', '/search?q=x', '/search/x', '/title/1/language', '/api/v1/catalogs']) {
      expect((await app.request(path)).status, path).toBe(404)
    }
    expect((await app.request('/catalogs/init', { method: 'POST' })).status).toBe(404)
  })

  it('manifest is cached for a short while', async () => {
    process.env.HIDE_EMPTY_CATALOGS = 'true'
    clearManifestCache()
    const ids = async () => (await (await app.request('/manifest.json')).json()).catalogs.map((c) => c.id)
    try {
      expect(await ids()).not.toContain('ta_latest') // no titles yet
      const id = await insertTitle(990301)
      await db.insert(catalogResults).values({ id: 'cache_test', catalog_id: 'ta_latest', title_id: id, position: 1 })
      expect(await ids()).not.toContain('ta_latest') // served from cache
      clearManifestCache()
      expect(await ids()).toContain('ta_latest')
    } finally {
      process.env.HIDE_EMPTY_CATALOGS = 'false'
      clearManifestCache()
    }
  })
})

describe('TMDB client network policy', () => {
  const originalFetch = global.fetch
  afterEach(() => { global.fetch = originalFetch })

  it('retries 429 responses, honouring Retry-After', async () => {
    let calls = 0
    global.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return { ok: false, status: 429, statusText: 'Too Many Requests', headers: new Headers({ 'retry-after': '0.05' }) }
      return { ok: true, status: 200, json: async () => ({ results: [{ id: 1 }], page: 1, total_pages: 1, total_results: 1 }) }
    })
    const result = await new TMDBClient('k').discoverMovies({})
    expect(calls).toBe(2)
    expect(result.results).toHaveLength(1)
  })

  it('lets go of a failed answer before trying again (its body is never read)', async () => {
    const failed = new Response('busy', { status: 503, headers: { 'retry-after': '0.01' } })
    global.fetch = vi.fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(Response.json({ results: [], page: 1, total_pages: 1, total_results: 0 }))
    await new TMDBClient('k').discoverMovies({})
    expect(global.fetch).toHaveBeenCalledTimes(2)
    // a cancelled body is used up: it can no longer be read
    expect(failed.bodyUsed || failed.body.locked).toBe(true)
    await expect(failed.text()).rejects.toThrow()
  })

  it('passes a timeout signal and keeps the API key out of error messages', async () => {
    let signal
    global.fetch = vi.fn(async (url, options) => {
      signal = options?.signal
      throw new TypeError('fetch failed')
    })
    const error = await new TMDBClient('secret-key').discoverMovies({}).catch(e => e)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(global.fetch).toHaveBeenCalledTimes(3) // first try + 2 retries
    expect(error.message).toContain('TMDB request failed')
    expect(error.message).not.toContain('secret-key')
  })
})

describe('title cache', () => {
  it('is bounded (least recently used entries are evicted)', async () => {
    titleCache.clear()
    for (let i = 0; i < 2100; i++) await titleCache.set(`k${i}`, i)
    expect(titleCache.entries.size).toBe(2000)
    expect(await titleCache.get('k0')).toBeNull()
    expect(await titleCache.get('k2099')).toBe(2099)
    titleCache.clear()
  })

  it('remembers titles TMDB does not have, so repeat lookups skip TMDB', async () => {
    titleCache.clear()
    const sync = vi.spyOn(TMDBService, 'syncTitle').mockResolvedValue(null)
    expect(await TMDBService.getTitleByTmdbId(999999991, 'movie')).toBeNull()
    expect(await TMDBService.getTitleByTmdbId(999999991, 'movie')).toBeNull()
    expect(sync).toHaveBeenCalledTimes(1)
    titleCache.clear()
  })

  it('concurrent lookups for the same title share one TMDB sync', async () => {
    titleCache.clear()
    const sync = vi.spyOn(TMDBService, 'syncTitle').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return { id: 'movie_tmdb_999999992' }
    })
    await Promise.all([1, 2, 3].map(() => TMDBService.getTitleByTmdbId(999999992, 'movie')))
    expect(sync).toHaveBeenCalledTimes(1)
    titleCache.clear()
  })
})

describe('schema constraints', () => {
  it('rejects classifications and catalog results for titles that do not exist', async () => {
    await expect(db.insert(languageClassifications).values({
      id: 'orphan-classification', title_id: 'movie_tmdb_0', tamil_audio: 'original',
    })).rejects.toThrow()
    await expect(db.insert(catalogResults).values({
      id: 'orphan-result', catalog_id: 'ta_latest', title_id: 'movie_tmdb_0', position: 1,
    })).rejects.toThrow()
  })

  it('deleting a title removes its classification and results', async () => {
    const titleId = await insertTitle(7201)
    await db.insert(languageClassifications).values({ id: `${titleId}-c`, title_id: titleId, tamil_audio: 'original' })
    await db.insert(catalogResults).values({ id: `r-${titleId}`, catalog_id: 'ta_latest', title_id: titleId, position: 1 })
    await db.delete(titles).where(eq(titles.id, titleId))
    expect(await db.select().from(languageClassifications).where(eq(languageClassifications.title_id, titleId))).toHaveLength(0)
    expect(await db.select().from(catalogResults).where(eq(catalogResults.title_id, titleId))).toHaveLength(0)
  })
})
