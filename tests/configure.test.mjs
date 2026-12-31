// Configure page and configured install links (src/config/user-config.js, /api/config, /u1.<token>/...)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import app, { clearManifestCache } from '../src/api/index.js'
import {
  ROWS, PRESETS, DEFAULT_ROW_IDS, ConfigError, normalizeConfig, encryptConfig, decryptConfig,
  defaultConfig, redactPath, keyFingerprint,
} from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { VERSION } from '../src/version.js'
import { readSavedLink } from '../src/config/saved-links.js'
import { passesUserFilters } from '../src/catalog/engine.js'
import { titleCache } from '../src/tmdb/service.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults } from '../src/db/schema.js'

const SECRET = 'a-test-secret-that-is-long-enough-123'
const KEY = '0123456789abcdef0123456789abcdef'

const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const json = async (res) => res.json()

async function createLink(settings) {
  const res = await post('/api/config', { settings })
  const body = await json(res)
  expect(res.status, body.error).toBe(200)
  return new URL(body.manifest_url).pathname.replace('/manifest.json', '')
}

describe('Settings model', () => {
  it('has 17 default rows, all valid, and valid presets', () => {
    const ids = new Set(ROWS.map((row) => row.id))
    expect(DEFAULT_ROW_IDS).toHaveLength(17)
    for (const preset of Object.values(PRESETS)) {
      expect(preset.rows.length).toBeGreaterThan(0)
      // a built-in row, or a genre row (Kids has two: tests/age-rating.test.mjs)
      for (const id of preset.rows) expect(ids.has(id) || id.startsWith('ta_pick_genre_'), id).toBe(true)
      expect(normalizeConfig({ rows: preset.rows, prefs: preset.prefs || {} }).rows.map((row) => row.id)).toEqual(preset.rows)
    }
    expect(PRESETS.everything.rows).toEqual(ROWS.map((row) => row.id))
    expect(PRESETS.everything.rows).toContain('ta_reality')
    expect(PRESETS.everything.rows).toContain('ta_upcoming')
    expect(PRESETS.tamil_only.rows.some((id) => id.includes('dubbed') || id.startsWith('en_'))).toBe(false)
    // The genre rows include Indian dubs, so Tamil only leaves them out
    for (const id of ['ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance']) expect(PRESETS.tamil_only.rows).not.toContain(id)
    // Family also hides adult titles and Kids sets an age limit; the other presets leave preferences alone
    expect(Object.entries(PRESETS).filter(([, p]) => p.prefs).map(([k, p]) => [k, p.prefs])).toEqual([['family', { hide_adult: true }], ['kids', { hide_adult: true, age_limit: 7 }]])
  })

  it('the movie-only and series-only rows the mixed rows replaced are gone: a saved link drops them', () => {
    const retired = ['ta_dubbed_latest', 'ta_dubbed_series', 'ta_action', 'ta_comedy', 'ta_romance', 'ta_animation_movies', 'ta_animation_series', 'ta_dubbed_animation']
    const offered = ROWS.map((row) => row.id)
    for (const id of retired) expect(offered, id).not.toContain(id)
    expect(normalizeConfig({ rows: ['ta_latest', 'ta_action'] }, { stored: true }).rows.map((row) => row.id)).toEqual(['ta_latest'])
    expect(() => normalizeConfig({ rows: ['ta_latest', 'ta_action'] })).toThrow(ConfigError)
  })

  it('normalizes rows, names and preferences', () => {
    const config = normalizeConfig({
      keys: { tmdb: ` ${KEY.toUpperCase()} ` },
      rows: ['ta_classics', { id: 'ta_latest', name: '  New\u0007  films  ' }, 'ta_classics', { id: 'en_popular', name: 'Popular English Movies' }],
      prefs: { hide_upcoming: 1, min_rating: '6.55', min_year: '2010', search: false },
    })
    expect(config).toEqual({
      keys: { tmdb: KEY.toUpperCase(), mdblist: null },
      rows: [{ id: 'ta_classics', name: null }, { id: 'ta_latest', name: 'New films' }, { id: 'en_popular', name: null }],
      prefs: { hide_upcoming: true, hide_in_cinemas: false, hide_adult: true, age_limit: null, min_rating: 6.6, min_year: 2010, search: false, browse: true, discover: ['genre', 'ott', 'year', 'festival', 'birthday', 'cast', 'director', 'composer'] },
      // the ready-made Nuvio collections as they come (tests/collections.test.mjs)
      collections: null,
    })
  })

  it('rejects invalid settings with a readable message', () => {
    const bad = [
      [null, 'object'],
      [{ rows: 'ta_latest' }, 'list'],
      [{ rows: ['nope'] }, 'Unknown row'],
      [{ rows: ['ta_latest'], keys: { tmdb: 'not-a-tmdb-key' } }, 'API Read Access Token'],
      [{ rows: ['ta_latest'], prefs: { min_rating: 11 } }, 'rating'],
      [{ rows: ['ta_latest'], prefs: { min_year: 1800 } }, 'year'],
      [{ rows: [], prefs: { search: false, browse: false } }, 'at least one row'],
    ]
    for (const [input, message] of bad) {
      expect(() => normalizeConfig(input)).toThrow(ConfigError)
      expect(() => normalizeConfig(input)).toThrow(message)
    }
    expect(() => normalizeConfig({ rows: ['ta_latest'] }, { requireTmdbKey: true })).toThrow('own TMDB key')
  })

  it('round-trips through an encrypted token, and rejects tampered or foreign tokens', () => {
    const config = normalizeConfig({ keys: { tmdb: KEY }, rows: DEFAULT_ROW_IDS, prefs: { min_rating: 7 } })
    const token = encryptConfig(config, SECRET)
    expect(token.startsWith('u1.')).toBe(true)
    expect(token).not.toContain(KEY)
    expect(token.length).toBeLessThan(600)
    expect(decryptConfig(token, SECRET)).toEqual(config)
    expect(decryptConfig(token, 'another-secret-that-is-long-enough-xx')).toBeNull()
    const flipped = token.slice(0, -2) + (token.at(-2) === 'A' ? 'B' : 'A') + token.at(-1)
    expect(decryptConfig(flipped, SECRET)).toBeNull()
    expect(decryptConfig('u1.short', SECRET)).toBeNull()
    expect(decryptConfig('../../etc', SECRET)).toBeNull()
    expect(decryptConfig(undefined, SECRET)).toBeNull()
  })

  it('a link made by an older version keeps working when a setting in it is no longer accepted', () => {
    const older = (rows, prefs = {}) => encryptConfig({ keys: { tmdb: KEY, mdblist: null }, rows: rows.map((id) => ({ id, name: null })), prefs: { hide_upcoming: false, hide_adult: true, min_rating: null, min_year: null, search: true, ...prefs } }, SECRET)

    // a row this version doesn't have, and a year out of range: both dropped, the rest kept
    const config = decryptConfig(older(['ta_latest', 'ta_row_removed_since', 'ta_classics'], { min_year: 1800 }), SECRET)
    expect(config.rows.map((row) => row.id)).toEqual(['ta_latest', 'ta_classics'])
    expect(config.keys.tmdb).toBe(KEY)
    expect(config.prefs).toMatchObject({ hide_adult: true, min_year: null })

    // nothing left to show: the link asks to be set up again
    expect(decryptConfig(older(['ta_row_removed_since'], { search: false }), SECRET)).toBeNull()

    // the configure page still refuses the same settings, so the person can fix them
    expect(() => normalizeConfig({ rows: ['ta_latest', 'ta_row_removed_since'] })).toThrow(ConfigError)
    expect(() => normalizeConfig({ rows: ['ta_latest'], prefs: { min_year: 1800 } })).toThrow(ConfigError)
  })

  it('redacts install tokens from paths, and fingerprints keys without revealing them', () => {
    expect(redactPath('/u1.abcDEF_-123/meta/movie/tmdb:1.json')).toBe('/u1.<redacted>/meta/movie/tmdb:1.json')
    expect(redactPath('/manifest.json')).toBe('/manifest.json')
    expect(keyFingerprint(KEY)).toHaveLength(16)
    expect(keyFingerprint(KEY)).not.toContain(KEY.slice(0, 8))
  })

  it('applies read-time filters to rows', () => {
    const row = { release_date: '2015-05-01', vote_average: 7.2 }
    expect(passesUserFilters(row, 'ta_latest', {})).toBe(true)
    expect(passesUserFilters(row, 'ta_latest', { min_rating: 7.5 })).toBe(false)
    expect(passesUserFilters(row, 'ta_latest', { min_year: 2016 })).toBe(false)
    expect(passesUserFilters({ ...row, release_date: '2999-01-01' }, 'ta_latest', { hide_upcoming: true })).toBe(false)
    // the upcoming row keeps upcoming titles
    expect(passesUserFilters({ ...row, release_date: '2999-01-01' }, 'ta_upcoming', { hide_upcoming: true })).toBe(true)
    // no date on TMDB: a film is out when TMDB calls it Released, a series once an episode aired
    const undated = (extra) => passesUserFilters({ vote_average: 7, release_date: '', ...extra }, 'ta_latest', { hide_upcoming: true })
    expect(undated({ media_type: 'movie', status: 'In Production' })).toBe(false)
    expect(undated({ media_type: 'movie', status: 'Released' })).toBe(true)
    expect(undated({ media_type: 'tv', status: 'Returning Series', last_aired: '2020-03-01' })).toBe(true)
    expect(undated({ media_type: 'tv', status: 'In Production', last_aired: null })).toBe(false)
  })

  it('a generated secret is stable between calls', async () => {
    expect(await getConfigSecret()).toBe(await getConfigSecret())
  })
})

describe('Configure API and configured install links', () => {
  const ids = ['movie_tmdb_880001', 'movie_tmdb_880002']
  const ids0 = ids

  beforeAll(async () => {
    await db.insert(titles).values([
      { id: ids[0], tmdb_id: 880001, title: 'Rated Classic', media_type: 'movie', tmdb_language: 'ta', release_date: '1995-01-01', vote_average: 8.1, vote_count: 100 },
      { id: ids[1], tmdb_id: 880002, title: 'Weak Classic', media_type: 'movie', tmdb_language: 'ta', release_date: '1990-01-01', vote_average: 5.0, vote_count: 100 },
    ]).onConflictDoNothing()
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true }))).onConflictDoNothing()
    await db.insert(catalogResults).values(ids.map((id, i) => ({ id: `cfg_${id}`, catalog_id: 'ta_classics', title_id: id, position: i + 1 }))).onConflictDoNothing()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.REQUIRE_USER_KEYS
    clearManifestCache()
  })

  afterAll(async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  })

  it('serves the configure page with every row and preset', async () => {
    const res = await app.request('/configure')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const html = await res.text()
    expect(html).toContain('Create my install link')
    expect(html).toContain('"recommended"')
    expect(html).toContain('This product uses TMDB and the TMDB APIs')
  })

  it('runs only its own script and styles, fetched as versioned files', async () => {
    const res = await app.request('/configure')
    const policy = res.headers.get('content-security-policy')
    expect(policy).toContain("script-src 'self'")
    expect(policy).toContain("style-src 'self'")
    expect(policy).not.toContain('unsafe-inline')
    const html = await res.text()
    expect(html).toMatch(/<script src="\/configure\/page\.js\?v=[\w-]{10}" defer><\/script>/)
    expect(html).toMatch(/<link rel="stylesheet" href="\/configure\/page\.css\?v=[\w-]{10}">/)
    // no script runs from the page itself: the settings travel as data
    expect(html.match(/<script(?![^>]*\bsrc=)(?![^>]*application\/json)[^>]*>/)).toBeNull()
    expect(html).not.toMatch(/\sstyle="/)
    const script = await app.request('/configure/page.js')
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  })

  it('greets someone new at / with what Seetiyo is, the two ways in, the apps, the library live and a preview for shared links', async () => {
    const res = await app.request('/', { headers: { accept: 'text/html,application/xhtml+xml' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('vary')).toMatch(/\bAccept\b/)
    expect(res.headers.get('content-security-policy')).toContain("font-src 'self'")
    const html = await res.text()
    expect(html).toContain('<h1 id="hero-title">Cinema, right on your home screen.</h1>')
    expect(html).toContain('<a class="btn primary big" href="/configure">Set up Seetiyo</a>')
    expect(html).toContain('<a class="btn big" href="/configure#change"><span>Change<span class="roomy"> an existing</span> setup</span></a>')
    expect(html).toMatch(/<script src="\/home\/home\.js\?v=[\w-]{10}" defer><\/script>/)
    expect(html).toContain('<a href="/" aria-current="page">Home</a>')
    // the films behind the top come from rows of the plain manifest, the newest first, and the one shown is named
    const shown = html.match(/data-rows="([^"]+)"/)[1].split(' ')
    const catalogs = (await json(await app.request('/manifest.json'))).catalogs.filter((catalog) => catalog.type === 'movie').map((catalog) => catalog.id)
    expect(shown).toEqual(['ta_latest', 'ta_mixed_popular'])
    expect(html).toContain('<p class="hero-film" id="hero-film" hidden></p>')
    for (const id of shown) expect(catalogs, id).toContain(id)
    // a row as the app shows it, filled in by the page's script from the first of those rows
    const latest = (await json(await app.request('/manifest.json'))).catalogs.find((catalog) => catalog.id === shown[0])
    expect(html).toContain('<section class="wrap sample" id="sample" aria-labelledby="sample-title" hidden>')
    expect(html).toContain(`aria-label="${latest.name}"`)
    // a first thing to try, without the addon
    expect(html).toMatch(/<form class="ask" action="\/dub-check" method="get" role="search">/)
    // where to get the apps, the library live from /api/status, and the first questions
    expect(html).toContain('<a class="text-link" href="https://nuvio.tv" rel="noreferrer">Get Nuvio')
    expect(html).toContain('<a class="text-link" href="https://www.stremio.com/downloads" rel="noreferrer">Get Stremio')
    expect(html).toContain('<p class="live" id="live" hidden>')
    expect(html.match(/<details class="qa">/g)).toHaveLength(5)
    expect(html).not.toMatch(/free addon/i)
    expect(html).not.toMatch(/\sstyle="/)
    // the preview a shared link shows, at this server's address
    expect(html).toContain('<link rel="canonical" href="http://localhost/">')
    expect(html).toContain('<meta property="og:image" content="http://localhost/brand/share.jpg">')
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">')
    expect(html).toContain('<meta name="description" content="A Tamil addon for Nuvio and Stremio: movies, series and dubs')
    expect(html).toContain(`<span>Version ${VERSION}</span>`)
    for (const [path, type] of [['/brand/share.jpg', 'image/jpeg'], ['/fonts/baloo2-800-latin.woff2', 'font/woff2'], ['/home/home.js', 'text/javascript; charset=utf-8']]) {
      const file = await app.request(path)
      expect(file.status, path).toBe(200)
      expect(file.headers.get('content-type'), path).toBe(type)
    }
  })

  it('sets someone new up on one page: Quick setup or Build your own, beside their home screen, and one Create button', async () => {
    const html = await (await app.request('/configure')).text()
    // the screens: making the home screen, the link, coming back, saved
    for (const id of ['screen-make', 'screen-install', 'screen-change', 'screen-saved']) expect(html).toContain(`id="${id}"`)
    // starting points, the home screen to shape, the rows to add back, adding a row, who is watching
    for (const id of ['presets', 'rows', 'rows-off', 'add-input', 'ages', 'hide-adult', 'create', 'preview', 'preview-rows', 'peek-open']) expect(html).toContain(`id="${id}"`)
    expect(html).toContain('<h1 class="display" id="make-title" tabindex="-1">Make your home screen</h1>')
    // two ways, Quick setup first; Build your own's steps, Create last
    // it opens at Quick setup, with a starting point picked: Create is all that is left
    expect(html).toMatch(/<button[^>]*role="tab" id="mode-quick" aria-selected="true"[^>]*><span class="mode-name">Quick setup<\/span>/)
    expect(html).toContain('<div class="stage" id="stage" role="tabpanel" aria-labelledby="mode-quick">')
    expect(html).toContain('A starting point is already picked. Create your link now, or change anything first.')
    expect(html).toMatch(/<button[^>]*role="tab" id="mode-build" aria-selected="false"[^>]*><span class="mode-name">Build your own<\/span>/)
    expect([...html.matchAll(/<button type="button" class="step" data-step="([a-z]+)">/g)].map((m) => m[1])).toEqual(['rows', 'discover', 'keys', 'create'])
    // each step tab with room for what it holds (the page fills it in), and one bar at the foot for both ways
    for (const step of ['keys', 'rows', 'discover', 'create']) expect(html).toContain(`<span class="step-count" id="step-count-${step}"></span>`)
    expect(html).toMatch(/<div class="step-nav" id="step-nav" hidden>\n<p class="hint quick-more" id="quick-more">/)
    // an age limit that came with a starting point says so, with the way back
    expect(html).toContain('<p class="hint" id="age-from" hidden><span id="age-from-words"></span> <button type="button" class="link-btn" id="age-from-back"></button></p>')
    // See it beside the two ways, the same for both, not with the steps of one
    expect(html).toMatch(/<div class="ways-line">\n<div class="modes" id="modes"[\s\S]*?<\/div>\n<button type="button" class="peek-side" id="peek-side"[^>]*>[\s\S]*?<\/button>\n<\/div>\n<div class="steps-line">/)
    // on a phone: shorter words beside the full ones, Who is watching in a line, the bar at the foot
    // of the window (the script puts Back, Next and Create in it)
    for (const words of ['A starting point is picked: create your link, or change it first.', 'Type a star, a director, any word or an MDBList link, or pick a kind of row below.', 'Drag by the handle; the pencil renames or moves, the cross takes one off']) expect(html).toContain(`<span class="phone-words">${words}</span>`)
    expect(html).toContain('<button type="button" class="who-fold" id="who-fold" aria-expanded="false" aria-controls="who-row">')
    expect(html).toContain('<div class="who-row" id="who-row">')
    expect(html).toMatch(/<div class="peek-bar" id="peek-bar">\n<button type="button" class="peek" id="peek-open">/)
    // and the same bar on the Collections screen, for Copy my collections once one is on
    expect(html).toContain('<div class="peek-bar full" id="colls-bar" hidden>\n<p class="bar-count" id="colls-bar-count" role="status"></p>\n</div>\n</section>')
    // Save, beside Copy, shows only where the device has a share menu
    expect(html).toContain('id="save-code" aria-label="Save the edit code in another app" hidden>Save</button>')
    // Rows: take them all off, to start from none; keys checked on paste and at Enter
    expect(html).toContain('<button type="button" class="link-btn" id="rows-clear">take them all off</button>')
    expect(html).toContain('<span id="rows-reset-words"> Or go <button type="button" class="link-btn" id="rows-reset">back to Recommended</button>.</span>')
    expect(html).toContain('A pasted key is checked at once; Enter checks a typed one and goes on.')
    expect(html.match(/enterkeyhint="next"/g)).toHaveLength(2)
    // each part once, naming the way or the steps it shows in
    const parts = Object.fromEntries([...html.matchAll(/<section class="part[^"]*"(?: id="([a-z-]+)")? data-in="([a-z ]+)" aria-label(?:ledby)?="([^"]+)/g)].map((m) => [m[1] || m[3], m[2]]))
    expect(parts).toEqual({
      'start-title': 'quick', 'part-rows': 'rows', 'add-title': 'rows', 'part-discover': 'discover', 'part-filters': 'discover', 'part-search': 'discover',
      'part-keys': 'keys', 'part-storage': 'create', 'part-check': 'create', 'part-create': 'quick create',
    })
    // Add a row: every kind to look through, with how many rows it has, in place of example words
    const kinds = [...html.matchAll(/data-browse="([A-Za-z]+)" aria-pressed="false">([A-Za-z]+) <span class="browse-count">(\d+)<\/span>/g)].map((m) => [m[1], m[2], Number(m[3])])
    // (streaming services come from the library, and a kind with none has no button)
    expect(kinds.map(([group]) => group).filter((group) => group !== 'Streaming')).toEqual(['Genre', 'Decade', 'Festival', 'Birthdays'])
    for (const [, , count] of kinds) expect(count).toBeGreaterThan(0)
    expect(html).not.toContain('data-try=')
    // the keys say they are optional here; a setup left on the device can be started afresh;
    // a link once made offers one for a child
    expect(html).toContain('Both keys are optional on this server; with none, press Next.')
    expect(html).toMatch(/<p class="hint draft-note" id="draft-note" hidden>Your setup from before is back[^<]*<button type="button" class="link-btn" id="draft-fresh">Start afresh<\/button><\/p>/)
    expect(html).toContain('<button type="button" class="btn quiet" id="install-child">Make one for a child</button>')
    for (const id of ['discover', 'hide-upcoming', 'hide-in-cinemas', 'ratings', 'min-year', 'search', 'tmdb-key', 'mdblist-key', 'keep-in-link', 'check-list']) expect(html.match(new RegExp(`id="${id}"`, 'g')), id).toHaveLength(1)
    // Discover: the lists in two groups, by title and by person; the filters say where they apply,
    // and a year is a tap away, another one in the box beside
    for (const id of ['discover-titles', 'discover-people', 'filters-about', 'years']) expect(html.match(new RegExp(`id="${id}"`, 'g')), id).toHaveLength(1)
    // Create: where the settings are kept said by the switch and on the Create card; the words under the switch only for a link's settings (the page fills them in)
    expect(html).toContain('<p class="hint" id="storage-hint" hidden></p>')
    // the switch is on the Create card, which Quick setup and Build your own share
    expect(html).toMatch(/id="part-create" data-in="quick create"[\s\S]*?<label class="switch-line keep-line" id="keep-line"><input[^>]*id="keep-in-link">[\s\S]*?id="create-hint"[\s\S]*?id="create"/)
    // what a newcomer does not need is folded away in Quick setup: the page puts the switch there
    expect(html).toMatch(/<details class="code-more" id="quick-options">\n<summary>More options <span id="quick-options-on"><\/span><\/summary>\n<div class="quick-options" id="quick-options-in">\n<label class="switch-line"><input[^>]*id="quick-in-cinemas">/)
    // each group says once what its lists hold (the page fills it in)
    for (const group of ['titles', 'people']) expect(html).toContain(`<small class="discover-holds" id="discover-${group}-holds"></small></h3>`)
    expect(html).toContain('For your home rows, the Discover lists and search. By year still offers every year.')
    expect(html).toContain('<p class="hint rating-about" id="rating-about">Titles too new to be rated are hidden too.</p>')
    expect(html).toContain('<button type="button" class="link-btn" id="discover-reset">Back to the defaults</button> for the lists, filters and search')
    expect(html).toMatch(/<p class="status ok discover-reset" id="discover-undo" hidden>[^<]*<button type="button" class="link-btn" id="discover-undo-btn">Undo<\/button>/)
    expect(html).toMatch(/<div class="chip-set" id="years"><input class="field year-other" type="number" id="min-year"[^>]*aria-label="Another year">/)
    expect(html).not.toContain('id="more-toggle"')
    // "Keep my settings only in the link": off unless chosen
    expect(html).not.toMatch(/id="keep-in-link"[^>]*checked/)
    // the link once made: its warning, the box for a link holding its settings, and the edit code
    // the link is copied, not shown: its box is there only for a browser that does not copy
    expect(html).toMatch(/<input[^>]* id="install-link"[^>]* hidden>/)
    expect(html).toContain('Don&rsquo;t share your link unless you need to')
    expect(html).toContain('Your settings are only in this link')
    expect(html).toContain('id="edit-code-box"')
    // every row the server knows comes to the page, by its id
    const data = JSON.parse(html.match(/<script type="application\/json" id="setup-data">([\s\S]*?)<\/script>/)[1])
    expect(JSON.stringify(data)).toContain('"recommended"')
    for (const id of ROWS.map((row) => row.id)) expect(JSON.stringify(data), id).toContain(`"${id}"`)
    expect(html).not.toMatch(/free addon/i)
    expect(html).toContain('<link rel="canonical" href="http://localhost/configure">')
    expect(html).toContain('<meta name="description" content="Set up Seetiyo in about two minutes')
  })

  it('has the keys as the first step only where the server needs one', async () => {
    const steps = async () => [...(await (await app.request('/configure')).text()).matchAll(/class="step" data-step="([a-z]+)"/g)].map((m) => m[1])
    expect(await steps()).toEqual(['rows', 'discover', 'keys', 'create'])
    process.env.REQUIRE_USER_KEYS = 'true'
    try {
      expect(await steps()).toEqual(['keys', 'rows', 'discover', 'create'])
      // and the first words ask for it
      expect(await (await app.request('/configure')).text()).toContain('Add your TMDB key and create your link, or change anything first.')
    } finally {
      delete process.env.REQUIRE_USER_KEYS
    }
  })

  it('has Your link on a page of its own: the same page, opened on it, never indexed', async () => {
    const res = await app.request('/link')
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<title>Your link - Seetiyo</title>')
    expect(html).toContain('<a href="/link" aria-current="page">Your link</a>')
    expect(html).not.toContain('rel="canonical"')
    expect(html).toContain('<meta name="robots" content="noindex')
    expect(html).toContain('id="screen-nolink"')
    expect(html).toContain('id="nolink-input"') // a code or a link opens there
    const card = html.match(/<section class="screen" id="screen-nolink"[\s\S]*?<\/section>\n<\/div>\n<\/section>/)[0]
    expect(card).toContain('Paste your install link, or type your edit code.')
    expect(card).toContain('Lost both? Make a new link.')
    expect(card).not.toContain('Cancel') // nothing was begun
    expect(JSON.parse(html.match(/<script type="application\/json" id="setup-data">([\s\S]*?)<\/script>/)[1]).start).toBe('link')
    // the Saved screen leads to it too
    expect(html).toContain('id="saved-link">See your link</button>')
  })

  it('has Collections for Nuvio on a page of their own, opened on its screen, all off until turned on', async () => {
    const res = await app.request('/collections')
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<title>Tamil collections for Nuvio - Seetiyo</title>')
    expect(html).toContain('<a href="/collections" aria-current="page">Collections</a>')
    // no element is named as a screen's address (#setup, #collections, #link…), or the browser
    // scrolls down to it when the page opens
    for (const hash of ['setup', 'collections', 'link', 'change', 'saved']) expect(html, hash).not.toContain(`id="${hash}"`)
    for (const id of ['screen-collections', 'colls-list', 'coll-editor', 'colls-keep', 'colls-have-input', 'copy-collections-text']) expect(html).toContain(`id="${id}"`)
    expect(html).toContain('<link rel="canonical" href="http://localhost/collections">')
    // the list first, then the way in for those already set up; how to import waits for a collection
    expect(html.indexOf('id="colls-list"')).toBeLessThan(html.indexOf('id="colls-keep"'))
    expect(html).toContain('<div class="callout colls-making" id="colls-making" hidden>')
    expect(html).toContain('<div class="colls-ways" id="colls-ways" hidden>')
    const data = JSON.parse(html.match(/<script type="application\/json" id="setup-data">([\s\S]*?)<\/script>/)[1])
    expect(data.start).toBe('collections')
    // the setup page has no collections of its own, and opens on Set up
    const setup = await (await app.request('/configure')).text()
    expect(JSON.parse(setup.match(/<script type="application\/json" id="setup-data">([\s\S]*?)<\/script>/)[1]).start).toBe('make')
    // a saved link's collections: the page of that link, opened on Collections
    const base = await createLink({ rows: [{ id: 'ta_classics', name: null }] })
    const own = await (await app.request(`${base}/collections`)).text()
    expect(own).toContain('<title>Your collections - Seetiyo</title>')
    expect(own).not.toContain('rel="canonical"')
    expect(JSON.parse(own.match(/<script type="application\/json" id="setup-data">([\s\S]*?)<\/script>/)[1]).start).toBe('collections')
  })

  it('opened from an install link, goes to its settings, with no preview of it', async () => {
    const base = await createLink({ rows: [{ id: 'ta_classics', name: 'Old gold' }] })
    const html = await (await app.request(`${base}/configure`)).text()
    expect(html).toContain('<title>Your settings - Seetiyo</title>')
    expect(html).toContain('id="screen-change"')
    expect(html).toContain('id="unlock"')
    expect(html).not.toContain('property="og:')
    expect(html).not.toContain('rel="canonical"')
    expect(html).toContain('id="keep-in-link"')
  })

  it('gives poster previews for the setup page, with the settings applied', async () => {
    await db.update(titles).set({ poster_path: '/rated.jpg' }).where(eq(titles.id, ids[0]))
    await db.update(titles).set({ poster_path: '/weak.jpg' }).where(eq(titles.id, ids[1]))
    try {
      const all = await json(await post('/api/config/previews', { rows: ['ta_classics', 'mdbl_x_123', 'no_such_row'], prefs: {} }))
      expect(all.previews.ta_classics).toEqual(['https://image.tmdb.org/t/p/w154/rated.jpg', 'https://image.tmdb.org/t/p/w154/weak.jpg'])
      // MDBList rows need the person's key; an unknown row is dropped
      expect(Object.keys(all.previews)).toEqual(['ta_classics'])
      const rated = await json(await post('/api/config/previews', { rows: ['ta_classics'], prefs: { min_rating: 7 } }))
      expect(rated.previews.ta_classics).toEqual(['https://image.tmdb.org/t/p/w154/rated.jpg'])
      expect((await post('/api/config/previews', { rows: 'ta_classics' })).status).toBe(400)
      // no row with a preview, and search off: nothing to show, and no failure
      expect(await json(await post('/api/config/previews', { rows: ['mdbl_x_123'], prefs: { search: false } }))).toEqual({ previews: {} })
      expect((await post('/api/config/previews', { rows: ['ta_classics'], prefs: { discover: 'x' } })).status).toBe(200)
    } finally {
      await db.update(titles).set({ poster_path: null }).where(inArray(titles.id, ids))
    }
  })

  it('unreleased titles are hidden by default, except in the Upcoming row', async () => {
    const soon = 'movie_tmdb_880009'
    // two films TMDB has no date for: one still being made, one long out
    const undated = ['movie_tmdb_880010', 'movie_tmdb_880011']
    await db.insert(titles).values([
      { id: soon, tmdb_id: 880009, title: 'Not Out Yet', media_type: 'movie', tmdb_language: 'ta', release_date: '2999-01-01', poster_path: '/soon.jpg' },
      { id: undated[0], tmdb_id: 880010, title: 'Still Being Made', media_type: 'movie', tmdb_language: 'ta', release_date: '', status: 'In Production' },
      { id: undated[1], tmdb_id: 880011, title: 'Old And Undated', media_type: 'movie', tmdb_language: 'ta', release_date: '', status: 'Released' },
    ])
    await db.insert(languageClassifications).values([soon, ...undated].map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })))
    await db.insert(catalogResults).values([
      { id: 'cfg_soon_classics', catalog_id: 'ta_classics', title_id: soon, position: 90 },
      { id: 'cfg_soon_upcoming', catalog_id: 'ta_upcoming', title_id: soon, position: 1 },
      { id: 'cfg_soon_latest', catalog_id: 'ta_latest', title_id: soon, position: 0 },
      { id: 'cfg_undated_0', catalog_id: 'ta_classics', title_id: undated[0], position: 91 },
      { id: 'cfg_undated_1', catalog_id: 'ta_classics', title_id: undated[1], position: 92 },
    ])
    try {
      expect(defaultConfig().prefs.hide_upcoming).toBe(true)
      const names = async (base, rowId) => {
        const manifest = await json(await app.request(`${base}/manifest.json`))
        const row = manifest.catalogs.find((c) => c.id === rowId)
        return (await json(await app.request(`${base}/catalog/${row.type}/${row.id}.json`))).metas.map((m) => m.name)
      }
      // a new link that says nothing about it: hidden in an ordinary row, shown in Upcoming
      const byDefault = await createLink({ rows: ['ta_classics', 'ta_upcoming'], prefs: { search: false, browse: false } })
      const classics = await names(byDefault, 'ta_classics')
      expect(classics).not.toContain('Not Out Yet')
      expect(classics).not.toContain('Still Being Made')
      expect(classics).toContain('Old And Undated')
      expect(await names(byDefault, 'ta_upcoming')).toContain('Not Out Yet')
      // a link that turned it off shows unreleased titles everywhere
      const turnedOff = await createLink({ rows: ['ta_classics', 'ta_upcoming'], prefs: { search: false, hide_upcoming: false } })
      expect(await names(turnedOff, 'ta_classics')).toContain('Not Out Yet')
      // and the choice is kept with the link
      expect((await readSavedLink(turnedOff.slice(4))).config.prefs.hide_upcoming).toBe(false)
      // a plain request behaves like a new link
      const plain = (await json(await app.request('/catalog/movie/ta_classics.json?limit=100'))).metas.map((m) => m.name)
      expect(plain).toContain('Rated Classic')
      expect(plain).not.toContain('Not Out Yet')
      // the setup page's previews follow the same rule
      const soonPoster = 'https://image.tmdb.org/t/p/w154/soon.jpg'
      const previews = async (prefs) => (await json(await post('/api/config/previews', { rows: ['ta_latest', 'ta_upcoming'], prefs }))).previews
      const hidden = await previews({ hide_upcoming: true })
      expect(hidden.ta_upcoming).toContain(soonPoster)
      expect(hidden.ta_latest).not.toContain(soonPoster)
      expect((await previews({ hide_upcoming: false })).ta_latest).toContain(soonPoster)
    } finally {
      await db.delete(catalogResults).where(inArray(catalogResults.title_id, [soon, ...undated]))
      await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, [soon, ...undated]))
      await db.delete(titles).where(inArray(titles.id, [soon, ...undated]))
    }
  })

  it('a link that chose the reality row shows it (no plain manifest does)', async () => {
    const base = await createLink({ rows: ['ta_latest', 'ta_reality'], prefs: { search: false, browse: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    expect(manifest.catalogs.map((c) => [c.id, c.type, c.name])).toEqual([
      ['ta_latest', 'movie', 'Latest Tamil Movies'],
      ['ta_reality', 'series', 'Tamil Reality Shows'],
    ])
  })

  it('creates a link whose manifest shows the chosen rows, in order, with names', async () => {
    const base = await createLink({ rows: ['ta_classics', { id: 'en_popular', name: 'அம்மா பிடித்தவை' }], prefs: { search: false, browse: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    expect(manifest.catalogs.map((c) => [c.id, c.name])).toEqual([
      ['ta_classics', 'Tamil Classics'],
      ['en_popular', 'அம்மா பிடித்தவை'],
    ])
    expect(manifest.behaviorHints).toEqual({ configurable: true, configurationRequired: false })
  })

  it('adds the search rows unless turned off', async () => {
    const base = await createLink({ rows: ['ta_latest'], prefs: { browse: false } })
    const manifest = await json(await app.request(`${base}/manifest.json`))
    expect(manifest.catalogs.map((c) => c.id)).toEqual(['ta_latest', 'ta_search_movies', 'ta_search_series'])
    expect(manifest.catalogs[1].extra.map((e) => e.name)).toContain('search')
  })

  it('keeps a row’s id whatever the rows, so the apps keep each row and collection in its place', async () => {
    const ids = async (rows) => (await json(await app.request(`${await createLink({ rows, prefs: { search: false, browse: false } })}/manifest.json`))).catalogs.map((c) => c.id)
    // Nuvio keeps a place on its home screen for each id, and puts an id it has not seen
    // before at the bottom: below the collections, were the ids to change with the rows
    expect(await ids(['ta_latest', 'ta_classics'])).toEqual(['ta_latest', 'ta_classics'])
    expect(await ids(['ta_classics', { id: 'ta_latest', name: 'New films' }])).toEqual(['ta_classics', 'ta_latest'])
    process.env.HIDE_EMPTY_CATALOGS = 'true'
    try {
      // a row hidden while it is empty comes back with the same id
      const base = await createLink({ rows: ['ta_reality', 'ta_classics'], prefs: { search: false, browse: false } })
      const shown = async () => { clearManifestCache(); return (await json(await app.request(`${base}/manifest.json`))).catalogs.map((c) => c.id) }
      await db.delete(catalogResults).where(eq(catalogResults.catalog_id, 'ta_reality'))
      expect(await shown()).toEqual(['ta_classics'])
      await db.insert(catalogResults).values({ id: 'cfg_reality', catalog_id: 'ta_reality', title_id: ids0[0], position: 1 })
      expect(await shown()).toEqual(['ta_reality', 'ta_classics'])
    } finally {
      delete process.env.HIDE_EMPTY_CATALOGS
      await db.delete(catalogResults).where(eq(catalogResults.id, 'cfg_reality'))
    }
  })

  it('serves a row by its id, and not a row the link does not have', async () => {
    const base = await createLink({ rows: ['ta_classics'] })
    expect((await json(await app.request(`${base}/catalog/movie/ta_classics.json`))).metas.map((m) => m.name)).toContain('Rated Classic')
    expect((await app.request(`${base}/catalog/movie/ta_latest.json`)).status).toBe(404)
    expect((await app.request(`${base}/catalog/movie/ta_classics~4f9a1c.json`)).status).toBe(404)
  })

  it('serves only the chosen rows, with the read-time filters applied', async () => {
    const base = await createLink({ rows: ['ta_classics'], prefs: { min_rating: 7 } })
    const res = await app.request(`${base}/catalog/movie/ta_classics.json`)
    expect(res.status).toBe(200)
    const names = (await json(res)).metas.map((m) => m.name)
    expect(names).toContain('Rated Classic')
    expect(names).not.toContain('Weak Classic')
    expect((await app.request(`${base}/catalog/movie/ta_latest.json`)).status).toBe(404)
    // the plain route is unaffected
    const plain = (await json(await app.request('/catalog/movie/ta_classics.json'))).metas.map((m) => m.name)
    expect(plain).toContain('Weak Classic')
  })

  it('reopens the configure page with the saved settings', async () => {
    const base = await createLink({ rows: [{ id: 'ta_classics', name: 'Old gold' }] })
    const html = await (await app.request(`${base}/configure`)).text()
    expect(html).toContain('Old gold')
    expect(html).not.toContain('no longer works')
  })

  it('a link that cannot be read asks for reconfiguration instead of failing', async () => {
    const bad = `/u1.${'A'.repeat(60)}`
    const manifest = await json(await app.request(`${bad}/manifest.json`))
    expect(manifest.catalogs).toEqual([])
    expect(manifest.behaviorHints.configurationRequired).toBe(true)
    expect((await json(await app.request(`${bad}/catalog/movie/ta_classics.json`))).metas).toEqual([])
    const page = await (await app.request(`${bad}/configure`)).text()
    expect(page).toContain('no longer works')
    expect(page).toContain('<title>Your settings - Seetiyo</title>')
    expect(page).not.toContain('property="og:')
  })

  it('rejects invalid settings', async () => {
    const res = await post('/api/config', { settings: { rows: ['nope'] } })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain('Unknown row')
    expect((await post('/api/config', 'not an object')).status).toBe(400)
  })

  it('checks the TMDB key before saving it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
    let res = await post('/api/config', { settings: { keys: { tmdb: KEY }, rows: ['ta_latest'] } })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain('did not accept')
    expect(String(fetchMock.mock.calls[0][0])).toContain(`api_key=${KEY}`)

    fetchMock.mockResolvedValue(new Response('{"images":{}}', { status: 200 }))
    res = await post('/api/config', { settings: { keys: { tmdb: KEY }, rows: ['ta_latest'] } })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.manifest_url).not.toContain(KEY)
    expect(body.manifest_url).toMatch(/\/manifest\.json$/)
  })

  it('tests a key on request', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"images":{}}', { status: 200 }))
    expect(await json(await post('/api/config/test-key', { tmdb_key: KEY }))).toEqual({ valid: true })
    const malformed = await post('/api/config/test-key', { tmdb_key: 'abc' })
    expect(malformed.status).toBe(400)
  })

  it('uses the link\'s own TMDB key for lookups of new titles', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"images":{}}', { status: 200 }))
    const base = await createLink({ keys: { tmdb: KEY }, rows: ['ta_latest'] })
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(new Response('{"success":false,"status_message":"not found"}', { status: 404 }))
    titleCache.clear()
    await app.request(`${base}/meta/movie/tmdb:880999.json`)
    expect(fetchMock).toHaveBeenCalled()
    expect(String(fetchMock.mock.calls[0][0])).toContain(`api_key=${KEY}`)
  })

  it('REQUIRE_USER_KEYS: the plain manifest asks for configuration and links need a key', async () => {
    process.env.REQUIRE_USER_KEYS = 'true'
    clearManifestCache()
    const manifest = await json(await app.request('/manifest.json'))
    expect(manifest.catalogs).toEqual([])
    expect(manifest.behaviorHints.configurationRequired).toBe(true)
    const res = await post('/api/config', { settings: { rows: ['ta_latest'] } })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain('own TMDB key')
    // and plain lookups of titles not in the database are refused
    const meta = await app.request('/meta/movie/tmdb:880998.json')
    expect(meta.status).toBe(403)
  })

  it('the default settings match the plain manifest rows', () => {
    expect(defaultConfig().rows.map((row) => row.id)).toEqual(DEFAULT_ROW_IDS)
  })
})

describe('Small API fixes from the audit', () => {
  it('shows browsers at / the home page, and API clients get JSON', async () => {
    const browser = await app.request('/', { headers: { accept: 'text/html,application/xhtml+xml' } })
    expect(browser.status).toBe(200)
    expect(await browser.text()).toContain('href="/configure"')
    // a search engine or a link preview may ask for anything: the page too
    for (const headers of [{}, { accept: '*/*' }]) {
      const crawler = await app.request('/', { headers })
      expect(crawler.headers.get('content-type')).toMatch(/^text\/html/)
      expect(await crawler.text()).toContain('<meta property="og:image"')
    }
    const client = await app.request('/', { headers: { accept: 'application/json' } })
    expect(client.headers.get('vary')).toMatch(/\bAccept\b/)
    expect((await client.json()).configure).toBe('/configure')
  })

})
