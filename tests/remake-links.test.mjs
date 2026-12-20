// Film remakes on details pages: Wikipedia/Wikidata lookup, the batch job, and the meta
import { VERSION } from '../src/version.js'
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest'
import { inArray, eq, sql } from 'drizzle-orm'
import { remakeMentions, findRemakeLinks, WikimediaBusyError, fetchWikimedia, wikimediaForOpening, resetWikimediaPacing } from '../src/language/remake-links.js'
import { checkRemakeBatch, saveRemakeLinks } from '../src/language/remake-job.js'
import { wikimediaUserAgent, wikimediaPauseMs } from '../src/language/wikimedia-agent.js'
import { CatalogEngine, applyRemakes } from '../src/catalog/engine.js'
import { db } from '../src/db/index.js'
import { titles, remakeLinks, remakeChecks } from '../src/db/schema.js'

const a = (article, text = article) => `<a rel="mw:WikiLink" href="./${article.replace(/ /g, '_')}">${text}</a>`
// Trimmed from the Wikipedia articles as of 2026-12-07
const THANI_ORUVAN = `<section data-mw-section-id="0"><p>Thani Oruvan is a 2015 Indian Tamil-language action thriller film directed by ${a('Mohan Raja')}.</p>
<p>The film was remade in ${a('Telugu language', 'Telugu')} as ${a('Dhruva (2016 film)', 'Dhruva')} (2016) and in Bengali as ${a('One (2017 film)', 'One')} (2017).<sup>[3]</sup></p></section>
<section data-mw-section-id="1"><p>Raja said his next film would be a remake of ${a('Pokiri')}.</p></section>
<ol class="mw-references"><li>"Remake of ${a('Thani Oruvan')}".</li></ol>`
const POKKIRI = `<section data-mw-section-id="0"><p>A remake of the 2006 Telugu film ${a('Pokiri')} directed by ${a('Puri Jagannadh')}, the film stars ${a('Vijay (actor)', 'Vijay')}.</p></section>`
const GHAJINI = `<section data-mw-section-id="0"><p>Ghajini is a 2005 film.</p></section><section data-mw-section-id="4">
<p>However the remake failed to materialise; instead the Telugu film ${a('Manmadhudu')} (2002) was remade in Kannada as ${a('Aishwarya (film)')} (2006).</p></section>`
const VIKRAM_VEDHA = `<section data-mw-section-id="0"><p>Vikram Vedha is a 2017 film.</p></section><section data-mw-section-id="5">
<p>The Hindi remake, also titled ${a('Vikram Vedha (2022 film)', 'Vikram Vedha')}, was released on 30 September 2022.</p></section>`

describe('remake mentions in an article', () => {
  it('reads "remade ... as X" anywhere and "a remake of X" in the opening section only', () => {
    expect(remakeMentions(THANI_ORUVAN)).toEqual({
      of: [],
      as: [{ article: 'Dhruva (2016 film)', subjects: [] }, { article: 'One (2017 film)', subjects: [] }],
    })
    expect(remakeMentions(POKKIRI).of).toEqual(['Pokiri', 'Puri Jagannadh', 'Vijay (actor)'])
  })

  it('keeps the subject of a sentence, and reads "the Hindi remake, also titled X"', () => {
    expect(remakeMentions(GHAJINI).as).toEqual([{ article: 'Aishwarya (film)', subjects: ['Manmadhudu'] }])
    expect(remakeMentions(VIKRAM_VEDHA).as).toEqual([{ article: 'Vikram Vedha (2022 film)', subjects: [] }])
  })

  it('keeps page source in attributes out of the sentences', () => {
    // Wikipedia keeps template source in data-mw; a ">" inside it must not end the tag
    const leaking = `<p><span data-mw='{"wt":"note > It was remade in Hindi as "}'></span> <a href="./Sholay">Sholay</a> is a classic.</p>`
    expect(remakeMentions(leaking).as).toEqual([])
    // and a link whose own tag carries such an attribute is still read
    const linked = `<p>It was remade in Telugu as <a data-mw='{"wt":"a > b"}' href="./Dhruva_(2016_film)">Dhruva</a> (2016).</p>`
    expect(remakeMentions(linked).as.map((mention) => mention.article)).toEqual(['Dhruva (2016 film)'])
  })
})

// A fake Wikimedia: Wikidata answers by query shape, Wikipedia by article
function wikimedia({ facts, basedOn = [], films = {}, pages = {}, busy = false }) {
  const binding = (value) => ({ value: String(value) })
  const json = (rows) => ({ ok: true, status: 200, json: async () => ({ results: { bindings: rows } }) })
  return vi.fn(async (url) => {
    if (busy) return { ok: false, status: 429 }
    const href = String(url)
    if (href.startsWith('https://query.wikidata.org/')) {
      const query = decodeURIComponent(new URL(href).searchParams.get('query'))
      if (query.includes('VALUES ?film')) {
        // without the hint, Wikidata starts from every film with a TMDB id and takes seconds
        expect(query).toContain('hint:Query hint:optimizer "None"')
        return json(basedOn)
      }
      if (query.includes('VALUES ?key')) {
        return json(Object.entries(films).filter(([article]) => query.includes(encodeURIComponent(article.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':')))
          .map(([article, f]) => ({ key: binding(`https://en.wikipedia.org/wiki/${article.replace(/ /g, '_')}`), tmdb: binding(f.tmdb), ...(f.year && { date: binding(`${f.year}-01-01T00:00:00Z`) }), ...(f.lang && { langLabel: binding(f.lang) }), label: binding(f.label || article) })))
      }
      return json(facts ? [{ film: binding('http://www.wikidata.org/entity/Q1'), article: binding(`https://en.wikipedia.org/wiki/${facts.article}`), myDate: binding(`${facts.year}-08-28T00:00:00Z`) }] : [])
    }
    const article = decodeURIComponent(href.split('/page/html/')[1] || '').replace(/_/g, ' ')
    return pages[article] ? { ok: true, status: 200, text: async () => pages[article] } : { ok: false, status: 404 }
  })
}

describe('findRemakeLinks', () => {
  it('pairs a film with its remakes, newer films only', async () => {
    const fetchImpl = wikimedia({
      facts: { article: 'Thani_Oruvan', year: 2015 },
      films: { 'Dhruva (2016 film)': { tmdb: 410994, year: 2016, lang: 'Telugu', label: 'Dhruva' }, 'One (2017 film)': { tmdb: 452696, year: 2017, lang: 'Bengali language' } },
      pages: { 'Thani Oruvan': THANI_ORUVAN },
    })
    const pairs = await findRemakeLinks({ tmdb_id: 280165, title: 'Thani Oruvan', release_date: '2015-08-28', tmdb_language: 'ta' }, { fetchImpl })
    expect(pairs.map((p) => [p.original_title, p.remake_title, p.remake_year, p.remake_language])).toEqual([
      ['Thani Oruvan', 'Dhruva', 2016, 'Telugu'],
      ['Thani Oruvan', 'One', 2017, 'Bengali'], // the article's name, without "(2017 film)"
    ])
  })

  it('takes the first older film the opening section calls the original', async () => {
    const fetchImpl = wikimedia({
      facts: { article: 'Pokkiri', year: 2007 },
      films: { Pokiri: { tmdb: 23381, year: 2006, lang: 'Telugu' } }, // the director and actor are not films
      pages: { Pokkiri: POKKIRI },
    })
    const pairs = await findRemakeLinks({ tmdb_id: 59872, title: 'Pokkiri', release_date: '2007-01-12', tmdb_language: 'ta' }, { fetchImpl })
    expect(pairs).toEqual([expect.objectContaining({ original_tmdb_id: 23381, original_title: 'Pokiri', original_year: 2006, remake_tmdb_id: 59872, remake_title: 'Pokkiri', remake_year: 2007, remake_language: 'Tamil' })])
  })

  it("drops a sentence about another film's remake", async () => {
    const fetchImpl = wikimedia({
      facts: { article: 'Ghajini_(2005_film)', year: 2005 },
      films: { Manmadhudu: { tmdb: 1, year: 2002 }, 'Aishwarya (film)': { tmdb: 357854, year: 2006, lang: 'Kannada' } },
      pages: { 'Ghajini (2005 film)': GHAJINI },
    })
    expect(await findRemakeLinks({ tmdb_id: 69636, title: 'Ghajini', release_date: '2005-10-14', tmdb_language: 'ta' }, { fetchImpl })).toEqual([])
  })

  it('asks TMDB for a year or language Wikidata lacks, and drops a film with no year', async () => {
    const fetchImpl = wikimedia({
      facts: { article: 'Thani_Oruvan', year: 2015 },
      films: { 'Dhruva (2016 film)': { tmdb: 410994 }, 'One (2017 film)': { tmdb: 452696 } },
      pages: { 'Thani Oruvan': THANI_ORUVAN },
    })
    const tmdbFacts = async (id) => (id === 410994 ? { year: 2016, language: 'te' } : null)
    const pairs = await findRemakeLinks({ tmdb_id: 280165, title: 'Thani Oruvan', release_date: '2015-08-28', tmdb_language: 'ta' }, { fetchImpl, tmdbFacts })
    expect(pairs.map((p) => [p.remake_title, p.remake_year, p.remake_language])).toEqual([['Dhruva', 2016, 'Telugu']])
  })

  it('uses "based on" links from Wikidata too, and nothing when Wikidata does not know the film', async () => {
    const binding = (value) => ({ value: String(value) })
    const fetchImpl = wikimedia({
      facts: { article: 'No_article_here', year: 2015 },
      basedOn: [{ key: binding('ashttp://www.wikidata.org/entity/Q9'), tmdb: binding(777), label: binding('Some Remake'), date: binding('2019-05-01T00:00:00Z'), langLabel: binding('Hindi') }],
    })
    const pairs = await findRemakeLinks({ tmdb_id: 280165, title: 'Thani Oruvan', release_date: '2015-08-28', tmdb_language: 'ta' }, { fetchImpl })
    expect(pairs.map((p) => [p.original_tmdb_id, p.remake_tmdb_id, p.remake_title])).toEqual([[280165, 777, 'Some Remake']])
    expect(await findRemakeLinks({ tmdb_id: 5, title: 'X', release_date: '2015-01-01' }, { fetchImpl: wikimedia({ facts: null }) })).toEqual([])
  })

  it('throws WikimediaBusyError on a 429', async () => {
    await expect(findRemakeLinks({ tmdb_id: 5, title: 'X', release_date: '2015-01-01' }, { fetchImpl: wikimedia({ busy: true }) })).rejects.toBeInstanceOf(WikimediaBusyError)
  })
})

describe('remake job and details page', () => {
  const ids = [995001, 995002, 995003, 995004]
  const pokiriPair = { original_tmdb_id: 995009, original_title: 'Pokiri', original_year: 2006, original_language: 'Telugu', remake_tmdb_id: 995001, remake_title: 'Pokkiri', remake_year: 2007, remake_language: 'Tamil' }
  const cleanup = async () => {
    await db.delete(remakeLinks).where(inArray(remakeLinks.source_tmdb_id, ids))
    await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, ids))
    await db.delete(titles).where(inArray(titles.tmdb_id, ids))
  }
  beforeAll(async () => {
    await cleanup()
    await db.insert(titles).values([
      { id: 'movie_tmdb_995001', tmdb_id: 995001, title: 'Pokkiri', media_type: 'movie', tmdb_language: 'ta', release_date: '2007-01-12', poster_path: '/a.jpg', popularity: 50, overview: 'A cop goes undercover.' },
      { id: 'movie_tmdb_995002', tmdb_id: 995002, title: 'Thani Oruvan', media_type: 'movie', tmdb_language: 'ta', release_date: '2015-08-28', poster_path: '/b.jpg', popularity: 40 },
      { id: 'movie_tmdb_995003', tmdb_id: 995003, title: 'Some Telugu Film', media_type: 'movie', tmdb_language: 'te', release_date: '2015-08-28', poster_path: '/c.jpg', popularity: 99 },
      { id: 'movie_tmdb_995004', tmdb_id: 995004, title: 'An English Film', media_type: 'movie', tmdb_language: 'en', release_date: '2015-08-28', poster_path: '/d.jpg', popularity: 99 },
    ])
  })
  afterAll(cleanup)

  it('checks Indian films Tamil first, saves pairs, stops when Wikimedia is busy, and retries failures', async () => {
    const seen = []
    const findLinks = vi.fn(async (film) => {
      if (!ids.includes(film.tmdb_id)) return []
      seen.push(film.tmdb_id)
      if (film.tmdb_id === 995001) return [pokiriPair]
      if (film.tmdb_id === 995002) throw new Error('timeout')
      throw new WikimediaBusyError('busy')
    })
    const stats = await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
    // Tamil first; the English film is never checked; a busy Wikimedia is retried twice, then the run stops
    expect(seen).toEqual([995001, 995002, 995003, 995003, 995003])
    expect(stats).toMatchObject({ failed: 1, stopped: 'busy' })
    const checked = (await db.select().from(remakeChecks).where(inArray(remakeChecks.tmdb_id, ids))).map((r) => r.tmdb_id)
    expect(checked).toEqual([995001]) // the failed and the unchecked ones are tried next run

    // one 429, then Wikimedia answers again: the run carries on with the same film
    seen.length = 0
    let busyOnce = true
    findLinks.mockImplementation(async (film) => {
      if (!ids.includes(film.tmdb_id)) return []
      seen.push(film.tmdb_id)
      if (busyOnce) { busyOnce = false; throw new WikimediaBusyError('busy') }
      return []
    })
    const again = await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
    expect(seen).toEqual([995002, 995002, 995003])
    expect(again.stopped).toBe(false)
  })

  it('a check that fails is tried once more after the others, and counts as failed only if it fails again', async () => {
    await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, ids))
    const seen = []
    const findLinks = async (film) => {
      if (!ids.includes(film.tmdb_id)) return []
      const before = seen.filter((id) => id === film.tmdb_id).length
      seen.push(film.tmdb_id)
      if (film.tmdb_id === 995002 || (film.tmdb_id === 995001 && before === 0)) throw new Error('timeout')
      return film.tmdb_id === 995001 ? [pokiriPair] : []
    }
    const stats = await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
    expect(seen).toEqual([995001, 995002, 995003, 995001, 995002])
    expect(stats).toMatchObject({ failed: 1, stopped: false })
    await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, ids))
  })

  it('stops the run after five failures in a row (Wikimedia out of reach)', async () => {
    const more = Array.from({ length: 8 }, (_, i) => 995100 + i)
    await db.insert(titles).values(more.map((tmdbId) => ({ id: `movie_tmdb_${tmdbId}`, tmdb_id: tmdbId, title: `Film ${tmdbId}`, media_type: 'movie', tmdb_language: 'ta', release_date: '2010-01-01', poster_path: '/x.jpg', vote_count: 5000 })))
    try {
      const findLinks = vi.fn(async () => { throw new Error('The operation was aborted due to timeout') })
      const stats = await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
      expect(findLinks).toHaveBeenCalledTimes(5)
      expect(stats).toMatchObject({ checked: 0, failed: 5, stopped: 'failures' })
    } finally {
      await db.delete(titles).where(inArray(titles.tmdb_id, more))
    }
  })

  it('shows "Remake of" and "Remade as" on both films, names of stored films from our database', async () => {
    await saveRemakeLinks(995002, [{ original_tmdb_id: 995002, original_title: 'Thani Oruvan (wiki)', original_year: 2015, original_language: 'Tamil', remake_tmdb_id: 995008, remake_title: 'Dhruva', remake_year: 2016, remake_language: 'Telugu' }])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pokkiri = await CatalogEngine.getTitleMeta('tmdb:995001', 'movie')
    expect(pokkiri.description).toBe('A cop goes undercover.\n\nRemake of Pokiri (2006, Telugu).')
    expect(pokkiri.links).toContainEqual({ name: 'Pokiri (2006, Telugu)', category: 'Remake of', url: 'stremio:///search?search=Pokiri' })
    const thani = await CatalogEngine.getTitleMeta('tmdb:995002', 'movie')
    expect(thani.description).toBe('Remade as Dhruva (2016, Telugu).')
    expect((await db.select().from(remakeLinks).where(eq(remakeLinks.remake_tmdb_id, 995008)))[0].original_title).toBe('Thani Oruvan (wiki)')
  })

  it('a pair found again from the other film is renewed, so it is not deleted early', async () => {
    const pair = { original_tmdb_id: 995002, original_title: 'Thani Oruvan', original_year: 2015, original_language: 'Tamil', remake_tmdb_id: 995009, remake_title: 'Old Name', remake_year: 2016, remake_language: 'Telugu' }
    try {
      await saveRemakeLinks(995002, [pair])
      await db.update(remakeLinks).set({ created_at: sql`now() - interval '170 days'` }).where(eq(remakeLinks.remake_tmdb_id, 995009))
      await saveRemakeLinks(995009, [{ ...pair, remake_title: 'New Name' }])
      const [row] = await db.select({ source: remakeLinks.source_tmdb_id, title: remakeLinks.remake_title, fresh: sql`${remakeLinks.created_at} > now() - interval '1 day'` }).from(remakeLinks).where(eq(remakeLinks.remake_tmdb_id, 995009))
      expect(row).toEqual({ source: 995009, title: 'New Name', fresh: true })
    } finally {
      await db.delete(remakeLinks).where(eq(remakeLinks.remake_tmdb_id, 995009))
      await db.delete(remakeChecks).where(eq(remakeChecks.tmdb_id, 995009))
    }
  })

  it('checks a film again after 150 days, the oldest check first and before films never checked', async () => {
    await db.delete(remakeChecks).where(inArray(remakeChecks.tmdb_id, ids))
    const checkedAgo = (tmdbId, days) => ({ tmdb_id: tmdbId, links_found: 0, checked_at: sql`now() - make_interval(days => ${days})` })
    await db.insert(remakeChecks).values([checkedAgo(995001, 151), checkedAgo(995002, 160)])
    const seen = []
    const findLinks = async (film) => { if (ids.includes(film.tmdb_id)) seen.push(film.tmdb_id); return [] }
    await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
    // 995003 (Telugu) was never checked: after the rechecks, though more popular
    expect(seen).toEqual([995002, 995001, 995003])
    await db.update(remakeChecks).set({ checked_at: sql`now() - interval '149 days'` }).where(inArray(remakeChecks.tmdb_id, ids))
    seen.length = 0
    await checkRemakeBatch({ limit: 2000, findLinks, pauseMs: 0, busyWaitMs: 0, log: { warn() {} } })
    expect(seen).toEqual([])
  })

  it('lists several films in year order', () => {
    const meta = applyRemakes({ description: 'X' }, [
      { original_tmdb_id: 1, remake_tmdb_id: 3, remake_title: 'One', remake_year: 2017, remake_language: 'Bangla' }, // Wikidata's name; we say Bengali
      { original_tmdb_id: 1, remake_tmdb_id: 2, remake_title: 'Dhruva', remake_year: 2016, remake_language: 'Telugu' },
      { original_tmdb_id: 1, remake_tmdb_id: 4, remake_title: 'Bholaa', remake_year: 2023, remake_language: null },
    ], 1)
    expect(meta.description).toBe('X\n\nRemade as Dhruva (2016, Telugu), One (2017, Bengali) and Bholaa (2023).')
    expect(meta.links.map((l) => l.category)).toEqual(['Remade as', 'Remade as', 'Remade as'])
  })
})

// Wikipedia reads made because someone opened a title
describe('wikimediaForOpening', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

  it('runs the reads one at a time, and skips what would wait too long', async () => {
    resetWikimediaPacing()
    let running = 0
    let most = 0
    const task = (name) => async () => {
      most = Math.max(most, ++running)
      await tick()
      running--
      return name
    }
    // 3 may wait; the rest are skipped and left to the daily run
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((name) => wikimediaForOpening(task(name))))
    expect(results).toEqual(['a', 'b', 'c', null, null])
    expect(most).toBe(1)
    // a failed read does not block the next one
    await expect(wikimediaForOpening(async () => { throw new Error('down') })).rejects.toThrow('down')
    expect(await wikimediaForOpening(task('f'))).toBe('f')
  })

  it('reads nothing for a while after Wikimedia asks us to slow down', async () => {
    resetWikimediaPacing()
    const busy = async () => ({ ok: false, status: 429, headers: new Headers({ 'retry-after': '120' }) })
    await expect(fetchWikimedia(busy, 'https://en.wikipedia.org/x', 'text/html')).rejects.toBeInstanceOf(WikimediaBusyError)
    const task = vi.fn(async () => 'read')
    expect(await wikimediaForOpening(task)).toBe(null)
    expect(task).not.toHaveBeenCalled()
    resetWikimediaPacing()
    expect(await wikimediaForOpening(task)).toBe('read')
  })
})

describe('Wikimedia User-Agent', () => {
  const before = process.env.WIKIMEDIA_CONTACT
  afterAll(() => {
    if (before === undefined) delete process.env.WIKIMEDIA_CONTACT
    else process.env.WIKIMEDIA_CONTACT = before
  })

  it("carries the server owner's contact, and is sent with every request", async () => {
    process.env.WIKIMEDIA_CONTACT = '  https://example.org/seetiyo; owner@example.org  '
    expect(wikimediaUserAgent()).toBe(`Seetiyo/${VERSION} (https://example.org/seetiyo; owner@example.org)`)
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200 }))
    await fetchWikimedia(fetchImpl, 'https://en.wikipedia.org/x', 'text/html')
    expect(fetchImpl.mock.calls[0][1].headers['User-Agent']).toBe(`Seetiyo/${VERSION} (https://example.org/seetiyo; owner@example.org)`)
  })

  it('stays a valid header whatever is typed, and says so when no contact is set', () => {
    process.env.WIKIMEDIA_CONTACT = `me@example.org)${String.fromCharCode(13, 10)}X-Evil: 1 (`
    expect(wikimediaUserAgent()).toBe(`Seetiyo/${VERSION} (me@example.orgX-Evil: 1)`)
    process.env.WIKIMEDIA_CONTACT = ''
    expect(wikimediaUserAgent()).toBe(`Seetiyo/${VERSION} (self-hosted Tamil catalog addon; no contact set)`)
  })

  it('background jobs pause less between reads once a contact is set', () => {
    const pauses = { withContact: 500, withoutContact: 3000 }
    process.env.WIKIMEDIA_CONTACT = ''
    expect(wikimediaPauseMs(pauses)).toBe(3000)
    process.env.WIKIMEDIA_CONTACT = 'owner@example.org'
    expect(wikimediaPauseMs(pauses)).toBe(500)
  })
})
