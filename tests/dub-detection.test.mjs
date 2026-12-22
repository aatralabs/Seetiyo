// Automatic Tamil dub detection: signals, scoring, catalog wiring, scheduler timing
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'

// The models' training signals are TMDB data, so they are not in the repository: the check
// against them runs only where they have been fetched (npm run dubs:fetch), never in CI
const signalsFile = (name) => new URL(`../scripts/dub-eval/${name}`, import.meta.url)
const haveSignals = (name) => existsSync(signalsFile(name))
import { eq, inArray, sql } from 'drizzle-orm'
import {
  extractDubSignals, scoreDubSignals, dubDetectionLevel, dubThreshold, DUB_LEVELS, DUB_MODEL_VERSION,
  extractTvDubSignals, dubThresholds, dubModelVersion, DUB_TV_LEVELS, DUB_TV_MODEL_VERSION, isIndianDailySoap, SHOWN_LEVELS, dubEstimate, estimateBar, fewSourcesFor,
} from '../src/language/dub-signals.js'
import { interleave, discoveryQueries, seriesDiscoveryQueries, detectTamilDubs, rescoreStaleDetections } from '../src/language/dub-detector.js'
import { applyDetectedDubs, applyCatalogFilters, blendDubs, CatalogEngine, catalogById } from '../src/catalog/engine.js'
import { msUntilDue, msUntilTime, schedulerConfig } from '../src/worker/scheduler.js'
import { refreshRowsFromDatabase } from '../src/worker/tasks.js'
import { LanguageState } from '../src/language/index.js'
import { db } from '../src/db/index.js'
import { titles, languageClassifications, dubDetections, catalogResults } from '../src/db/schema.js'

const BIG_TELUGU_FILM = {
  original_language: 'te',
  release_date: '2022-03-24',
  vote_count: 1700,
  popularity: 11,
  revenue: 167000000,
  genres: [{ name: 'Action' }, { name: 'Drama' }],
  release_dates: { results: [
    { iso_3166_1: 'IN', release_dates: [{ type: 3, iso_639_1: '' }, { type: 3, iso_639_1: 'hi' }] },
    { iso_3166_1: 'US', release_dates: [{ type: 3, iso_639_1: '' }] },
    { iso_3166_1: 'MY', release_dates: [{ type: 3, iso_639_1: 'ta' }] },
  ] },
  translations: { translations: [
    { iso_639_1: 'ta', data: { title: 'இரத்தம் ரணம் ரௌத்திரம்', overview: '' } },
    ...Array.from({ length: 40 }, (_, i) => ({ iso_639_1: `x${i}`, data: { title: 't' } })),
  ] },
  alternative_titles: { titles: [{ title: 'Raththam Ranam Rowthiram', type: 'Tamil title' }] },
}

const SMALL_DRAMA = {
  original_language: 'ml',
  release_date: '2017-06-30',
  vote_count: 60,
  revenue: 0,
  genres: [{ name: 'Drama' }],
  release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, iso_639_1: 'ml' }] }] },
  translations: { translations: [{ iso_639_1: 'en', data: { title: 'x' } }] },
  alternative_titles: { titles: [] },
}

describe('Dub signals', () => {
  it('extracts release, localisation and Tamil signals from TMDB details', () => {
    const signals = extractDubSignals(BIG_TELUGU_FILM)
    expect(signals).toMatchObject({
      original_language: 'te', release_year: 2022, vote_count: 1700, revenue_usd: 167000000,
      translation_count: 41, release_country_count: 3, india_theatrical: true,
      india_other_language_release: true, tamil_release: true, tamil_title: true,
      tamil_overview: false, tamil_alt_title: true, genres: ['Action', 'Drama'],
    })
  })

  it('handles missing appended data', () => {
    const signals = extractDubSignals({ original_language: 'en' })
    expect(signals).toMatchObject({ translation_count: 0, india_theatrical: false, tamil_title: false, release_year: null })
  })

  it('scores a big pan-India release far above a small drama', () => {
    const big = scoreDubSignals(extractDubSignals(BIG_TELUGU_FILM))
    const small = scoreDubSignals(extractDubSignals(SMALL_DRAMA))
    expect(big).toBeGreaterThanOrEqual(DUB_LEVELS.strict)
    expect(small).toBeLessThan(DUB_LEVELS.more)
  })

  it('never scores a Tamil original as a dub', () => {
    expect(scoreDubSignals(extractDubSignals({ ...BIG_TELUGU_FILM, original_language: 'ta' }))).toBe(0)
  })

  it('never scores a film remade in Tamil as a dub', () => {
    const signals = extractDubSignals(BIG_TELUGU_FILM)
    expect(scoreDubSignals({ ...signals, tamil_remake: { tmdb_id: 1, title: 'Remake' } })).toBe(0)
    expect(scoreDubSignals({ ...signals, tamil_remake: false })).toBe(scoreDubSignals(signals))
  })

  it('reads the detection level, defaulting to balanced', () => {
    expect(dubDetectionLevel({})).toBe('balanced')
    expect(dubDetectionLevel({ DUB_DETECTION_LEVEL: ' Strict ' })).toBe('strict')
    expect(dubDetectionLevel({ DUB_DETECTION_LEVEL: 'off' })).toBe('off')
    expect(dubDetectionLevel({ DUB_DETECTION_LEVEL: 'everything' })).toBe('balanced')
    expect(dubThreshold('off')).toBe(Infinity)
    expect(dubThreshold('more')).toBeLessThan(dubThreshold('balanced'))
    expect(dubThreshold('balanced')).toBeLessThan(dubThreshold('strict'))
  })

  it('the shipped model is trained', () => {
    expect(DUB_MODEL_VERSION).not.toBe('untrained')
    expect(DUB_LEVELS.balanced).toBeGreaterThan(0)
  })

  it.skipIf(!haveSignals('signals.json'))('the shipped model still fits its calibration set', () => {
    const { rows } = JSON.parse(readFileSync(signalsFile('signals.json'), 'utf8'))
    const shown = rows.filter((row) => scoreDubSignals(row.signals) >= DUB_LEVELS.balanced)
    const right = shown.filter((row) => row.dubbed).length
    const dubs = rows.filter((row) => row.dubbed).length
    expect(right / shown.length).toBeGreaterThanOrEqual(0.9) // precision
    expect(right / dubs).toBeGreaterThanOrEqual(0.85) // share of dubs found
  })
})

const STREAMING_SERIES = {
  original_language: 'en',
  origin_country: ['US'],
  first_air_date: '2021-06-09',
  vote_count: 12000,
  genres: [{ name: 'Action & Adventure' }, { name: 'Sci-Fi & Fantasy' }],
  networks: [{ name: 'Disney+' }],
  spoken_languages: [{ iso_639_1: 'en' }],
  translations: { translations: [{ iso_639_1: 'ta', data: { name: 'லோகி', overview: '' } }] },
  alternative_titles: { results: [] },
  content_ratings: { results: [{ iso_3166_1: 'IN', rating: 'U/A 13+' }, { iso_3166_1: 'US', rating: 'TV-14' }] },
}

const NETWORK_SITCOM = {
  original_language: 'en',
  origin_country: ['US'],
  first_air_date: '2005-03-24',
  vote_count: 5800,
  genres: [{ name: 'Comedy' }],
  networks: [{ name: 'NBC' }],
  content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] },
}

describe('what a dub rests on', () => {
  const FILM = { original_language: 'te', vote_count: 5, genres: ['Drama'] }
  it('evidence first, strongest first, and the estimate alone last', () => {
    const estimate = scoreDubSignals(FILM)
    expect(estimate).toBeLessThan(SHOWN_LEVELS.more)
    expect(scoreDubSignals({ ...FILM, tamil_overview: true })).toBe(0.96)
    expect(scoreDubSignals({ ...FILM, tamil_overview: true, wikipedia_tamil_dub: true })).toBe(0.97)
    expect(scoreDubSignals({ ...FILM, tamil_overview: true, wikipedia_tamil_dub: true, listed_dub: true })).toBe(0.98)
    expect(scoreDubSignals({ ...FILM, listed_dub: true, owner_dub: false })).toBe(0)
    // a Tamil title alone is one of the estimate's clues, not evidence
    expect(scoreDubSignals({ ...FILM, tamil_title: true })).toBeLessThan(SHOWN_LEVELS.more)
    // Wikipedia's silence is no evidence
    expect(scoreDubSignals({ ...FILM, wikipedia_tamil_dub: false })).toBe(estimate)
  })

  it('keeps the model’s own levels where no source covers: cartoons, anime, kids’ shows and Indian series', () => {
    const CARTOON = { media_type: 'tv', original_language: 'ja', first_air_year: 2015, episode_count: 50, genres: ['Animation', 'Action & Adventure'], listed_dub: false }
    const show = (signals) => scoreDubSignals(signals) >= dubThreshold('balanced')
    const cartoon = dubEstimate(CARTOON).estimate
    expect(cartoon).toBeGreaterThanOrEqual(DUB_TV_LEVELS.balanced)
    expect(cartoon).toBeLessThan(SHOWN_LEVELS.balanced)
    // shown: the list does not cover it, so the estimate keeps the model's level
    expect(show(CARTOON)).toBe(true)
    expect(estimateBar(CARTOON, SHOWN_LEVELS.balanced)).toBe(DUB_TV_LEVELS.balanced)
    // the same estimate on a live-action film is not enough
    expect(estimateBar({ original_language: 'en', genres: ['Action'] }, SHOWN_LEVELS.balanced)).toBe(SHOWN_LEVELS.balanced)
    // an Indian series, too
    expect(fewSourcesFor({ media_type: 'tv', original_language: 'hi', genres: ['Drama'] })).toBe(true)
    expect(fewSourcesFor({ media_type: 'movie', original_language: 'hi', genres: ['Drama'] })).toBe(false)
    // each model level lands on the shown level of its name, below every evidence, and lower
    // estimates are left as they are (the titles worth checking further stay the same)
    expect(scoreDubSignals({ ...CARTOON, tamil_overview: true })).toBe(0.96)
    expect(scoreDubSignals({ ...CARTOON, genres: ['Reality'] })).toBe(0)
  })
})

describe('Series dub signals', () => {
  it('extracts network, genre and Tamil signals from TMDB series details', () => {
    expect(extractTvDubSignals(STREAMING_SERIES)).toMatchObject({
      media_type: 'tv', original_language: 'en', first_air_year: 2021, networks: ['disney+'],
      streaming_original: true, kids_channel: false, india_rating: true, rating_country_count: 2,
      spoken_tamil: false, tamil_title: true, tamil_overview: false, tamil_alt_title: false,
    })
    expect(extractTvDubSignals({ original_language: 'ja' })).toMatchObject({ media_type: 'tv', streaming_original: false, first_air_year: null, translation_count: 0 })
  })

  it('scores a streaming original far above an old network sitcom', () => {
    expect(scoreDubSignals(extractTvDubSignals(STREAMING_SERIES))).toBeGreaterThanOrEqual(DUB_TV_LEVELS.strict)
    expect(scoreDubSignals(extractTvDubSignals(NETWORK_SITCOM))).toBeLessThan(DUB_TV_LEVELS.more)
  })

  it('never scores Tamil originals or reality, talk and news shows as dubs', () => {
    expect(scoreDubSignals(extractTvDubSignals({ ...STREAMING_SERIES, original_language: 'ta' }))).toBe(0)
    expect(scoreDubSignals(extractTvDubSignals({ ...STREAMING_SERIES, original_language: 'kn', genres: [{ name: 'Reality' }] }))).toBe(0)
  })

  it('never scores Indian TV daily soaps as dubs; streaming, kids and action serials stay', () => {
    const series = (overrides) => extractTvDubSignals({ ...STREAMING_SERIES, original_language: 'hi', origin_country: ['IN'], networks: [{ name: 'StarPlus' }], ...overrides })
    const soapTagged = series({ genres: [{ name: 'Drama' }, { name: 'Soap' }], number_of_episodes: 40 })
    const longDrama = series({ genres: [{ name: 'Drama' }, { name: 'Family' }], number_of_episodes: 565 })
    const streaming = series({ genres: [{ name: 'Comedy' }, { name: 'Drama' }], number_of_episodes: 40, networks: [{ name: 'Prime Video' }] })
    const kids = series({ genres: [{ name: 'Family' }, { name: 'Kids' }], number_of_episodes: 491 })
    const action = series({ genres: [{ name: 'Action & Adventure' }, { name: 'Crime' }], number_of_episodes: 1651 })
    expect(longDrama.episode_count).toBe(565)
    expect([soapTagged, longDrama].map(isIndianDailySoap)).toEqual([true, true])
    expect([streaming, kids, action].map(isIndianDailySoap)).toEqual([false, false, false])
    expect(scoreDubSignals(soapTagged)).toBe(0)
    expect(scoreDubSignals(longDrama)).toBe(0)
    expect(scoreDubSignals(streaming)).toBeGreaterThan(0)
    // A long-running foreign drama is not an Indian daily soap
    expect(isIndianDailySoap({ ...longDrama, original_language: 'en' })).toBe(false)
  })

  it('films and series have their own models, and one cut-off for what is shown', () => {
    expect(dubModelVersion('tv')).toBe(DUB_TV_MODEL_VERSION)
    expect(dubModelVersion('movie')).toBe(DUB_MODEL_VERSION)
    expect(dubThresholds('balanced')).toEqual({ movie: SHOWN_LEVELS.balanced, tv: SHOWN_LEVELS.balanced })
    // any evidence is above every cut-off; the estimate alone must reach it
    expect(SHOWN_LEVELS).toEqual({ strict: 0.95, balanced: 0.9, more: 0.8 })
    expect(dubThresholds('off')).toEqual({ movie: Infinity, tv: Infinity })
  })

  it('the shipped series model is trained', () => {
    expect(DUB_TV_MODEL_VERSION).not.toBe('untrained')
    expect(DUB_TV_LEVELS.balanced).toBeGreaterThan(0)
  })

  it.skipIf(!haveSignals('signals-tv.json'))('the shipped series model still fits its calibration set', () => {
    const { rows } = JSON.parse(readFileSync(signalsFile('signals-tv.json'), 'utf8'))
    const shown = rows.filter((row) => scoreDubSignals(row.signals) >= DUB_TV_LEVELS.balanced)
    const right = shown.filter((row) => row.dubbed).length
    const dubs = rows.filter((row) => row.dubbed).length
    expect(right / shown.length).toBeGreaterThanOrEqual(0.9) // precision
    expect(right / dubs).toBeGreaterThanOrEqual(0.85) // share of dubs found
  })
})

describe('Dub candidate discovery', () => {
  it('interleaves lists and drops repeats', () => {
    expect(interleave([[1, 2, 3], [4], [2, 5]])).toEqual([1, 4, 2, 5, 3])
    expect(interleave([])).toEqual([])
  })

  it('covers Indian and foreign films', () => {
    const queries = discoveryQueries()
    for (const lang of ['te', 'kn', 'ml', 'hi']) {
      expect(queries.some((q) => q.with_original_language === lang)).toBe(true)
    }
    expect(queries.some((q) => q.region === 'IN' && !q.with_original_language)).toBe(true)
    expect(queries.some((q) => q.sort_by === 'revenue.desc')).toBe(true)
  })

  it('covers Indian-language series, streaming originals, anime and kids shows; skips unscripted and unrated', () => {
    const queries = seriesDiscoveryQueries()
    for (const lang of ['te', 'kn', 'ml', 'hi']) {
      expect(queries.some((q) => q.with_original_language === lang)).toBe(true)
    }
    expect(queries.some((q) => q.with_networks?.includes('213'))).toBe(true)
    expect(queries.some((q) => q.with_original_language === 'ja' && q.with_genres === '16')).toBe(true)
    expect(queries.some((q) => q.with_genres === '10762')).toBe(true)
    for (const q of queries) {
      expect(q.without_genres).toContain('10764')
      expect(q['vote_count.gte']).toBeGreaterThan(0)
      expect(q.pages).toBeGreaterThan(0)
    }
  })
})

describe('applyDetectedDubs', () => {
  const dubbedFilter = { media_type: 'movie', tamil_audio: LanguageState.DUBBED }
  const row = (overrides = {}) => ({
    id: 'movie_tmdb_1', media_type: 'movie', tmdb_language: 'te', release_date: '2022-01-01',
    tamil_audio: 'unverified', is_verified: false, dub_score: 0.9, ...overrides,
  })

  it('marks a released, high-scoring title as a verified dub', () => {
    const [result] = applyDetectedDubs([row()], dubbedFilter, 0.65)
    expect(result).toMatchObject({ tamil_audio: 'dubbed', is_verified: true, dub_detected: true })
  })

  it('leaves titles below the threshold, Tamil originals and unreleased titles alone', () => {
    const rows = [
      row({ dub_score: 0.5 }),
      row({ dub_score: null }),
      row({ tmdb_language: 'ta', tamil_audio: 'original', is_verified: true }),
      row({ release_date: '2999-01-01' }),
      row({ release_date: null }),
    ]
    expect(applyDetectedDubs(rows, dubbedFilter, 0.65)).toEqual(rows)
  })

  it('does nothing for catalogs without dubbed titles, or when detection is off', () => {
    const rows = [row()]
    expect(applyDetectedDubs(rows, { tamil_audio: LanguageState.ORIGINAL }, 0.65)).toBe(rows)
    expect(applyDetectedDubs(rows, {}, 0.65)).toBe(rows)
    expect(applyDetectedDubs(rows, dubbedFilter, Infinity)).toBe(rows)
  })

  it('keeps a row another allowed state already shows (e.g. English in search)', () => {
    const english = row({ tmdb_language: 'en', tamil_audio: 'english_fallback', is_verified: true })
    const filter = { tamil_audio: [LanguageState.ORIGINAL, LanguageState.DUBBED, LanguageState.ENGLISH_FALLBACK] }
    expect(applyDetectedDubs([english], filter, 0.65)[0]).toBe(english)
    // ...but a dubbed-only catalog shows it as a dub
    expect(applyDetectedDubs([english], dubbedFilter, 0.65)[0].tamil_audio).toBe('dubbed')
  })

  it('uses the series threshold for series and the film threshold for films', () => {
    const filter = { media_type: ['movie', 'tv'], tamil_audio: LanguageState.DUBBED }
    const series = row({ id: 'tv_tmdb_1', media_type: 'tv', dub_score: 0.6 })
    const film = row({ dub_score: 0.6 })
    const [s, f] = applyDetectedDubs([series, film], filter, { movie: 0.65, tv: 0.55 })
    expect(s.tamil_audio).toBe('dubbed')
    expect(f).toBe(film)
    // Detection off for one type only leaves that type alone
    expect(applyDetectedDubs([series], filter, { movie: 0.65, tv: Infinity })[0]).toBe(series)
  })
})

describe('Reality shows', () => {
  const show = (id, genres) => ({ id, media_type: 'tv', tmdb_language: 'ta', tamil_audio: 'original', is_verified: true, genres: JSON.stringify(genres) })
  const rows = [show('drama', ['Drama']), show('bigg_boss', ['Reality']), show('talk', ['Talk']), show('news', ['News']),
    // no genres on TMDB, only the show type
    { ...show('talk_type', []), series_type: 'Talk Show' }, { ...show('scripted_type', []), series_type: 'Scripted' }]
  const ids = (filter) => applyCatalogFilters(rows, filter).map((row) => row.id)

  it('are left out of every row except the reality row and search', () => {
    expect(ids({ media_type: 'tv' })).toEqual(['drama', 'scripted_type'])
    expect(ids({ media_type: 'tv', unscripted: 'only' })).toEqual(['bigg_boss', 'talk', 'news', 'talk_type'])
    expect(ids({ media_type: 'tv', unscripted: 'include' })).toEqual(['drama', 'bigg_boss', 'talk', 'news', 'talk_type', 'scripted_type'])
    // search rows: kept out of the plain list, found by search text (searchCatalogMeta)
    expect(ids({ media_type: 'tv', unscripted: 'search' })).toEqual(['drama', 'scripted_type'])
  })

  it('the reality row and the search rows are set up that way', () => {
    expect(catalogById('ta_reality').filter.unscripted).toBe('only')
    expect(catalogById('ta_search_series').filter.unscripted).toBe('search')
    expect(catalogById('ta_latest_series').filter.unscripted).toBeUndefined()
  })
})

describe('Rows rebuilt at server start', () => {
  const id = 'tv_tmdb_990301'
  afterAll(async () => {
    await db.delete(catalogResults).where(inArray(catalogResults.title_id, [id]))
    await db.delete(titles).where(inArray(titles.id, [id]))
  })

  it('a new row (the reality row) is filled from the database without any sync run', async () => {
    await db.insert(titles).values({ id, tmdb_id: 990301, title: 'Start-up Reality Show', media_type: 'tv', tmdb_language: 'ta', release_date: '2024-01-01', popularity: 50, vote_count: 20, genres: '["Reality"]' })
    await db.insert(languageClassifications).values({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })
    await refreshRowsFromDatabase()
    const rows = await db.select().from(catalogResults).where(inArray(catalogResults.title_id, [id]))
    expect(rows.map((row) => row.catalog_id)).toContain('ta_reality')
    expect(rows.map((row) => row.catalog_id)).not.toContain('ta_latest_series')
  })
})

describe('Indian and global dubs', () => {
  const dub = (id, lang) => ({ id, media_type: 'movie', tmdb_language: lang, tamil_audio: 'dubbed', is_verified: true, genres: '["Action"]', release_date: '2026-01-01' })
  const tamil = (id) => ({ ...dub(id, 'ta'), tamil_audio: 'original' })

  it('dub_origin keeps Indian or global dubs, and never filters Tamil originals', () => {
    const rows = [dub('te', 'te'), dub('hi', 'hi'), dub('en', 'en'), dub('ja', 'ja'), tamil('ta')]
    const ids = (filter) => applyCatalogFilters(rows, filter).map((row) => row.id)
    const states = [LanguageState.ORIGINAL, LanguageState.DUBBED]
    expect(ids({ tamil_audio: states, dub_origin: 'indian' })).toEqual(['te', 'hi', 'ta'])
    expect(ids({ tamil_audio: LanguageState.DUBBED, dub_origin: 'global' })).toEqual(['en', 'ja'])
    expect(ids({ tamil_audio: LanguageState.DUBBED })).toEqual(['te', 'hi', 'en', 'ja'])
  })

  it('blends dubs into Tamil rows at every third place, keeping each order', () => {
    const rows = [dub('d1', 'te'), dub('d2', 'te'), dub('d3', 'hi'), tamil('t1'), tamil('t2'), tamil('t3'), tamil('t4'), dub('d4', 'kn')]
    expect(blendDubs(rows).map((row) => row.id)).toEqual(['t1', 't2', 'd1', 't3', 't4', 'd2', 'd3', 'd4'])
    expect(blendDubs([tamil('t1')]).map((row) => row.id)).toEqual(['t1'])
    expect(blendDubs([])).toEqual([])
  })
})

describe('Detected dubs in generated catalogs', () => {
  const ids = ['movie_tmdb_990001', 'movie_tmdb_990002']
  const savedLevel = process.env.DUB_DETECTION_LEVEL

  async function seed() {
    await db.insert(titles).values([
      { id: ids[0], tmdb_id: 990001, title: 'Detected Telugu Hit', media_type: 'movie', tmdb_language: 'te', release_date: '2022-01-01', popularity: 999, vote_count: 500, genres: '["Action"]' },
      { id: ids[1], tmdb_id: 990002, title: 'Low Score Drama', media_type: 'movie', tmdb_language: 'ml', release_date: '2022-01-01', popularity: 998, vote_count: 50, genres: '["Drama"]' },
    ])
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'unverified', is_verified: false })))
    await db.insert(dubDetections).values([
      { id: ids[0], tmdb_id: 990001, media_type: 'movie', score: 0.92, signals: {}, model_version: 'test' },
      { id: ids[1], tmdb_id: 990002, media_type: 'movie', score: 0.2, signals: {}, model_version: 'test' },
    ])
  }

  async function cleanup() {
    await db.delete(dubDetections).where(inArray(dubDetections.id, ids))
    await db.delete(titles).where(inArray(titles.id, ids))
  }

  afterEach(async () => {
    if (savedLevel === undefined) delete process.env.DUB_DETECTION_LEVEL
    else process.env.DUB_DETECTION_LEVEL = savedLevel
    await cleanup()
  })
  afterAll(cleanup)

  it('shows a detected dub in the dubbed row, but not a low-scoring title', async () => {
    await cleanup()
    await seed()
    delete process.env.DUB_DETECTION_LEVEL
    const candidates = await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed')
    const shown = candidates.map((c) => c.id)
    expect(shown).toContain(ids[0])
    expect(shown).not.toContain(ids[1])
    // never in a row of Tamil originals only (the genre rows blend Indian dubs in: see below)
    const originals = await CatalogEngine.buildCatalogCandidates('ta_latest')
    expect(originals.map((c) => c.id)).not.toContain(ids[0])
  })

  it('a detected Indian dub joins the Tamil genre row and the Indian latest row, not the global one', async () => {
    await cleanup()
    await seed()
    delete process.env.DUB_DETECTION_LEVEL
    const ids0 = async (row) => (await CatalogEngine.buildCatalogCandidates(row)).map((c) => c.id)
    expect(await ids0('ta_mixed_action')).toContain(ids[0])
    expect(await ids0('ta_mixed_dubbed')).toContain(ids[0])
    expect(await ids0('ta_mixed_dubbed_latest_global')).not.toContain(ids[0])
  })

  it('DUB_DETECTION_LEVEL=off hides detected dubs', async () => {
    await cleanup()
    await seed()
    process.env.DUB_DETECTION_LEVEL = 'off'
    const candidates = await CatalogEngine.buildCatalogCandidates('ta_mixed_dubbed')
    expect(candidates.map((c) => c.id)).not.toContain(ids[0])
  })
})

describe('Detection run', () => {
  const ids = ['movie_tmdb_990101', 'tv_tmdb_990201']
  const cleanup = () => db.delete(dubDetections).where(inArray(dubDetections.id, ids))
  afterAll(cleanup)

  const fakeClient = () => ({
    discoverMoviesRaw: async () => ({ results: [{ id: 990101, original_language: 'te' }, { id: 990102, original_language: 'ta' }], total_pages: 1 }),
    discoverSeriesRaw: async () => ({ results: [{ id: 990201, original_language: 'hi' }], total_pages: 1 }),
    getMovieDubDetails: async (id) => ({ ...BIG_TELUGU_FILM, id, title: 'Big Telugu Film' }),
    getSeriesDubDetails: async () => ({ ...STREAMING_SERIES, original_language: 'hi' }),
  })
  const quiet = { log() {}, warn() {} }

  it('checks films and series, stores each under its own model, and adds likely dubs', async () => {
    await cleanup()
    const synced = { movie: [], tv: [] }
    const stats = await detectTamilDubs({
      client: fakeClient(),
      findRemake: async () => null,
      syncTitle: async (id) => synced.movie.push(id),
      syncSeries: async (id) => synced.tv.push(id),
      maxChecks: 10, maxSeriesChecks: 10, recheckDays: 30, log: quiet,
    })
    expect(stats).toMatchObject({ checked: 2, failed: 0, movies: { checked: 1 }, series: { checked: 1 } })
    expect(synced).toEqual({ movie: [990101], tv: [990201] })

    const rows = await db.select().from(dubDetections).where(inArray(dubDetections.id, ids))
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
    expect(byId[ids[0]]).toMatchObject({ media_type: 'movie', model_version: DUB_MODEL_VERSION })
    expect(byId[ids[1]]).toMatchObject({ media_type: 'tv', model_version: DUB_TV_MODEL_VERSION })
    expect(byId[ids[1]].score).toBeGreaterThanOrEqual(DUB_TV_LEVELS.balanced)

    // Checked recently: the next run fetches nothing
    const again = await detectTamilDubs({ client: fakeClient(), findRemake: null, syncTitle: async () => true, syncSeries: async () => true, log: quiet })
    expect(again).toMatchObject({ checked: 0, failed: 0 })
  })

  it('checks again a title checked more than 150 days ago that no discovery brings back', async () => {
    await cleanup()
    const old = (tmdbId, days) => ({ id: `movie_tmdb_${tmdbId}`, tmdb_id: tmdbId, media_type: 'movie', score: 0.1, signals: {}, model_version: DUB_MODEL_VERSION, checked_at: sql`now() - make_interval(days => ${days})` })
    await db.insert(dubDetections).values([old(990103, 151), old(990104, 149)])
    try {
      const client = fakeClient()
      const asked = []
      const details = client.getMovieDubDetails
      client.getMovieDubDetails = async (id) => { asked.push(id); return details(id) }
      const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, syncSeries: async () => true, maxSeriesChecks: 0, log: quiet })
      // the discovered film, then the old check; the one checked 149 days ago waits
      expect(asked).toEqual([990101, 990103])
      expect(stats).toMatchObject({ checked: 2, old_rechecked: 1 })
      const [row] = await db.select({ fresh: sql`${dubDetections.checked_at} > now() - interval '1 day'` }).from(dubDetections).where(eq(dubDetections.id, 'movie_tmdb_990103'))
      expect(row.fresh).toBe(true)
    } finally {
      await db.delete(dubDetections).where(inArray(dubDetections.id, ['movie_tmdb_990103', 'movie_tmdb_990104']))
    }
  })

  it('stops checking after five failures in a row; the rest wait for the next run', async () => {
    const many = Array.from({ length: 12 }, (_, i) => 990300 + i)
    const client = fakeClient()
    client.discoverMoviesRaw = async () => ({ results: many.map((id) => ({ id, original_language: 'te' })), total_pages: 1 })
    const asked = []
    client.getMovieDubDetails = async (id) => {
      asked.push(id)
      // the first answers, then TMDB is down
      if (id === many[0]) return { ...BIG_TELUGU_FILM, id, title: 'Big Telugu Film' }
      throw new Error('TMDB request failed: timed out')
    }
    client.getSeriesDubDetails = async () => { throw new Error('should not be asked: the run has stopped') }
    try {
      const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, syncSeries: async () => true, maxChecks: 50, wikipediaPerRun: 0, log: quiet })
      expect(asked).toEqual(many.slice(0, 6))
      expect(stats).toMatchObject({ checked: 1, failed: 5, stopped: 7 })
      expect(stats.series).toMatchObject({ checked: 0, failed: 0, stopped: 1 })
    } finally {
      await db.delete(dubDetections).where(inArray(dubDetections.id, many.map((id) => `movie_tmdb_${id}`)))
    }
  })

  it('an answer that TMDB has no such title is not an outage: it starts the count again', async () => {
    const many = Array.from({ length: 10 }, (_, i) => 990340 + i)
    const client = fakeClient()
    client.discoverMoviesRaw = async () => ({ results: many.map((id) => ({ id, original_language: 'te' })), total_pages: 1 })
    const asked = []
    client.getMovieDubDetails = async (id) => {
      asked.push(id)
      // four failures, an empty answer, four more failures, then a film
      if (asked.length === 5) return null
      if (asked.length === 10) return { ...BIG_TELUGU_FILM, id, title: 'Big Telugu Film' }
      throw new Error('TMDB request failed: timed out')
    }
    try {
      const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet })
      expect(asked).toEqual(many)
      expect(stats).toMatchObject({ checked: 1, failed: 8, stopped: 0 })
    } finally {
      await db.delete(dubDetections).where(inArray(dubDetections.id, many.map((id) => `movie_tmdb_${id}`)))
    }
  })

  it('a run that stops before any check succeeds fails', async () => {
    const many = Array.from({ length: 8 }, (_, i) => 990320 + i)
    const client = fakeClient()
    client.discoverMoviesRaw = async () => ({ results: many.map((id) => ({ id, original_language: 'te' })), total_pages: 1 })
    client.getMovieDubDetails = async () => { throw new Error('TMDB request failed: timed out') }
    await expect(detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet }))
      .rejects.toThrow('dub checks stopped: 5 in a row failed')
  })

  it('discovery stops after five failed lists in a row, and a run that read no list and checked nothing fails', async () => {
    await cleanup()
    const client = fakeClient()
    let lists = 0
    client.discoverMoviesRaw = async () => { lists++; throw new Error('TMDB request failed: timed out') }
    await expect(detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet }))
      .rejects.toThrow('dub discovery failed: no TMDB list could be read (5 failed)')
    expect(lists).toBe(5)
  })

  it('a run whose discovery lists partly failed says how many, and still checks what it found', async () => {
    await cleanup()
    const client = fakeClient()
    const found = client.discoverMoviesRaw
    let lists = 0
    client.discoverMoviesRaw = async (params) => (++lists % 2 === 0 ? Promise.reject(new Error('TMDB request failed: timed out')) : found(params))
    const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet })
    const queries = discoveryQueries().length
    expect(stats).toMatchObject({ discovery_lists: Math.ceil(queries / 2), discovery_failed: Math.floor(queries / 2), discovery_unread: 0, movies: { checked: 1 } })
  })

  it('a list whose first page was read but a later one failed is counted as read in part', async () => {
    await cleanup()
    const client = fakeClient()
    // every list has more pages; page 2 fails once, for the first list that asks for it
    let failedOnce = false
    client.discoverMoviesRaw = async ({ page }) => {
      if (page === 2 && !failedOnce) {
        failedOnce = true
        throw new Error('TMDB request failed: timed out')
      }
      return { results: page === 1 ? [{ id: 990101, original_language: 'te' }] : [], total_pages: 9 }
    }
    const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet })
    expect(failedOnce).toBe(true)
    expect(stats).toMatchObject({ discovery_lists: discoveryQueries().length, discovery_incomplete: 1, discovery_failed: 0, movies: { checked: 1 } })
  })

  it('an empty discovery is no failure', async () => {
    await cleanup()
    const client = fakeClient()
    client.discoverMoviesRaw = async () => ({ results: [], total_pages: 1 })
    const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet })
    expect(stats).toMatchObject({ checked: 0, discovery_failed: 0, discovery_lists: discoveryQueries().length })
  })

  it('DUB_DETECT_MAX_SERIES_CHECKS=0 skips series', async () => {
    await cleanup()
    const client = fakeClient()
    client.discoverSeriesRaw = async () => { throw new Error('should not be called') }
    const stats = await detectTamilDubs({ client, findRemake: null, syncTitle: async () => true, maxSeriesChecks: 0, log: quiet })
    expect(stats.series.checked).toBe(0)
    expect(stats.movies.checked).toBe(1)
  })

  it('a film remade in Tamil is stored with score 0 and not added', async () => {
    await cleanup()
    const synced = []
    const checked = []
    const stats = await detectTamilDubs({
      client: fakeClient(),
      findRemake: async (film) => { checked.push(film.id); return { tmdb_id: 59872, title: 'Tamil Remake' } },
      syncTitle: async (id) => synced.push(id), maxSeriesChecks: 0, remakeBackfill: 0, log: quiet,
    })
    expect(checked).toEqual([990101])
    expect(stats).toMatchObject({ remake_checks: 1, remakes: 1, remake_failures: 0 })
    expect(synced).toEqual([])
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [ids[0]]))
    expect(row.score).toBe(0)
    expect(row.signals.tamil_remake).toEqual({ tmdb_id: 59872, title: 'Tamil Remake' })
  })

  it('a failed remake check leaves the film as it was, to be checked again', async () => {
    await cleanup()
    const stats = await detectTamilDubs({
      client: fakeClient(),
      findRemake: async () => { throw new Error('wikipedia down') },
      syncTitle: async () => true, maxSeriesChecks: 0, remakeBackfill: 0, log: quiet,
    })
    expect(stats).toMatchObject({ failed: 0, remake_failures: 1, movies: { checked: 1 } })
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [ids[0]]))
    expect('tamil_remake' in row.signals).toBe(false)
    expect(row.score).toBeGreaterThanOrEqual(DUB_LEVELS.strict)
  })

  it('checks stored films that were never remake-checked', async () => {
    await cleanup()
    const titleId = ids[0]
    await db.delete(titles).where(inArray(titles.id, [titleId]))
    await db.insert(titles).values({ id: titleId, tmdb_id: 990101, title: 'Stored Telugu Hit', original_title: 'Stored Telugu Hit', media_type: 'movie', tmdb_language: 'te', release_date: '2022-03-24' })
    const signals = extractDubSignals(BIG_TELUGU_FILM)
    await db.insert(dubDetections).values({ id: titleId, tmdb_id: 990101, media_type: 'movie', score: scoreDubSignals(signals), signals, model_version: DUB_MODEL_VERSION })
    try {
      const client = fakeClient()
      client.discoverMoviesRaw = async () => ({ results: [], total_pages: 1 })
      const seen = []
      const stats = await detectTamilDubs({
        client, maxSeriesChecks: 0, log: quiet,
        findRemake: async (film) => { seen.push(film); return { tmdb_id: 7, title: 'Remake' } },
      })
      expect(seen).toEqual([{ id: 990101, title: 'Stored Telugu Hit', original_title: 'Stored Telugu Hit', release_date: '2022-03-24' }])
      expect(stats.remakes).toBe(1)
      const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [titleId]))
      expect(row.score).toBe(0)
      // Checked once: the next run leaves it alone
      const again = await detectTamilDubs({ client, maxSeriesChecks: 0, log: quiet, findRemake: async () => { throw new Error('should not run') } })
      expect(again.remake_checks + again.remake_failures).toBe(0)
    } finally {
      await db.delete(titles).where(inArray(titles.id, [titleId]))
    }
  })

  it('remake checks stop after five failures in a row, counted across new and stored films; the rest wait', async () => {
    await cleanup()
    const stored = Array.from({ length: 8 }, (_, i) => 990301 + i)
    const storedIds = stored.map((id) => `movie_tmdb_${id}`)
    const signals = extractDubSignals(BIG_TELUGU_FILM)
    await db.insert(titles).values(stored.map((id) => ({ id: `movie_tmdb_${id}`, tmdb_id: id, title: `Stored ${id}`, original_title: `Stored ${id}`, media_type: 'movie', tmdb_language: 'te', release_date: '2022-03-24' })))
    await db.insert(dubDetections).values(stored.map((id) => ({ id: `movie_tmdb_${id}`, tmdb_id: id, media_type: 'movie', score: scoreDubSignals(signals), signals, model_version: DUB_MODEL_VERSION })))
    try {
      const lookups = []
      const stats = await detectTamilDubs({
        client: fakeClient(), maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet, syncTitle: async () => true,
        findRemake: async (film) => { lookups.push(film.id); throw new Error('Wikipedia request failed: timed out') },
      })
      // the discovered film, then four stored ones: five in a row, and no more lookups
      expect(lookups).toHaveLength(5)
      expect(lookups[0]).toBe(990101)
      expect(stats).toMatchObject({ remake_checks: 0, remake_failures: 5, remake_stopped: true, remake_skipped: 4 })
      const rows = await db.select({ signals: dubDetections.signals }).from(dubDetections).where(inArray(dubDetections.id, storedIds))
      expect(rows.filter((row) => 'tamil_remake' in row.signals)).toEqual([])
    } finally {
      await db.delete(dubDetections).where(inArray(dubDetections.id, storedIds))
      await db.delete(titles).where(inArray(titles.id, storedIds))
    }
  })

  it('a remake check that succeeds starts the count again', async () => {
    await cleanup()
    const stored = Array.from({ length: 8 }, (_, i) => 990311 + i)
    const storedIds = stored.map((id) => `movie_tmdb_${id}`)
    const signals = extractDubSignals(BIG_TELUGU_FILM)
    await db.insert(titles).values(stored.map((id) => ({ id: `movie_tmdb_${id}`, tmdb_id: id, title: `Stored ${id}`, original_title: `Stored ${id}`, media_type: 'movie', tmdb_language: 'te', release_date: '2022-03-24' })))
    await db.insert(dubDetections).values(stored.map((id) => ({ id: `movie_tmdb_${id}`, tmdb_id: id, media_type: 'movie', score: scoreDubSignals(signals), signals, model_version: DUB_MODEL_VERSION })))
    try {
      let lookups = 0
      const client = fakeClient()
      client.discoverMoviesRaw = async () => ({ results: [], total_pages: 1 })
      const stats = await detectTamilDubs({
        client, maxSeriesChecks: 0, wikipediaPerRun: 0, log: quiet, syncTitle: async () => true,
        // fails four times, succeeds once, then fails four times again: never five in a row
        findRemake: async () => { if (++lookups === 5) return null; throw new Error('Wikipedia request failed: timed out') },
      })
      expect(lookups).toBe(8)
      expect(stats).toMatchObject({ remake_checks: 1, remake_failures: 7, remake_stopped: false, remake_skipped: 0 })
    } finally {
      await db.delete(dubDetections).where(inArray(dubDetections.id, storedIds))
      await db.delete(titles).where(inArray(titles.id, storedIds))
    }
  })

  it('series stored without an episode count are rescored and checked again', async () => {
    await cleanup()
    const { episode_count: _dropped, ...oldSignals } = extractTvDubSignals({ ...STREAMING_SERIES, original_language: 'hi', genres: [{ name: 'Drama' }, { name: 'Soap' }] })
    void _dropped
    await db.insert(dubDetections).values({ id: ids[1], tmdb_id: 990201, media_type: 'tv', score: 0.9, signals: oldSignals, model_version: DUB_TV_MODEL_VERSION, checked_at: new Date() })
    const client = fakeClient()
    client.discoverMoviesRaw = async () => ({ results: [], total_pages: 1 })
    let fetched = 0
    client.getSeriesDubDetails = async () => { fetched++; return { ...STREAMING_SERIES, original_language: 'hi', genres: [{ name: 'Drama' }, { name: 'Soap' }], number_of_episodes: 900 } }
    await detectTamilDubs({ client, findRemake: null, syncSeries: async () => true, log: quiet })
    expect(fetched).toBe(1)
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [ids[1]]))
    expect(row.score).toBe(0)
    expect(row.signals.episode_count).toBe(900)
  })

  it('rescores a stored series detection with the series model', async () => {
    await cleanup()
    const signals = extractTvDubSignals({ ...STREAMING_SERIES, original_language: 'hi' })
    await db.insert(dubDetections).values({ id: ids[1], tmdb_id: 990201, media_type: 'tv', score: 0.01, signals, model_version: 'old' })
    expect(await rescoreStaleDetections()).toBeGreaterThanOrEqual(1)
    const [row] = await db.select().from(dubDetections).where(inArray(dubDetections.id, [ids[1]]))
    expect(row.model_version).toBe(DUB_TV_MODEL_VERSION)
    expect(row.score).toBeCloseTo(scoreDubSignals(signals), 5)
  })
})

describe('Scheduler timing', () => {
  it('runs a never-run job after the minimum delay, and a recent one when due', () => {
    const now = Date.UTC(2026, 0, 2)
    expect(msUntilDue(null, 3600000, now, 60000)).toBe(60000)
    expect(msUntilDue(new Date(now - 1800000), 3600000, now, 60000)).toBe(1800000)
    expect(msUntilDue(new Date(now - 7200000), 3600000, now, 60000)).toBe(60000)
  })

  it('keeps the UTC timetable: a job runs at its next time, or soon when it missed its last one', () => {
    const now = Date.parse('2026-12-12T14:00:00Z')
    expect(msUntilTime('sync', null, now, 60000)).toBe(60000)
    // ran after 12:00: next at 00:00
    expect(msUntilTime('sync', new Date('2026-12-12T12:20:00Z'), now, 60000)).toBe(10 * 3600000)
    // last ran before 12:00 (the server was off then): runs soon
    expect(msUntilTime('sync', new Date('2026-12-12T06:08:00Z'), now, 60000)).toBe(60000)
    expect(msUntilTime('dubs', new Date('2026-12-12T00:30:00Z'), now, 60000)).toBe(10 * 3600000 + 1000) // a second after the sync
    expect(msUntilTime('dubs', new Date('2026-12-11T23:00:00Z'), now, 60000)).toBe(60000)
  })

  it('is on by default when a TMDB key is set, and can be turned off', () => {
    expect(schedulerConfig({ TMDB_API_KEY: '0123456789abcdef0123456789abcdef' })).toMatchObject({ enabled: true, syncIntervalMs: 12 * 3600000, dubIntervalMs: 24 * 3600000 })
    expect(schedulerConfig({ TMDB_API_KEY: '0123456789abcdef0123456789abcdef', SCHEDULER: 'off' }).enabled).toBe(false)
    expect(schedulerConfig({}).enabled).toBe(false)
    expect(schedulerConfig({ TMDB_API_KEY: '0123456789abcdef0123456789abcdef', SYNC_INTERVAL_HOURS: '0.1' }).syncIntervalMs).toBe(12 * 3600000)
    // the UTC timetable by default; a valid interval setting runs that job every so many hours
    const key = '0123456789abcdef0123456789abcdef'
    expect(schedulerConfig({ TMDB_API_KEY: key }).fixedTimes).toEqual({ sync: true, archive: true, dubs: true })
    expect(schedulerConfig({ TMDB_API_KEY: key, SYNC_INTERVAL_HOURS: '0.1' }).fixedTimes.sync).toBe(true)
    expect(schedulerConfig({ TMDB_API_KEY: key, SYNC_INTERVAL_HOURS: '6' })).toMatchObject({ syncIntervalMs: 6 * 3600000, fixedTimes: { sync: false, archive: false, dubs: true } })
    expect(schedulerConfig({ TMDB_API_KEY: key, DUB_INTERVAL_HOURS: '48' })).toMatchObject({ dubIntervalMs: 48 * 3600000, fixedTimes: { sync: true, archive: true, dubs: false } })
  })
})

describe('Rows need posters', () => {
  const ids = ['movie_tmdb_970001', 'movie_tmdb_970002']
  afterAll(async () => {
    await db.delete(titles).where(inArray(titles.id, ids))
  })

  it('leaves titles without a poster out of generated rows', async () => {
    await db.delete(titles).where(inArray(titles.id, ids))
    await db.insert(titles).values([
      { id: ids[0], tmdb_id: 970001, title: 'With Poster', media_type: 'movie', tmdb_language: 'ta', release_date: '2001-01-01', popularity: 5000, vote_count: 50, poster_path: '/p.jpg' },
      { id: ids[1], tmdb_id: 970002, title: 'No Poster', media_type: 'movie', tmdb_language: 'ta', release_date: '2001-01-01', popularity: 4999, vote_count: 50 },
    ])
    await db.insert(languageClassifications).values(ids.map((id) => ({ id: `lc_${id}`, title_id: id, tamil_audio: 'original', is_verified: true })))
    const saved = process.env.ROW_REQUIRE_POSTER
    process.env.ROW_REQUIRE_POSTER = 'true'
    try {
      const shown = (await CatalogEngine.buildCatalogCandidates('ta_classics')).map((c) => c.id)
      expect(shown).toContain(ids[0])
      expect(shown).not.toContain(ids[1])
    } finally {
      process.env.ROW_REQUIRE_POSTER = saved
    }
  })
})
