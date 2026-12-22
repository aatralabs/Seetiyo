// Tamil dubs stated on Wikipedia (src/language/wiki-dub.js) and the dub run's Wikipedia step
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest'
import { inArray } from 'drizzle-orm'
import { articleText, tamilDubSentence } from '../src/language/wiki-dub.js'
import { checkWikipediaDubs, detectTamilDubs, detectTitleDub } from '../src/language/dub-detector.js'
import { WikimediaBusyError } from '../src/language/remake-links.js'
import { extractDubSignals, scoreDubSignals, DUB_LEVELS, DUB_MODEL_VERSION, WIKIPEDIA_DUB_SCORE } from '../src/language/dub-signals.js'
import { db } from '../src/db/index.js'
import { dubDetections, titles } from '../src/db/schema.js'
import { CatalogEngine, dubLabel } from '../src/catalog/engine.js'
import TMDBService from '../src/tmdb/service.js'

// A small Malayalam drama: the dub model gives it a low score
const SMALL_DRAMA = {
  original_language: 'ml',
  release_date: '2021-12-24',
  vote_count: 60,
  revenue: 0,
  genres: [{ name: 'Drama' }],
  release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, iso_639_1: 'ml' }] }] },
  translations: { translations: [{ iso_639_1: 'en', data: { title: 'x' } }] },
  alternative_titles: { titles: [] },
}

describe('Tamil dub sentences', () => {
  it('finds the ways articles state a Tamil dub', () => {
    for (const sentence of [
      'It was released on 12 January 2024 in Telugu, along with the dubbed versions of Tamil, Malayalam, Kannada and Hindi.',
      "The film was later dubbed into Tamil and released on 15 October 2022.",
      "The Hindi, Tamil and Telugu dubbed versions were released on 26 May 2023.",
      "Sekar lent Allu Arjun's voice for the film's Tamil version.",
      'Kalki 2898 AD was released in Telugu, Hindi, Tamil, Malayalam and Kannada languages.',
      'In India, the film was released in English, Tamil, Hindi Telugu languages on December 20.',
    ]) expect(tamilDubSentence(sentence), sentence).toBe(sentence)
  })

  it('does not count remakes, the soundtrack, Tamil Nadu or references', () => {
    for (const sentence of [
      'The film was remade in Tamil as Papanasam (2015).',
      'The court allowed the making of the Tamil version Papanasam to proceed, as a remake.',
      'The Tamil version was directed by debutant, Hemambar Jasti.',
      'The soundtrack album was released in Tamil and Telugu.',
      "Premam was re-released in Tamil Nadu after a historic run.",
      'It was released by Sree Gokulam Movies in Kerala and Tamil Nadu.',
      'Retrieved 10 October 2022. "Kantara Tamil dubbed version to release on 15 October".',
      'The film was dubbed in Telugu and Hindi.',
    ]) expect(tamilDubSentence(sentence), sentence).toBe(null)
  })

  it('reads an article, leaving out tables and footnote marks', () => {
    const html = '<p>Hanu-Man is a 2024 Telugu film.<sup>[1]</sup></p><table><tr><td>Dubbed in Tamil</td></tr></table><p>It was released in Telugu along with dubbed versions in Tamil and Hindi.</p>'
    const text = articleText(html)
    expect(text).not.toContain('[1]')
    expect(tamilDubSentence(text)).toBe('It was released in Telugu along with dubbed versions in Tamil and Hindi.')
  })

  it('keeps page source in attributes out of the text, and skips run-on lists', () => {
    // Wikipedia keeps template source in data-mw; a ">" inside it must not end the tag
    const html = `<span data-mw='{"distributor":{"wt":"UTV ref name=\\"x\\">{{Cite news |title=Chennai Express dubbed in Tamil}}"}}'>Chennai Express</span><p>A 2013 Hindi film.</p>`
    expect(articleText(html)).not.toContain('Cite news')
    expect(tamilDubSentence(articleText(html))).toBe(null)
    expect(tamilDubSentence(`Cast ${'Actor as Role '.repeat(60)} and the Tamil version was released later.`)).toBe(null)
  })
})

describe('Wikipedia in dub scores', () => {
  it('a stated dub lifts a low score above every level; silence changes nothing', () => {
    const signals = extractDubSignals(SMALL_DRAMA)
    const estimate = scoreDubSignals(signals)
    expect(estimate).toBeLessThan(DUB_LEVELS.more)
    expect(scoreDubSignals({ ...signals, wikipedia_tamil_dub: true })).toBe(WIKIPEDIA_DUB_SCORE)
    expect(scoreDubSignals({ ...signals, wikipedia_tamil_dub: false })).toBe(estimate)
    // a Tamil remake stays out even if an article mentions a Tamil version
    expect(scoreDubSignals({ ...signals, wikipedia_tamil_dub: true, tamil_remake: { tmdb_id: 1 } })).toBe(0)
  })
})

describe('Wikipedia step of the dub run', () => {
  const ids = ['movie_tmdb_991001', 'movie_tmdb_991002', 'movie_tmdb_991003']
  const cleanup = async () => {
    await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  }
  const quiet = { log() {}, warn() {} }
  const signals = extractDubSignals(SMALL_DRAMA)
  const seed = (rows) => db.insert(dubDetections).values(rows.map(([id, extra = {}]) => ({
    id, tmdb_id: Number(id.split('_').pop()), media_type: 'movie', score: scoreDubSignals({ ...signals, ...extra }),
    signals: { ...signals, ...extra }, model_version: DUB_MODEL_VERSION,
  })))
  // Fake Wikimedia: articles for our films only, and what each article says
  const ours = (articles) => async (tmdbIds) => new Map(tmdbIds.filter((id) => articles[id]).map((id) => [id, articles[id]]))
  const stored = async () => Object.fromEntries((await db.select().from(dubDetections).where(inArray(dubDetections.id, ids))).map((row) => [row.id, row]))

  beforeEach(cleanup)
  afterAll(cleanup)

  it('a film whose article states a Tamil dub is lifted and added; others are marked read', async () => {
    await seed([[ids[0]], [ids[1]], [ids[2]]])
    const synced = []
    const read = []
    const stats = await checkWikipediaDubs({
      limit: 50, log: quiet, pauseMs: 0,
      findArticles: ours({ 991001: 'Dubbed_Film', 991002: 'Quiet_Film' }),
      findDub: async (article) => { read.push(article); return article === 'Dubbed_Film' ? 'It was dubbed into Tamil.' : null },
      syncTitle: async (id) => synced.push(id),
      syncSeries: async () => { throw new Error('no series here') },
    })
    expect(read.sort()).toEqual(['Dubbed_Film', 'Quiet_Film'])
    expect(stats.wikipedia_dubs).toBe(1)
    expect(synced).toEqual([991001])
    const rows = await stored()
    expect(rows[ids[0]].score).toBe(WIKIPEDIA_DUB_SCORE)
    expect(rows[ids[0]].signals).toMatchObject({ wikipedia_tamil_dub: true, original_language: 'ml' })
    expect(rows[ids[1]].signals.wikipedia_tamil_dub).toBe(false)
    expect(rows[ids[1]].score).toBeCloseTo(scoreDubSignals(signals), 6)
    // no article at all: marked read too, without fetching anything
    expect(rows[ids[2]].signals.wikipedia_tamil_dub).toBe(false)

    // read once: the next run leaves them alone
    const again = await checkWikipediaDubs({
      limit: 50, log: quiet, pauseMs: 0, findArticles: ours({}),
      findDub: async () => { throw new Error('should not read') }, syncTitle: async () => true, syncSeries: async () => true,
    })
    expect(again.wikipedia_failures).toBe(0)
    const after = await stored()
    expect(after[ids[0]].signals.wikipedia_checked).toBe(rows[ids[0]].signals.wikipedia_checked)
  })

  it('an article that said nothing is read again after 180 days; a stated dub is kept', async () => {
    const old = new Date(Date.now() - 200 * 86400000).toISOString().slice(0, 10)
    await seed([[ids[0], { wikipedia_tamil_dub: false, wikipedia_checked: old }], [ids[1], { wikipedia_tamil_dub: true, wikipedia_checked: old }]])
    const read = []
    await checkWikipediaDubs({
      limit: 50, log: quiet, pauseMs: 0, findArticles: ours({ 991001: 'A', 991002: 'B' }),
      findDub: async (article) => { read.push(article); return null }, syncTitle: async () => true, syncSeries: async () => true,
    })
    expect(read).toEqual(['A'])
  })

  it('waits and tries again when Wikipedia asks to slow down; a failure leaves the film unread', async () => {
    await seed([[ids[0]], [ids[1]]])
    let busy = 1
    const stats = await checkWikipediaDubs({
      limit: 50, log: quiet, pauseMs: 0, busyWaitMs: 0, findArticles: ours({ 991001: 'A', 991002: 'B' }),
      findDub: async (article) => {
        if (article === 'A' && busy-- > 0) throw new WikimediaBusyError('429')
        if (article === 'B') throw new Error('timeout')
        return 'It was dubbed into Tamil.'
      },
      syncTitle: async () => true, syncSeries: async () => true,
    })
    expect(stats).toMatchObject({ wikipedia_checks: 1, wikipedia_dubs: 1, wikipedia_failures: 1 })
    const rows = await stored()
    expect(rows[ids[0]].signals.wikipedia_tamil_dub).toBe(true)
    expect('wikipedia_checked' in rows[ids[1]].signals).toBe(false)
  })

  it('a stated dub survives the film being fetched from TMDB again', async () => {
    await seed([[ids[0], { wikipedia_tamil_dub: true, wikipedia_checked: '2026-12-01' }]])
    await db.update(dubDetections).set({ checked_at: new Date(0) }).where(inArray(dubDetections.id, [ids[0]]))
    const client = {
      discoverMoviesRaw: async () => ({ results: [{ id: 991001, original_language: 'ml' }], total_pages: 1 }),
      discoverSeriesRaw: async () => ({ results: [], total_pages: 1 }),
      getMovieDubDetails: async (id) => ({ ...SMALL_DRAMA, id }),
    }
    const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet })
    expect(stats.movies.checked).toBe(1)
    const rows = await stored()
    expect(rows[ids[0]].signals).toMatchObject({ wikipedia_tamil_dub: true, wikipedia_checked: '2026-12-01' })
    expect(rows[ids[0]].score).toBe(WIKIPEDIA_DUB_SCORE)
  })
})

describe('Dub label on details pages', () => {
  const film = { media_type: 'movie', tmdb_language: 'te', is_adult: false, release_date: '2022-03-24' }
  const levels = { movie: 0.9, tv: 0.9 }

  it('says what a dub rests on, strongest first, and nothing for titles not shown as dubs', () => {
    expect(dubLabel(film, { score: 0.97, signals: { wikipedia_tamil_dub: true } }, levels)).toBe('Tamil dub: confirmed by Wikipedia.')
    expect(dubLabel(film, { score: 0.96, signals: { tamil_release: true, tamil_overview: true } }, levels)).toBe('Tamil dub: a Tamil release on TMDB.')
    expect(dubLabel(film, { score: 0.96, signals: { tamil_overview: true } }, levels)).toBe('Tamil dub: a Tamil description on TMDB.')
    // a Tamil title alone is no evidence: the estimate decides
    // the share is the estimate's own, from the stored signals
    expect(dubLabel(film, { score: 0.92, signals: { wikipedia_tamil_dub: false, tamil_title: true } }, levels)).toMatch(/^Tamil dub: estimated, \d+% likely, not confirmed\.$/)
    // below the level in use, Tamil originals, adult, unreleased, never detected
    expect(dubLabel(film, { score: 0.89, signals: {} }, levels)).toBe(null)
    expect(dubLabel({ ...film, tmdb_language: 'ta' }, { score: 0.95, signals: {} }, levels)).toBe(null)
    expect(dubLabel({ ...film, is_adult: true }, { score: 0.95, signals: {} }, levels)).toBe(null)
    expect(dubLabel({ ...film, release_date: '2999-01-01' }, { score: 0.95, signals: {} }, levels)).toBe(null)
    expect(dubLabel(film, null, levels)).toBe(null)
    // DUB_DETECTION_LEVEL=off: nothing is shown as a dub
    expect(dubLabel(film, { score: 0.99, signals: {} }, { movie: Infinity, tv: Infinity })).toBe(null)
  })

  it('appears under the description of a detected dub', async () => {
    const id = 'movie_tmdb_991101'
    await db.delete(dubDetections).where(inArray(dubDetections.id, [id]))
    await db.delete(titles).where(inArray(titles.id, [id]))
    await db.insert(titles).values({ id, tmdb_id: 991101, title: 'Dubbed Hit', media_type: 'movie', tmdb_language: 'te', release_date: '2022-03-24', overview: 'A story.' })
    await db.insert(dubDetections).values({ id, tmdb_id: 991101, media_type: 'movie', score: 0.95, signals: { original_language: 'te', wikipedia_tamil_dub: true }, model_version: DUB_MODEL_VERSION })
    const extras = vi.spyOn(TMDBService, 'getDetailsExtras').mockResolvedValue(null)
    try {
      const meta = await CatalogEngine.getTitleMeta('tmdb:991101', 'movie')
      expect(meta.description).toBe('A story.\n\nTamil dub: confirmed by Wikipedia.')
    } finally {
      extras.mockRestore()
      await db.delete(dubDetections).where(inArray(dubDetections.id, [id]))
      await db.delete(titles).where(inArray(titles.id, [id]))
    }
  })
})

describe('Dub check when a title is opened', () => {
  const id = 'movie_tmdb_991201'
  const cleanup = () => db.delete(dubDetections).where(inArray(dubDetections.id, [id]))
  beforeEach(cleanup)
  afterAll(cleanup)

  it('scores a foreign title once and stores the detection', async () => {
    let fetched = 0
    const client = { getMovieDubDetails: async (tmdbId) => { fetched++; return { ...SMALL_DRAMA, id: tmdbId } } }
    const score = await detectTitleDub('movie', 991201, { client, findRemake: null })
    expect(score).toBeCloseTo(scoreDubSignals(extractDubSignals(SMALL_DRAMA)), 6)
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [id]))
    expect(row).toMatchObject({ tmdb_id: 991201, media_type: 'movie', model_version: DUB_MODEL_VERSION })
    // already checked: nothing is fetched again
    expect(await detectTitleDub('movie', 991201, { client, findRemake: null })).toBe(null)
    expect(fetched).toBe(1)
  })

  it('leaves Tamil titles and titles TMDB does not know alone', async () => {
    expect(await detectTitleDub('movie', 991201, { client: { getMovieDubDetails: async () => ({ ...SMALL_DRAMA, original_language: 'ta' }) }, findRemake: null })).toBe(null)
    expect(await detectTitleDub('movie', 991201, { client: { getMovieDubDetails: async () => null }, findRemake: null })).toBe(null)
    expect(await db.select().from(dubDetections).where(inArray(dubDetections.id, [id]))).toEqual([])
  })

  it("reads an Indian title's Wikipedia article on opening", async () => {
    const client = { getMovieDubDetails: async (tmdbId) => ({ ...SMALL_DRAMA, id: tmdbId }) }
    const findArticles = vi.fn(async (ids) => new Map(ids.map((tmdbId) => [tmdbId, 'Some film'])))
    const score = await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: true, findArticles, findDub: async () => 'It was dubbed into Tamil.' })
    expect(score).toBe(WIKIPEDIA_DUB_SCORE)
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [id]))
    expect(row.signals.wikipedia_tamil_dub).toBe(true)
    expect(row.score).toBe(WIKIPEDIA_DUB_SCORE)
    // read once
    expect(await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: true, findArticles, findDub: async () => null })).toBe(null)
    expect(findArticles).toHaveBeenCalledTimes(1)
  })

  it('reads the article of a title the daily run scored but has not read yet', async () => {
    const client = { getMovieDubDetails: async (tmdbId) => ({ ...SMALL_DRAMA, id: tmdbId }) }
    const low = await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: false })
    expect(low).toBeLessThan(DUB_LEVELS.more)
    // Wikipedia can't be reached: nothing changes, and it is tried again
    const log = { warn: vi.fn() }
    const down = async () => { throw new Error('timeout') }
    expect(await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: true, findArticles: down, log })).toBe(null)
    expect(log.warn).toHaveBeenCalledTimes(1)
    const findArticles = async (ids) => new Map(ids.map((tmdbId) => [tmdbId, 'Some film']))
    expect(await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: true, findArticles, findDub: async () => 'It was dubbed into Tamil.' })).toBe(WIKIPEDIA_DUB_SCORE)
  })

  it('does not read Wikipedia for a title that is not Indian', async () => {
    const client = { getMovieDubDetails: async (tmdbId) => ({ ...SMALL_DRAMA, original_language: 'en', id: tmdbId }) }
    const findArticles = vi.fn()
    await detectTitleDub('movie', 991201, { client, findRemake: null, wikipedia: true, findArticles })
    expect(findArticles).not.toHaveBeenCalled()
  })
})
