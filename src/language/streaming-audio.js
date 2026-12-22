// Which titles have Tamil audio on a streaming service in India, for dub detection
// (dub-detector.js). Asked of the Streaming Availability API by Movie of the Night, which lists
// the audio languages of a title on each service, by TMDB id. Only with a key of your own
// (STREAMING_AVAILABILITY_KEY), and only for titles nothing but the estimate calls a dub:
// STREAMING_AUDIO_PER_RUN a dub run, those never asked about first, and again after RECHECK_DAYS.
//
// Measured on 2026-12-22: Tamil audio it lists is certain (none for the 7 Netflix shows known to
// have none). That it lists none proves little: of 97 dubbed titles that stream in India, 28 have
// no Tamil audio there, mostly cartoons and films dubbed for TV or cinemas. Only for anime did it
// miss nothing (25 of 25), so only an anime series is taken out for it (dub-signals.js).
//
// Its terms (https://developers.movieofthenight.com/terms-and-conditions) ask for a credit with a
// link (in the footer, src/api/page-shell.js), and forbid passing the data on and training models
// with it. So the answers stay in dub_detections, the log gives numbers only, and the dub models
// never learn from them.

import { and, eq, gte, or, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { dubDetections } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { envInt, isoDate, isoDateInDays } from '../helpers.js'
import { dubLevels, scoreDubSignals } from './dub-signals.js'

const API = 'https://api.movieofthenight.com/v4/shows'
const TIMEOUT_MS = 20_000
const PAUSE_MS = 300
const RECHECK_DAYS = 90
const FAILS_BEFORE_STOP = 3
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

export async function fetchStreamingAudio(mediaType, tmdbId, { key = apiKey(), fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${API}/${mediaType}/${tmdbId}?country=in`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.status === 404) return {}
  if (!response.ok) throw Object.assign(new Error(`the Streaming Availability API answered ${response.status}`), { status: response.status })
  return audioIn(await response.json())
}

// What is known after an answer. Tamil audio found once proves the dub also when the title has
// left the service since, and a title that left is not a dub for that.
function remembered(before, answer) {
  if (answer.audio_tamil || before.audio_tamil) return { audio_tamil: answer.audio_tamil || before.audio_tamil }
  return answer.audio_without_tamil || before.audio_without_tamil ? { audio_without_tamil: true } : {}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Asks about the titles due and scores them with the answers. A title that could not be asked
// about waits for the next run.
export async function checkStreamingAudio({
  limit = apiKey() ? envInt('STREAMING_AUDIO_PER_RUN', 25, 0, 1000) : 0,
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
    const score = scoreDubSignals(row.media_type === 'tv' ? { ...signals, media_type: 'tv' } : signals)
    await db.update(dubDetections).set({ signals, score }).where(eq(dubDetections.id, row.id))
    stats.audio_checks++
    if (signals.audio_tamil) stats.audio_dubs++
    if (pauseMs) await sleep(pauseMs)
  }
  if (failed > 0) stats.audio_problem = `the streaming audio of ${failed} titles could not be asked for`
  if (stats.audio_problem) log.warn?.(`[dubs] ${stats.audio_problem}`)
  return stats
}
