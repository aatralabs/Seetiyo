// On Cloudflare the cache in front of the Worker keeps rows for hours and clears, by tag, what
// changed: after the rows were rebuilt or titles stored, after a remake lookup (details pages
// only), and when the date changes in UTC or in India (src/worker/edge-cache.js)
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { cacheClears, catalogResults, refreshQueue, titles } from '../src/db/schema.js'
import { clearEdgeCacheIfDue, dueClear, EDGE_CHECK_CRON, isEdgeCheck, answerEdgeCheck, checkEdgeCacheThroughSelf } from '../src/worker/edge-cache.js'
import { EDGE_TAGS } from '../src/worker/edge-tags.js'

const at = (iso) => new Date(iso)
const cleared = (iso) => ({ cleared_at: at(iso), utc_day: iso.slice(0, 10), india_day: new Date(Date.parse(iso) + 5.5 * 3600000).toISOString().slice(0, 10) })
const CHANGED = ['rows', 'details', 'collections']
const none = { rows: null, details: null }

describe('what is cleared, and when', () => {
  it('everything the first time', () => {
    expect(dueClear(null, none, at('2026-12-13T11:30:00Z'))).toEqual({ tags: [...CHANGED, 'india-date'], reasons: ['not cleared before'] })
  })

  it('nothing when nothing changed since the last clear', () => {
    expect(dueClear(cleared('2026-12-13T10:30:00Z'), { rows: at('2026-12-13T10:00:00Z'), details: at('2026-12-13T09:00:00Z') }, at('2026-12-13T11:30:00Z')).tags).toEqual([])
  })

  it('rows, details pages and collections after the rows or titles changed; details pages alone after a remake lookup', () => {
    const last = cleared('2026-12-13T10:30:00Z')
    expect(dueClear(last, { rows: at('2026-12-13T11:05:00Z'), details: null }, at('2026-12-13T11:30:00Z'))).toEqual({ tags: CHANGED, reasons: ['the rows or titles changed'] })
    expect(dueClear(last, { rows: null, details: at('2026-12-13T11:05:00Z') }, at('2026-12-13T11:30:00Z'))).toEqual({ tags: ['details'], reasons: ['remakes were looked up'] })
  })

  it('the birthday rows alone at midnight in India, and the rest too at midnight UTC', () => {
    // 18:30 UTC is midnight in India
    expect(dueClear(cleared('2026-12-13T17:30:00.000Z'), none, at('2026-12-13T18:30:00Z'))).toEqual({ tags: ['india-date'], reasons: ['a new day in India'] })
    expect(dueClear(cleared('2026-12-13T23:30:00.000Z'), none, at('2026-12-14T00:30:00Z'))).toEqual({ tags: CHANGED, reasons: ['a new day (UTC)'] })
  })

  it('is checked every hour, at half past, and the tags are the ones answers carry', () => {
    expect(EDGE_CHECK_CRON).toBe('30 * * * *')
    expect(Object.values(EDGE_TAGS).sort()).toEqual(['collections', 'details', 'india-date', 'manifest', 'rows'])
  })
})

describe('clearing the cache', () => {
  const KIND = 'edge-cache-test'
  const TITLE = 'movie_tmdb_998301'
  const ROW = 'edge-cache-test-row'
  const cleanup = async () => {
    await db.delete(cacheClears)
    await db.delete(refreshQueue).where(inArray(refreshQueue.kind, [KIND, 'remakes']))
    await db.delete(titles).where(eq(titles.id, TITLE))
  }
  // runs and rebuilds later than any other in the test database
  const run = (kind, status, completedAt) => db.insert(refreshQueue).values({ id: kind, kind, status, completed_at: completedAt })
    .onConflictDoUpdate({ target: refreshQueue.kind, set: { status, completed_at: completedAt } })
  const rebuild = async (fetchedAt) => {
    await db.insert(titles).values({ id: TITLE, tmdb_id: 998301, title: 'Row', media_type: 'movie', tmdb_language: 'ta' }).onConflictDoNothing()
    await db.delete(catalogResults).where(eq(catalogResults.catalog_id, ROW))
    await db.insert(catalogResults).values({ id: `${ROW}:1`, catalog_id: ROW, title_id: TITLE, position: 0, fetched_at: fetchedAt })
  }
  const quiet = { log() {} }
  const ok = () => vi.fn(async () => ({ success: true, errors: [] }))
  beforeEach(cleanup)
  afterAll(async () => {
    await db.delete(catalogResults).where(eq(catalogResults.catalog_id, ROW))
    await cleanup()
  })

  it('clears by tag when due, once, again after a rebuild that ends after a step was recorded, never after a failed run', async () => {
    const purge = ok()
    expect((await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T10:30:00Z'), log: quiet })).reasons).toEqual(['not cleared before'])
    expect(purge).toHaveBeenLastCalledWith({ tags: [...CHANGED, 'india-date'] })
    expect(await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T11:30:00Z'), log: quiet })).toBeNull()

    await run(KIND, 'failed', at('2099-01-01T11:40:00Z'))
    expect(await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T12:30:00Z'), log: quiet })).toBeNull()

    // a step of the sync is recorded, the check clears; the rows are rebuilt after that
    await run(KIND, 'completed', at('2099-01-01T12:45:00Z'))
    expect((await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T13:30:00Z'), log: quiet })).tags).toEqual(CHANGED)
    await rebuild(at('2099-01-01T13:50:00Z'))
    expect((await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T14:30:00Z'), log: quiet })).reasons).toEqual(['the rows or titles changed'])
    expect(await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T15:30:00Z'), log: quiet })).toBeNull()

    await run('remakes', 'partial', at('2099-01-01T15:40:00Z'))
    expect((await clearEdgeCacheIfDue({ purge, now: at('2099-01-01T16:30:00Z'), log: quiet })).tags).toEqual(['details'])
    expect(purge).toHaveBeenCalledTimes(4)
  })

  it('throws when the cache was not cleared, and tries again at the next check', async () => {
    const now = at('2099-01-02T10:30:00Z')
    await expect(clearEdgeCacheIfDue({ purge: async () => ({ success: false, errors: [{ message: 'rate limited' }] }), now, log: quiet }))
      .rejects.toThrow('The cache was not cleared (not cleared before): rate limited')
    await expect(clearEdgeCacheIfDue({ purge: async () => { throw new Error('network') }, now, log: quiet }))
      .rejects.toThrow('network')
    // an answer without success is not taken for one
    await expect(clearEdgeCacheIfDue({ purge: async () => undefined, now, log: quiet }))
      .rejects.toThrow('The cache was not cleared (not cleared before): Cloudflare answered nothing')
    await expect(clearEdgeCacheIfDue({ purge: async () => ({}), now, log: quiet }))
      .rejects.toThrow('Cloudflare answered {}')
    const purge = ok()
    expect((await clearEdgeCacheIfDue({ purge, now: at('2099-01-02T11:30:00Z'), log: quiet })).reasons).toEqual(['not cleared before'])
  })
})

// Cloudflare clears nothing when the clear is made in a Cron Trigger, so the trigger asks the
// Worker itself, through a request with a header only the Worker can make (from its TMDB key)
describe('the hourly check runs in a request the Worker sends itself', () => {
  const KEY = '0123456789abcdef0123456789abcdef'
  // ctx.exports.default as Cloudflare gives it: a request to the Worker itself
  const selfOf = (handle) => ({ exports: { default: { fetch: async (url, init) => handle(new Request(url, init)) } } })
  const markOf = async () => {
    let sent
    await checkEdgeCacheThroughSelf(selfOf(async (request) => { sent = request; return answerEdgeCheck(async () => null) }), KEY)
    return sent
  }

  it('only a request with the Worker\u2019s own header is the check', async () => {
    const own = await markOf()
    expect(isEdgeCheck(own, KEY)).toBe(true)
    // not with another key, nor without one, nor a request without the header or with another value
    expect(isEdgeCheck(own, 'another key')).toBe(false)
    expect(isEdgeCheck(own, undefined)).toBe(false)
    expect(isEdgeCheck(new Request('https://x/edge-check'), KEY)).toBe(false)
    const name = [...own.headers.keys()].find((header) => header.includes('edge-check'))
    expect(isEdgeCheck(new Request('https://x/edge-check', { headers: { [name]: 'x'.repeat(64) } }), KEY)).toBe(false)
    expect(isEdgeCheck(new Request('https://x/edge-check', { headers: { [name]: 'short' } }), KEY)).toBe(false)
    // only GET /edge-check, whatever the header
    const withMark = (url, method = 'GET') => new Request(url, { method, headers: own.headers })
    expect(isEdgeCheck(withMark('https://x/edge-check'), KEY)).toBe(true)
    expect(isEdgeCheck(withMark('https://x/catalog/movie/ta_classics.json'), KEY)).toBe(false)
    expect(isEdgeCheck(withMark('https://x/edge-check/more'), KEY)).toBe(false)
    expect(isEdgeCheck(withMark('https://x/edge-check', 'POST'), KEY)).toBe(false)
    // the key itself is never sent
    expect([...own.headers.values()].join(' ')).not.toContain(KEY)
  })

  it('sends the check and gives back what was cleared', async () => {
    const seen = []
    const ctx = selfOf(async (request) => {
      seen.push(isEdgeCheck(request, KEY))
      return answerEdgeCheck(async () => ({ tags: ['rows'], reasons: ['the rows or titles changed'] }))
    })
    expect(await checkEdgeCacheThroughSelf(ctx, KEY)).toEqual({ tags: ['rows'], reasons: ['the rows or titles changed'] })
    expect(seen).toEqual([true])
  })

  it('answers without being kept anywhere, and gives nothing when nothing was due', async () => {
    const response = await answerEdgeCheck(async () => null)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ cleared: null })
    expect(await checkEdgeCacheThroughSelf(selfOf(async () => answerEdgeCheck(async () => null)), KEY)).toBeNull()
  })

  it('throws when the check failed, so the Cron Trigger run shows as failed with the reason', async () => {
    const failing = selfOf(async () => answerEdgeCheck(async () => { throw new Error('The cache was not cleared (not cleared before): rate limited') }))
    await expect(checkEdgeCacheThroughSelf(failing, KEY)).rejects.toThrow('The cache was not cleared (not cleared before): rate limited')
    // a request that did not reach the check (the app answered it instead)
    await expect(checkEdgeCacheThroughSelf(selfOf(async () => new Response('{"error":"Not found"}', { status: 404 })), KEY)).rejects.toThrow('Not found')
    await expect(checkEdgeCacheThroughSelf(selfOf(async () => new Response('oops', { status: 502 })), KEY)).rejects.toThrow('The cache check failed (502)')
  })

  it('throws when the Worker cannot send itself a request, or has no TMDB key', async () => {
    await expect(checkEdgeCacheThroughSelf({}, KEY)).rejects.toThrow(/cannot send itself a request/)
    await expect(checkEdgeCacheThroughSelf(selfOf(async () => answerEdgeCheck(async () => null)), '')).rejects.toThrow(/TMDB_API_KEY is not set/)
  })
})
