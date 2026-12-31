// The page "Dub check" (GET /dub-check, src/api/dub-check-page.js): its search, the answer to one
// title, what visitors tell us is wrong (dub_reports), and the owner page's list of that
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { eq, inArray, like } from 'drizzle-orm'
import app from '../src/api/index.js'
import { requestCounts } from '../src/api/usage.js'
import { rateLimiters } from '../src/api/http.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, dubDetections, dubReports, streamingProviders, titleStreaming, corrections } from '../src/db/schema.js'
import { isoDateInDays } from '../src/helpers.js'
import { forgetCorrections } from '../src/db/corrections.js'
import { askedName } from '../src/catalog/dub-check.js'
import { clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { clearBrowseCache, newOnStreaming } from '../src/catalog/browse.js'
import { forgetDerivedValues } from '../src/db/derived.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'

const OWNER = 'a-long-owner-code-for-tests'
const page = async (path = '/dub-check', init = {}) => {
  const res = await app.request(path, { headers: { accept: 'text/html' }, ...init })
  return { res, status: res.status, html: await res.text() }
}
const report = (path, says, headers = {}) => app.request(`${path}/report`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'sec-fetch-site': 'same-origin', ...headers }, body: `says=${says}` })
const owner = async (body = {}) => {
  const res = await app.request('/api/owner/reports', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: OWNER, ...body }) })
  return { status: res.status, data: await res.json() }
}

const [LISTED, GUESS, NONE, TAMIL, ADULT, SERIES, UNCHECKED, FRESH, GONE] = [996001, 996002, 996003, 996004, 996005, 996006, 996007, 996008, 996009]
const ALL = [LISTED, GUESS, NONE, TAMIL, ADULT, SERIES, UNCHECKED, FRESH, GONE]
const INDIAN = { original_language: 'te', genres: ['Action'], wikipedia_checked: '2026-01-01' }
const TITLES = [
  { n: LISTED, title: 'Qyzzo <One> & "Co"', signals: { ...INDIAN, listed_dub: true, audio_tamil: 'Netflix' }, score: 0.99 },
  { n: GUESS, title: 'Qyzzo Guess', signals: INDIAN, score: 0.97 },
  { n: NONE, title: 'Qyzzo None', signals: INDIAN, score: 0.05 },
  { n: TAMIL, title: 'Qyzzo Home', language: 'ta' },
  { n: ADULT, title: 'Qyzzo Adult', adult: true, signals: { ...INDIAN, listed_dub: true }, score: 0.99 },
  { n: SERIES, title: 'Qyzzo Show', type: 'tv', language: 'ja', signals: { original_language: 'ja', genres: ['Animation'], stated_dub: 'AniLumi' }, score: 0.99 },
  { n: UNCHECKED, title: 'Qyzzo Unchecked', language: 'en' },
]
const idOf = (n, type = 'movie') => `${type}_tmdb_${n}`
const row = ({ n, title, type = 'movie', language = 'te', adult = false }) => ({ id: idOf(n, type), tmdb_id: n, title, media_type: type, tmdb_language: language, release_date: '2021-05-01', is_adult: adult, genres: '["Action"]', poster_path: `/p${n}.jpg`, popularity: 5 })
const found = (n, title, more = {}) => ({ id: n, title, name: title, original_language: 'en', release_date: '2019-01-01', poster_path: `/t${n}.jpg`, popularity: 50, ...more })

async function cleanup() {
  await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, ALL))
  await db.delete(titles).where(inArray(titles.tmdb_id, ALL))
  await db.delete(corrections).where(like(corrections.title_id, '%_tmdb_9960%'))
  await db.delete(streamingProviders).where(eq(streamingProviders.id, 8))
  forgetCorrections()
  clearSearchFallbackCache()
  clearBrowseCache()
  for (const n of ALL) TMDBService.forgetTitle('movie', n)
}

const serverKey = tmdbClient.serverApiKey
beforeAll(async () => {
  await cleanup()
  process.env.OWNER_CODE = OWNER
  for (const title of TITLES) {
    await db.insert(titles).values(row(title))
    if (title.signals) await db.insert(dubDetections).values({ id: idOf(title.n, title.type), tmdb_id: title.n, media_type: title.type || 'movie', score: title.score, signals: title.signals, model_version: 'test' })
  }
  await db.insert(streamingProviders).values({ id: 8, name: 'Netflix', logo_path: '/n.png' }).onConflictDoNothing()
  await db.insert(titleStreaming).values({ title_id: idOf(LISTED), providers: { IN: { 8: { kinds: ['flatrate'], since: null } } }, streaming_since: {}, digital_dates: {} })
})
beforeEach(() => {
  clearSearchFallbackCache()
  vi.spyOn(tmdbClient, 'searchMovie').mockResolvedValue([])
  vi.spyOn(tmdbClient, 'searchSeries').mockResolvedValue([])
  tmdbClient.serverApiKey = 'k'
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  delete process.env.SEARCH_INDEXING
  delete process.env.REQUIRE_USER_KEYS
  await db.delete(dubReports)
})
afterAll(async () => {
  await cleanup()
  tmdbClient.serverApiKey = serverKey
  delete process.env.OWNER_CODE
})

describe('Dub check, the search', () => {
  it('opens with the question, a search that works without a script, and what the answers mean', async () => {
    const { status, html } = await page()
    expect(status).toBe(200)
    expect(html).toContain('<h1>Dub check</h1>')
    expect(html).toMatch(/<form[^>]* action="\/dub-check"[^>]* role="search"/)
    expect(html).toMatch(/<input[^>]* name="q"/)
    for (const said of ['Yes', 'Probably', 'We don&rsquo;t know']) expect(html).toContain(said)
    expect(tmdbClient.searchMovie).not.toHaveBeenCalled()
  })

  it('finds films and series in any language, each with its answer and a page of its own', async () => {
    const { html } = await page('/dub-check?q=qyzzo')
    const item = (n, kind = 'film') => html.match(new RegExp(`<a href="/dub-check/${kind}/${n}"[\\s\\S]*?</a>`))?.[0]
    expect(item(LISTED)).toContain('Qyzzo &lt;One&gt; &amp; &quot;Co&quot;')
    expect(item(LISTED)).toContain('>Dubbed<')
    expect(item(GUESS)).toContain('>Probably<')
    expect(item(NONE)).toContain('>Not known<')
    expect(item(TAMIL)).toContain('>Tamil film<')
    expect(item(SERIES, 'series')).toContain('>Dubbed<')
    expect(item(UNCHECKED)).toContain('>Open to check<')
    expect(item(ADULT)).toBeUndefined()
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
  })

  it('adds what TMDB finds, never twice, without adult or hidden titles; the exact name comes before others as little known', async () => {
    await db.insert(corrections).values({ id: `hide:${idOf(GONE)}`, title_id: idOf(GONE), title: 'Hidden' })
    forgetCorrections()
    tmdbClient.searchMovie.mockResolvedValue([found(FRESH, 'Qyzzo'), found(LISTED, 'Again'), found(ADULT, 'Qyzzo Adult'), found(GONE, 'Qyzzo Hidden'), found(996010, 'Qyzzo X', { adult: true })])
    const { html } = await page('/dub-check?q=Qyzzo')
    const links = [...html.matchAll(/href="\/dub-check\/(film|series)\/(\d+)"/g)].map((m) => Number(m[2]))
    expect(links.indexOf(FRESH)).toBeLessThan(links.indexOf(UNCHECKED))
    expect(links.indexOf(FRESH)).toBeLessThan(links.indexOf(NONE))
    expect([...links].sort()).toEqual([LISTED, GUESS, NONE, TAMIL, SERIES, UNCHECKED, FRESH].sort())
    expect(html).not.toContain('looked only in our own library')
  })

  it('a famous title with just this name comes before a known dub that begins with it', async () => {
    const first = async (votes) => {
      clearSearchFallbackCache()
      tmdbClient.searchSeries.mockResolvedValue([found(996013, 'Qyzzo', { vote_count: votes })])
      return Number((await page('/dub-check?q=qyzzo')).html.match(/href="\/dub-check\/(?:film|series)\/(\d+)"/)[1])
    }
    expect(await first(4000)).toBe(996013) // "Her" before "Hereditary"
    expect(await first(40)).not.toBe(996013) // but not one that few know: "Kalki" is Kalki 2898-AD
  })

  it('a name that fits only across a space ("Them" in "The Matrix") comes after those that hold the word', async () => {
    tmdbClient.searchMovie.mockResolvedValue([found(996011, 'Killing Qyzzoon Softly')])
    tmdbClient.searchSeries.mockResolvedValue([found(996012, 'Qyzzoon', { vote_count: 502 })])
    const linksFor = async (query) => [...(await page(`/dub-check?q=${encodeURIComponent(query)}`)).html.matchAll(/href="\/dub-check\/(film|series)\/(\d+)"/g)].map((m) => Number(m[2]))
    // "Qyzzo <One>", a known dub, has these letters, across its space and into its next word
    expect(await linksFor('qyzzoon')).toEqual([996012, 996011, LISTED])
    // typed with the space, or to the end of the word, it is the start of that name
    clearSearchFallbackCache()
    tmdbClient.searchSeries.mockResolvedValue([])
    tmdbClient.searchMovie.mockResolvedValue([found(996011, 'Killing Qyzzo One')])
    expect((await linksFor('qyzzo on'))[0]).toBe(LISTED)
    expect((await linksFor('qyzzoone'))[0]).toBe(LISTED)
  })

  it('answers from the library alone when TMDB cannot be asked, and says so', async () => {
    tmdbClient.searchMovie.mockRejectedValue(new Error('down'))
    const { status, html } = await page('/dub-check?q=qyzzo')
    expect(status).toBe(200)
    expect(html).toContain(`/dub-check/film/${LISTED}"`)
    expect(html).toContain('looked only in our own library')
  })

  it('knows the name in what people type: without tamil, dubbed, a season or the year', () => {
    const cases = {
      'avengers endgame tamil dubbed': ['avengers endgame', null], 'Is Oppenheimer in Tamil?': ['Oppenheimer', null], 'dune (2021)': ['dune', 2021],
      'oppenheimer 2023 tamil dubbed movie': ['oppenheimer', 2023], 'squid game season 2': ['squid game', null], 'dark s2 tamil': ['dark', null],
      // never nothing at all
      'Tamil': ['Tamil', null], '1917': ['1917', null], 'tamil movie': ['tamil', null],
    }
    for (const [typed, [name, year]] of Object.entries(cases)) expect(askedName(typed), typed).toEqual({ name, year })
  })

  it('looks for that name when what was typed finds nothing, the film of that year first', async () => {
    tmdbClient.searchMovie.mockImplementation(async (query) => (query === 'qyzzo' ? [found(996020, 'Qyzzo', { popularity: 900 }), found(FRESH, 'Qyzzo', { release_date: '2003-02-02', popularity: 1 })] : []))
    const { html } = await page(`/dub-check?q=${encodeURIComponent('qyzzo 2003 tamil dubbed')}`)
    expect(html.match(/href="\/dub-check\/film\/(\d+)"/)[1]).toBe(String(FRESH))
    expect(html).toContain('Which one is it?')
    expect(html).toContain('value="qyzzo 2003 tamil dubbed"') // what they typed stays
    // a name that has such a word in it is found as it is
    tmdbClient.searchMovie.mockClear()
    await page(`/dub-check?q=${encodeURIComponent('qyzzo none')}`)
    expect(tmdbClient.searchMovie).toHaveBeenCalledTimes(1)
  })

  it('puts Tamil films, known dubs and famous films before others of the same name, and never a mere part of a name before a whole one', async () => {
    tmdbClient.searchMovie.mockResolvedValue([
      found(996021, 'Qyzzo Home', { popularity: 900 }), // more in the news than the Tamil film, and unknown to us
      found(996022, 'Qyzzo Home', { popularity: 1, vote_count: 9000 }),
      found(996023, 'Old Qyzzo Home', { popularity: 999, vote_count: 9000 }),
    ])
    const { html } = await page(`/dub-check?q=${encodeURIComponent('qyzzo home')}`)
    expect([...html.matchAll(/href="\/dub-check\/film\/(\d+)"/g)].map((m) => Number(m[1]))).toEqual([TAMIL, 996022, 996021, 996023])
    // a known dub that only starts with what was typed comes before an unknown title that is it in full
    tmdbClient.searchMovie.mockResolvedValue([found(996024, 'Qyzzo', { popularity: 900 })])
    clearSearchFallbackCache()
    const links = [...(await page('/dub-check?q=qyzzo')).html.matchAll(/href="\/dub-check\/(?:film|series)\/(\d+)"/g)].map((m) => Number(m[1]))
    expect(links.indexOf(LISTED)).toBeLessThan(links.indexOf(996024))
    expect(links.indexOf(996024)).toBeLessThan(links.indexOf(NONE))
  })

  it('takes "and" for "&", a name without its "the", and aa for a', async () => {
    const [stored] = [row({ n: 996011, title: 'Qyzzo & Qwerrt', language: 'ta' })]
    await db.insert(titles).values(stored)
    tmdbClient.searchMovie.mockResolvedValue([found(996025, 'Zzz', { popularity: 900 }), found(996026, 'The Qyzzo and the Qwerrt', { popularity: 1 })])
    const links = async (query) => [...(await page(`/dub-check?q=${encodeURIComponent(query)}`)).html.matchAll(/href="\/dub-check\/film\/(\d+)"/g)].map((m) => Number(m[1]))
    expect(await links('qyzzo and qwerrt')).toEqual([996011, 996026, 996025])
    clearSearchFallbackCache()
    tmdbClient.searchMovie.mockResolvedValue([found(996025, 'Zzz', { popularity: 900 }), found(996027, 'Bāqyzzali Two', { popularity: 1 })])
    expect(await links('baaqyzzali')).toEqual([996027, 996025])
    await db.delete(titles).where(eq(titles.id, idOf(996011)))
  })

  it('names the language as people do, and leaves out one that is none', async () => {
    tmdbClient.searchMovie.mockResolvedValue([found(996028, 'Zqcanton', { original_language: 'cn' }), found(996029, 'Zqcanton', { original_language: 'xx' })])
    const { html } = await page('/dub-check?q=zqcanton')
    expect(html).toContain('>Cantonese film, 2019<')
    expect(html).toContain('>Film, 2019<')
  })

  it('offers the closest names in the library for a spelling mistake', async () => {
    const { html } = await page(`/dub-check?q=${encodeURIComponent('qyzo unchekced')}`)
    expect(html).toContain('Did you mean one of these?')
    expect(html).toContain(`/dub-check/film/${UNCHECKED}"`)
    expect(html).not.toContain(`/dub-check/film/${ADULT}"`)
  })

  it('says when nothing has that name, with what was typed made safe', async () => {
    const { html } = await page(`/dub-check?q=${encodeURIComponent('<b>zzqqxx')}`)
    expect(html).toContain('&lt;b&gt;zzqqxx')
    expect(html).not.toContain('<b>zzqqxx')
    expect(html).toContain('Nothing found')
    // nor does what is left of it, with nothing in it, find everything
    expect((await page(`/dub-check?q=${encodeURIComponent('& and &')}`)).html).not.toContain('Qyzzo')
    // only dots or spaces is no search
    expect((await page('/dub-check?q=...')).html).not.toContain('Nothing found')
  })
})

describe('Dub check, the dubs new on streaming', () => {
  it('are those with a yes alone', async () => {
    const day = isoDateInDays(-3)
    const NEW = [[996011, { ...INDIAN, listed_dub: true }], [996012, { ...INDIAN, tamil_overview: true }]]
    for (const [n, signals] of NEW) {
      await db.insert(titles).values({ ...row({ n, title: `Qyzzo ${n}` }), release_date: isoDateInDays(-40), vote_count: 10, status: 'Released' })
      await db.insert(dubDetections).values({ id: idOf(n), tmdb_id: n, media_type: 'movie', score: 0.99, signals, model_version: 'test' })
      await db.insert(languageClassifications).values({ id: `${idOf(n)}-c`, title_id: idOf(n), tamil_audio: 'unverified', is_verified: false })
      await db.insert(titleStreaming).values({ title_id: idOf(n), providers: { IN: { 8: { kinds: ['flatrate'], since: null } } }, streaming_since: { IN: day }, digital_dates: { IN: day } })
    }
    clearBrowseCache()
    const { dubbed } = await newOnStreaming('ta')
    expect(dubbed.map((one) => [one.tmdb_id, one.stated])).toEqual(expect.arrayContaining([[996011, true], [996012, false]]))
    const { html } = await page()
    expect(html).toContain('/dub-check/film/996011"')
    expect(html.indexOf('id="recent-title"')).toBeLessThan(html.indexOf('id="meanings-title"')) // films first
    expect(html).not.toContain('/dub-check/film/996012"')
    // and they follow an answer that would otherwise be the end of it
    expect((await page(`/dub-check/film/${NONE}`)).html).toContain('/dub-check/film/996011"')
    expect((await page(`/dub-check/film/${LISTED}`)).html).not.toContain('id="recent-title"')
    // the page of new releases leads to the answer for a dub
    expect((await page('/new')).html).toContain('<a href="/dub-check/film/996011">')
    await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, [996011, 996012]))
    await db.delete(titles).where(inArray(titles.tmdb_id, [996011, 996012]))
  })
})

describe('Dub check, one title', () => {
  it('yes, with what says so, where it streams, and words for a shared link', async () => {
    const { status, html } = await page(`/dub-check/film/${LISTED}`)
    expect(status).toBe(200)
    expect(html).toContain('Yes, it is dubbed into Tamil.')
    expect(html).toContain('<li>Tamil audio on Netflix in India.</li>')
    expect(html).toContain('<li>Named in a public list of Tamil dubs.</li>')
    expect(html).toContain('Streaming on Netflix. (India; source: JustWatch)')
    // a shared link shows its own poster
    expect(html).toContain(`<meta property="og:image" content="https://image.tmdb.org/t/p/w500/p${LISTED}.jpg">`)
    expect(html).toContain('<meta name="twitter:card" content="summary">')
    expect((await page()).html).toContain('/brand/share.jpg">')
    expect(html).toMatch(/<meta property="og:title" content="Is Qyzzo &lt;One&gt; &amp; &quot;Co&quot; in Tamil\? Yes/)
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
  })

  it('never says yes on the estimate alone, and does not say no when it does not know', async () => {
    const guess = (await page(`/dub-check/film/${GUESS}`)).html
    expect(guess).toContain('Probably, but nothing confirms it.')
    expect(guess).not.toContain('Yes, it is')
    const none = (await page(`/dub-check/film/${NONE}`)).html
    expect(none).toContain('We don&rsquo;t know of a Tamil dub.')
    expect((await page(`/dub-check/film/${TAMIL}`)).html).toContain('Yes, it is a Tamil film.')
  })

  it('has no page for an adult title, one TMDB does not know, or an address that is none', async () => {
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockResolvedValue(null)
    for (const path of [`film/${ADULT}`, `film/${GONE}`, 'film/abc', `show/${LISTED}`, 'film/99999999999']) expect((await page(`/dub-check/${path}`)).status, path).toBe(404)
  })

  it('fetches and checks a title new to us, once', async () => {
    vi.stubEnv('DUB_ON_OPEN', 'on')
    vi.stubEnv('DUB_REMAKE_CHECK', 'off')
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockImplementation(async () => {
      const [stored] = await db.insert(titles).values(row({ n: FRESH, title: 'Qyzzo Fresh', language: 'en' })).returning()
      return stored
    })
    const details = vi.spyOn(tmdbClient, 'getMovieDubDetails').mockResolvedValue({ id: FRESH, title: 'Qyzzo Fresh', original_language: 'en', release_date: '2021-05-01', genres: [{ name: 'Drama' }], translations: { translations: [{ iso_639_1: 'ta', data: { overview: 'ஒரு கதை' } }] } })
    const { status, html } = await page(`/dub-check/film/${FRESH}`)
    expect(status).toBe(200)
    expect(html).toContain('It has a Tamil description on TMDB, as many dubbed titles do.')
    expect(html).not.toContain('Yes, it is')
    await page(`/dub-check/film/${FRESH}`)
    expect(details).toHaveBeenCalledTimes(1)
  })

  it('says to try later when TMDB cannot be asked', async () => {
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockRejectedValue(new Error('down'))
    const { status, html } = await page(`/dub-check/film/${GONE}`)
    expect(status).toBe(503)
    expect(html).toContain('could not look this one up')
    // a server that asks everyone for a key of their own looks nothing up here
    process.env.REQUIRE_USER_KEYS = 'true'
    expect((await page(`/dub-check/film/${GONE}`)).status).toBe(404)
  })
})

describe('its address before it was called Dub check', () => {
  it('leads to the new one for good, whatever was asked of it', async () => {
    for (const path of ['', '?q=dune+2021', `/film/${LISTED}`, `/series/${SERIES}?said=thanks`]) {
      const res = await app.request(`/in-tamil${path}`)
      expect([res.status, res.headers.get('location')], path).toEqual([308, `/dub-check${path}`])
    }
    expect((await report(`/in-tamil/film/${GUESS}`, 'dub')).headers.get('location')).toBe(`/dub-check/film/${GUESS}/report`)
    // never to another site
    expect((await app.request('/in-tamil//example.org')).headers.get('location')).toBe('/dub-check//example.org')
    expect((await app.request('/in-tamilx')).status).toBe(404)
  })
})

describe('the pages search engines may list', () => {
  const robots = (html) => html.match(/<meta name="robots" content="([^"]+)">/)[1]
  const listed = async () => [...(await (await app.request('/sitemap.xml')).text()).matchAll(/<loc>http:\/\/localhost(\/dub-check\/[^<]+)<\/loc>/g)].map((m) => m[1])
  const EXTRA = [
    { n: 996031, title: 'Qyzzo Remade', signals: { ...INDIAN, listed_dub: true, tamil_remake: { tmdb_id: 1, title: 'Other' } }, score: 0.99 },
    { n: 996032, title: 'Qyzzo Kept', signals: { ...INDIAN, tamil_remake: false, stated_dub: 'CBFC' }, score: 0.99 },
    { n: 996033, title: 'Qyzzo Refused', signals: { ...INDIAN, listed_dub: true, owner_dub: false }, score: 0 },
    { n: 996034, title: 'Qyzzo Later', signals: { ...INDIAN, listed_dub: true }, score: 0.99, more: { release_date: isoDateInDays(20) } },
    { n: 996035, title: 'Qyzzo Bare', signals: { ...INDIAN, listed_dub: true }, score: 0.99, more: { poster_path: null } },
    { n: 996036, title: 'Qyzzo Sign', signals: { ...INDIAN, tamil_overview: true, spoken_tamil: true }, score: 0.99 },
    { n: 996037, title: 'Qyzzo Release', signals: { ...INDIAN, tamil_release: true }, score: 0.99, more: { vote_count: 900, overview: 'A <story> of its own.' } },
    { n: 996038, title: 'Qyzzo Hinted', signals: { ...INDIAN, adult: true, listed_dub: true }, score: 0.99 },
  ]
  beforeEach(async () => {
    for (const title of EXTRA) {
      await db.insert(titles).values({ ...row(title), ...title.more })
      await db.insert(dubDetections).values({ id: idOf(title.n), tmdb_id: title.n, media_type: 'movie', score: title.score, signals: title.signals, model_version: 'test' })
    }
    await forgetDerivedValues()
    process.env.SEARCH_INDEXING = 'on'
  })
  afterEach(async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, EXTRA.map((title) => title.n)))
    await db.delete(titles).where(inArray(titles.tmdb_id, EXTRA.map((title) => title.n)))
    await forgetDerivedValues()
  })

  it('are those of the dubs something states, in the sitemap and by their own word alike', async () => {
    const inSitemap = await listed()
    for (const [n, may, kind = 'film'] of [[LISTED, true], [SERIES, true, 'series'], [996032, true], [996037, true],
      [GUESS, false], [NONE, false], [TAMIL, false], [UNCHECKED, false], [996031, false], [996033, false], [996034, false], [996035, false], [996036, false]]) {
      const path = `/dub-check/${kind}/${n}`
      expect(inSitemap.includes(path), `${path} in the sitemap`).toBe(may)
      expect(robots((await page(path)).html), path).toBe(may ? 'index, follow' : 'noindex, nofollow')
    }
    for (const n of [ADULT, 996038]) {
      expect(inSitemap).not.toContain(`/dub-check/film/${n}`)
      expect((await page(`/dub-check/film/${n}`)).status).toBe(404)
    }
  })

  it('are none on a server that keeps out of search', async () => {
    delete process.env.SEARCH_INDEXING
    const { html } = await page(`/dub-check/film/${LISTED}`)
    expect(robots(html)).toBe('noindex, nofollow')
    expect(html).not.toContain('application/ld+json')
  })

  it('say in their title and summary what people look for, and tell their story', async () => {
    const { html } = await page('/dub-check/film/996037')
    expect(html).toContain('<title>Is Qyzzo Release (2021) Tamil dubbed? Yes - Seetiyo</title>')
    expect(html).toContain('<meta name="description" content="Yes. Qyzzo Release (Telugu film, 2021) is dubbed into Tamil. It has a Tamil release on TMDB.">')
    expect(html).toContain('A &lt;story&gt; of its own.')
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph']
    expect(data[0]).toMatchObject({ '@type': 'BreadcrumbList' })
    expect(data[0].itemListElement.map((one) => one.name)).toEqual(['Seetiyo', 'Dub check', 'Qyzzo Release'])
    // and nothing of the dub: that is for people, on the page
    expect(data[1]).toEqual({ '@type': 'Movie', name: 'Qyzzo Release', url: 'http://localhost/dub-check/film/996037', image: 'https://image.tmdb.org/t/p/w500/p996037.jpg', datePublished: '2021-05-01' })
  })

  it('lead to other dubs of their language and kind, by links a search engine follows', async () => {
    const { html } = await page('/dub-check/film/996037')
    const more = html.slice(html.indexOf('id="more-title"'))
    expect(more).toContain('More Telugu films dubbed into Tamil')
    expect(more).toContain(`<a href="/dub-check/film/${LISTED}">`)
    expect(more).toContain('<a href="/dub-check/film/996032">')
    for (const n of [GUESS, NONE, TAMIL, ADULT, 996031, 996033, 996034, 996036, 996037]) expect(more, n).not.toContain(`/dub-check/film/${n}"`)
    // a guess leads to none of them
    expect((await page(`/dub-check/film/${GUESS}`)).html).not.toContain('id="more-title"')
  })
})

describe('the lists of dubs by language', () => {
  // Zulu films enough for a second page, and series too few for a list
  const FILMS = Array.from({ length: 62 }, (_, i) => ({ n: 996100 + i, title: `Qyzzo Zulu ${i}`, language: 'zu', votes: 1000 - i }))
  const SHOWS = Array.from({ length: 9 }, (_, i) => ({ n: 996200 + i, title: `Qyzzo Zulu show ${i}`, type: 'tv', language: 'zu', votes: 5 }))
  const NOT = { n: 996190, title: 'Qyzzo Zulu guess', language: 'zu', votes: 9000 }
  const numbers = [...FILMS, ...SHOWS, NOT].map((title) => title.n)
  const links = (html) => [...html.matchAll(/<a href="\/dub-check\/film\/(\d+)">/g)].map((m) => Number(m[1]))
  beforeAll(async () => {
    await db.insert(titles).values([...FILMS, ...SHOWS, NOT].map((title) => ({ ...row(title), vote_count: title.votes })))
    await db.insert(dubDetections).values([...FILMS, ...SHOWS, NOT].map((title) => ({ id: idOf(title.n, title.type), tmdb_id: title.n, media_type: title.type || 'movie', score: 0.99, signals: title === NOT ? INDIAN : { ...INDIAN, listed_dub: true }, model_version: 'test' })))
    await forgetDerivedValues()
  })
  afterAll(async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, numbers))
    await db.delete(titles).where(inArray(titles.tmdb_id, numbers))
    await forgetDerivedValues()
  })

  it('name the dubs something states, the best known first, sixty to a page', async () => {
    const { status, html } = await page('/dub-check/zulu-films')
    expect(status).toBe(200)
    expect(html).toContain('<h1>Zulu films dubbed into Tamil</h1>')
    expect(links(html)).toEqual(FILMS.slice(0, 60).map((title) => title.n))
    expect(html).toContain('href="/dub-check/zulu-films?page=2"')
    const second = (await page('/dub-check/zulu-films?page=2')).html
    expect(links(second)).toEqual([996160, 996161])
    expect(second).toContain('href="/dub-check/zulu-films"')
    expect(second).not.toContain('page=3')
  })

  it('are pages of their own for search engines, each with its title, summary and address', async () => {
    process.env.SEARCH_INDEXING = 'on'
    const { html } = await page('/dub-check/zulu-films?page=1')
    expect(html).toContain('<title>Zulu films dubbed into Tamil - Seetiyo</title>')
    expect(html).toContain('<link rel="canonical" href="http://localhost/dub-check/zulu-films">')
    expect(html).toContain('<meta name="robots" content="index, follow">')
    expect(html).toContain('<meta name="description" content="62 Tamil dubbed Zulu films, the best known first: Qyzzo Zulu 0, Qyzzo Zulu 1, Qyzzo Zulu 2 and more. Each with what confirms its dub and where it streams.">')
    const second = (await page('/dub-check/zulu-films?page=2')).html
    expect(second).toContain('<title>Zulu films dubbed into Tamil, page 2 - Seetiyo</title>')
    expect(second).toContain('<link rel="canonical" href="http://localhost/dub-check/zulu-films?page=2">')
    const sitemap = await (await app.request('/sitemap.xml')).text()
    expect(sitemap).toContain('<loc>http://localhost/dub-check/zulu-films</loc>')
    expect(sitemap).not.toContain('zulu-series')
    delete process.env.SEARCH_INDEXING
    expect((await page('/dub-check/zulu-films')).html).toContain('<meta name="robots" content="noindex, nofollow">')
  })

  // The home page is the one search engines and visitors know best
  describe('on the home page', () => {
    const KOREAN = Array.from({ length: 10 }, (_, i) => 996301 + i)
    const remove = async () => {
      await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, KOREAN))
      await db.delete(titles).where(inArray(titles.tmdb_id, KOREAN))
      await forgetDerivedValues()
    }
    afterEach(remove)

    it('the best known are named, with the way to all of them', async () => {
      await remove()
      const before = (await page('/')).html
      expect(before).not.toContain('korean-series') // none here: nothing leads to a page that is not there
      expect(before).not.toContain('zulu-films') // not one people look for by name
      await db.insert(titles).values(KOREAN.map((n) => row({ n, title: `Qyzzo Korean ${n}`, type: 'tv', language: 'ko' })))
      await db.insert(dubDetections).values(KOREAN.map((n) => ({ id: idOf(n, 'tv'), tmdb_id: n, media_type: 'tv', score: 0.99, signals: { original_language: 'ko', listed_dub: true }, model_version: 'test' })))
      await forgetDerivedValues()
      const { html } = await page('/')
      expect(html).toContain('<a href="/dub-check/korean-series">Korean dramas</a>')
      expect(html).toContain('<a href="/dub-check#languages-title">Every language</a>')
      expect((await page()).html).toContain('id="languages-title"')
    })

    it('are left out while the database is away, and the page still answers', async () => {
      await forgetDerivedValues()
      const execute = vi.spyOn(db, 'execute').mockImplementation(() => { throw new Error('the database is away') })
      const select = vi.spyOn(db, 'select').mockImplementation(() => { throw new Error('the database is away') })
      const { status, html } = await page('/')
      execute.mockRestore()
      select.mockRestore()
      expect(status).toBe(200)
      expect(html).toContain('id="ask-q"')
      expect(html).not.toContain('Every language')
    })
  })

  it('are reached from Dub check and from each of their titles', async () => {
    const home = (await page()).html
    expect(home).toMatch(/<a href="\/dub-check\/zulu-films">Zulu <span[^>]*>62<\/span><\/a>/)
    expect(home).not.toContain('zulu-series')
    expect((await page('/dub-check/film/996105')).html).toContain('<a class="text-link" href="/dub-check/zulu-films">See all 62</a>')
    // too few for a list: the title's page has no link to one
    expect((await page('/dub-check/series/996200')).html).not.toContain('zulu-series')
  })

  it('are none for few titles, a language nobody knows or a page past the last', async () => {
    for (const path of ['zulu-series', 'klingon-films', 'zulu', 'films', 'zulu-films?page=3', 'zulu-films?page=0', 'zulu-films?page=x']) expect((await page(`/dub-check/${path}`)).status, path).toBe(404)
  })
})

describe('what visitors say is wrong', () => {
  it('is counted for the title, with nothing about who said it, and thanked for', async () => {
    const path = `/dub-check/film/${GUESS}`
    const res = await report(path, 'no-dub')
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${path}?said=thanks#told`)
    await report(path, 'no-dub')
    const rows = await db.select().from(dubReports)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ title_id: idOf(GUESS), says: 'no-dub', count: 2 })
    expect(Object.keys(rows[0]).sort()).toEqual(['count', 'first_at', 'id', 'last_at', 'says', 'title_id'])
    expect((await page(`${path}?said=thanks`)).html).toContain('Thank you')
  })

  it('is not taken from another site, for a Tamil or unknown title, or in other words', async () => {
    expect((await report(`/dub-check/film/${GUESS}`, 'dub', { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await report(`/dub-check/film/${GUESS}`, 'nonsense')).status).toBe(400)
    expect((await report(`/dub-check/film/${TAMIL}`, 'no-dub')).status).toBe(404)
    expect((await report(`/dub-check/film/${GONE}`, 'dub')).status).toBe(404)
    expect((await report(`/dub-check/film/${ADULT}`, 'dub')).status).toBe(404)
    expect(await db.select().from(dubReports)).toEqual([])
  })

  it('is on the owner page until dismissed or the title is corrected', async () => {
    await report(`/dub-check/film/${NONE}`, 'dub')
    await report(`/dub-check/series/${SERIES}`, 'no-dub')
    expect((await owner({ code: 'wrong' })).status).toBe(403)
    const { data } = await owner()
    expect(data.reports.map(({ title_id, says, count, title, year, media_type, kind }) => ({ title_id, says, count, title, year, media_type, kind }))).toEqual(expect.arrayContaining([
      { title_id: idOf(NONE), says: 'dub', count: 1, title: 'Qyzzo None', year: 2021, media_type: 'movie', kind: 'Not a dub' },
      { title_id: idOf(SERIES, 'tv'), says: 'no-dub', count: 1, title: 'Qyzzo Show', year: 2021, media_type: 'tv', kind: 'Dub, by AniLumi' },
    ]))
    expect((await owner({ dismiss: idOf(SERIES, 'tv') })).data.reports.map((one) => one.title_id)).toEqual([idOf(NONE)])
    const res = await app.request('/api/owner/corrections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: OWNER, action: 'dub', id: idOf(NONE) }) })
    expect(res.status).toBe(200)
    expect((await owner()).data.reports).toEqual([])
    expect((await page(`/dub-check/film/${NONE}`)).html).toContain('<li>Checked by hand.</li>')
  })
})

describe('the limit on what visitors say', () => {
  it('stops after ten an hour from one address, and says so', async () => {
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false')
    const path = `/dub-check/film/${GUESS}`
    const said = []
    for (let i = 0; i < 11; i++) said.push((await report(path, 'dub')).headers.get('location'))
    expect(said.slice(0, 10)).toEqual(Array(10).fill(`${path}?said=thanks#told`))
    expect(said[10]).toBe(`${path}?said=later#told`)
    await rateLimiters.dubReport.reset()
    const [kept] = await db.select().from(dubReports)
    expect(kept.count).toBe(10)
    const { html } = await page(`${path}?said=later`)
    expect(html).toContain('try again later')
  })
})

describe('the page is counted', () => {
  it('as visits and as answers opened, never what was asked', () => {
    expect(requestCounts('GET', '/dub-check', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_page', '']])
    expect(requestCounts('GET', '/dub-check/film/27205', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_answer', '']])
    expect(requestCounts('GET', '/dub-check/film/27205', 404)).toEqual([['request', 'in_tamil']])
    expect(requestCounts('POST', '/dub-check/film/27205/report', 303)).toEqual([['request', 'in_tamil']])
  })
})
