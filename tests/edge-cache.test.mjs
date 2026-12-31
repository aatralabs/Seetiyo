// The cache in front of the app on Cloudflare (Workers Cache): which answers
// it may keep and for how long, that it never keeps one that says nothing, and that a save or a
// delete clears what it keeps for that link (src/api/index.js, src/config/saved-links.js)
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import app, { clearManifestCache, rateLimiters } from '../src/api/index.js'
import { db } from '../src/db/index.js'
import { savedLinks, titles } from '../src/db/schema.js'
import { sealConfig, normalizeConfig } from '../src/config/user-config.js'
import { readSavedLink } from '../src/config/saved-links.js'
import { setRuntime } from '../src/runtime.js'
import { getConfigSecret } from '../src/config/secret.js'

const EDGE = 'cloudflare-cdn-cache-control'
const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const purged = vi.fn(async () => {})

async function make(settings) {
  const res = await post('/api/config', { settings })
  const body = await res.json()
  expect(res.status, body.error).toBe(200)
  const [row] = await db.select({ collectionsId: savedLinks.collections_id }).from(savedLinks).where(eq(savedLinks.id, body.link))
  return { ...body, collectionsId: row.collectionsId }
}

const onCloudflare = () => setRuntime({ edgeCache: true, purgeCached: purged })
const onNode = () => setRuntime({ edgeCache: false, purgeCached: async () => {} })


afterEach(async () => {
  onNode()
  purged.mockReset()
  purged.mockImplementation(async () => {})
  vi.restoreAllMocks()
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
  clearManifestCache()
})

afterAll(async () => {
  await db.delete(savedLinks)
})

describe('on Cloudflare', () => {
  it('keeps good rows, details pages and manifests at the edge, and the apps see the same rules as before', async () => {
    onCloudflare()
    const row = await app.request('/catalog/movie/ta_latest.json')
    expect(row.status).toBe(200)
    expect(row.headers.get('cache-control')).toBe('public, max-age=120')
    // six hours: cleared within the hour after an update or a new day (src/worker/edge-cache.js)
    expect(row.headers.get(EDGE)).toBe('public, max-age=21600, stale-while-revalidate=86400, stale-if-error=86400')
    // tagged, so that what changed can be cleared alone (src/worker/edge-cache.js)
    expect(row.headers.get('cache-tag')).toBe('rows')
    expect((await app.request('/catalog/movie/ta_browse_birthday_movies.json')).headers.get('cache-tag')).toBe('rows,india-date')
    const manifest = await app.request('/manifest.json')
    expect(manifest.headers.get('cache-control')).toBe('public, max-age=300')
    expect(manifest.headers.get(EDGE)).toMatch(/^public, max-age=3600,/)
    expect(manifest.headers.get('cache-tag')).toBe('manifest')

    const made = await make({ rows: ['ta_latest'] })
    const base = `/s1.${made.link}`
    const userManifest = await app.request(`${base}/manifest.json`)
    expect(userManifest.headers.get('cache-control')).toBe('no-cache')
    expect(userManifest.headers.get(EDGE)).toMatch(/^public, max-age=3600,/)
    const userRow = await app.request(`${base}/catalog/movie/ta_latest.json`)
    expect(userRow.headers.get('cache-control')).toBe('private, max-age=120')
    expect(userRow.headers.get(EDGE)).toMatch(/^public, max-age=21600,/)
    const collections = await app.request(`/collections/${made.collectionsId}.json`)
    expect(collections.status).toBe(200)
    expect(collections.headers.get('cache-control')).toBe('no-cache')
    expect(collections.headers.get(EDGE)).toMatch(/^public, max-age=21600,/)
    expect(collections.headers.get('cache-tag')).toBe('collections')
    expect(userRow.headers.get('cache-tag')).toBe('rows')
  })

  it('tags a details page as one', async () => {
    onCloudflare()
    const id = 'movie_tmdb_998401'
    await db.insert(titles).values({ id, tmdb_id: 998401, title: 'Tagged', media_type: 'movie', tmdb_language: 'ta' }).onConflictDoNothing()
    try {
      const res = await app.request('/meta/movie/tmdb:998401.json')
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-tag')).toBe('details')
    } finally {
      await db.delete(titles).where(eq(titles.id, id))
    }
  })

  it('never keeps a failure, a page or an answer that says nothing about caching', async () => {
    onCloudflare()
    const missing = await app.request('/meta/movie/not-an-id.json')
    expect(missing.ok).toBe(false)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(missing.headers.has(EDGE)).toBe(false)
    expect(missing.headers.has('cache-tag')).toBe(false)
    // as a browser asks for them: home, help and status may stay in that browser, for its Back
    // button, and nowhere else
    const pages = { '/': 'private, no-cache', '/new': 'private, no-cache', '/dub-check': 'private, no-cache', '/help': 'private, no-cache', '/status': 'private, no-cache', '/configure': 'no-store', '/collections': 'no-store', '/link': 'no-store', '/no/such/page': 'no-store', '/api/status': 'no-store' }
    for (const [path, keep] of Object.entries(pages)) {
      const res = await app.request(path, { headers: { accept: 'text/html' } })
      expect(res.headers.get('cache-control'), path).toBe(keep)
      expect(res.headers.has(EDGE), path).toBe(false)
      expect(res.headers.has('cache-tag'), path).toBe(false)
    }
  })

  it('clears what the edge keeps for a link when its owner saves or deletes it, and the save stands if that fails', async () => {
    onCloudflare()
    const made = await make({ rows: ['ta_latest'] })
    const paths = [`/s1.${made.link}/`, `/collections/${made.collectionsId}.json`]
    const saved = await post('/api/config/saved/save', { link: made.link, code: made.edit_code, settings: { rows: ['ta_classics'] } })
    expect(saved.status).toBe(200)
    expect(purged).toHaveBeenCalledWith(paths)

    purged.mockReset()
    purged.mockRejectedValue(new Error('Too many purge requests'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const again = await post('/api/config/saved/save', { link: made.link, code: made.edit_code, settings: { rows: ['ta_latest'] } })
    expect(again.status).toBe(200)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not cleared'))
    expect((await readSavedLink(made.link, { latest: true })).config.rows.map((row) => row.id)).toEqual(['ta_latest'])

    purged.mockReset()
    purged.mockImplementation(async () => {})
    expect((await post('/api/config/saved/delete', { link: made.link, code: made.edit_code })).status).toBe(200)
    expect(purged).toHaveBeenCalledWith(paths)
  })

  it('reads a link\'s settings as last saved on every request, never from memory', async () => {
    onCloudflare()
    const made = await make({ rows: ['ta_latest'] })
    const base = `/s1.${made.link}`
    const rowsOf = async () => (await (await app.request(`${base}/manifest.json`)).json()).catalogs.map((catalog) => catalog.id)
    expect(await rowsOf()).toContain('ta_latest')
    // changed behind the server's back, as another copy of the Worker would have saved it
    const sealed = sealConfig(normalizeConfig({ rows: ['ta_classics'] }), await getConfigSecret())
    await db.update(savedLinks).set({ settings: sealed }).where(eq(savedLinks.id, made.link))
    // at once: an old answer made now would be kept at the edge for hours
    const after = await rowsOf()
    expect(after).toContain('ta_classics')
    expect(after).not.toContain('ta_latest')
  })
})

describe('on a Node server', () => {
  it('sends no edge header and leaves answers without caching rules as they were', async () => {
    const row = await app.request('/catalog/movie/ta_latest.json')
    expect(row.headers.get('cache-control')).toBe('public, max-age=120')
    expect(row.headers.has(EDGE)).toBe(false)
    expect(row.headers.has('cache-tag')).toBe(false)
    expect((await app.request('/', { headers: { accept: 'application/json' } })).headers.has('cache-control')).toBe(false)
  })

  it('keeps a link\'s settings in memory for a minute, as before', async () => {
    const made = await make({ rows: ['ta_latest'] })
    expect((await readSavedLink(made.link)).config.rows.map((row) => row.id)).toEqual(['ta_latest'])
    const sealed = sealConfig(normalizeConfig({ rows: ['ta_classics'] }), await getConfigSecret())
    await db.update(savedLinks).set({ settings: sealed }).where(eq(savedLinks.id, made.link))
    expect((await readSavedLink(made.link)).config.rows.map((row) => row.id)).toEqual(['ta_latest'])
    expect((await readSavedLink(made.link, { latest: true })).config.rows.map((row) => row.id)).toEqual(['ta_classics'])
  })
})
