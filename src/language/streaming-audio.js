// Which titles have Tamil audio on a streaming service in India, for dub detection
// (dub-detector.js). Asked of the Streaming Availability API by Movie of the Night, which lists
// the audio languages of a title on each service, by TMDB id. Only with a key of your own
// (STREAMING_AVAILABILITY_KEY). Each dub run asks in two ways:
//   findStreamingDubs: the Telugu, Malayalam, Hindi and Kannada films and series on the services,
//     20 to a page (STREAMING_AUDIO_PAGES a run), to find dubs nothing else names;
//   checkStreamingAudio: titles nothing but the estimate calls a dub, one by one
//     (STREAMING_AUDIO_PER_RUN), those never asked about first, and again after RECHECK_DAYS.
//
// Measured on 2026-12-22: Tamil audio it lists is certain (none for the 7 Netflix shows known to
// have none). That it lists none proves little: of 97 dubbed titles that stream in India, 28 have
// no Tamil audio there, mostly cartoons and films dubbed for TV or cinemas. Only for anime did it
// miss nothing (25 of 25), so only an anime series is taken out for it (dub-signals.js).
// On 2026-12-24, 697 of 3,500 Indian films had Tamil audio, and none of the 13 of them known to
// have no Tamil dub; so had 116 of the 170 best-known Indian series.
//
// Its terms (https://developers.movieofthenight.com/terms-and-conditions) ask for a credit with a
// link (in the footer, src/api/page-shell.js), and forbid passing the data on and training models
// with it. So the answers stay in dub_detections, the log gives numbers only, and the dub models
// never learn from them.

import { and, eq, gte, inArray, or, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { appSettings, dubDetections } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { envInt, isoDate, isoDateInDays, titleId } from '../helpers.js'
import { dubLevels, scoreDubSignals } from './dub-signals.js'

const API = 'https://api.movieofthenight.com/v4/shows'
const TIMEOUT_MS = 20_000
const PAUSE_MS = 300
// Before a request that got no answer is made once more
const RETRY_MS = 5000
const RECHECK_DAYS = 90
const FAILS_BEFORE_STOP = 3
// The languages looked through; for films, most Tamil dubs first
const LANGUAGES = ['te', 'ml', 'hi', 'kn']
// How far down each language is read, best known first, before it starts again: 1,200 films, 400
// series
const DEEP_PAGES = 60
const SERIES_PAGES = 20
// After the pages of popular films, one page in this many is one of series
const SERIES_EVERY = 3
const SETTING_KEY = 'streaming_audio'
// The API's language codes have three letters
const TAMIL = 'tam'
// Names the services write differently themselves
const SERVICE_NAMES = { SonyLiv: 'SonyLIV', Zee5: 'ZEE5' }
// Answers after which asking on is no use
const REFUSED = {
  401: 'the key STREAMING_AVAILABILITY_KEY was refused',
  403: 'the key STREAMING_AVAILABILITY_KEY was refused',
  429: 'the key has no requests left for now',
}

// Signals that come from here, not from TMDB: kept when a title's TMDB data is fetched again
export const AUDIO_SIGNALS = ['audio_tamil', 'audio_without_tamil', 'audio_checked']

const apiKey = () => (process.env.STREAMING_AVAILABILITY_KEY || '').trim()

// What an answer says of a title in India: { audio_tamil: the service that has it with Tamil
// audio }, { audio_without_tamil: true } when it streams with other audio only, or {} when it
// doesn't stream there or no audio languages are given
export function audioIn(show) {
  const options = (show?.streamingOptions?.in ?? []).filter((option) => option.audios?.length)
  const tamil = options.find((option) => option.audios.some((audio) => audio.language === TAMIL))
  if (tamil) return { audio_tamil: SERVICE_NAMES[tamil.service.name] || tamil.service.name }
  return options.length ? { audio_without_tamil: true } : {}
}

// One request, made once more when there is no answer to it. null: unknown to the API.
async function ask(path, { key = apiKey(), fetchImpl = fetch, retryMs = RETRY_MS } = {}, again = true) {
  try {
    const response = await fetchImpl(`${API}/${path}`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.status === 404) return null
    if (!response.ok) throw Object.assign(new Error(`the Streaming Availability API answered ${response.status}`), { status: response.status })
    return await response.json()
  } catch (error) {
    if (!again || (error.status && error.status < 500)) throw error
    await sleep(retryMs)
    return ask(path, { key, fetchImpl, retryMs }, false)
  }
}

export async function fetchStreamingAudio(mediaType, tmdbId, options) {
  return audioIn(await ask(`${mediaType}/${tmdbId}?country=in`, options))
}

// One page of the films or series in a language that stream in India: { titles: Map TMDB id →
// what audioIn says, next: the cursor of the next page, null at the end }
export async function fetchAudioPage({ mediaType, language, orderBy, cursor }, options) {
  // a series as a whole: its episodes would make the answer many times as long
  const type = mediaType === 'tv' ? { show_type: 'series', series_granularity: 'show' } : { show_type: 'movie' }
  const query = new URLSearchParams({ country: 'in', ...type, show_original_language: language, order_by: orderBy, order_direction: 'desc', ...(cursor ? { cursor } : {}) })
  const page = await ask(`search/filters?${query}`, options)
  const titles = new Map()
  for (const show of page?.shows ?? []) {
    const [kind, id] = String(show.tmdbId || '').split('/')
    if (kind === mediaType && /^\d+$/.test(id)) titles.set(Number(id), audioIn(show))
  }
  return { titles, next: (page?.hasMore && page.nextCursor) || null }
}

// What is known after an answer. Tamil audio found once proves the dub also when the title has
// left the service since, and a title that left is not a dub for that.
function remembered(before, answer) {
  if (answer.audio_tamil || before.audio_tamil) return { audio_tamil: answer.audio_tamil || before.audio_tamil }
  return answer.audio_without_tamil || before.audio_without_tamil ? { audio_without_tamil: true } : {}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const scoreOf = (mediaType, signals) => scoreDubSignals(mediaType === 'tv' ? { ...signals, media_type: 'tv' } : signals)

// Writes the Tamil audio found into the checks there are of those titles
async function writeFound(mediaType, found) {
  const rows = found.size ? await db.select({ id: dubDetections.id, tmdb_id: dubDetections.tmdb_id, signals: dubDetections.signals }).from(dubDetections)
    .where(inArray(dubDetections.id, [...found.keys()].map((id) => titleId(mediaType, id)))) : []
  for (const row of rows) {
    const signals = { ...row.signals, audio_tamil: found.get(row.tmdb_id), audio_checked: isoDate() }
    delete signals.audio_without_tamil
    if (row.signals.audio_tamil === signals.audio_tamil && row.signals.audio_checked === signals.audio_checked) continue
    await db.update(dubDetections).set({ signals, score: scoreOf(mediaType, signals) }).where(eq(dubDetections.id, row.id))
  }
}

// Looks through the Indian films and series on the services for Tamil audio. First the films
// popular this month in each language, where the new dubs are; the pages left go on through all
// of them, best known first, from where the last run stopped (kept in app_settings): films a page
// of each language in turn, and one page in SERIES_EVERY of series, a language to its end before
// the next (Malayalam and Kannada series fill a page or two). series: false reads films only.
// found: { movie, tv }, each a Map TMDB id → the service with Tamil audio, also written into the
// checks there are.
export async function findStreamingDubs({
  pages = apiKey() ? envInt('STREAMING_AUDIO_PAGES', 10, 0, 1000) : 0,
  deepPages = DEEP_PAGES,
  series = true,
  seriesPages = SERIES_PAGES,
  readPage = fetchAudioPage,
  pauseMs = PAUSE_MS,
  log = console,
} = {}) {
  const found = { movie: new Map(), tv: new Map() }
  const stats = { audio_pages: 0, audio_films: 0, audio_series: 0, audio_pages_problem: null }
  if (pages <= 0) return { found, stats }
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, SETTING_KEY)).limit(1)
  const start = { cursor: null, read: 0 }
  // turn: the language whose films go on next; places: { te: { cursor, read: pages so far } };
  // shows: the language whose series are read, and how far
  const state = { turn: 0, places: {}, shows: { turn: 0, ...start }, ...(row ? JSON.parse(row.value) : {}) }
  const { places } = state
  const following = (turn) => (turn + 1) % LANGUAGES.length
  let failsInARow = 0

  for (let asked = 0; asked < pages; asked++) {
    const popular = LANGUAGES[asked]
    const ofSeries = series && !popular && (asked - LANGUAGES.length) % SERIES_EVERY === 0
    const mediaType = ofSeries ? 'tv' : 'movie'
    const language = popular ?? LANGUAGES[ofSeries ? state.shows.turn : state.turn]
    const place = ofSeries ? state.shows : places[language] ?? start
    try {
      const page = await readPage({ mediaType, language, ...(popular ? { orderBy: 'popularity_1month' } : { orderBy: 'popularity_alltime', cursor: place.cursor }) })
      failsInARow = 0
      stats.audio_pages++
      for (const [id, audio] of page.titles) if (audio.audio_tamil) found[mediaType].set(id, audio.audio_tamil)
      if (!popular) {
        const read = place.read + 1
        const more = page.next && read < (ofSeries ? seriesPages : deepPages) ? { cursor: page.next, read } : null
        if (ofSeries) state.shows = more ? { turn: place.turn, ...more } : { turn: following(place.turn), ...start }
        else {
          places[language] = more ?? start
          state.turn = following(state.turn)
        }
      }
    } catch (error) {
      if (REFUSED[error.status]) {
        stats.audio_pages_problem = `titles with Tamil audio on streaming services were not looked for: ${REFUSED[error.status]}`
        break
      }
      stats.audio_pages_problem = 'some of the lists of titles on streaming services could not be read'
      log.warn?.(`[dubs] reading the titles on streaming services failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP) break
    }
    if (pauseMs) await sleep(pauseMs)
  }
  for (const mediaType of ['movie', 'tv']) await writeFound(mediaType, found[mediaType])
  const value = JSON.stringify(state)
  await db.insert(appSettings).values({ key: SETTING_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } })
  stats.audio_films = found.movie.size
  stats.audio_series = found.tv.size
  return { found, stats }
}

// Asks about the titles due and scores them with the answers. A title that could not be asked
// about waits for the next run.
export async function checkStreamingAudio({
  limit = apiKey() ? envInt('STREAMING_AUDIO_PER_RUN', 20, 0, 1000) : 0,
  read = fetchStreamingAudio,
  pauseMs = PAUSE_MS,
  log = console,
} = {}) {
  const stats = { audio_checks: 0, audio_dubs: 0, audio_problem: null }
  if (limit <= 0) return stats
  const { signals: stored } = dubDetections
  const shown = (mediaType) => and(eq(dubDetections.media_type, mediaType), gte(dubDetections.score, dubLevels(mediaType).more))
  const isTrue = (key) => sql`COALESCE(${stored}->>${key}, '') = 'true'`
  const evidence = sql.join([sql`${stored} ?| ARRAY['owner_dub', 'stated_dub', 'no_tamil_audio']`,
    ...['listed_dub', 'wikipedia_tamil_dub', 'tamil_release', 'spoken_tamil', 'tamil_overview'].map(isTrue)], sql` OR `)
  const rows = await db.select({ id: dubDetections.id, tmdb_id: dubDetections.tmdb_id, media_type: dubDetections.media_type, signals: stored }).from(dubDetections)
    .where(and(
      or(shown('movie'), shown('tv'), isTrue('audio_without_tamil')),
      sql`NOT (${evidence})`,
      sql`COALESCE(${stored}->>'audio_checked', '') < ${isoDateInDays(-RECHECK_DAYS)}`,
    ))
    .orderBy(sql`COALESCE(${stored}->>'audio_checked', '')`, sql`${dubDetections.score} DESC`, dubDetections.id)
    .limit(limit)

  let failed = 0
  let failsInARow = 0
  for (const row of rows) {
    let answer
    try {
      answer = await read(row.media_type, row.tmdb_id)
      failsInARow = 0
    } catch (error) {
      if (REFUSED[error.status]) {
        stats.audio_problem = `Tamil audio on streaming services was not checked: ${REFUSED[error.status]}`
        break
      }
      failed++
      log.warn?.(`[dubs] asking about the audio of ${row.id} failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP) break
      continue
    }
    const { audio_tamil, audio_without_tamil, ...rest } = row.signals
    const signals = { ...rest, ...remembered({ audio_tamil, audio_without_tamil }, answer), audio_checked: isoDate() }
    await db.update(dubDetections).set({ signals, score: scoreOf(row.media_type, signals) }).where(eq(dubDetections.id, row.id))
    stats.audio_checks++
    if (signals.audio_tamil) stats.audio_dubs++
    if (pauseMs) await sleep(pauseMs)
  }
  if (failed > 0) stats.audio_problem = `the streaming audio of ${failed} titles could not be asked for`
  if (stats.audio_problem) log.warn?.(`[dubs] ${stats.audio_problem}`)
  return stats
}
