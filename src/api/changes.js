// What came and went, for the owner page: the Tamil dubs shown or no longer shown and the Tamil
// titles added, a day at a time, each with its reason.
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { dubChangesSince } from '../language/dub-changes.js'
import { isoDate } from '../helpers.js'

const DAYS = 30
const PAGE_SIZE = 50
const KINDS = ['added', 'removed', 'tamil']
const rowsOf = async (query) => (await db.execute(query)).rows

// Days are India's, as everywhere on the owner page. created_at has no zone: it is UTC.
const changeDay = sql`(c.changed_at AT TIME ZONE 'Asia/Kolkata')::date`
const titleDay = sql`(t.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date`
const inWords = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const yearOf = (date) => Number((date || '').slice(0, 4)) || null

async function changedDays() {
  const [dubs, tamil] = await Promise.all([
    rowsOf(sql`SELECT ${changeDay}::text AS day, count(*) FILTER (WHERE c.shown)::int AS added, count(*) FILTER (WHERE NOT c.shown)::int AS removed
      FROM dub_changes c WHERE c.changed_at > now() - make_interval(days => ${DAYS}) GROUP BY 1`),
    rowsOf(sql`SELECT ${titleDay}::text AS day, count(*)::int AS tamil
      FROM titles t WHERE t.tmdb_language = 'ta' AND t.created_at > now() - make_interval(days => ${DAYS}) GROUP BY 1`),
  ])
  const days = new Map()
  for (const row of [...dubs, ...tamil]) days.set(row.day, { added: 0, removed: 0, tamil: 0, ...days.get(row.day), ...row })
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day))
}

async function changesOf(day, kind, offset) {
  if (kind === 'tamil') {
    const rows = await rowsOf(sql`SELECT t.tmdb_id, t.media_type, t.title, t.release_date, t.tmdb_language AS language
      FROM titles t WHERE t.tmdb_language = 'ta' AND ${titleDay} = ${day}::date
      ORDER BY t.release_date DESC NULLS LAST, t.id LIMIT ${PAGE_SIZE} OFFSET ${offset}`)
    return rows.map(({ release_date, ...row }) => ({
      ...row,
      year: yearOf(release_date),
      source: 'TMDB',
      reason: !release_date ? 'Listed as Tamil, with no release date yet.' : `Listed as Tamil. ${release_date > isoDate() ? 'Comes out on' : 'Released on'} ${inWords(release_date)}.`,
    }))
  }
  return rowsOf(sql`SELECT c.tmdb_id, c.media_type, c.title, c.year, c.language, c.source, c.reason
    FROM dub_changes c WHERE ${changeDay} = ${day}::date AND c.shown = ${kind === 'added'}
    ORDER BY c.year DESC NULLS LAST, c.title, c.id LIMIT ${PAGE_SIZE} OFFSET ${offset}`)
}

// { since, days: [{ day, added, removed, tamil }] (newest first), day, kind, items: [{ title, year,
// media_type, language, tmdb_id, source, reason }], more }. Without a day: the newest that has
// anything; without a kind: the first of that day that has.
export async function ownerChanges({ day, kind, offset } = {}) {
  const [since, days] = await Promise.all([dubChangesSince(), changedDays()])
  const chosen = days.find((one) => one.day === day) || days[0]
  if (!chosen) return { since, days, day: null, kind: 'added', items: [], more: false }
  const what = KINDS.includes(kind) ? kind : KINDS.find((one) => chosen[one] > 0)
  const from = Number.isInteger(offset) && offset > 0 ? Math.min(offset, 100_000) : 0
  const items = await changesOf(chosen.day, what, from)
  return { since, days, day: chosen.day, kind: what, items, more: from + items.length < chosen[what] }
}
