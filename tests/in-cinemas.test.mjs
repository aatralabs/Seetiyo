// "Hide films still only in cinemas": a new film stays out of the rows and the lists until it
// is online in any country, or until 60 days after its release. Search still finds it. Off
// unless turned on
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { inArray } from 'drizzle-orm'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { getListRowMetas, clearListRowCache } from '../src/mdblist/list-rows.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'
import { SYNC_TASKS } from '../src/worker/tasks.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, titleStreaming } from '../src/db/schema.js'
import { normalizeConfig, encryptConfig, decryptConfig, defaultConfig } from '../src/config/user-config.js'
import { getConfigSecret } from '../src/config/secret.js'
import { isoDateInDays as day } from '../src/helpers.js'

const ROWS = { search: true, hide_adult: true }
const on = { ...ROWS, hide_in_cinemas: true }
const link = async (prefs, rows = ['ta_latest', 'ta_upcoming']) => encryptConfig(normalizeConfig({ rows, prefs }), await getConfigSecret())
const names = async (path) => {
  const res = await app.request(path)
  expect(res.status).toBe(200)
  return (await res.json()).metas.map((meta) => meta.name)
}

// Each title: when it came out, and what TMDB says of it (streaming null: never looked up)
const subscription = { IN: { 8: { kinds: ['flatrate'], since: null } } }
const FILMS = {
  cinema: { release: -30, streaming: {} },
  firstDay: { release: 0, streaming: {} },
  lastDay: { release: -60, streaming: {} },
  neverLookedUp: { release: -30, streaming: null },
  leftEveryService: { release: -30, streaming: { providers: { IN: {} } } },
  digitalSoon: { release: -30, streaming: { digital: { IN: day(3), US: day(1) } } },
  serviceAbroad: { release: -30, streaming: { providers: { IN: {}, US: subscription.IN } }, shown: true },
  digitalAbroad: { release: -30, streaming: { digital: { IN: day(3), US: day(-3) } }, shown: true },
  onService: { release: -30, streaming: { providers: subscription }, shown: true },
  digitalOut: { release: -30, streaming: { digital: { IN: day(0) } }, shown: true },
  older: { release: -61, streaming: {}, shown: true },
  olderNeverLookedUp: { release: -400, streaming: null, shown: true },
  series: { release: -30, streaming: {}, shown: true, media: 'tv' },
}
const list = Object.entries(FILMS).map(([name, film], i) => ({ name: `Thirai ${name}`, media: 'movie', ...film, tmdb: 998100 + i, id: `${film.media ?? 'movie'}_tmdb_${998100 + i}` }))
const soon = { name: 'Thirai soon', id: 'movie_tmdb_998190', tmdb: 998190, media: 'movie', release: 20, streaming: {} }
const all = [...list, soon]
const allIds = all.map((film) => film.id)
const films = list.filter((film) => film.media === 'movie')
const shownFilms = films.filter((film) => film.shown).map((film) => film.name).sort()

const cleanup = async () => {
  await db.delete(catalogResults).where(inArray(catalogResults.title_id, allIds))
  await db.delete(languageClassifications).where(inArray(languageClassifications.title_id, allIds))
  await db.delete(titles).where(inArray(titles.id, allIds))
}

beforeAll(async () => {
  process.env.RATE_LIMIT_DISABLED = 'true'
  await cleanup()
  await db.insert(titles).values(all.map((film) => ({ id: film.id, tmdb_id: film.tmdb, title: film.name, media_type: film.media, tmdb_language: 'ta', release_date: day(film.release), poster_path: `/${film.tmdb}.jpg`, popularity: 5, vote_average: 7, vote_count: 9, is_adult: false, imdb_id: '', logo_path: '', extras_synced_at: new Date() })))
  await db.insert(languageClassifications).values(allIds.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })))
  await db.insert(titleStreaming).values(all.filter((film) => film.streaming).map((film) => ({ title_id: film.id, providers: film.streaming.providers ?? {}, digital_dates: film.streaming.digital ?? {} })))
  await db.insert(catalogResults).values([
    ...films.map((film, position) => ({ id: `ns_${film.id}`, catalog_id: 'ta_latest', title_id: film.id, position: 500 + position })),
    { id: 'ns_series', catalog_id: 'ta_mixed_trending', title_id: 'tv_tmdb_998112', position: 500 },
    { id: 'ns_cinema_trending', catalog_id: 'ta_mixed_trending', title_id: 'movie_tmdb_998100', position: 501 },
    { id: 'ns_soon', catalog_id: 'ta_upcoming', title_id: soon.id, position: 500 },
  ])
})
afterEach(() => {
  vi.restoreAllMocks()
  clearSearchFallbackCache()
  clearListRowCache()
})
afterAll(async () => {
  delete process.env.RATE_LIMIT_DISABLED
  await cleanup()
})

describe('the setting', () => {
  it('is off unless turned on, and an install link keeps it', async () => {
    const secret = await getConfigSecret()
    expect(defaultConfig().prefs.hide_in_cinemas).toBe(false)
    expect(normalizeConfig({ rows: ['ta_latest'], prefs: {} }).prefs.hide_in_cinemas).toBe(false)
    expect(decryptConfig(await link({}), secret).prefs.hide_in_cinemas).toBe(false)
    expect(decryptConfig(await link(on), secret).prefs.hide_in_cinemas).toBe(true)
  })

  it('has a switch on the setup page, in both ways to set up', async () => {
    const html = await (await app.request('/configure')).text()
    const part = (id) => html.match(new RegExp(`<section class="[^"]*"(?: id="[^"]*")? data-in="[a-z ]+" aria-labelledby="${id}">[\\s\\S]*?</section>`))[0]
    const words = (section, id) => section.match(new RegExp(`<label class="switch-line[^"]*"><input type="checkbox" role="switch" class="sw" id="${id}">([\\s\\S]*?)</label>`))?.[1]
    // Quick setup has only this one of the filters, in the same words
    const quick = part('start-title')
    expect(quick).toContain('data-in="quick"')
    expect(words(quick, 'quick-in-cinemas')).toContain('Hide films still only in cinemas')
    expect(words(quick, 'quick-in-cinemas')).toBe(words(part('filters-title'), 'hide-in-cinemas'))
    expect(quick.match(/type="checkbox"/g)).toHaveLength(1)
    // the step that holds the filters says so
    expect(html).toContain('<button type="button" class="step" data-step="discover"><span class="step-name">Discover &amp; filters</span>')
  })
})

describe('a film still only in cinemas', () => {
  const ours = (metas) => metas.filter((name) => name.startsWith('Thirai')).sort()

  it('leaves a row until it is online somewhere or 60 days old', async () => {
    expect(ours(await names(`/${await link(ROWS)}/catalog/movie/ta_latest.json?limit=100`))).toEqual(films.map((film) => film.name).sort())
    expect(ours(await names(`/${await link(on)}/catalog/movie/ta_latest.json?limit=100`))).toEqual(shownFilms)
  })

  it('is still found by search, also when only TMDB has it', async () => {
    const found = (id, release) => ({ id, tmdb_id: id, media_type: 'movie', title: `Thirai ${id}`, release_date: day(release), poster_path: '/t.jpg', popularity: 1, original_language: 'ta' })
    vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([found(998196, -30), found(998197, -300)])
    const token = async (prefs) => encryptConfig(normalizeConfig({ rows: ['ta_latest'], keys: { tmdb: '0123456789abcdef0123456789abcdef' }, prefs }), await getConfigSecret())
    const search = async (prefs) => ours(await names(`/${await token(prefs)}/catalog/movie/ta_search_movies/search=thirai.json`))
    expect(await search(on)).toEqual([...films.map((film) => film.name), 'Thirai 998196', 'Thirai 998197'].sort())
  })

  it('leaves the Discover lists', async () => {
    const year = day(-30).slice(0, 4)
    const base = await link({ ...on, discover: ['year'] })
    const found = ours(await names(`/${base}/catalog/movie/ta_browse_year_movies/genre=${year}.json`))
    expect(found).toContain('Thirai onService')
    expect(found).not.toContain('Thirai cinema')
  })

  it('leaves a list row; a title that is not stored stays, as its date is not known', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(
      [...films.slice(0, 1), ...films.filter((film) => film.shown), { tmdb: 998195, name: 'Not Stored' }]
        .map((film) => ({ id: film.tmdb, ids: { tmdb: film.tmdb }, mediatype: 'movie', title: film.name, release_year: new Date().getFullYear() }))))))
    try {
      const metas = await getListRowMetas({ listId: 9981, kind: 'movie', key: 'k'.repeat(25), prefs: { hide_in_cinemas: true } })
      expect(metas.map((meta) => meta.name).sort()).toEqual(['Not Stored', ...shownFilms])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the rule for one stored title is the rule for a row', async () => {
    const found = await CatalogEngine.getPreviewsByIds(list.map((film) => film.id), { hide_in_cinemas: true })
    expect(Object.fromEntries(list.map((film) => [film.name, found.get(film.id).passes]))).toEqual(Object.fromEntries(list.map((film) => [film.name, Boolean(film.shown)])))
  })

  it('the Upcoming row still shows what is coming', async () => {
    expect(await names(`/${await link(on)}/catalog/movie/ta_upcoming.json?limit=100`)).toContain(soon.name)
  })

  it('a film not out yet is not online either, also with unreleased titles shown', async () => {
    const prefs = { hide_upcoming: false, hide_in_cinemas: true }
    expect((await CatalogEngine.getPreviewsByIds([soon.id], prefs)).get(soon.id).passes).toBe(false)
  })

  it("the setup page's previews follow it, and leave series and the Upcoming row alone", async () => {
    const poster = (tmdb) => `https://image.tmdb.org/t/p/w154/${tmdb}.jpg`
    const posters = async (prefs) => (await (await app.request('/api/config/previews', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rows: ['ta_upcoming', 'ta_mixed_trending'], prefs }) })).json()).previews
    expect((await posters({})).ta_mixed_trending).toEqual([poster(998112), poster(998100)])
    const hidden = await posters({ hide_in_cinemas: true })
    expect(hidden.ta_mixed_trending).toEqual([poster(998112)])
    expect(hidden.ta_upcoming).toContain(poster(soon.tmdb))
  })
})

describe('the check of films still only in cinemas', () => {
  const due = async (hours) => db.update(titles).set({ updated_at: new Date(Date.now() - hours * 3600000) }).where(inArray(titles.id, allIds))

  it('fetches again each new film that is still waiting, in any language, at every update', async () => {
    await due(11)
    await db.update(titles).set({ tmdb_language: 'en' }).where(inArray(titles.id, ['movie_tmdb_998100']))
    await db.update(titles).set({ updated_at: new Date() }).where(inArray(titles.id, ['movie_tmdb_998101']))
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    const result = await TMDBService.syncFilmsInCinemas()
    const waiting = films.filter((film) => !film.shown && film.name !== 'Thirai firstDay').map((film) => film.tmdb)
    expect(sync.mock.calls.map(([id]) => id).filter((id) => id >= 998100 && id < 998200).sort()).toEqual(waiting)
    expect(result.failed).toBe(0)
  })

  it('is off with STREAMING_WATCH_DAYS=0', async () => {
    await due(21)
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({})
    expect(await TMDBService.syncFilmsInCinemas({ days: 0 })).toMatchObject({ succeeded: 0, failed: 0, total: 0 })
    expect(sync).not.toHaveBeenCalled()
  })

  it('runs with every sync, after the recent Tamil releases', async () => {
    const order = []
    const done = (name) => async () => { order.push(name); return { succeeded: 0, failed: 0, total: 0, errors: [] } }
    vi.spyOn(TMDBService, 'syncList').mockImplementation(done('list'))
    vi.spyOn(TMDBService, 'syncRecentTamilReleases').mockImplementation(done('recent'))
    vi.spyOn(TMDBService, 'syncFilmsInCinemas').mockImplementation(done('waiting'))
    await SYNC_TASKS.latest.run()
    expect(order).toEqual(['list', 'list', 'list', 'recent', 'recent', 'waiting'])
  })
})
