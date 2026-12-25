// The page "New on Tamil OTT" (GET /new, src/api/new-page.js): what reached the streaming
// services in the last 30 days, from newOnStreaming (src/catalog/browse.js)
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { inArray } from 'drizzle-orm'
import app from '../src/api/index.js'
import { requestCounts } from '../src/api/usage.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, catalogResults, streamingProviders, titleStreaming, dubDetections } from '../src/db/schema.js'
import { clearBrowseCache, newOnStreaming } from '../src/catalog/browse.js'
import { hasDubEvidence } from '../src/language/dub-signals.js'
import { isoDate, isoDateInDays } from '../src/helpers.js'
import { clearClassifications } from './setup/fixtures.mjs'

const NETFLIX = 8, PRIME = 119, ZEE5 = 232
const ago = (days) => isoDateInDays(-days)
const page = async (path = '/new') => {
  const res = await app.request(path, { headers: { accept: 'text/html' } })
  return { res, html: await res.text() }
}

// { id, type, name, release, language, services, since, digital, signals (a dub's), score, adult, poster }
const film = (id, name, release, more = {}) => ({ id, name, release, type: 'movie', language: 'ta', services: [NETFLIX], poster: '/p.jpg', ...more })
const dub = (id, name, release, signals, more = {}) => film(id, name, release, { language: 'te', signals, score: 0.99, ...more })
const TITLES = [
  film(997001, 'Seen Yesterday', ago(40), { since: ago(1), services: [PRIME] }),
  film(997002, 'Dated By TMDB', ago(45), { digital: ago(5), services: [PRIME, NETFLIX] }),
  film(997003, 'Tamil <Show> & "Co"', ago(3), { type: 'tv', services: [ZEE5] }),
  // too long ago; not out yet; adult; on no service; no poster
  film(997004, 'Came Last Month', ago(80), { since: ago(31) }),
  film(997005, 'Not Out Yet', isoDateInDays(20), { since: ago(2) }),
  film(997006, 'Adult Film', ago(30), { since: ago(2), adult: true }),
  film(997007, 'On No Service', ago(4), { services: [] }),
  film(997008, 'No Poster', ago(30), { since: ago(2), poster: null }),
  // dubs: Tamil audio known on a service; named in a list; and one on the estimate alone
  dub(997010, 'Dub With Audio', ago(40), { audio_tamil: 'Prime Video' }, { since: ago(6), services: [NETFLIX] }),
  dub(997011, 'Dub In A List', ago(40), { listed_dub: true }, { since: ago(7), language: 'en' }),
  dub(997012, 'Dub By Estimate', ago(40), { popularity: 50 }, { since: ago(8) }),
  dub(997013, 'Not A Dub', ago(40), { listed_dub: true }, { since: ago(8), score: 0.01 }),
]

async function cleanup() {
  await clearClassifications(db)
  await db.delete(catalogResults)
  await db.delete(dubDetections).where(inArray(dubDetections.tmdb_id, TITLES.map((title) => title.id)))
  await db.delete(titles)
  await db.delete(streamingProviders)
  clearBrowseCache()
}

afterEach(() => {
  delete process.env.SEARCH_INDEXING
  delete process.env.PUBLIC_URL
  delete process.env.STREAMING_COUNTRY
})

describe('New on Tamil OTT, on a server with nothing new', () => {
  beforeAll(cleanup)

  it('says so, and still leads to the setup', async () => {
    const { res, html } = await page()
    expect(res.status).toBe(200)
    expect(html).toContain('Nothing new in the last 30 days')
    expect(html).toContain('href="/configure"')
    expect(html).not.toContain('class="release"')
    expect(html).not.toContain('#new-dubbed')
  })
})

describe('New on Tamil OTT', () => {
  beforeAll(async () => {
    await cleanup()
    await db.insert(streamingProviders).values([
      { id: NETFLIX, name: 'Netflix', logo_path: '/n.png' }, { id: PRIME, name: 'Amazon Prime Video', logo_path: '/a.png' }, { id: ZEE5, name: 'Zee5', logo_path: '/z.png' },
    ])
    for (const title of TITLES) {
      const id = `${title.type}_tmdb_${title.id}`
      const services = Object.fromEntries(title.services.map((service) => [service, { kinds: ['flatrate'], since: null }]))
      await db.insert(titles).values({ id, tmdb_id: title.id, title: title.name, media_type: title.type, release_date: title.release, tmdb_language: title.language, genres: '["Drama"]', vote_count: 10, popularity: 10, poster_path: title.poster, status: 'Released', is_adult: Boolean(title.adult) })
      await db.insert(languageClassifications).values({ id: `${id}-c`, title_id: id, tamil_audio: title.language === 'ta' ? 'original' : 'unverified', is_verified: title.language === 'ta' })
      await db.insert(titleStreaming).values({ title_id: id, providers: { IN: services, SG: services }, streaming_since: title.since ? { IN: title.since, SG: title.since } : {}, digital_dates: title.digital ? { IN: title.digital } : {} })
      if (title.signals) await db.insert(dubDetections).values({ id, tmdb_id: title.id, media_type: title.type, score: title.score, signals: title.signals, model_version: 'test' })
    }
    clearBrowseCache()
  })
  afterAll(cleanup)

  it('has the last 30 days, newest first: Tamil titles, then the dubs something states, never one on the estimate alone', async () => {
    const found = await newOnStreaming('ta')
    expect(found.original.map((title) => [title.name, title.day])).toEqual([['Seen Yesterday', ago(1)], ['Tamil <Show> & "Co"', ago(3)], ['Dated By TMDB', ago(5)]])
    expect(found.dubbed.map((title) => [title.name, title.day])).toEqual([['Dub With Audio', ago(6)], ['Dub In A List', ago(7)]])
  })

  it('names the services, and for a dub the one known to have the Tamil audio', async () => {
    const found = await newOnStreaming('ta')
    expect(found.original.map((title) => title.services)).toEqual([['Prime Video'], ['ZEE5'], ['Netflix', 'Prime Video']])
    expect(found.dubbed.map((title) => [title.services, title.audio])).toEqual([[['Netflix'], 'Prime Video'], [['Netflix'], null]])
    const { html } = await page()
    expect(html).toContain('Tamil audio on Prime Video')
    // what is known of the audio is known for India only
    process.env.STREAMING_COUNTRY = 'SG'
    expect((await newOnStreaming('ta')).dubbed.map((title) => [title.name, title.audio])).toEqual([['Dub With Audio', null], ['Dub In A List', null]])
  })

  it('shows each with its poster, its day and where to watch it, safely written', async () => {
    const { res, html } = await page()
    expect(res.headers.get('cache-control')).toBe('private, no-cache')
    expect(html).toContain('<h1>New on Tamil OTT</h1>')
    expect(html.match(/<li class="release">/g)).toHaveLength(5)
    expect(html).toContain('Tamil &lt;Show&gt; &amp; &quot;Co&quot;')
    expect(html).not.toContain('<Show>')
    expect(html).toContain('src="https://image.tmdb.org/t/p/w342/p.jpg"')
    expect(html).toContain(`<time datetime="${ago(1)}">`)
    expect(html).toContain('href="https://www.themoviedb.org/movie/997001/watch?locale=IN"')
    expect(html).toContain('href="https://www.themoviedb.org/tv/997003/watch?locale=IN"')
    // nothing of its own runs, no style in the page, and no "free"
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/)
    expect(html).not.toMatch(/\bfree\b/i)
    expect(html).toContain('Streaming availability data: JustWatch.')
  })

  it('is asked of the database once, then kept until the rows are rebuilt', async () => {
    clearBrowseCache()
    await page()
    await db.update(titles).set({ title: 'Renamed' }).where(inArray(titles.tmdb_id, [997001]))
    expect((await page()).html).toContain('Seen Yesterday')
    clearBrowseCache()
    expect((await page()).html).toContain('Renamed')
    await db.update(titles).set({ title: 'Seen Yesterday' }).where(inArray(titles.tmdb_id, [997001]))
    clearBrowseCache()
  })

  it('tells a search engine and a shared link what is new, by month and by name', async () => {
    process.env.SEARCH_INDEXING = 'on'
    process.env.PUBLIC_URL = 'https://seetiyo.example.org'
    const { html } = await page()
    const month = new Date(`${isoDate()}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    expect(html).toContain(`<title>New Tamil OTT releases, ${month} - Seetiyo</title>`)
    const description = html.match(/<meta name="description" content="([^"]+)">/)[1]
    expect(description).toContain('Seen Yesterday')
    expect(description).toContain('Tamil')
    expect(html).toContain('<meta property="og:url" content="https://seetiyo.example.org/new">')
    expect(html).toContain('<meta name="robots" content="index, follow">')
  })
})

describe('what a dub on a public page rests on', () => {
  it('is something that states it, never the estimate', () => {
    for (const signals of [{ owner_dub: true }, { listed_dub: true }, { stated_dub: 'AniLumi' }, { audio_tamil: 'Netflix' }, { wikipedia_tamil_dub: true }, { tamil_release: true }, { spoken_tamil: true }, { tamil_overview: true }]) {
      expect(hasDubEvidence(signals), JSON.stringify(signals)).toBe(true)
    }
    for (const signals of [null, {}, { listed_dub: false }, { wikipedia_tamil_dub: false }, { tamil_title: true }, { owner_dub: false, listed_dub: true }]) {
      expect(hasDubEvidence(signals), JSON.stringify(signals)).toBe(false)
    }
  })
})

describe('a visit to it', () => {
  it('is counted for the owner, as the setup page is', () => {
    expect(requestCounts('GET', '/new', 200)).toEqual([['request', 'new'], ['new_page', '']])
    expect(requestCounts('GET', '/new', 500)).toEqual([['request', 'new'], ['error', 'new']])
  })
})
