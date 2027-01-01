// On Cloudflare a series' episode list leaves the database once for everyone, not at every opening
// of its page: an inner part of the Worker answers with it, and the cache in front of that part
// keeps the answer (src/worker/episode-cache.js). Here a map stands in for that cache.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, like, sql } from 'drizzle-orm'
import pg from 'pg'
import app from '../src/api/index.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { db } from '../src/db/index.js'
import { titleDetails, titles } from '../src/db/schema.js'
import { setRuntime } from '../src/runtime.js'
import TMDBService, { tmdbClient, titleCache } from '../src/tmdb/service.js'
import { answerEpisodes, askEpisodes } from '../src/worker/episode-cache.js'

const SERIES = 998520
const ID = `tv_tmdb_${SERIES}`
const list = (title, episodes = 3) => Array.from({ length: episodes }, (_, n) => ({ id: `tt9985200:1:${n + 1}`, title: `${title} ${n + 1}`, season: 1, episode: n + 1 }))
const keepList = (videos, more = {}) => db.update(titleDetails).set({ videos, videos_fetched_at: new Date(), ...more }).where(eq(titleDetails.title_id, ID))
const open = async () => {
  titleCache.clear() // another copy of the Worker each time
  const res = await app.request(`/meta/series/tmdb:${SERIES}.json`)
  return { status: res.status, cache: res.headers.get('cache-control'), videos: (await res.json()).meta.videos }
}

let kept, answered, statements
const inner = {
  async fetch(url, init) {
    const request = new Request(url, init)
    const { pathname, search } = new URL(request.url)
    if (kept.has(pathname + search)) return new Response(kept.get(pathname + search))
    answered.push(pathname + search)
    const answer = await answerEpisodes(request)
    if (/max-age=[1-9]/.test(answer.headers.get('cache-control'))) kept.set(pathname + search, await answer.clone().text())
    return answer
  },
}
const onCloudflare = (lists = inner) => setRuntime({ edgeCache: true, keptEpisodes: (...asked) => askEpisodes(lists, ...asked) })
// (the page's own read names the column too, for a server without such a cache, and leaves it out)
const readsOfLists = () => statements.mock.calls.map(([query]) => (typeof query === 'string' ? query : query.text)).filter((text) => /"videos"::text/.test(text) && !/CASE WHEN NOT/.test(text))

const serverKey = tmdbClient.serverApiKey
const cleanup = () => db.delete(titles).where(like(titles.id, '%_tmdb_9985%'))
beforeEach(async () => {
  await cleanup()
  kept = new Map()
  answered = []
  tmdbClient.serverApiKey = '0123456789abcdef0123456789abcdef'
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('TMDB is not to be asked'))
  const later = sql`now() + interval '5 days'`
  await db.insert(titles).values({ id: ID, tmdb_id: SERIES, title: 'A Series', media_type: 'tv', tmdb_language: 'ko', overview: 'Long.', release_date: '2020-01-12', status: 'Ended', is_adult: false })
  await db.insert(titleDetails).values({
    title_id: ID, extras: { status: 'Ended', credits: { cast: [], directors: [], writers: [] } }, extras_fresh_until: later, extras_fetched_at: sql`now()`,
    videos: list('Episode'), videos_fresh_until: later, videos_fetched_at: sql`now()`,
  })
  statements = vi.spyOn(pg.Client.prototype, 'query')
  onCloudflare()
})
afterEach(() => {
  setRuntime({ edgeCache: false, keptEpisodes: null })
  vi.restoreAllMocks()
  tmdbClient.serverApiKey = serverKey
  titleCache.clear()
})
afterAll(cleanup)

describe('episode lists on Cloudflare', () => {
  it('are read from the database once, however many open the page', async () => {
    for (let visit = 1; visit <= 3; visit++) {
      const page = await open()
      expect(page.videos, `visit ${visit}`).toEqual(list('Episode'))
      expect(page.cache).toBe('public, max-age=300')
    }
    expect(answered).toHaveLength(1)
    expect(readsOfLists()).toHaveLength(1)
  })

  it('the page’s own read names the list, and does not carry it', async () => {
    const { videos } = await CatalogEngine.storedPage(`tmdb:${SERIES}`, 'series')
    expect(videos).toMatchObject({ fresh: true, fetchedAt: expect.any(Date), name: expect.stringMatching(/^[0-9a-f]{32}$/) })
    expect(videos.text).toBeUndefined()
    expect(readsOfLists()).toHaveLength(0)
  })

  it('a list fetched again is not read again when it says the same', async () => {
    // a running series' list is fetched every day, and is another one about once a week
    await open()
    await keepList(list('Episode'), { videos_fetched_at: sql`now() + interval '1 minute'` })
    expect((await open()).videos).toEqual(list('Episode'))
    expect(answered).toHaveLength(1)
    expect(readsOfLists()).toHaveLength(1)
  })

  it('one with something new is shown at once: it goes by another name', async () => {
    await open()
    await keepList(list('New', 4))
    expect((await open()).videos).toEqual(list('New', 4))
    expect(answered).toHaveLength(2)
  })

  it('a long one goes out as it is kept', async () => {
    const long = list('அத்தியாயம் "x"'.repeat(10), 2000)
    await keepList(long)
    expect((await open()).videos).toEqual(long)
    expect((await open()).videos).toEqual(long)
    expect(answered).toHaveLength(1)
  })

  it('when the inner part cannot answer, the page reads the list itself', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = [null, { fetch: async () => { throw new Error('no such part') } }, { fetch: async () => new Response('oops', { status: 500 }) }]
    for (const lists of broken) {
      onCloudflare(lists)
      const page = await open()
      expect(page.videos).toEqual(list('Episode'))
      expect(page.cache).toBe('public, max-age=300')
    }
    expect(warned).toHaveBeenCalledTimes(3)
  })

  it('a list replaced between the two reads: the page has the new one', async () => {
    const newer = list('Newer')
    onCloudflare({ fetch: async (...asked) => { await keepList(newer); return inner.fetch(...asked) } })
    expect((await open()).videos).toEqual(newer)
    expect(kept.size).toBe(0)
  })

  it('one too old to show is not read at all: TMDB is asked', async () => {
    vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: list('From TMDB'), written: Promise.resolve(true) })
    await keepList(list('Old'), { videos_fresh_until: sql`now() - interval '4 days'`, videos_fetched_at: sql`now() - interval '5 days'` })
    expect((await open()).videos).toEqual(list('From TMDB'))
    expect(answered).toHaveLength(0)
    expect(readsOfLists()).toHaveLength(0)
  })

  it('a series whose list was never fetched has it asked of TMDB', async () => {
    vi.spyOn(TMDBService, 'fetchSeriesVideos').mockResolvedValue({ videos: list('From TMDB'), written: Promise.resolve(true) })
    await keepList(null, { videos_fresh_until: null, videos_fetched_at: null })
    expect((await open()).videos).toEqual(list('From TMDB'))
    expect(answered).toHaveLength(0)
  })
})

describe('the inner part', () => {
  const ask = (path, init) => answerEpisodes(new Request(`https://seetiyo.internal${path}`, init))

  it('keeps a list for days, as what has its name never changes', async () => {
    const { videos: { name } } = await CatalogEngine.storedPage(`tmdb:${SERIES}`, 'series')
    const answer = await ask(`/episodes/${SERIES}/${name}`)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('public, max-age=604800')
    expect(await answer.json()).toEqual(list('Episode'))
  })

  it('answers nothing else, and never keeps that it has none', async () => {
    const other = '0'.repeat(32)
    for (const [path, init] of [[`/episodes/${SERIES}/${other}`], [`/episodes/1/${other}`], [`/episodes/x/${other}`], [`/episodes/${SERIES}/5`], [`/episodes/${SERIES}`], ['/'], [`/episodes/${SERIES}/${other}`, { method: 'POST' }]]) {
      const answer = await ask(path, init)
      expect(answer.status, path).toBe(404)
      expect(answer.headers.get('cache-control'), path).toBe('no-store')
    }
  })
})
