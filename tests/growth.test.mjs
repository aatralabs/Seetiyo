// Running for more people: client addresses behind proxies, the configure page's security
// headers, a server key that is not a key, removal of stored titles nothing uses, and one job
// at a time for the whole database
import { describe, it, expect, afterAll, afterEach, beforeEach } from 'vitest'
import { inArray, sql } from 'drizzle-orm'
import app from '../src/api/index.js'
import { clientIp, addressKey, trustedProxies } from '../src/api/rate-limit.js'
import { serverTmdbKey } from '../src/tmdb/client.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, dubDetections } from '../src/db/schema.js'
import { pruneUnusedTitles, pruneAfterDays } from '../src/worker/tasks.js'
import { withJobLock } from '../src/worker/job-lock.js'
import { schedulerConfig } from '../src/worker/scheduler.js'
import { VERSION } from '../src/version.js'

describe('client address behind proxies', () => {
  const original = process.env.TRUST_PROXY
  afterEach(() => {
    if (original === undefined) delete process.env.TRUST_PROXY
    else process.env.TRUST_PROXY = original
  })
  const request = (forwarded) => ({ req: { header: (name) => (name === 'x-forwarded-for' ? forwarded : undefined) } })

  it('ignores X-Forwarded-For unless a proxy is trusted', () => {
    process.env.TRUST_PROXY = 'false'
    expect(clientIp(request('1.2.3.4'))).toBe('unknown') // no socket in a test: the header is not used
  })

  it('takes the address the proxy added, not one the client sent', () => {
    process.env.TRUST_PROXY = 'true'
    // the client wrote "9.9.9.9" itself; the proxy appended the address it really saw
    expect(clientIp(request('9.9.9.9, 203.0.113.7'))).toBe('203.0.113.7')
    expect(clientIp(request('203.0.113.7'))).toBe('203.0.113.7')
  })

  it('counts back through several proxies', () => {
    process.env.TRUST_PROXY = '2'
    // client-sent, real client (added by the CDN), CDN (added by our own proxy)
    expect(clientIp(request('9.9.9.9, 203.0.113.7, 198.51.100.1'))).toBe('203.0.113.7')
    // fewer entries than proxies: the first one is all there is
    expect(clientIp(request('203.0.113.7'))).toBe('203.0.113.7')
  })

  it('reads TRUST_PROXY as a number of proxies', () => {
    expect(['true', '1', '2', 'false', '0', '', 'yes', undefined].map((value) => trustedProxies(value))).toEqual([1, 1, 2, 0, 0, 0, 0, 0])
  })

  it('counts an IPv6 household as one client', () => {
    expect(addressKey('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd:12::/64')
    expect(addressKey('2001:db8:abcd:12::9')).toBe('2001:db8:abcd:12::/64')
    expect(addressKey('2001:db8:abcd:13::9')).not.toBe(addressKey('2001:db8:abcd:12::9'))
    expect(addressKey('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(addressKey('203.0.113.7')).toBe('203.0.113.7')
    expect(addressKey('')).toBe('unknown')
  })
})

describe('security headers', () => {
  it('the configure page runs its own script only and cannot be framed', async () => {
    const res = await app.request('/configure')
    expect(res.status).toBe(200)
    const policy = res.headers.get('content-security-policy')
    expect(policy).toContain("script-src 'self'")
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain("connect-src 'self'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).not.toContain("script-src 'unsafe-inline'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    const html = await res.text()
    // the header's script every page has, the page's own script files, and its settings as data
    // that never runs
    const scripts = html.match(/<script[^>]*>/g)
    expect(scripts).toHaveLength(5)
    expect(scripts[0]).toMatch(/^<script src="\/pages\/header\.js\?v=[A-Za-z0-9_-]{10}" defer>$/)
    expect(scripts[1]).toMatch(/^<script src="\/configure\/words\.js\?v=[A-Za-z0-9_-]{10}" defer>$/)
    expect(scripts[2]).toMatch(/^<script src="\/configure\/codes\.js\?v=[A-Za-z0-9_-]{10}" defer>$/)
    expect(scripts[3]).toMatch(/^<script src="\/configure\/page\.js\?v=[A-Za-z0-9_-]{10}" defer>$/)
    expect(scripts[4]).toBe('<script type="application/json" id="setup-data">')
  })

  it('every answer says its content type is final', async () => {
    for (const path of ['/manifest.json', '/health', '/configure', '/no/such/route']) {
      expect((await app.request(path)).headers.get('x-content-type-options'), path).toBe('nosniff')
    }
  })

  it('the version comes from package.json', async () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/)
    expect((await (await app.request('/manifest.json')).json()).version).toBe(VERSION)
    expect((await (await app.request('/', { headers: { accept: 'application/json' } })).json()).version).toBe(VERSION)
  })
})

describe("the server's own TMDB key", () => {
  it('a placeholder or a sentence is not a key', () => {
    expect(serverTmdbKey('your_tmdb_api_key_here')).toBeNull()
    expect(serverTmdbKey('')).toBeNull()
    expect(serverTmdbKey(undefined)).toBeNull()
    expect(serverTmdbKey(' 0123456789abcdef0123456789abcdef ')).toBe('0123456789abcdef0123456789abcdef')
  })

  it('the scheduler stays off without a usable key', () => {
    expect(schedulerConfig({ TMDB_API_KEY: 'your_tmdb_api_key_here' }).enabled).toBe(false)
    expect(schedulerConfig({}).enabled).toBe(false)
    expect(schedulerConfig({ TMDB_API_KEY: '0123456789abcdef0123456789abcdef' }).enabled).toBe(true)
  })
})

describe('stored titles nothing uses', () => {
  const ids = {
    unused: 'movie_tmdb_996001', tamil: 'movie_tmdb_996002', inRow: 'movie_tmdb_996003',
    recent: 'movie_tmdb_996004', likelyDub: 'movie_tmdb_996005',
  }
  const all = Object.values(ids)
  const cleanup = async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, all))
    await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, all))
    await db.delete(dubDetections).where(inArray(dubDetections.id, all))
    await db.delete(titles).where(inArray(titles.id, all))
  }
  beforeEach(cleanup)
  afterAll(cleanup)

  it('only a foreign title that is old, in no row and not a likely dub is removed', async () => {
    const old = sql`now() - interval '200 days'`
    const film = (id, extra = {}) => ({ id, tmdb_id: Number(id.split('_').pop()), title: id, media_type: 'movie', tmdb_language: 'ko', updated_at: old, ...extra })
    await db.insert(titles).values([
      film(ids.unused),
      film(ids.tamil, { tmdb_language: 'ta' }),
      film(ids.inRow),
      film(ids.recent, { updated_at: sql`now()` }),
      film(ids.likelyDub),
    ])
    await db.insert(catalogResults).values({ id: 'prune_in_row', catalog_id: 'ta_latest', title_id: ids.inRow, position: 999 })
    const detection = (id, score) => ({ id, tmdb_id: Number(id.split('_').pop()), media_type: 'movie', score, signals: {}, model_version: 'test' })
    await db.insert(dubDetections).values([detection(ids.likelyDub, 0.99), detection(ids.unused, 0.01)])

    expect(await pruneUnusedTitles({ days: 0 })).toBe(0) // off
    expect(await pruneUnusedTitles({ days: 90 })).toBe(1)

    const left = (await db.select({ id: titles.id }).from(titles).where(inArray(titles.id, all))).map((row) => row.id).sort()
    expect(left).toEqual([ids.tamil, ids.inRow, ids.recent, ids.likelyDub].sort())
    // its dub check is kept, so the title is not checked from scratch when opened again
    expect(await db.select().from(dubDetections).where(inArray(dubDetections.id, [ids.unused]))).toHaveLength(1)
  })

  it('reads PRUNE_UNUSED_DAYS', () => {
    expect(pruneAfterDays({})).toBe(90)
    expect(pruneAfterDays({ PRUNE_UNUSED_DAYS: '30' })).toBe(30)
    expect(pruneAfterDays({ PRUNE_UNUSED_DAYS: '0' })).toBe(0)
    expect(pruneAfterDays({ PRUNE_UNUSED_DAYS: 'off' })).toBe(0)
    expect(pruneAfterDays({ PRUNE_UNUSED_DAYS: 'soon' })).toBe(90)
  })
})

describe('one job at a time for the whole database', () => {
  it('a second job is refused while the first runs, and allowed after it', async () => {
    let release
    const first = withJobLock(() => new Promise((resolve) => { release = () => resolve('done') }))
    // wait until the first job holds the lock
    for (let i = 0; i < 50 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await withJobLock(async () => 'second')).toEqual({ ran: false })
    release()
    expect(await first).toEqual({ ran: true, value: 'done' })
    expect(await withJobLock(async () => 'third')).toEqual({ ran: true, value: 'third' })
  })

  it('a job that fails still frees the lock', async () => {
    await expect(withJobLock(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await withJobLock(async () => 'next')).toEqual({ ran: true, value: 'next' })
  })
})
