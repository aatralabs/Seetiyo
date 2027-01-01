// Everything the database holds for a details page, read in one statement: the title's own row,
// its cast, trailers and episodes as last fetched (title_details), where it streams, its dub check,
// and the remakes it is part of. A hosted database counts every statement and each one is a wait,
// and a page is what apps ask for most after the rows.

import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { dubDetections, remakeLinks, titleDetails, titles, titleStreaming } from '../db/schema.js'
import { keptColumns, keptDetails, leftOutVideos, videosName } from '../tmdb/details-store.js'
import { titleId } from '../helpers.js'
import { edgeCaching } from '../runtime.js'
import { streamingColumns, streamingCountry, streamingLineOf } from './streaming.js'

const TITLE_COLUMNS = {
  id: titles.id,
  tmdb_id: titles.tmdb_id,
  title: titles.title,
  original_title: titles.original_title,
  overview: titles.overview,
  release_date: titles.release_date,
  first_air_date: titles.release_date,
  vote_average: titles.vote_average,
  vote_count: titles.vote_count,
  popularity: titles.popularity,
  media_type: titles.media_type,
  status: titles.status,
  last_aired: titles.last_aired,
  series_type: titles.series_type,
  is_adult: titles.is_adult,
  logo_path: titles.logo_path,
  imdb_id: titles.imdb_id,
  tmdb_language: titles.tmdb_language,
  genres: titles.genres,
  poster_path: titles.poster_path,
  backdrop_path: titles.backdrop_path,
  updated_at: titles.updated_at,
}

// The remake pairs a film is part of (films only), as applyRemakes reads them. A film we store
// goes by the name we have for it. In the order they were stored (ctid, a row's place in its
// table), which is the order an article names remakes of the same year in.
const REMAKES = sql`CASE WHEN ${titles.media_type} = 'movie' THEN (
  SELECT jsonb_agg(jsonb_build_object(
    'original_tmdb_id', r.original_tmdb_id, 'original_year', r.original_year, 'original_language', r.original_language,
    'original_title', COALESCE(NULLIF(o.title, ''), r.original_title),
    'remake_tmdb_id', r.remake_tmdb_id, 'remake_year', r.remake_year, 'remake_language', r.remake_language,
    'remake_title', COALESCE(NULLIF(m.title, ''), r.remake_title)
  ) ORDER BY r.ctid)
  FROM ${remakeLinks} r
  LEFT JOIN ${titles} o ON o.id = 'movie_tmdb_' || r.original_tmdb_id
  LEFT JOIN ${titles} m ON m.id = 'movie_tmdb_' || r.remake_tmdb_id
  WHERE r.original_tmdb_id = ${titles.tmdb_id} OR r.remake_tmdb_id = ${titles.tmdb_id}
) END`

// An episode list stored in more bytes than this (a daily show with thousands of episodes: up to
// some MB as text) is left out of the page's read. TMDBService.getSeriesVideos then reads it, and
// only in a process that does not have it in memory. On Cloudflare every list is left out: there
// it is read once for everyone (src/worker/episode-cache.js).
const LONG_LIST_BYTES = 100_000
const leftOut = () => (edgeCaching()
  ? sql`(${titleDetails.videos} IS NOT NULL)`
  : sql`COALESCE(pg_column_size(${titleDetails.videos}) > ${LONG_LIST_BYTES}, false)`)

// The stored title with this TMDB id or IMDb id (films and series are numbered separately, so
// mediaType, 'movie' or 'tv', is part of either), or null:
//   { title, extras, videos, detection, remakes, streamingLine() }
//   extras, videos: { value, fresh, fetchedAt }, or null when none are kept; videos with read()
//     and no value when the list was left out
//   detection: { score, signals } or null
// Never answered from a cache in front of the database (keptColumns calls now()), so a title
// stored a moment ago is found.
export async function readTitlePage({ tmdbId, imdbId, mediaType }) {
  const country = streamingCountry()
  const [row] = await db.select({
    title: TITLE_COLUMNS,
    dub_score: dubDetections.score,
    dub_signals: dubDetections.signals,
    ...streamingColumns(country),
    ...keptColumns('extras'),
    ...keptColumns('videos'),
    videos_text: sql`CASE WHEN NOT ${leftOut()} THEN ${titleDetails.videos}::text END`,
    videos_left_out: leftOut(),
    videos_name: edgeCaching() ? videosName : sql`NULL`,
    remakes: REMAKES,
  })
    .from(titles)
    .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    .leftJoin(titleStreaming, eq(titleStreaming.title_id, titles.id))
    .leftJoin(titleDetails, eq(titleDetails.title_id, titles.id))
    .where(imdbId ? and(eq(titles.imdb_id, imdbId), eq(titles.media_type, mediaType)) : eq(titles.id, titleId(mediaType, tmdbId)))
    .limit(1)
  if (!row) return null
  return {
    title: row.title,
    extras: keptDetails(row, 'extras'),
    videos: row.videos_left_out ? leftOutVideos(row.title.tmdb_id, { fresh: row.videos_fresh, fetchedAt: row.videos_fetched_at, name: row.videos_name }) : keptDetails(row, 'videos'),
    detection: row.dub_score === null ? null : { score: row.dub_score, signals: row.dub_signals },
    remakes: row.remakes ?? [],
    streamingLine: () => streamingLineOf(row, country),
  }
}
