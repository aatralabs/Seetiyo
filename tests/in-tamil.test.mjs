// The page "Is it in Tamil?" (GET /in-tamil, src/api/in-tamil-page.js): its search, the answer to one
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
import { askedName } from '../src/catalog/in-tamil.js'
import { clearSearchFallbackCache } from '../src/catalog/search-fallback.js'
import { clearBrowseCache, newOnStreaming } from '../src/catalog/browse.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'

const OWNER = 'a-long-owner-code-for-tests'
const page = async (path = '/in-tamil', init = {}) => {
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

describe('Is it in Tamil?, the search', () => {
  it('opens with the question, a search that works without a script, and what the answers mean', async () => {
    const { status, html } = await page()
    expect(status).toBe(200)
    expect(html).toContain('<h1>Is it in Tamil?</h1>')
    expect(html).toMatch(/<form[^>]* action="\/in-tamil"[^>]* role="search"/)
    expect(html).toMatch(/<input[^>]* name="q"/)
    for (const said of ['Yes', 'Probably', 'We don&rsquo;t know']) expect(html).toContain(said)
    expect(tmdbClient.searchMovie).not.toHaveBeenCalled()
  })

  it('finds films and series in any language, each with its answer and a page of its own', async () => {
    const { html } = await page('/in-tamil?q=qyzzo')
    const item = (n, kind = 'film') => html.match(new RegExp(`<a href="/in-tamil/${kind}/${n}"[\\s\\S]*?</a>`))?.[0]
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
    const { html } = await page('/in-tamil?q=Qyzzo')
    const links = [...html.matchAll(/href="\/in-tamil\/(film|series)\/(\d+)"/g)].map((m) => Number(m[2]))
    expect(links.indexOf(FRESH)).toBeLessThan(links.indexOf(UNCHECKED))
    expect(links.indexOf(FRESH)).toBeLessThan(links.indexOf(NONE))
    expect([...links].sort()).toEqual([LISTED, GUESS, NONE, TAMIL, SERIES, UNCHECKED, FRESH].sort())
    expect(html).not.toContain('looked only in our own library')
  })

  it('answers from the library alone when TMDB cannot be asked, and says so', async () => {
    tmdbClient.searchMovie.mockRejectedValue(new Error('down'))
    const { status, html } = await page('/in-tamil?q=qyzzo')
    expect(status).toBe(200)
    expect(html).toContain(`/in-tamil/film/${LISTED}"`)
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
    const { html } = await page(`/in-tamil?q=${encodeURIComponent('qyzzo 2003 tamil dubbed')}`)
    expect(html.match(/href="\/in-tamil\/film\/(\d+)"/)[1]).toBe(String(FRESH))
    expect(html).toContain('Which one is it?')
    expect(html).toContain('value="qyzzo 2003 tamil dubbed"') // what they typed stays
    // a name that has such a word in it is found as it is
    tmdbClient.searchMovie.mockClear()
    await page(`/in-tamil?q=${encodeURIComponent('qyzzo none')}`)
    expect(tmdbClient.searchMovie).toHaveBeenCalledTimes(1)
  })

  it('puts Tamil films, known dubs and famous films before others of the same name, and never a mere part of a name before a whole one', async () => {
    tmdbClient.searchMovie.mockResolvedValue([
      found(996021, 'Qyzzo Home', { popularity: 900 }), // more in the news than the Tamil film, and unknown to us
      found(996022, 'Qyzzo Home', { popularity: 1, vote_count: 9000 }),
      found(996023, 'Old Qyzzo Home', { popularity: 999, vote_count: 9000 }),
    ])
    const { html } = await page(`/in-tamil?q=${encodeURIComponent('qyzzo home')}`)
    expect([...html.matchAll(/href="\/in-tamil\/film\/(\d+)"/g)].map((m) => Number(m[1]))).toEqual([TAMIL, 996022, 996021, 996023])
    // a known dub that only starts with what was typed comes before an unknown title that is it in full
    tmdbClient.searchMovie.mockResolvedValue([found(996024, 'Qyzzo', { popularity: 900 })])
    clearSearchFallbackCache()
    const links = [...(await page('/in-tamil?q=qyzzo')).html.matchAll(/href="\/in-tamil\/(?:film|series)\/(\d+)"/g)].map((m) => Number(m[1]))
    expect(links.indexOf(LISTED)).toBeLessThan(links.indexOf(996024))
    expect(links.indexOf(996024)).toBeLessThan(links.indexOf(NONE))
  })

  it('takes "and" for "&", a name without its "the", and aa for a', async () => {
    const [stored] = [row({ n: 996011, title: 'Qyzzo & Qwerrt', language: 'ta' })]
    await db.insert(titles).values(stored)
    tmdbClient.searchMovie.mockResolvedValue([found(996025, 'Zzz', { popularity: 900 }), found(996026, 'The Qyzzo and the Qwerrt', { popularity: 1 })])
    const links = async (query) => [...(await page(`/in-tamil?q=${encodeURIComponent(query)}`)).html.matchAll(/href="\/in-tamil\/film\/(\d+)"/g)].map((m) => Number(m[1]))
    expect(await links('qyzzo and qwerrt')).toEqual([996011, 996026, 996025])
    clearSearchFallbackCache()
    tmdbClient.searchMovie.mockResolvedValue([found(996025, 'Zzz', { popularity: 900 }), found(996027, 'Bāqyzzali Two', { popularity: 1 })])
    expect(await links('baaqyzzali')).toEqual([996027, 996025])
    await db.delete(titles).where(eq(titles.id, idOf(996011)))
  })

  it('names the language as people do, and leaves out one that is none', async () => {
    tmdbClient.searchMovie.mockResolvedValue([found(996028, 'Zqcanton', { original_language: 'cn' }), found(996029, 'Zqcanton', { original_language: 'xx' })])
    const { html } = await page('/in-tamil?q=zqcanton')
    expect(html).toContain('>Cantonese film, 2019<')
    expect(html).toContain('>Film, 2019<')
  })

  it('offers the closest names in the library for a spelling mistake', async () => {
    const { html } = await page(`/in-tamil?q=${encodeURIComponent('qyzo unchekced')}`)
    expect(html).toContain('Did you mean one of these?')
    expect(html).toContain(`/in-tamil/film/${UNCHECKED}"`)
    expect(html).not.toContain(`/in-tamil/film/${ADULT}"`)
  })

  it('says when nothing has that name, with what was typed made safe', async () => {
    const { html } = await page(`/in-tamil?q=${encodeURIComponent('<b>zzqqxx')}`)
    expect(html).toContain('&lt;b&gt;zzqqxx')
    expect(html).not.toContain('<b>zzqqxx')
    expect(html).toContain('Nothing found')
    // nor does what is left of it, with nothing in it, find everything
    expect((await page(`/in-tamil?q=${encodeURIComponent('& and &')}`)).html).not.toContain('Qyzzo')
    // only dots or spaces is no search
    expect((await page('/in-tamil?q=...')).html).not.toContain('Nothing found')
  })
})

describe('Is it in Tamil?, the dubs new on streaming', () => {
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
    expect(html).toContain('/in-tamil/film/996011"')
    expect(html.indexOf('id="recent-title"')).toBeLessThan(html.indexOf('id="meanings-title"')) // films first
    expect(html).not.toContain('/in-tamil/film/996012"')
    // and they follow an answer that would otherwise be the end of it
    expect((await page(`/in-tamil/film/${NONE}`)).html).toContain('/in-tamil/film/996011"')
    expect((await page(`/in-tamil/film/${LISTED}`)).html).not.toContain('/in-tamil/film/996011"')
    // the page of new releases leads to the answer for a dub
    expect((await page('/new')).html).toContain('<a href="/in-tamil/film/996011">')
    await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, [996011, 996012]))
    await db.delete(titles).where(inArray(titles.tmdb_id, [996011, 996012]))
  })
})

describe('Is it in Tamil?, one title', () => {
  it('yes, with what says so, where it streams, and words for a shared link', async () => {
    const { status, html } = await page(`/in-tamil/film/${LISTED}`)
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
    const guess = (await page(`/in-tamil/film/${GUESS}`)).html
    expect(guess).toContain('Probably, but nothing confirms it.')
    expect(guess).not.toContain('Yes, it is')
    const none = (await page(`/in-tamil/film/${NONE}`)).html
    expect(none).toContain('We don&rsquo;t know of a Tamil dub.')
    expect((await page(`/in-tamil/film/${TAMIL}`)).html).toContain('Yes, it is a Tamil film.')
  })

  it('has no page for an adult title, one TMDB does not know, or an address that is none', async () => {
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockResolvedValue(null)
    for (const path of [`film/${ADULT}`, `film/${GONE}`, 'film/abc', `show/${LISTED}`, 'film/99999999999']) expect((await page(`/in-tamil/${path}`)).status, path).toBe(404)
  })

  it('fetches and checks a title new to us, once', async () => {
    vi.stubEnv('DUB_ON_OPEN', 'on')
    vi.stubEnv('DUB_REMAKE_CHECK', 'off')
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockImplementation(async () => {
      const [stored] = await db.insert(titles).values(row({ n: FRESH, title: 'Qyzzo Fresh', language: 'en' })).returning()
      return stored
    })
    const details = vi.spyOn(tmdbClient, 'getMovieDubDetails').mockResolvedValue({ id: FRESH, title: 'Qyzzo Fresh', original_language: 'en', release_date: '2021-05-01', genres: [{ name: 'Drama' }], translations: { translations: [{ iso_639_1: 'ta', data: { overview: 'ஒரு கதை' } }] } })
    const { status, html } = await page(`/in-tamil/film/${FRESH}`)
    expect(status).toBe(200)
    expect(html).toContain('It has a Tamil description on TMDB, as many dubbed titles do.')
    expect(html).not.toContain('Yes, it is')
    await page(`/in-tamil/film/${FRESH}`)
    expect(details).toHaveBeenCalledTimes(1)
  })

  it('says to try later when TMDB cannot be asked', async () => {
    vi.spyOn(TMDBService, 'getTitleByTmdbId').mockRejectedValue(new Error('down'))
    const { status, html } = await page(`/in-tamil/film/${GONE}`)
    expect(status).toBe(503)
    expect(html).toContain('could not look this one up')
    // a server that asks everyone for a key of their own looks nothing up here
    process.env.REQUIRE_USER_KEYS = 'true'
    expect((await page(`/in-tamil/film/${GONE}`)).status).toBe(404)
  })
})

describe('what visitors say is wrong', () => {
  it('is counted for the title, with nothing about who said it, and thanked for', async () => {
    const path = `/in-tamil/film/${GUESS}`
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
    expect((await report(`/in-tamil/film/${GUESS}`, 'dub', { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await report(`/in-tamil/film/${GUESS}`, 'nonsense')).status).toBe(400)
    expect((await report(`/in-tamil/film/${TAMIL}`, 'no-dub')).status).toBe(404)
    expect((await report(`/in-tamil/film/${GONE}`, 'dub')).status).toBe(404)
    expect((await report(`/in-tamil/film/${ADULT}`, 'dub')).status).toBe(404)
    expect(await db.select().from(dubReports)).toEqual([])
  })

  it('is on the owner page until dismissed or the title is corrected', async () => {
    await report(`/in-tamil/film/${NONE}`, 'dub')
    await report(`/in-tamil/series/${SERIES}`, 'no-dub')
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
    expect((await page(`/in-tamil/film/${NONE}`)).html).toContain('<li>Checked by hand.</li>')
  })
})

describe('the limit on what visitors say', () => {
  it('stops after ten an hour from one address, and says so', async () => {
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false')
    const path = `/in-tamil/film/${GUESS}`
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
    expect(requestCounts('GET', '/in-tamil', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_page', '']])
    expect(requestCounts('GET', '/in-tamil/film/27205', 200)).toEqual([['request', 'in_tamil'], ['in_tamil_answer', '']])
    expect(requestCounts('GET', '/in-tamil/film/27205', 404)).toEqual([['request', 'in_tamil']])
    expect(requestCounts('POST', '/in-tamil/film/27205/report', 303)).toEqual([['request', 'in_tamil']])
  })
})
