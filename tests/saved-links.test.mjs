// Saved links: settings kept on the server behind an install link that never changes, and the
// edit code that changes them (src/config/saved-links.js, /api/config/saved/*, /s1.<id>/...)
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import app, { clearManifestCache, rateLimiters } from '../src/api/index.js'
import { TMDBClient } from '../src/tmdb/client.js'
import { db } from '../src/db/index.js'
import { savedLinks } from '../src/db/schema.js'
import { redactPath, sealConfig, normalizeConfig } from '../src/config/user-config.js'
import { readFileSync } from 'node:fs'
import { newEditCode, cleanEditCode, EDIT_WORDS, cleanOwnCode, ownCanonical, ownCodeProof, checkEditCode, readSavedLink, clearSavedLinkCache } from '../src/config/saved-links.js'

// The setup page's code scripts (public/configure/words.js, then codes.js), run as the browser runs them
const browserCodes = (() => {
  const words = globalThis.SeetiyoWords
  delete globalThis.SeetiyoWords
  new Function(readFileSync(new URL('../public/configure/words.js', import.meta.url), 'utf8'))()
  new Function(readFileSync(new URL('../public/configure/codes.js', import.meta.url), 'utf8'))()
  globalThis.SeetiyoWords = words
  const codes = globalThis.SeetiyoCodes
  delete globalThis.SeetiyoCodes
  return codes
})()

const KEY = '0123456789abcdef0123456789abcdef'
const OTHER_KEY = 'fedcba9876543210fedcba9876543210'

const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const pathOf = (url) => new URL(url).pathname
const pageData = (html) => JSON.parse(/<script type="application\/json" id="setup-data">(.*?)<\/script>/s.exec(html)[1])
// The same code with its first word changed: a code of the right kind, but not this one
const wrongCode = (code) => { const words = code.split('-'); words[0] = words[0] === 'acid' ? 'acorn' : 'acid'; return words.join('-') }
const storedLinks = async () => (await db.select({ id: savedLinks.id }).from(savedLinks)).length

async function make(settings) {
  const res = await post('/api/config', { settings })
  const body = await res.json()
  expect(res.status, body.error).toBe(200)
  return body
}


afterEach(async () => {
  vi.restoreAllMocks()
  process.env.RATE_LIMIT_DISABLED = 'true'
  await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
  clearManifestCache()
})

afterAll(async () => {
  await db.delete(savedLinks)
})

describe('edit codes', () => {
  it('are five everyday words that are easy to remember, kept only as a keyed hash', async () => {
    // the list: short words in small letters, none twice, enough of them for 50 bits in five
    expect(EDIT_WORDS.length).toBeGreaterThanOrEqual(1024)
    expect(new Set(EDIT_WORDS).size).toBe(EDIT_WORDS.length)
    for (const word of EDIT_WORDS) expect(word).toMatch(/^[a-z]{3,5}$/)
    for (const left of ['islam', 'dowry', 'panty', 'pork', 'ebay', 'yo-yo']) expect(EDIT_WORDS, left).not.toContain(left)

    const codes = new Set(Array.from({ length: 200 }, newEditCode))
    expect(codes.size).toBe(200)
    for (const code of codes) {
      expect(code).toMatch(/^[a-z]{3,5}(-[a-z]{3,5}){4}$/)
      for (const word of code.split('-')) expect(EDIT_WORDS).toContain(word)
      expect(cleanEditCode(code)).toBe(code)
    }
    // typing is forgiving: capitals, spaces, dashes, commas, a dot at the end
    expect(cleanEditCode('Mango Tiger Crisp Ocean Plank')).toBe('mango-tiger-crisp-ocean-plank')
    expect(cleanEditCode(' mango-tiger  crisp,ocean/plank. ')).toBe('mango-tiger-crisp-ocean-plank')
    for (const bad of ['', 'mango tiger crisp ocean', 'mango tiger crisp ocean plank acid', 'mango tiger crisp ocean planks', 'mango tiger crisp 0cean plank', 'mangotigercrisp oceanplank', null, 12, 'acid '.repeat(20)]) expect(cleanEditCode(bad), String(bad)).toBeNull()

    // the page reads a typed code as the server does
    for (const input of ['Mango Tiger Crisp Ocean Plank', ' mango-tiger  crisp,ocean/plank. ', '', 'mango tiger crisp ocean', 'mango tiger crisp ocean planks', 'K7QM-4XPD-92HT', 'acid '.repeat(20)]) {
      expect(browserCodes.cleanMade(input), input).toBe(cleanEditCode(input))
    }

    const made = await make({ rows: ['ta_latest'] })
    const [row] = await db.select().from(savedLinks).where(eq(savedLinks.id, made.link))
    const code = made.edit_code
    expect(row.edit_hash).toMatch(/^m1\$[A-Za-z0-9_-]{43}$/)
    for (const word of code.split('-')) expect(row.edit_hash).not.toContain(word)
    expect(await checkEditCode(made.link, { code: code.toUpperCase().replace(/-/g, ' ') }, row.edit_hash)).toBe('ok')
    expect(await checkEditCode(made.link, { code: wrongCode(code) }, row.edit_hash)).toBe('wrong')
    // what cannot be a code the server made is no guess at one
    expect(await checkEditCode(made.link, { code: 'vijay fans 2026' }, row.edit_hash)).toBe('unfit')
    expect(await checkEditCode(made.link, { proof: 'x'.repeat(43) }, row.edit_hash)).toBe('unfit')
    // nor is anything against a link kept the way of an older version
    expect(await checkEditCode(made.link, { code }, 's1$salt$hash')).toBe('unfit')
  })

  it('is read without the words the page’s Save puts before it, when the whole note is pasted', () => {
    const made = newEditCode()
    expect(browserCodes.cleanMade(`Seetiyo edit code:\n${made}`)).toBe(made)
    expect(browserCodes.bare('Seetiyo edit code:\nVijay Fans 2026')).toBe('Vijay Fans 2026')
    expect(browserCodes.bare('Vijay Fans 2026')).toBe('Vijay Fans 2026')
  })

  it('a chosen one is made into a slow proof, worked out the same in the browser as on the server', async () => {
    // a chosen one that reads as five of the server's words would be taken for a made code
    for (const input of ['  Vijay   Fans 2026 ', 'ÉLAN\u0301 vital\tx', 'aaaaaaaaaa', 'short', 'கமல் ரசிகன் 1954', 'Mango Tiger Crisp Ocean Plank', 'mango tiger crisp ocean plank acid']) {
      expect(browserCodes.ownCanonical(input), input).toBe(ownCanonical(input))
      expect(browserCodes.ownFits(input, 8, 40), input).toBe(Boolean(cleanOwnCode(input)))
    }
    const link = 'AbCdEfGhIjKlMnOpQrStUv'
    const proof = await ownCodeProof('Vijay Fans 2026', link)
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await browserCodes.ownProof('  VIJAY fans   2026', link)).toBe(proof)
    expect(await browserCodes.ownProof('கமல் ரசிகன் 1954', link)).toBe(await ownCodeProof('கமல் ரசிகன் 1954', link))
    // salted with the link: the same code makes another proof for another link
    expect(await ownCodeProof('Vijay Fans 2026', 'ZbCdEfGhIjKlMnOpQrStUv')).not.toBe(proof)
  })
})

describe('a saved link', () => {
  it('is the default: the settings are kept on the server, sealed, behind a link that never changes', async () => {
    vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    const made = await make({ keys: { tmdb: KEY }, rows: [{ id: 'ta_latest', name: 'Fresh Tamil' }, 'ta_classics'] })
    expect(made.kept).toBe('server')
    expect(made.link).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(made.manifest_url).toBe(`http://localhost/s1.${made.link}/manifest.json`)
    expect(made.configure_url).toBe(`http://localhost/s1.${made.link}/configure`)
    expect(made.edit_code).toMatch(/^[a-z]{3,5}(-[a-z]{3,5}){4}$/)

    // the database holds neither the key nor the code in a form anyone can read
    const [row] = await db.select().from(savedLinks).where(eq(savedLinks.id, made.link))
    expect(JSON.stringify(row)).not.toContain(KEY)
    expect(JSON.stringify(row)).not.toContain(made.edit_code)
    expect(row.used_on).toBeNull()

    // the apps get the settings through the link, and ask for its manifest whole each time
    const res = await app.request(pathOf(made.manifest_url))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    const manifest = await res.json()
    expect(manifest.catalogs.find((catalog) => catalog.id === 'ta_latest').name).toBe('Fresh Tamil')
    expect(manifest.catalogs.map((catalog) => catalog.id)).toContain('ta_classics')
    expect(manifest.catalogs.map((catalog) => catalog.id)).not.toContain('ta_mixed_popular')
    expect(manifest.behaviorHints).toEqual({ configurable: true, configurationRequired: false })
    expect((await app.request(`/s1.${made.link}/catalog/movie/ta_latest.json`)).status).toBe(200)
    // the day it was used is noted, for the server's owner
    await vi.waitFor(async () => {
      const [used] = await db.select({ used_on: savedLinks.used_on }).from(savedLinks).where(eq(savedLinks.id, made.link))
      expect(used.used_on).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    // a link never made reads as one that no longer works; one a character short is not a link
    const never = await (await app.request(`/s1.${'A'.repeat(22)}/manifest.json`)).json()
    expect(never.behaviorHints.configurationRequired).toBe(true)
    expect(never.catalogs).toEqual([])
    expect((await app.request(`/s1.${'A'.repeat(21)}/manifest.json`)).status).toBe(404)
    // logs never show it
    expect(redactPath(`/s1.${made.link}/catalog/movie/ta_latest.json`)).toBe('/s1.<redacted>/catalog/movie/ta_latest.json')
  })

  it('the day it was used is written only when it is not there yet', async () => {
    const usedOn = async (id) => (await db.select({ day: savedLinks.used_on }).from(savedLinks).where(eq(savedLinks.id, id)))[0].day
    const update = vi.spyOn(db, 'update')
    // noted today already, by another copy of the server: this one has no memory of it
    const noted = await make({ rows: ['ta_latest'] })
    await db.execute(sql`UPDATE saved_links SET used_on = current_date WHERE id = ${noted.link}`)
    expect((await app.request(pathOf(noted.manifest_url))).status).toBe(200)
    expect(update).not.toHaveBeenCalled()
    // last used yesterday
    const older = await make({ rows: ['ta_latest'] })
    await db.execute(sql`UPDATE saved_links SET used_on = current_date - 1 WHERE id = ${older.link}`)
    const before = await usedOn(older.link)
    expect((await app.request(pathOf(older.manifest_url))).status).toBe(200)
    await vi.waitFor(async () => expect(await usedOn(older.link) > before).toBe(true))
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('its setup page shows the settings without the keys, until the edit code is given', async () => {
    vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    const made = await make({ keys: { tmdb: KEY }, rows: ['ta_latest'], prefs: { min_rating: 7 } })
    const res = await app.request(pathOf(made.configure_url))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const html = await res.text()
    expect(html).not.toContain(KEY)
    const data = pageData(html)
    expect(data.initial.keys).toEqual({ tmdb: null, mdblist: null })
    expect(data.initial.prefs.min_rating).toBe(7)
    expect(data.saved).toMatchObject({ link: made.link, manifest_url: made.manifest_url, configure_url: made.configure_url, collections_url: made.collections_url, keys: { tmdb: true, mdblist: false } })
    expect(data.keptInLink).toBe(false)
    expect(html).not.toContain(made.edit_code)

    // the edit code opens them, keys and all, however it is typed
    const opened = await post('/api/config/saved/open', { link: made.link, code: made.edit_code.toLowerCase().replace(/-/g, ' ') })
    expect(opened.status).toBe(200)
    expect(opened.headers.get('cache-control')).toBe('no-store')
    const body = await opened.json()
    expect(body.edit_code).toBe(made.edit_code)
    expect(body.settings.keys.tmdb).toBe(KEY)
    expect(body.settings.prefs.min_rating).toBe(7)

    // a wrong code, something that cannot be a code, something that is not a link, a link not on the server
    const answers = [
      [{ link: made.link, code: wrongCode(made.edit_code) }, 403, 'not the edit code'],
      [{ link: made.link, code: 'nope' }, 403, 'not the edit code'],
      [{ link: made.link, code: '  ' }, 400, 'Type your edit code'],
      [{ link: 'nope', code: made.edit_code }, 400, 'not a saved link'],
      [{ link: 'A'.repeat(22), code: made.edit_code }, 404, 'no longer on this server'],
    ]
    for (const [request, statusCode, message] of answers) {
      const answer = await post('/api/config/saved/open', request)
      expect(answer.status, message).toBe(statusCode)
      expect((await answer.json()).error).toContain(message)
    }

    // the page without a link offers neither
    const plain = pageData(await (await app.request('/configure')).text())
    expect(plain.saved).toBeNull()
    expect(plain.keptInLink).toBe(false)
    for (const id of ['keep-in-link', 'change-find', 'have-link-input', 'have-link-open', 'own-code', 'own-code-input', 'own-code-open', 'new-code', 'unlock', 'code-input', 'edit-code-box', 'delete-confirm', 'save-bar']) expect(html, id).toContain(`id="${id}"`)
  })

  it('saves changes behind the same link: the apps get them at once, and only a new key is checked', async () => {
    const verify = vi.spyOn(TMDBClient, 'verifyApiKey').mockResolvedValue(true)
    const made = await make({ keys: { tmdb: KEY }, rows: ['ta_latest'] })
    expect(verify).toHaveBeenCalledTimes(1)
    const manifestOf = async () => (await app.request(pathOf(made.manifest_url))).json()
    const save = (settings, code = made.edit_code) => post('/api/config/saved/save', { link: made.link, code, settings })
    expect((await manifestOf()).catalogs.map((catalog) => catalog.id)).not.toContain('ta_classics')

    const res = await save({ keys: { tmdb: KEY }, rows: ['ta_latest', { id: 'ta_classics', name: 'Old Gold' }], prefs: { age_limit: 13 } })
    const body = await res.json()
    expect(res.status, body.error).toBe(200)
    expect(body).toEqual({ saved: true })
    // read at once through the same link: nothing is kept from before the save
    const manifest = await manifestOf()
    expect(manifest.catalogs.find((catalog) => catalog.id === 'ta_classics').name).toBe('Old Gold')
    expect(manifest.description).toContain('age limit')
    // the key was checked when it was first saved
    expect(verify).toHaveBeenCalledTimes(1)

    // a new key is checked, and refused when TMDB says no
    verify.mockResolvedValue(false)
    const refused = await save({ keys: { tmdb: OTHER_KEY }, rows: ['ta_latest'] })
    expect(refused.status).toBe(400)
    expect((await refused.json()).error).toContain('TMDB did not accept')
    expect(verify).toHaveBeenCalledTimes(2)
    // settings the page cannot make, MDBList rows without the MDBList key, a wrong code: nothing changes
    expect((await save({ rows: ['nonsense'] })).status).toBe(400)
    expect((await save({ rows: ['mdbl_m_12345'] })).status).toBe(400)
    expect((await save({ rows: ['ta_latest'] }, wrongCode(made.edit_code))).status).toBe(403)
    expect((await manifestOf()).catalogs.find((catalog) => catalog.id === 'ta_classics').name).toBe('Old Gold')
    // and the key stays as it was
    expect((await readSavedLink(made.link)).config.keys.tmdb).toBe(KEY)
  })

  it('a code the server made finds its link on its own; a code the person chose works only with the link', async () => {
    const made = await make({ rows: ['ta_latest', 'ta_classics'] })
    const find = (code) => post('/api/config/saved/find', { code })
    const change = (body) => post('/api/config/saved/code', { link: made.link, ...body })
    const open = (code) => post('/api/config/saved/open', { link: made.link, code })

    // the server's code, typed loosely, finds the link
    const found = await find(made.edit_code.toLowerCase().replace(/-/g, ' '))
    expect(found.status).toBe(200)
    expect(found.headers.get('cache-control')).toBe('no-store')
    expect(await found.json()).toEqual({ link: made.link })
    expect((await find(wrongCode(made.edit_code))).status).toBe(404)
    expect((await find(' ')).status).toBe(400)

    // a chosen code keeps to the rules, and only the right code changes it
    for (const bad of ['short', 'aaaaaaaaaa', 'x'.repeat(41), 'Mango Tiger Crisp Ocean Plank']) {
      const res = await change({ code: made.edit_code, own: bad })
      expect(res.status, bad).toBe(400)
      expect((await res.json()).error).toContain('8 to 40 characters')
    }
    expect((await change({ code: wrongCode(made.edit_code), own: 'Vijay Fans 2026' })).status).toBe(403)
    const chosen = await change({ code: made.edit_code, own: '  Vijay   Fans 2026 ' })
    expect(chosen.status).toBe(200)
    expect(await chosen.json()).toEqual({ edit_code: 'vijay fans 2026', own: true })

    // the old code no longer works anywhere
    expect((await open(made.edit_code)).status).toBe(403)
    expect((await find(made.edit_code)).status).toBe(404)
    // the chosen one opens the link, capitals and spaces as you like, but never finds it alone
    const opened = await open('VIJAY FANS  2026')
    expect(opened.status).toBe(200)
    expect(await opened.json()).toMatchObject({ edit_code: 'vijay fans 2026', own: true })
    const alone = await find('vijay fans 2026')
    expect(alone.status).toBe(404)
    expect((await alone.json()).error).toContain('paste your link')
    const [row] = await db.select().from(savedLinks).where(eq(savedLinks.id, made.link))
    expect(row.code_key).toBeNull()
    expect(row.edit_hash).toMatch(/^o2\$[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(row)).not.toContain('vijay')

    // back to a code from the server: it finds the link again, and the chosen one stops working
    const fresh = await (await change({ code: 'vijay fans 2026' })).json()
    expect(fresh.own).toBe(false)
    expect(fresh.edit_code).toMatch(/^[a-z]{3,5}(-[a-z]{3,5}){4}$/)
    expect(await (await find(fresh.edit_code)).json()).toEqual({ link: made.link })
    expect((await open('vijay fans 2026')).status).toBe(403)
    expect(await (await open(fresh.edit_code)).json()).toMatchObject({ edit_code: fresh.edit_code, own: false })
    // the settings were left alone
    expect((await readSavedLink(made.link)).config.rows.map((r) => r.id)).toEqual(['ta_latest', 'ta_classics'])
  })

  it('takes a chosen code as its proof, as the setup page sends it, and never counts what cannot be the link\'s kind of code', async () => {
    const made = await make({ rows: ['ta_latest'] })
    const open = (body) => post('/api/config/saved/open', { link: made.link, ...body })
    const proof = await browserCodes.ownProof('Vijay Fans 2026', made.link)
    // a proof for a link whose code the server made opens nothing, and is not counted
    for (let i = 0; i < 12; i++) expect((await open({ proof })).status).toBe(403)
    expect((await open({ code: made.edit_code })).status).toBe(200)

    const set = await post('/api/config/saved/code', { link: made.link, code: made.edit_code, own_proof: proof })
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({ edit_code: null, own: true })
    const opened = await open({ proof })
    expect(opened.status).toBe(200)
    expect(await opened.json()).toMatchObject({ edit_code: null, own: true })
    // the code itself still works, the server working out its proof
    expect(await (await open({ code: 'vijay FANS 2026' })).json()).toMatchObject({ edit_code: 'vijay fans 2026', own: true })
    // a wrong proof is a wrong code; a proof that cannot be one is turned away
    expect((await open({ proof: await browserCodes.ownProof('Vijay Fans 2027', made.link) })).status).toBe(403)
    expect((await post('/api/config/saved/code', { link: made.link, proof, own_proof: 'nonsense' })).status).toBe(400)
    expect((await post('/api/config/saved/save', { link: made.link, proof, settings: { rows: ['ta_classics'] } })).status).toBe(200)
    expect((await readSavedLink(made.link)).config.rows.map((r) => r.id)).toEqual(['ta_classics'])
    expect(await (await post('/api/config/saved/delete', { link: made.link, proof })).json()).toEqual({ deleted: true })
  })

  it('takes twenty codes an hour that find no link from one address; one that cannot be the server\'s is not counted', async () => {
    const made = await make({ rows: ['ta_latest'] })
    const find = (code) => post('/api/config/saved/find', { code })
    for (let i = 0; i < 5; i++) expect((await find('vijay fans 2026')).status).toBe(404)
    for (let i = 0; i < 20; i++) expect((await find(newEditCode())).status).toBe(404)
    const held = await find(made.edit_code)
    expect(held.status).toBe(429)
    expect((await held.json()).error).toContain('paste your link')
  })

  it('takes no more than ten wrong codes an hour, the right one included; other links are not held up', async () => {
    const made = await make({ rows: ['ta_latest'] })
    const other = await make({ rows: ['ta_latest'] })
    const wrong = wrongCode(made.edit_code)
    for (let i = 0; i < 10; i++) expect((await post('/api/config/saved/open', { link: made.link, code: wrong })).status).toBe(403)
    const held = await post('/api/config/saved/open', { link: made.link, code: made.edit_code })
    expect(held.status).toBe(429)
    expect(Number(held.headers.get('retry-after'))).toBeGreaterThan(3000)
    expect((await held.json()).error).toContain('Too many wrong edit codes')
    expect((await post('/api/config/saved/save', { link: made.link, code: made.edit_code, settings: { rows: ['ta_latest'] } })).status).toBe(429)
    expect((await post('/api/config/saved/delete', { link: made.link, code: made.edit_code })).status).toBe(429)
    // the right code is never counted, and another link is not held up
    for (let i = 0; i < 12; i++) expect((await post('/api/config/saved/open', { link: other.link, code: other.edit_code })).status).toBe(200)
  })

  it('counts wrong codes sent all at once: ten at most are tried', async () => {
    const made = await make({ rows: ['ta_latest'] })
    const wrong = wrongCode(made.edit_code)
    const statuses = (await Promise.all(Array.from({ length: 16 }, () => post('/api/config/saved/open', { link: made.link, code: wrong })))).map((res) => res.status)
    expect(statuses.filter((status) => status === 403)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(6)
  })

  it('can be deleted with its code: the link stops working everywhere', async () => {
    const made = await make({ rows: ['ta_latest'] })
    expect((await post('/api/config/saved/delete', { link: made.link, code: wrongCode(made.edit_code) })).status).toBe(403)
    const res = await post('/api/config/saved/delete', { link: made.link, code: made.edit_code })
    expect(await res.json()).toEqual({ deleted: true })
    expect(await db.select().from(savedLinks).where(eq(savedLinks.id, made.link))).toEqual([])

    const manifest = await (await app.request(pathOf(made.manifest_url))).json()
    expect(manifest.behaviorHints.configurationRequired).toBe(true)
    expect(manifest.catalogs).toEqual([])
    expect((await (await app.request(`/s1.${made.link}/catalog/movie/ta_latest.json`)).json()).metas).toEqual([])
    const page = pageData(await (await app.request(pathOf(made.configure_url))).text())
    expect(page.saved).toBeNull()
    expect(page.notice).toContain('no longer on this server')
    expect((await post('/api/config/saved/open', { link: made.link, code: made.edit_code })).status).toBe(404)
  })

  it('reads as a link that no longer works when the server cannot open its settings (its secret changed)', async () => {
    const made = await make({ rows: ['ta_latest'] })
    await db.update(savedLinks).set({ settings: sealConfig(normalizeConfig({ rows: ['ta_latest'] }), 'another-secret-that-is-long-enough-xx') }).where(eq(savedLinks.id, made.link))
    clearSavedLinkCache()
    expect(await readSavedLink(made.link)).toBeNull()
    expect((await (await app.request(pathOf(made.manifest_url))).json()).behaviorHints.configurationRequired).toBe(true)
    expect((await post('/api/config/saved/open', { link: made.link, code: made.edit_code })).status).toBe(404)
  })

  it('is not made when the settings are kept only in the link, which holds them as before', async () => {
    const before = await storedLinks()
    const made = await (await post('/api/config', { settings: { rows: ['ta_latest'] }, keep: 'link' })).json()
    expect(made.kept).toBe('link')
    expect(made.manifest_url).toMatch(/^http:\/\/localhost\/u1\.[A-Za-z0-9_-]+\/manifest\.json$/)
    expect(made.edit_code).toBeUndefined()
    expect(await storedLinks()).toBe(before)
    const res = await app.request(pathOf(made.manifest_url))
    expect(res.headers.get('cache-control')).toBe('private, max-age=300')
    // its page keeps to that kind
    const data = pageData(await (await app.request(pathOf(made.configure_url))).text())
    expect(data.keptInLink).toBe(true)
    expect(data.saved).toBeNull()
  })

  it('makes no more than twenty new links an hour from one address', async () => {
    process.env.RATE_LIMIT_DISABLED = 'false'
    await Promise.all(Object.values(rateLimiters).map((limiter) => limiter.reset()))
    for (let i = 0; i < 20; i++) expect((await post('/api/config', { settings: { rows: ['ta_latest'] } })).status).toBe(200)
    const held = await post('/api/config', { settings: { rows: ['ta_latest'] } })
    expect(held.status).toBe(429)
    expect((await held.json()).error).toContain('Too many new links')
    // a link that holds its settings keeps nothing on the server, so it is not held up
    expect((await post('/api/config', { settings: { rows: ['ta_latest'] }, keep: 'link' })).status).toBe(200)
  })
})
