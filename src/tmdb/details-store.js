// What a details page shows beyond the title's own row, kept in title_details so that every
// server process reads it instead of asking TMDB at each opening (on Cloudflare a process lives
// a few minutes, and TMDB's answer for a film with its cast takes long to read):
// - extras: cast and crew, runtime, status, country, language, age rating, trailers
//   (normalizeDetailsExtras), written by the sync whenever it fetches a title's details, by the
//   daily fill (src/tmdb/details-fill.js), and when a page is opened after they have gone stale;
// - videos: a series' episode list, written when a page is opened and by the daily fill.
// Each is fresh until its fresh_until; a page opened after that still shows it at once, and it is
// fetched again in the background (src/tmdb/service.js). A settled title (see settledTitle) keeps both until
// REFRESH_AFTER_DAYS; anything else keeps them a short time, so that new trailers, a changed
// runtime and a running series' new episodes show up. Nothing is kept past TMDB's six months:
// the six-month step (src/worker/retention.js) clears each once out of date.

import { and, eq, sql } from 'drizzle-orm'
import { db, latestOnly } from '../db/index.js'
import { titles, titleDetails } from '../db/schema.js'
import { errorMessage } from '../db/health.js'
import { titleId } from '../helpers.js'
import { keptEpisodes } from '../runtime.js'
import { REFRESH_AFTER_DAYS } from './storage-limit.js'

const DAY_MS = 24 * 60 * 60_000
// Fetched for a page: as long as the memory cache keeps them
export const OPENED_EXTRAS_MS = 3 * DAY_MS
// Fetched by a sync, which fetches a title again after a week (DETAIL_REFRESH_DAYS): until then
export const SYNCED_EXTRAS_MS = 8 * DAY_MS
// A series still running gets new episodes
export const RUNNING_VIDEOS_MS = 6 * 60 * 60_000
// An episode list older than this is not shown while a new one is fetched: a daily serial would be
// days behind. The daily fill fetches a running series' list about once a day
export const STALE_VIDEOS_MS = 3 * DAY_MS
// A list of some thousand episodes (more characters of JSON than HUGE_LIST_CHARS) takes a dozen
// requests and long computing to fetch: the daily fill's is used for this long, a run missed
// allowed for, before a page being opened has it fetched
export const HUGE_LIST_CHARS = 600_000
export const HUGE_VIDEOS_MS = 36 * 60 * 60_000
// A settled title's extras, and an ended series' episode list: until the six-month step fetches
// the title again
export const SETTLED_MS = REFRESH_AFTER_DAYS * DAY_MS
// A film is settled this long after its release
export const SETTLED_AFTER_DAYS = 90

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ENDED_SERIES = new Set(['Ended', 'Canceled', 'Cancelled'])

// Whether a title's details will hardly change any more: a series TMDB marks Ended or Canceled,
// or a film TMDB marks Released whose release date is a real date SETTLED_AFTER_DAYS or more ago.
// A film with no date, a date that isn't one, or one not out yet (or delayed: TMDB's status is
// then not Released) is not.
export function settledTitle(mediaType, { status, releaseDate } = {}, now = Date.now()) {
  if (mediaType === 'tv') return ENDED_SERIES.has(status)
  if (status !== 'Released' || typeof releaseDate !== 'string' || !ISO_DATE.test(releaseDate)) return false
  const released = Date.parse(`${releaseDate}T00:00:00Z`)
  // Date.parse accepts 2024-02-30; a real date reads back the same
  if (!Number.isFinite(released) || new Date(released).toISOString().slice(0, 10) !== releaseDate) return false
  return now - released >= SETTLED_AFTER_DAYS * DAY_MS
}

// How long a title's fetched extras stay fresh: SETTLED_MS when it is settled, else shortMs
// (OPENED_EXTRAS_MS or SYNCED_EXTRAS_MS). status: TMDB's, from the extras themselves.
export const extrasFreshMs = (mediaType, extras, releaseDate, shortMs, now = Date.now()) =>
  (settledTitle(mediaType, { status: extras?.status, releaseDate }, now) ? SETTLED_MS : shortMs)

// How long a series' fetched episode list stays fresh
export const videosFreshMs = (status) => (ENDED_SERIES.has(status) ? SETTLED_MS : RUNNING_VIDEOS_MS)

// What is kept of a kind ('extras' or 'videos'), as columns of a read of title_details, and what
// such a row says: { value, text, fresh, fetchedAt }, or null when nothing is kept. The value is
// read as text and parsed only when it is used: a long series' episode list is large, and is
// given out as that text.
export const keptColumns = (kind) => ({
  [`${kind}_text`]: sql`${titleDetails[kind]}::text`,
  [`${kind}_fresh`]: sql`COALESCE(${titleDetails[`${kind}_fresh_until`]} > now(), false)`,
  [`${kind}_fetched_at`]: titleDetails[`${kind}_fetched_at`],
})
export const keptDetails = (row, kind) => keptText(row?.[`${kind}_text`], { fresh: row?.[`${kind}_fresh`], fetchedAt: row?.[`${kind}_fetched_at`] })
function keptText(text, when) {
  if (!text || text === 'null') return null
  let value
  return {
    get value() { return value ??= JSON.parse(text) },
    text,
    ...when,
  }
}

async function stored(kind, mediaType, tmdbId) {
  const [row] = await db.select(keptColumns(kind)).from(titleDetails).where(eq(titleDetails.title_id, titleId(mediaType, tmdbId))).limit(1)
  return keptDetails(row, kind)
}

// What is kept of a title's extras, or of a series' episode list: { value, fresh, fetchedAt }, or
// null when nothing is. Out of date is fresh: false
export const storedExtras = (mediaType, tmdbId) => stored('extras', mediaType, tmdbId)
export const storedVideos = (tmdbId) => stored('videos', 'tv', tmdbId)

// An episode list a page's read left out ({ fresh, fetchedAt, name }), with read(), which reads it.
// Out of the cache every visitor shares where there is one (on Cloudflare), by its name (null when
// another has taken its place since), else out of the database.
export const leftOutVideos = (tmdbId, list) => ({
  ...list,
  async read() {
    const ask = keptEpisodes()
    if (!ask) return storedVideos(tmdbId)
    try {
      return keptText(await ask(tmdbId, list.name), { fresh: list.fresh, fetchedAt: list.fetchedAt })
    } catch (error) {
      console.warn(`[details] the shared episodes of tv/${tmdbId} could not be had: ${errorMessage(error)}`)
      return storedVideos(tmdbId)
    }
  },
})

// The name of a series' episode list: a hash of what it says, so a list fetched again has the same
// one until something in it is new. And the JSON text of the list with that name, or null when
// another has taken its place.
export const videosName = sql`md5(${titleDetails.videos}::text)`
export async function storedEpisodes(tmdbId, name) {
  const [row] = await db.select({ text: sql`${titleDetails.videos}::text` }).from(titleDetails)
    .where(and(eq(titleDetails.title_id, titleId('tv', tmdbId)), sql`${videosName} = ${name}`, latestOnly)).limit(1)
  return row?.text ?? null
}

// Keeps what was fetched, until ms from now, with the time it was fetched (tx: a transaction to
// write in). A title not stored yet keeps nothing: there is no title for the row to belong to.
// A value fetched later than this one is never replaced by it (a page opened while the daily
// fill fetches the same title).
function keep(kind, titleId, value, ms, tx, fetchedAt = new Date()) {
  const [column, fresh, fetched] = [kind, `${kind}_fresh_until`, `${kind}_fetched_at`].map((name) => sql.identifier(name))
  const at = fetchedAt.toISOString()
  return tx.execute(sql`
    INSERT INTO ${titleDetails} (title_id, ${column}, ${fresh}, ${fetched})
    SELECT id, ${JSON.stringify(value)}::jsonb, ${new Date(fetchedAt.getTime() + ms).toISOString()}::timestamptz, ${at}::timestamptz FROM titles WHERE id = ${titleId}
    ON CONFLICT (title_id) DO UPDATE SET ${column} = excluded.${column}, ${fresh} = excluded.${fresh}, ${fetched} = excluded.${fetched}
    WHERE ${titleDetails}.${fetched} IS NULL OR ${titleDetails}.${fetched} <= excluded.${fetched}`)
}

// With a film's extras, its running time, which its own row holds too (extrasTitleColumns)
export async function keepExtras(mediaType, tmdbId, extras, ms) {
  const id = titleId(mediaType, tmdbId)
  await keep('extras', id, extras, ms, db)
  const minutes = mediaType === 'tv' ? null : Number.parseInt(extras.runtime, 10) || null
  if (minutes) await db.update(titles).set({ runtime: minutes }).where(and(eq(titles.id, id), sql`${titles.runtime} IS DISTINCT FROM ${minutes}`))
}
// The same for a title being stored for the first time, as a row to insert
export function newDetails(titleId, mediaType, releaseDate, extras, now = new Date()) {
  const fresh = new Date(now.getTime() + extrasFreshMs(mediaType, extras, releaseDate, SYNCED_EXTRAS_MS))
  return { title_id: titleId, extras, extras_fresh_until: fresh, extras_fetched_at: now }
}
// The sync's: by title id, in the transaction that stores the title's people and services
export const keepSyncedExtras = (titleId, mediaType, releaseDate, extras, tx) =>
  keep('extras', titleId, extras, extrasFreshMs(mediaType, extras, releaseDate, SYNCED_EXTRAS_MS), tx)
export const keepVideos = (tmdbId, videos, ms) => keep('videos', titleId('tv', tmdbId), videos, ms, db)
