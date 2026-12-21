// The status pages (src/api/status.js, src/api/status-page.js): /status for everyone using the
// server, with "Check my link", and /owner for the person running it, opened with OWNER_CODE.
import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { inArray, like } from 'drizzle-orm'
import app, { clearManifestCache, rateLimiters } from '../src/api/index.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, refreshQueue, savedLinks } from '../src/db/schema.js'
import { SYNC_TASKS } from '../src/worker/tasks.js'
import { withJobLock } from '../src/worker/job-lock.js'
import { startScheduler } from '../src/worker/scheduler.js'
import { renderStatusPage } from '../src/api/status-page.js'
import { clearStatusCache, linkFromText, ownerCodeState, ownerCodeMatches, statusPageUrl } from '../src/api/status.js'

const KEY = '0123456789abcdef0123456789abcdef'
const OWNER = 'a-long-owner-code-for-tests'
const SYNC_KINDS = Object.keys(SYNC_TASKS)
const HOUR = 3600000

const post = (path, body, headers = {}) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const status = async () => {
  clearStatusCache()
  const res = await app.request('/api/status')
  return { code: res.status, body: await res.json() }
}
const syncRuns = (values) => db.insert(refreshQueue).values(values.map(([kind, run, hoursAgo]) => ({
  id: `status-test-${kind}`, kind, status: run, completed_at: new Date(Date.now() - hoursAgo * HOUR),
})))
const savedRow = (id, { usedDaysAgo = null, updatedDaysAgo = 0 } = {}) => ({
  id: id.padEnd(22, '0'),
  collections_id: id.padEnd(16, '0').slice(0, 16),
  settings: 'not-real',
  edit_hash: 'o1$x$y',
  created_at: new Date(Date.now() - updatedDaysAgo * 24 * HOUR),
  updated_at: new Date(Date.now() - updatedDaysAgo * 24 * HOUR),
  used_on: usedDaysAgo === null ? null : new Date(Date.now() - usedDaysAgo * 24 * HOUR).toISOString().slice(0, 10),
})

const clearSyncRuns = () => db.delete(refreshQueue).where(inArray(refreshQueue.kind, SYNC_KINDS))

beforeAll(async () => {
  await clearSyncRuns()
})

beforeEach(() => {
  clearStatusCache()
})

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.OWNER_CODE
  process.env.RATE_LIMIT_DISABLED = 'true'
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
  clearManifestCache()
  await clearSyncRuns()
})

afterAll(async () => {
  await db.delete(savedLinks)
  await db.delete(languageClassifications).where(like(languageClassifications.id, 'status-test-%'))
  await db.delete(titles).where(like(titles.id, 'status-test-%'))
})

describe('/status, for everyone', () => {
  it('is a page with the setup page’s rules, its figures written in', async () => {
    const res = await app.request('/status')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(res.headers.get('cache-control')).toBe('private, no-cache')
    const html = await res.text()
    expect(html).toMatch(/<script src="\/status\/status\.js\?v=[A-Za-z0-9_-]+" defer><\/script>/)
    expect(html).not.toMatch(/<script>|style="/)
    const data = JSON.parse(/<script type="application\/json" id="status-data">(.*?)<\/script>/s.exec(html)[1])
    expect(data.database).toBe('ok')
    for (const id of ['state', 'check-form', 'check-input', 'check-result', 'check-mine', 'tests', 'verdict', 'n-films', 'last-update', 'next-update']) expect(html, id).toContain(`id="${id}"`)
    expect(html).toContain('href="/owner"')
    // what to try when something is not right is in Help
    expect(html).toContain('href="/help#trouble"')
    // the setup page leads here
    expect(await (await app.request('/configure')).text()).toContain('href="/status"')
  })

  it('says at once that all is well, in the words its script uses, and leaves any other state to the script', async () => {
    const { body } = await status()
    const page = (state) => renderStatusPage({ status: { ...body, state }, attribution: 'TMDB', assets: { css: '/a.css', pagesCss: '/b.css', js: '/c.js' } })
    const [, title, text] = /ok: \(\) => \['([^']+)', '([^']+)'\]/.exec(readFileSync(new URL('../public/status/status.js', import.meta.url), 'utf8'))
    expect(page('ok')).toContain(`<h2 id="state-title">${title}</h2>\n<p id="state-text">${text}</p>`)
    expect(page('down')).toContain('<h2 id="state-title">&hellip;</h2>\n<p id="state-text">&nbsp;</p>')
  })

  it('counts the library as the rows do, and how many home rows have titles', async () => {
    const before = (await status()).body
    await db.insert(titles).values([
      { id: 'status-test-m1', tmdb_id: 9810001, title: 'Status Film', media_type: 'movie', tmdb_language: 'ta', poster_path: '/p.jpg', release_date: '2026-01-01' },
      { id: 'status-test-m2', tmdb_id: 9810002, title: 'Status Film Two', media_type: 'movie', tmdb_language: 'ta', poster_path: '/p.jpg', release_date: '2026-01-01' },
      { id: 'status-test-s1', tmdb_id: 9810003, title: 'Status Series', media_type: 'tv', tmdb_language: 'ta', poster_path: '/p.jpg', release_date: '2026-01-01' },
      // not verified: not in the library yet
      { id: 'status-test-m3', tmdb_id: 9810004, title: 'Unverified', media_type: 'movie', tmdb_language: 'ta', poster_path: '/p.jpg', release_date: '2026-01-01' },
    ])
    await db.insert(languageClassifications).values([
      { id: 'status-test-c1', title_id: 'status-test-m1', tamil_audio: 'original', is_verified: true },
      { id: 'status-test-c2', title_id: 'status-test-m2', tamil_audio: 'original', is_verified: true },
      { id: 'status-test-c3', title_id: 'status-test-s1', tamil_audio: 'original', is_verified: true },
      { id: 'status-test-c4', title_id: 'status-test-m3', tamil_audio: 'original', is_verified: false },
    ])
    const after = (await status()).body
    expect(after.library.films - before.library.films).toBe(2)
    expect(after.library.series - before.library.series).toBe(1)
    expect(after.rows.total).toBe(17)
    expect(after.rows.filled).toBeGreaterThanOrEqual(0)
    expect(after.version).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('says how the updates go: never yet, fine, a failed step, or late', async () => {
    let s = (await status()).body
    expect(s).toMatchObject({ state: 'warn', reason: 'never', updated_at: null, update_failed: false, automatic: false })

    await syncRuns([['latest', 'completed', 2], ['popular', 'partial', 1]])
    s = (await status()).body
    expect(s).toMatchObject({ state: 'ok', reason: null, update_failed: false })
    expect(Date.now() - new Date(s.updated_at).getTime()).toBeLessThan(1.1 * HOUR) // the most recent step

    await clearSyncRuns()
    await syncRuns([['latest', 'completed', 2], ['popular', 'failed', 1]])
    s = (await status()).body
    expect(s).toMatchObject({ state: 'warn', reason: 'failed', update_failed: true })

    // nothing for more than two intervals (12 hours each by default)
    await clearSyncRuns()
    await syncRuns([['latest', 'completed', 30], ['popular', 'completed', 26]])
    expect((await status()).body).toMatchObject({ state: 'warn', reason: 'late' })
  })

  it('says when the next update is due, and when one is running anywhere on this database', async () => {
    const scheduler = startScheduler({ env: { SCHEDULER: 'off', TMDB_API_KEY: KEY }, log: { log() {} } })
    try {
      expect((await status()).body).toMatchObject({ automatic: false, updating: false, next_update: null })
      // a job holds the database's job lock (a sync in another process, say)
      await withJobLock(async () => {
        expect((await status()).body.updating).toBe(true)
      })
      expect((await status()).body.updating).toBe(false)
    } finally {
      scheduler.stop()
    }
  })

  it('reports a database that does not answer, with 503 for uptime monitors, and no figures', async () => {
    vi.spyOn(db, 'select').mockImplementation(() => { throw new Error('connect ECONNREFUSED 127.0.0.1:5432') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { code, body } = await status()
    expect(code).toBe(503)
    expect(body).toMatchObject({ state: 'down', database: 'down' })
    expect(body.library).toBeUndefined()
  })

  it('shows nothing about anyone’s links or settings', async () => {
    await post('/api/config', { settings: { rows: ['ta_latest'] } })
    const { body } = await status()
    expect(Object.keys(body).sort()).toEqual(['automatic', 'checked_at', 'database', 'library', 'next_update', 'reason', 'rows', 'state', 'update_failed', 'updated_at', 'updating', 'version'])
    expect(JSON.stringify(body)).not.toMatch(/s1\.|u1\.|link/)
  })
})

describe('"Check my link"', () => {
  const check = async (link, headers) => {
    const res = await post('/api/status/link', { link }, headers)
    return { code: res.status, body: await res.json() }
  }

  it('finds the install link in what was pasted', () => {
    const id = 'A'.repeat(22)
    expect(linkFromText(`https://seetiyo.example/s1.${id}/manifest.json`)).toEqual({ link: `s1.${id}`, host: 'seetiyo.example', origin: 'https://seetiyo.example' })
    expect(linkFromText(`stremio://seetiyo.example/s1.${id}/manifest.json`)).toMatchObject({ link: `s1.${id}`, origin: 'https://seetiyo.example' })
    expect(linkFromText(`http://192.168.1.5:3000/s1.${id}/configure`)).toMatchObject({ link: `s1.${id}`, host: '192.168.1.5:3000' })
    expect(linkFromText(`  s1.${id}  `)).toEqual({ link: `s1.${id}`, host: null, origin: null })
    expect(linkFromText('https://seetiyo.example/manifest.json')).toMatchObject({ link: '', host: 'seetiyo.example' })
    for (const bad of ['', 'hello', `s1.${id}B`, 'https://seetiyo.example/configure', 'u1.short', null, 'x'.repeat(8000)]) expect(linkFromText(bad), String(bad).slice(0, 30)).toBeNull()
  })

  it('says a saved link works, how many of its rows have titles, and whether TMDB takes its key', async () => {
    vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    const made = await (await post('/api/config', { settings: { keys: { tmdb: KEY }, rows: ['ta_latest', 'ta_classics'] } })).json()
    const { code, body } = await check(made.manifest_url)
    expect(code).toBe(200)
    expect(body).toMatchObject({ ok: true, warn: false, message: 'Your link works on this server.', configure_url: made.configure_url })
    expect(body.details).toContain('All 2 of its rows have titles.')
    // a link with one row, and one with search alone
    const says = async (settings) => {
      const link = (await (await post('/api/config', { settings })).json()).manifest_url
      return (await check(link)).body.details[0]
    }
    expect(await says({ rows: ['ta_latest'] })).toBe('Its row has titles.')
    expect(await says({ rows: [] })).toBe('It has no rows on Home.')
    expect(body.details).toContain('Your TMDB key works.')
    expect(body.details).toContain('Its settings are saved on this server.')
    // never the settings themselves
    expect(JSON.stringify(body)).not.toContain(KEY)

    clearStatusCache()
    TMDBClient.verifyApiKey.mockResolvedValue(false)
    const refused = (await check(made.manifest_url)).body
    expect(refused).toMatchObject({ ok: true, warn: true })
    expect(refused.details).toContain('TMDB no longer accepts your TMDB key: open Configure and change it.')
  })

  it('checks a link that keeps its settings itself, the plain link, and the link alone', async () => {
    const made = await (await post('/api/config', { settings: { rows: ['ta_latest'] }, keep: 'link' })).json()
    const kept = (await check(made.manifest_url)).body
    expect(kept).toMatchObject({ ok: true })
    expect(kept.details).toContain('It keeps its settings in the link itself.')
    expect((await check(new URL(made.manifest_url).pathname.split('/')[1])).body.ok).toBe(true)
    expect((await check('http://localhost/manifest.json')).body).toMatchObject({ ok: true, message: 'This is the plain link: it works, with the recommended rows.' })
  })

  it('says when a link is gone, broken, or for another server', async () => {
    const gone = (await check(`http://localhost/s1.${'Z'.repeat(22)}/manifest.json`)).body
    expect(gone).toMatchObject({ ok: false, message: 'This link is not on this server.', configure_url: 'http://localhost/configure' })
    const broken = (await check(`http://localhost/u1.${'x'.repeat(60)}/manifest.json`)).body
    expect(broken).toMatchObject({ ok: false, message: 'This link no longer works on this server.' })
    const other = (await check(`https://other.example/s1.${'Z'.repeat(22)}/manifest.json`)).body
    expect(other).toMatchObject({ ok: false, message: 'This link is for another server: other.example.', status_url: 'https://other.example/status' })
    expect((await check('https://other.example/manifest.json')).body.status_url).toBe('https://other.example/status')
    // a link of this server opened by another of its addresses still works
    const made = await (await post('/api/config', { settings: { rows: ['ta_latest'] } })).json()
    expect((await check(made.manifest_url.replace('http://localhost', 'http://192.168.1.5:3000'))).body.ok).toBe(true)
  })

  it('answers what is not a link plainly, and limits checks from one address', async () => {
    expect(await check('hello')).toEqual({ code: 400, body: { error: 'Paste your install link: it ends in /manifest.json.' } })
    process.env.RATE_LIMIT_DISABLED = 'false'
    for (let i = 0; i < 30; i++) await check('hello')
    expect((await check('hello')).code).toBe(429)
  })
})

describe('/owner, for the person running the server', () => {
  const owner = async (path, body = {}, headers) => {
    const res = await post(`/api/owner/${path}`, { code: OWNER, ...body }, headers)
    return { code: res.status, body: await res.json() }
  }

  it('is off without OWNER_CODE, and stays shut with a short one', async () => {
    expect(ownerCodeState({})).toBe('off')
    expect(ownerCodeState({ OWNER_CODE: 'short' })).toBe('short')
    expect(ownerCodeState({ OWNER_CODE: OWNER })).toBe('on')
    expect(ownerCodeMatches(OWNER, { OWNER_CODE: 'short' })).toBe(false)
    expect(ownerCodeMatches(` ${OWNER} `, { OWNER_CODE: OWNER })).toBe(true)
    expect(ownerCodeMatches(OWNER.toUpperCase(), { OWNER_CODE: OWNER })).toBe(false)

    let res = await app.request('/owner')
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'")
    let html = await res.text()
    expect(html).toContain('The owner page is off')
    expect(html).toContain('OWNER_CODE=')
    expect(html).not.toContain('id="owner-form"')
    expect((await owner('status')).code).toBe(403)

    process.env.OWNER_CODE = 'short'
    html = await (await app.request('/owner')).text()
    expect(html).toContain('OWNER_CODE is too short')
    expect((await post('/api/owner/status', { code: 'short' })).status).toBe(403)

    process.env.OWNER_CODE = OWNER
    html = await (await app.request('/owner')).text()
    expect(html).toContain('id="owner-form"')
    expect(html).not.toContain(OWNER)
    // the same frame as the other pages, a topic at a time, each with its place in the list
    expect(html).toContain('class="site-foot"')
    const topics = [...html.matchAll(/<section class="card topic" id="([a-z]+)"/g)].map(([, id]) => id)
    expect(topics).toEqual(['setup', 'updates', 'titles', 'changes', 'use', 'library', 'rows', 'links', 'server'])
    expect([...html.matchAll(/<li><a href="#([a-z]+)">/g)].map(([, id]) => id)).toEqual(topics)
  })

  it('takes ten wrong codes an hour from one address, then not even the right one', async () => {
    process.env.OWNER_CODE = OWNER
    for (let i = 0; i < 10; i++) expect((await post('/api/owner/status', { code: `wrong-code-${i}` })).status).toBe(403)
    const res = await owner('status')
    expect(res.code).toBe(429)
    expect(res.body.error).toMatch(/^Too many wrong codes/)
    await rateLimiters.ownerCode.reset()
    expect((await owner('status')).code).toBe(200)
  })

  it('shows the setup checks, every job with its errors, and the saved links', async () => {
    process.env.OWNER_CODE = OWNER
    vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    await syncRuns([['latest', 'completed', 1], ['popular', 'failed', 1]])
    await db.update(refreshQueue).set({ error_message: 'TMDB answered 500 for /discover/movie' }).where(inArray(refreshQueue.kind, ['popular']))
    const { code, body } = await owner('status', {}, { 'x-forwarded-for': '203.0.113.9' })
    expect(code).toBe(200)
    const titlesOf = body.checks.map((check) => check.title)
    expect(titlesOf).toContain('The database answers')
    expect(body.checks.find((check) => check.title.startsWith('A proxy is in front'))).toMatchObject({ level: 'warn' })
    expect(body.checks.every((check) => ['ok', 'warn', 'info'].includes(check.level))).toBe(true)
    expect(body.jobs.map((job) => job.job)).toEqual(['sync', 'dubs', 'archive'])
    const popular = body.jobs[0].kinds.find((kind) => kind.kind === 'popular')
    expect(popular).toMatchObject({ status: 'failed', error: 'TMDB answered 500 for /discover/movie' })
    expect(body.jobs[1].kinds.map((kind) => kind.kind)).toEqual(['dubs', 'remakes'])
    expect(body.links).toEqual(expect.objectContaining({ total: expect.any(Number), week: expect.any(Number), month: expect.any(Number), never: expect.any(Number), unused: expect.any(Number) }))
    expect(body.database.bytes).toBeGreaterThan(0)
    expect(body.database.size).toMatch(/^\d+(\.\d)? (KB|MB|GB)$/)
    expect(body).toMatchObject({ version: expect.any(String), node: process.version })
    // never a link, a key or the owner code
    expect(JSON.stringify(body)).not.toMatch(/s1\.[A-Za-z0-9_-]{22}|0123456789abcdef|a-long-owner-code/)
  })

  it('starts an update through the scheduler, and says when it cannot', async () => {
    process.env.OWNER_CODE = OWNER
    expect(await owner('sync')).toEqual({ code: 409, body: { error: expect.stringMatching(/^Updates are off on this server/) } })
    const scheduler = startScheduler({ env: { SCHEDULER: 'off', TMDB_API_KEY: KEY }, log: { log() {} } })
    try {
      expect((await owner('sync')).code).toBe(409)
      // a scheduler at work on the dub run
      const asked = []
      scheduler.status = () => ({ enabled: true, running: 'dubs', next: {}, every: {} })
      scheduler.runNow = (name) => { asked.push(name); return { started: true } }
      expect(await owner('sync')).toEqual({ code: 200, body: { message: 'The update starts when the job at work (tamil dubs and remakes) ends.' } })
      scheduler.status = () => ({ enabled: true, running: null, next: {}, every: {} })
      expect((await owner('sync')).body.message).toBe('The update has started. It takes a while; the rows fill as it goes.')
      expect(asked).toEqual(['sync', 'sync'])
      scheduler.runNow = () => ({ started: false, reason: 'running' })
      expect(await owner('sync')).toEqual({ code: 409, body: { error: 'An update is running now.' } })
    } finally {
      scheduler.stop()
    }
  })

  it('deletes unused links after saying how many: unused six months, or never used and a month old', async () => {
    process.env.OWNER_CODE = OWNER
    await db.delete(savedLinks)
    await db.insert(savedLinks).values([
      savedRow('usedtoday', { usedDaysAgo: 0, updatedDaysAgo: 300 }),
      savedRow('usedlongago', { usedDaysAgo: 200, updatedDaysAgo: 200 }),
      savedRow('nevermonth', { updatedDaysAgo: 40 }),
      savedRow('neverweek', { updatedDaysAgo: 5 }),
      savedRow('oldbutedited', { usedDaysAgo: 200, updatedDaysAgo: 10 }),
      savedRow('usedlastmonth', { usedDaysAgo: 20, updatedDaysAgo: 100 }),
    ])
    expect((await owner('status')).body.links).toEqual({ total: 6, week: 1, month: 2, never: 2, unused: 2 })
    expect(await owner('cleanup')).toEqual({ code: 200, body: { unused: 2 } })
    expect(await db.$count(savedLinks)).toBe(6) // nothing deleted yet
    expect(await owner('cleanup', { confirm: true })).toEqual({ code: 200, body: { deleted: 2 } })
    const left = (await db.select({ id: savedLinks.id }).from(savedLinks)).map((row) => row.id.replace(/0+$/, '')).sort()
    expect(left).toEqual(['neverweek', 'oldbutedited', 'usedlastmonth', 'usedtoday'])
    expect((await post('/api/owner/cleanup', { code: 'wrong-code-here', confirm: true })).status).toBe(403)
  })
})

describe('an outside status page (STATUS_PAGE_URL)', () => {
  const OUTSIDE = 'https://someone.github.io/seetiyo-status/'
  afterEach(() => {
    delete process.env.STATUS_PAGE_URL
    clearManifestCache()
  })

  it('takes a web address only', () => {
    expect(statusPageUrl(OUTSIDE)).toBe(OUTSIDE)
    expect(statusPageUrl(' https://status.example.org ')).toBe('https://status.example.org/')
    for (const bad of [undefined, '', 'status.example.org', 'javascript:alert(1)', 'ftp://status.example.org', 'https://user:pass@status.example.org', `https://x.org/${'a'.repeat(300)}`]) expect(statusPageUrl(bad), String(bad).slice(0, 30)).toBeNull()
  })

  it('is named in the addon\u2019s description, on the setup page and on /status, when set', async () => {
    const manifest = async (path) => (await (await app.request(path)).json()).description
    expect(await manifest('/manifest.json')).not.toContain('Status:')
    expect(await (await app.request('/status')).text()).not.toContain('id="outside"')

    process.env.STATUS_PAGE_URL = OUTSIDE
    clearManifestCache()
    expect(await manifest('/manifest.json')).toContain(`Status: ${OUTSIDE} This product uses TMDB and the TMDB APIs`)
    const made = await (await post('/api/config', { settings: { rows: ['ta_latest'] } })).json()
    expect(await manifest(new URL(made.manifest_url).pathname)).toContain(`Status: ${OUTSIDE}`)
    expect(await (await app.request('/configure')).text()).toContain(`<a href="${OUTSIDE}" rel="noreferrer">Outside status page</a>`)
    const html = await (await app.request('/status')).text()
    expect(html).toContain('id="outside"')
    expect(html).toContain(`href="${OUTSIDE}"`)

    // not a web address: named nowhere
    process.env.STATUS_PAGE_URL = 'javascript:alert(1)'
    clearManifestCache()
    expect(await manifest('/manifest.json')).not.toContain('Status:')
    expect(await (await app.request('/configure')).text()).not.toContain('javascript:')
  })

  it('shows on the owner page as a check', async () => {
    process.env.OWNER_CODE = OWNER
    const check = async () => (await (await post('/api/owner/status', { code: OWNER })).json()).checks.find((c) => /status page|STATUS_PAGE_URL/.test(c.title))
    expect(await check()).toMatchObject({ level: 'info', title: 'No outside status page' })
    process.env.STATUS_PAGE_URL = OUTSIDE
    expect(await check()).toMatchObject({ level: 'ok', title: 'An outside status page is named' })
    process.env.STATUS_PAGE_URL = 'status.example.org'
    expect(await check()).toMatchObject({ level: 'warn', title: 'STATUS_PAGE_URL is not a web address' })
  })
})
