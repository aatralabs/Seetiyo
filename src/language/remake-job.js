// Remake links job: looks up remakes (remake-links.js) for a batch of our Indian films each
// run, Tamil films first, best known (most TMDB votes) first. Each film is checked once, then again after
// RECHECK_DAYS (new remakes get made, and TMDB's data may be kept six months at most:
// src/tmdb/storage-limit.js). Films due a recheck come first, oldest check first. Runs after
// dub detection (scheduler's dubs job).
//
// Polite to Wikimedia: one film at a time with a pause between films (shorter with
// WIKIMEDIA_CONTACT set). A 429 (too many requests) pauses a minute and retries the film; three
// in a row stop the batch for today. A film whose check fails (Wikidata is slow at times) is
// tried once more after the others, and is left for the next run if that fails too;
// FAILS_BEFORE_STOP failures in a row (Wikimedia or TMDB out of reach) stop the batch too.
// REMAKE_LINKS=off turns it off; REMAKE_LINKS_PER_RUN sets the batch size (default 100).

import { and, eq, sql, inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { allCorrections, remakeKey } from '../db/corrections.js'
import { titles, remakeLinks, remakeChecks } from '../db/schema.js'
import { busyRetries, findRemakeLinks } from './remake-links.js'
import { wikimediaPauseMs } from './wikimedia-agent.js'
import { tmdbClient } from '../tmdb/service.js'
import { errorMessage } from '../db/health.js'
import { isoDate } from '../helpers.js'
import { REFRESH_AFTER_DAYS } from '../tmdb/storage-limit.js'

const LANGUAGES = ['ta', 'te', 'hi', 'ml', 'kn']
const RECHECK_DAYS = REFRESH_AFTER_DAYS
const DEFAULT_PER_RUN = 100
const PAUSE_MS = { withContact: 1000, withoutContact: 4000 }
const FAILS_BEFORE_STOP = 5

export function remakeLinksEnabled(env = process.env) {
  return String(env.REMAKE_LINKS || 'on').toLowerCase() !== 'off'
}

function remakeLinksPerRun(env = process.env) {
  const value = Number(env.REMAKE_LINKS_PER_RUN)
  return Number.isInteger(value) && value >= 0 ? Math.min(value, 2000) : DEFAULT_PER_RUN
}

// Films due a check: released Indian films with a poster, never checked or checked long ago
async function filmsDue(limit) {
  return db.select({ tmdb_id: titles.tmdb_id, title: titles.title, release_date: titles.release_date, tmdb_language: titles.tmdb_language })
    .from(titles)
    .leftJoin(remakeChecks, eq(remakeChecks.tmdb_id, titles.tmdb_id))
    .where(and(
      eq(titles.media_type, 'movie'),
      inArray(titles.tmdb_language, LANGUAGES),
      sql`${titles.poster_path} IS NOT NULL`,
      // release_date is YYYY-MM-DD text (sometimes empty)
      sql`${titles.release_date} BETWEEN '1900' AND ${isoDate()}`,
      sql`(${remakeChecks.checked_at} IS NULL OR ${remakeChecks.checked_at} < now() - make_interval(days => ${RECHECK_DAYS}))`,
    ))
    // a recheck first (its links are deleted once too old), then well-known films first (most
    // TMDB votes): they have articles and remakes; new releases rarely do
    .orderBy(sql`${remakeChecks.checked_at} ASC NULLS LAST`, sql`${titles.tmdb_language} = 'ta' DESC`, sql`${titles.vote_count} DESC NULLS LAST`, sql`${titles.popularity} DESC NULLS LAST`, titles.tmdb_id)
    .limit(limit)
}

// Year and language of a film Wikidata lacks them for, from TMDB (server key); null if TMDB fails
async function tmdbFilmFacts(tmdbId) {
  if (!tmdbClient.apiKey) return null
  try {
    const details = await tmdbClient.getMovieDetails(tmdbId)
    return details ? { year: Number(String(details.release_date || '').slice(0, 4)) || null, language: details.original_language || null } : null
  } catch {
    return null
  }
}

// Replaces the pairs this film's check found; a pair already found from the other film stays
export async function saveRemakeLinks(tmdbId, found) {
  // but never one the owner took out
  const made = await allCorrections()
  const pairs = found.filter((pair) => !made.has(remakeKey(pair.original_tmdb_id, pair.remake_tmdb_id)))
  await db.transaction(async (tx) => {
    await tx.delete(remakeLinks).where(eq(remakeLinks.source_tmdb_id, tmdbId))
    // A pair the other film found first is taken over, with its names and date made new: TMDB's
    // data in it is as fresh as this check (it is deleted 175 days after created_at)
    if (pairs.length) {
      await tx.insert(remakeLinks).values(pairs.map((pair) => ({ ...pair, source_tmdb_id: tmdbId }))).onConflictDoUpdate({
        target: [remakeLinks.original_tmdb_id, remakeLinks.remake_tmdb_id],
        set: {
          original_title: sql`excluded.original_title`, original_year: sql`excluded.original_year`, original_language: sql`excluded.original_language`,
          remake_title: sql`excluded.remake_title`, remake_year: sql`excluded.remake_year`, remake_language: sql`excluded.remake_language`,
          source_tmdb_id: sql`excluded.source_tmdb_id`, created_at: sql`now()`,
        },
      })
    }
    await tx.insert(remakeChecks).values({ tmdb_id: tmdbId, links_found: pairs.length })
      .onConflictDoUpdate({ target: remakeChecks.tmdb_id, set: { links_found: pairs.length, checked_at: sql`now()` } })
  })
}

// Returns { checked, found, failed, stopped }. stopped: false, 'busy' (Wikimedia asked us to
// slow down, again and again) or 'failures' (FAILS_BEFORE_STOP checks in a row failed)
export async function checkRemakeBatch({ limit = remakeLinksPerRun(), findLinks = (film) => findRemakeLinks(film, { tmdbFacts: tmdbFilmFacts }), pauseMs = wikimediaPauseMs(PAUSE_MS), busyWaitMs, log = console } = {}) {
  const stats = { checked: 0, found: 0, failed: 0, stopped: false }
  if (limit === 0) return stats
  const films = await filmsDue(limit)
  const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : null)
  const ask = busyRetries({ busyWaitMs, onBusy: (error) => log.warn?.(`[remakes] ${error.message}; waiting a minute`) })
  let failsInARow = 0
  const failed = new Set() // films whose last check failed
  // The films of the batch, then those whose check failed, once more
  const queue = films.map((film) => ({ film, again: false }))
  for (let index = 0; index < queue.length; index++) {
    const { film, again } = queue[index]
    if (index > 0) await wait(pauseMs)
    let pairs
    try {
      pairs = await ask(() => findLinks(film))
    } catch (error) {
      if (error.stopJob) {
        log.warn?.(`[remakes] ${error.message}, again and again; stopping this run`)
        stats.stopped = 'busy'
        break
      }
      failed.add(film.tmdb_id)
      if (!again) queue.push({ film, again: true })
      log.warn?.(`[remakes] check for movie ${film.tmdb_id} failed: ${errorMessage(error)}`)
      if (++failsInARow >= FAILS_BEFORE_STOP) {
        log.warn?.(`[remakes] ${FAILS_BEFORE_STOP} checks in a row failed; stopping this run`)
        stats.stopped = 'failures'
        break
      }
      continue
    }
    failsInARow = 0
    await saveRemakeLinks(film.tmdb_id, pairs)
    failed.delete(film.tmdb_id)
    stats.checked++
    if (pairs.length) stats.found++
  }
  stats.failed = failed.size
  return stats
}
