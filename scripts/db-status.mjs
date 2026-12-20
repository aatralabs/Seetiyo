// Database health report: table counts, language states, data gaps, rows per catalog,
// dub detection and the last run of each sync job. Read-only.
// Usage: npm run db:status
import './lib/env.mjs'
import pg from 'pg'

// Times without a zone are stored in UTC (src/db/index.js); pg would read them as local time
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (text) => new Date(`${text.replace(' ', 'T')}Z`))
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const q = async (sql) => (await pool.query(sql)).rows

try {
  console.log('Tables')
  for (const table of ['titles', 'language_classifications', 'catalog_results', 'dub_detections', 'title_source_rankings', 'people', 'title_people', 'title_streaming', 'streaming_providers', 'title_translations']) {
    const [{ count }] = await q(`SELECT count(*)::int AS count FROM ${table}`)
    console.log(`  ${table.padEnd(26)} ${count}`)
  }

  console.log('\nTitles by original language and type')
  for (const row of await q('SELECT tmdb_language AS lang, media_type, count(*)::int AS n FROM titles GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 12')) {
    console.log(`  ${String(row.lang).padEnd(4)} ${row.media_type.padEnd(6)} ${row.n}`)
  }

  console.log('\nLanguage states')
  for (const row of await q('SELECT tamil_audio, is_verified, count(*)::int AS n FROM language_classifications GROUP BY 1, 2 ORDER BY 3 DESC')) {
    console.log(`  ${row.tamil_audio.padEnd(17)} verified=${row.is_verified} ${row.n}`)
  }

  const [gaps] = await q(`SELECT
    count(*) FILTER (WHERE poster_path IS NULL)::int AS no_poster,
    count(*) FILTER (WHERE coalesce(overview, '') = '')::int AS no_overview,
    count(*) FILTER (WHERE imdb_id IS NULL)::int AS no_imdb,
    count(*) FILTER (WHERE release_date IS NULL OR release_date = '')::int AS no_date,
    count(*) FILTER (WHERE extras_synced_at IS NULL)::int AS no_extras,
    count(*) FILTER (WHERE extras_synced_at IS NOT NULL AND age_rating IS NULL)::int AS no_age_rating
    FROM titles`)
  console.log('\nData gaps')
  console.log(`  no poster ${gaps.no_poster}, no overview ${gaps.no_overview}, no IMDb id ${gaps.no_imdb}, no release date ${gaps.no_date}`)
  console.log(`  people and streaming services not stored yet ${gaps.no_extras} (the next syncs fill them in), no age rating (no certificate on TMDB that we can read) ${gaps.no_age_rating}`)

  console.log('\nTitles per row')
  for (const row of await q('SELECT catalog_id AS id, count(*)::int AS n FROM catalog_results GROUP BY 1 ORDER BY 2, 1')) {
    console.log(`  ${row.id.padEnd(22)} ${row.n}`)
  }

  const [dubs] = await q(`SELECT count(*)::int AS checked,
    count(*) FILTER (WHERE score >= 0.8)::int AS strict,
    count(*) FILTER (WHERE score >= 0.65)::int AS balanced,
    count(*) FILTER (WHERE score >= 0.5)::int AS more
    FROM dub_detections`)
  console.log(`\nDub detection: ${dubs.checked} checked; likely dubs: strict ${dubs.strict}, balanced ${dubs.balanced}, more ${dubs.more}`)

  console.log('\nLast runs')
  for (const row of await q('SELECT kind, status, completed_at, error_message FROM refresh_queue ORDER BY completed_at DESC NULLS LAST')) {
    console.log(`  ${row.kind.padEnd(16)} ${row.status.padEnd(9)} ${row.completed_at?.toISOString() ?? '-'} ${row.error_message ?? ''}`)
  }
} finally {
  await pool.end()
}
