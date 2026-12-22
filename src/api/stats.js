// The owner page's statistics: what the library holds, how full the rows are, how dub
// detection is going, how links are used, how the update jobs ran (job_runs, 30 days), how big
// the database is, and how the server is used (usage_counts, 30 days; src/api/usage.js).
// Every figure is a total: nothing about any one person.
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { ALL_CATALOGS } from '../catalog/engine.js'
import { BROWSE_CATALOGS } from '../catalog/browse.js'
import { streamingCountry } from '../catalog/streaming.js'
import { dubThresholds } from '../language/dub-signals.js'
import { savedLinkCounts } from '../config/saved-links.js'
import { ON_CLOUDFLARE } from '../runtime.js'
import { isoDate, todayInIndia } from '../helpers.js'
import { writeUsage } from './usage.js'

const DAYS = 30
// What a free hosted database usually holds; a database of your own has no set limit
const FREE_DATABASE_BYTES = 500 * 1024 * 1024
const AUDIO = ['original', 'dubbed', 'english_fallback']
const rowsOf = (result) => result.rows ?? result

// The day `days` before an India day, YYYY-MM-DD
const daysBefore = (day, days) => isoDate(new Date(Date.parse(`${day}T00:00:00Z`) - days * 86400000))

async function library() {
  const today = isoDate()
  const rows = rowsOf(await db.execute(sql`
    SELECT t.media_type, COALESCE(lc.tamil_audio, 'none') AS audio, count(*)::int AS n,
      count(*) FILTER (WHERE t.poster_path IS NOT NULL)::int AS posters,
      count(*) FILTER (WHERE t.imdb_id ~ '^tt[0-9]+$')::int AS imdb,
      count(*) FILTER (WHERE t.extras_synced_at IS NOT NULL)::int AS details,
      count(*) FILTER (WHERE t.release_date > ${today})::int AS upcoming,
      count(*) FILTER (WHERE t.is_adult IS TRUE)::int AS adult
    FROM titles t LEFT JOIN language_classifications lc ON lc.title_id = t.id
    GROUP BY 1, 2`))
  const out = { total: 0, movie: 0, tv: 0, audio: {}, posters: 0, imdb: 0, details: 0, upcoming: 0, adult: 0 }
  for (const name of [...AUDIO, 'other']) out.audio[name] = { movie: 0, tv: 0 }
  for (const row of rows) {
    out.total += row.n
    out[row.media_type] = (out[row.media_type] || 0) + row.n
    out.audio[AUDIO.includes(row.audio) ? row.audio : 'other'][row.media_type] += row.n
    for (const field of ['posters', 'imdb', 'details', 'upcoming', 'adult']) out[field] += row[field]
  }
  return out
}

async function dubs() {
  const shown = dubThresholds()
  // how many titles each level would show (the same cut-off for films and series)
  const atLevel = (level) => sql`count(*) FILTER (WHERE d.score >= ${dubThresholds(level).movie}::real)::int`
  const [row] = rowsOf(await db.execute(sql`
    SELECT count(*)::int AS scored,
      count(*) FILTER (WHERE d.media_type = 'tv')::int AS scored_tv,
      ${atLevel('strict')} AS strict, ${atLevel('balanced')} AS balanced, ${atLevel('more')} AS more,
      count(*) FILTER (WHERE t.id IS NOT NULL AND COALESCE(t.tmdb_language, '') <> 'ta' AND COALESCE(t.is_adult, false) = false
        AND d.score >= CASE WHEN d.media_type = 'tv' THEN ${Number.isFinite(shown.tv) ? shown.tv : 2}::real ELSE ${Number.isFinite(shown.movie) ? shown.movie : 2}::real END)::int AS shown,
      count(*) FILTER (WHERE d.signals ? 'wikipedia_checked')::int AS wikipedia_checked,
      count(*) FILTER (WHERE d.signals->>'wikipedia_tamil_dub' = 'true')::int AS wikipedia_dubs,
      count(*) FILTER (WHERE d.signals->>'listed_dub' = 'true')::int AS listed_dubs,
      count(*) FILTER (WHERE d.signals ?| ARRAY['stated_dub', 'audio_tamil'])::int AS stated_dubs,
      (SELECT value::jsonb ->> 'changed' FROM app_settings WHERE key = 'dub_list') AS list_changed,
      max(d.checked_at) AS last_checked
    FROM dub_detections d LEFT JOIN titles t ON t.id = d.id`))
  return { ...row, last_checked: row.last_checked ? new Date(row.last_checked).toISOString() : null }
}

async function extras() {
  const country = streamingCountry()
  const [row] = rowsOf(await db.execute(sql`
    SELECT (SELECT count(*) FROM people)::int AS people,
      (SELECT count(*) FROM remake_links)::int AS remakes,
      (SELECT count(*) FROM remake_checks)::int AS remake_checks,
      (SELECT count(*) FROM title_streaming WHERE jsonb_typeof(providers -> ${country}::text) = 'object')::int AS streaming_titles,
      (SELECT count(*) FROM streaming_providers)::int AS services,
      (SELECT count(*) FROM title_translations)::int AS translations`))
  return { ...row, country }
}

// The home rows and the Discover lists in their order: [{ id, name, kind, titles, updated }]
async function rows() {
  const counts = rowsOf(await db.execute(sql`SELECT catalog_id, count(*)::int AS n, max(fetched_at) AS updated FROM catalog_results GROUP BY 1`))
  const byId = new Map(counts.map((row) => [row.catalog_id, row]))
  return ALL_CATALOGS.map((catalog) => {
    const found = byId.get(catalog.id)
    const search = catalog.id.includes('_search_')
    return { id: catalog.id, name: search ? `Search, ${catalog.type === 'series' ? 'series' : 'movies'}` : catalog.name, kind: search ? 'search' : 'home', titles: found?.n ?? 0, updated: found?.updated ? new Date(found.updated).toISOString() : null }
  })
}

// Each job kind over the last 30 days: [{ kind, runs, failed, partial, average_seconds,
// longest_seconds, last_status, last_completed }]
async function jobHistory() {
  const kinds = rowsOf(await db.execute(sql`
    SELECT kind, count(*)::int AS runs,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status = 'partial')::int AS partial,
      round(avg(extract(epoch FROM completed_at - started_at)))::int AS average_seconds,
      round(max(extract(epoch FROM completed_at - started_at)))::int AS longest_seconds,
      (array_agg(status ORDER BY completed_at DESC))[1] AS last_status,
      max(completed_at) AS last_completed
    FROM job_runs WHERE completed_at > now() - interval '30 days'
    GROUP BY kind ORDER BY max(completed_at) DESC`))
  return kinds.map((row) => ({ ...row, last_completed: new Date(row.last_completed).toISOString() }))
}

async function database() {
  const [size] = rowsOf(await db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`))
  const tables = rowsOf(await db.execute(sql`
    SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes, c.reltuples::bigint AS rows
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY 2 DESC`))
  return {
    bytes: Number(size.bytes),
    limit_bytes: ON_CLOUDFLARE ? FREE_DATABASE_BYTES : null,
    tables: tables.map((table) => ({ name: table.name, bytes: Number(table.bytes), rows: Number(table.rows) >= 0 ? Number(table.rows) : null })),
  }
}

// The last 30 days of usage_counts: { first_day, days: [{ day, requests, rows, searches,
// details, installs, setups, errors }] (oldest first, every day), totals: { today, week, month }
// each { event: count }, rows: [{ id, name, count }] (most opened first), areas: { area: count },
// tmdb: { search, details }, problems: { error: { area: n }, rate_limited: { area: n } } }
async function usage(today = todayInIndia()) {
  const from = daysBefore(today, DAYS - 1)
  const [counts, [first]] = await Promise.all([
    db.execute(sql`SELECT day::text AS day, event, key, count FROM usage_counts WHERE day >= ${from}::date`).then(rowsOf),
    db.execute(sql`SELECT min(day)::text AS day FROM usage_counts`).then(rowsOf),
  ])
  const days = new Map()
  for (let i = DAYS - 1; i >= 0; i--) {
    const day = daysBefore(today, i)
    days.set(day, { day, requests: 0, rows: 0, searches: 0, details: 0, installs: 0, setups: 0, errors: 0 })
  }
  const FIGURE = { request: 'requests', row: 'rows', search: 'searches', details: 'details', manifest: 'installs', setup_page: 'setups', error: 'errors' }
  const totals = { today: {}, week: {}, month: {} }
  const weekFrom = daysBefore(today, 6)
  const rowCounts = new Map()
  const areas = {}
  const tmdb = { search: 0, details: 0 }
  const problems = { error: {}, rate_limited: {} }
  const add = (bucket, key, n) => { bucket[key] = (bucket[key] || 0) + n }
  for (const { day, event, key, count } of counts) {
    const figure = FIGURE[event]
    if (figure && days.has(day)) days.get(day)[figure] += count
    add(totals.month, event, count)
    if (day >= weekFrom) add(totals.week, event, count)
    if (day === today) add(totals.today, event, count)
    if (event === 'row') rowCounts.set(key, (rowCounts.get(key) || 0) + count)
    if (event === 'request') add(areas, key, count)
    if (event === 'tmdb_lookup') add(tmdb, key, count)
    if (event in problems) add(problems[event], key, count)
  }
  const names = new Map([...ALL_CATALOGS, ...BROWSE_CATALOGS].map((catalog) => [catalog.id, catalog.name]))
  const rowName = (id) => names.get(id) || (id === 'mdblist' ? 'MDBList lists' : /_pick_/.test(id) ? `Picked rows: ${id.split('_pick_')[1]}` : 'Other')
  return {
    first_day: first?.day ?? null,
    days: [...days.values()],
    totals,
    rows: [...rowCounts].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, name: rowName(id), count })),
    areas,
    tmdb,
    problems,
  }
}

export async function ownerStats() {
  // this copy's counts first, so the page includes them
  await writeUsage()
  const [lib, dub, more, rowList, jobs, db_, use, links] = await Promise.all([
    library(), dubs(), extras(), rows(), jobHistory(), database(), usage(), savedLinkCounts(),
  ])
  return {
    library: lib,
    dubs: dub,
    extras: more,
    rows: rowList,
    jobs,
    database: db_,
    usage: use,
    links,
    counted: ON_CLOUDFLARE ? 'cloudflare' : 'node',
    made_at: new Date().toISOString(),
  }
}
