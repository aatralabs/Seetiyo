// Why a title is shown as a Tamil dub, in words, the record of what came and went
// (src/language/dub-changes.js), and the owner page's part that shows both (src/api/changes.js)
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import app from '../src/api/index.js'
import { appSettings, dubChanges, dubDetections, titles } from '../src/db/schema.js'
import { dubChangesSince, dubClues, explainDub, recordDubChanges } from '../src/language/dub-changes.js'
import { scoreDubSignals } from '../src/language/dub-signals.js'
import { todayInIndia } from '../src/helpers.js'

const FILM = {
  original_language: 'te', release_year: 2021, vote_count: 900, revenue_usd: 40_000_000, genres: ['Action', 'Drama'], translation_count: 20,
  release_country_count: 12, india_theatrical: true, india_other_language_release: true, tamil_title: true, tamil_overview: false,
  tamil_alt_title: false, tamil_release: false, adult: false,
}
const SERIES = {
  media_type: 'tv', original_language: 'en', first_air_year: 2024, episode_count: 8, genres: ['Mystery'], networks: ['netflix'],
  streaming_original: true, kids_channel: false, india_rating: true, spoken_tamil: false, tamil_title: false, tamil_overview: false,
  tamil_alt_title: false, adult: false,
}
const LEVELS = { movie: 0.65, tv: 0.55 }
const OUT = { tmdb_language: 'en', is_adult: false, release_date: '2020-01-01' }
const explain = (type, signals, title = OUT, levels = LEVELS) => explainDub(type, title, { score: scoreDubSignals(signals), signals }, levels)

describe('why a title is shown as a dub', () => {
  it('names the source, and for an estimate its strongest clues', () => {
    expect(explain('tv', { ...SERIES, listed_dub: true })).toMatchObject({ shown: true, source: 'Public list', reason: expect.stringMatching(/^The list names it\. The estimate alone: \d+%\.$/) })
    // strongest first: the list, Wikipedia, a Tamil sign on TMDB, the estimate
    expect(explain('movie', { ...FILM, wikipedia_tamil_dub: true, listed_dub: true, tamil_release: true })).toMatchObject({ shown: true, source: 'Public list' })
    expect(explain('movie', { ...FILM, wikipedia_tamil_dub: true, tamil_release: true })).toMatchObject({ shown: true, source: 'Wikipedia' })
    expect(explain('movie', { ...FILM, tamil_release: true })).toMatchObject({ shown: true, source: 'TMDB', reason: expect.stringMatching(/^It has a Tamil release on TMDB\. The estimate alone: \d+%\.$/) })
    const guess = explain('movie', FILM)
    expect(guess).toMatchObject({ shown: true, source: 'Estimate' })
    expect(guess.reason).toMatch(/^\d+% likely, not confirmed by anything else\. What speaks for it: /)
    expect(guess.reason).toContain('a kind often dubbed (Action)')
    expect(dubClues(FILM, 'movie')).toHaveLength(3)
    expect(dubClues(SERIES, 'tv')).toEqual(['on a service that dubs its shows (netflix)', 'a kind often dubbed (Mystery)', 'from 2024, when services dub widely'])
  })

  it('says why one is not shown', () => {
    const no = (type, signals, title, levels) => {
      const answer = explain(type, signals, title, levels)
      expect(answer.shown).toBe(false)
      return `${answer.source}: ${answer.reason}`
    }
    expect(no('tv', { ...SERIES, listed_dub: false })).toMatch(/Public list: The list does not name it/)
    expect(no('movie', { ...FILM, tamil_remake: { tmdb_id: 1, title: 'Vedhalam' } })).toMatch(/Remade in Tamil as Vedhalam/)
    expect(no('movie', { ...FILM, vote_count: 0, revenue_usd: 0, genres: ['Drama'], tamil_title: false, release_country_count: 1 })).toMatch(/Estimate: \d+% likely, and nothing confirms it: the estimate alone needs 65%/)
    expect(no('tv', { ...SERIES, genres: ['Reality'] })).toMatch(/reality/)
    expect(no('tv', { ...SERIES, original_language: 'hi', genres: ['Soap'] })).toMatch(/daily soap/)
    expect(no('movie', FILM, { ...OUT, is_adult: true })).toMatch(/adult/)
    expect(no('movie', FILM, { ...OUT, release_date: '2999-01-01' })).toMatch(/Not released yet/)
    expect(no('movie', FILM, { ...OUT, tmdb_language: 'ta' })).toMatch(/Tamil original/)
    expect(no('movie', FILM, OUT, { movie: Infinity, tv: Infinity })).toMatch(/off on this server/)
    expect(explainDub('movie', OUT, null, LEVELS)).toMatchObject({ shown: false, source: 'Not checked yet' })
  })
})

describe('the record of dubs that came and went', () => {
  const [KEPT, GOES, COMES, LOW] = [994001, 994002, 994003, 994004]
  const TAMIL = 994005
  const all = [KEPT, GOES, COMES, LOW, TAMIL].map((id) => `movie_tmdb_${id}`)
  const id = (n) => `movie_tmdb_${n}`
  const OWNER = 'a-long-owner-code-for-tests'
  let before
  const cleanup = async () => {
    await db.delete(dubChanges).where(inArray(dubChanges.title_id, all))
    await db.delete(dubDetections).where(inArray(dubDetections.id, all))
    await db.delete(titles).where(inArray(titles.id, all))
    await db.delete(appSettings).where(eq(appSettings.key, 'dub_changes_since'))
  }
  const film = (n, extra = {}) => ({ id: id(n), tmdb_id: n, title: `Zqfilm ${n}`, media_type: 'movie', tmdb_language: 'te', release_date: '2021-05-01', is_adult: false, ...extra })
  const score = (n, value, signals = FILM) => ({ id: id(n), tmdb_id: n, media_type: 'movie', score: value, signals, model_version: 'test' })
  const mine = async () => (await db.select().from(dubChanges).where(inArray(dubChanges.title_id, all)).orderBy(dubChanges.id)).map((row) => [row.tmdb_id, row.shown])
  const ask = async (body) => {
    const res = await app.request('/api/owner/changes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: OWNER, ...body }) })
    return { status: res.status, data: await res.json() }
  }

  beforeEach(async () => {
    process.env.OWNER_CODE = OWNER
    await cleanup()
    await db.insert(titles).values([film(KEPT), film(GOES), film(LOW), film(TAMIL, { tmdb_language: 'ta' })])
    await db.insert(dubDetections).values([score(KEPT, 0.9), score(GOES, 0.9), score(LOW, 0.1)])
    before = await recordDubChanges({ thresholds: LEVELS })
  })
  afterEach(() => { delete process.env.OWNER_CODE })
  afterAll(cleanup)

  it('the first time only marks what is shown', async () => {
    expect(before).toEqual({ added: 0, removed: 0 })
    expect(await mine()).toEqual([])
    expect(await dubChangesSince()).toMatch(/^\d{4}-\d\d-\d\d$/)
    const marked = await db.select({ id: dubDetections.id, since: dubDetections.shown_since }).from(dubDetections).where(inArray(dubDetections.id, all))
    expect(Object.fromEntries(marked.map((row) => [row.id, row.since !== null]))).toEqual({ [id(KEPT)]: true, [id(GOES)]: true, [id(LOW)]: false })
  })

  it('writes down each change once, with its reason, and again when it turns', async () => {
    await db.insert(titles).values(film(COMES))
    await db.insert(dubDetections).values(score(COMES, 0.9, { ...FILM, listed_dub: true }))
    await db.update(dubDetections).set({ score: 0.2 }).where(eq(dubDetections.id, id(GOES)))
    await recordDubChanges({ thresholds: LEVELS })
    await recordDubChanges({ thresholds: LEVELS })
    expect((await mine()).sort()).toEqual([[GOES, false], [COMES, true]])
    const [came] = await db.select().from(dubChanges).where(eq(dubChanges.title_id, id(COMES)))
    expect(came).toMatchObject({ title: `Zqfilm ${COMES}`, year: 2021, language: 'te', source: 'Public list' })

    // it leaves the library: written down under the name it had
    await db.delete(titles).where(eq(titles.id, id(COMES)))
    await recordDubChanges({ thresholds: LEVELS })
    const last = (await db.select().from(dubChanges).where(eq(dubChanges.title_id, id(COMES))).orderBy(dubChanges.id)).at(-1)
    expect(last).toMatchObject({ shown: false, title: `Zqfilm ${COMES}`, reason: 'Not in the library.' })
  })

  it('writes a change down once when two records are made at the same time', async () => {
    await db.update(dubDetections).set({ score: 0.2 }).where(eq(dubDetections.id, id(GOES)))
    // both have read the change and wait to mark it, until this lets go of the row
    let records
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM dub_detections WHERE id = ${id(GOES)} FOR UPDATE`)
      records = [recordDubChanges({ thresholds: LEVELS }), recordDubChanges({ thresholds: LEVELS })]
      await vi.waitFor(async () => {
        const { rows } = await db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)
        expect(rows[0].n).toBe(2)
      }, { timeout: 4000 })
    })
    await Promise.all(records)
    expect(await mine()).toEqual([[GOES, false]])
  })

  it('is shown to the owner only, a day at a time', async () => {
    expect((await ask({ code: 'wrong-code-for-this-test' })).status).toBe(403)
    await db.update(dubDetections).set({ score: 0.2 }).where(eq(dubDetections.id, id(GOES)))
    await recordDubChanges({ thresholds: LEVELS })
    const today = todayInIndia()
    const { status, data } = await ask({ day: today, kind: 'removed' })
    expect(status).toBe(200)
    expect(data).toMatchObject({ day: today, kind: 'removed' })
    expect(data.days.find((one) => one.day === today)).toMatchObject({ removed: expect.any(Number), tamil: expect.any(Number) })
    expect(data.items.find((one) => one.tmdb_id === GOES)).toMatchObject({ source: 'Estimate', reason: expect.stringMatching(/^\d+% likely, and nothing confirms it: the estimate alone needs 65%\.$/) })
    const tamil = await ask({ day: today, kind: 'tamil' })
    expect(tamil.data.items.find((one) => one.tmdb_id === TAMIL)).toMatchObject({ source: 'TMDB', reason: 'Listed as Tamil. Released on 1 May 2021.' })
    // nonsense asks for the newest day, not an error
    expect((await ask({ day: "'; drop", kind: 5, offset: 'x' })).data.day).toBe(data.days[0].day)
  })
})
