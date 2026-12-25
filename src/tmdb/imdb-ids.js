// The IMDb ids TMDB does not have. An app's other addons find a film by its IMDb id, so without
// one they often find nothing for it. Wikidata knows many of them, mostly for older films: its
// data is CC0, and it lists a film under TMDB's id (P4947) and IMDb's (P345).
//
// Part of the library update (src/worker/tasks.js): every stored film with a poster and no id is
// asked about, a few hundred in one request, after TMDB was asked again
// (TMDBService.syncTitlesWithoutImdbId). TMDB's own id always comes first: a film that has
// one is never asked about, and when TMDB gets one it takes the place of ours (imdb_source says
// whose it is; TMDBService.syncTitle). An id is left out when there is any doubt: Wikidata has two
// for the film or the same one for two films, it is another stored title's, or TMDB gives it to
// another title. Films only: a series' episodes go by the id of the series on TMDB.
// WIKIDATA_IMDB_IDS=off turns it off.

import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { titles } from '../db/schema.js'
import { sparql } from '../language/remake-links.js'
import { wikimediaPauseMs } from '../language/wikimedia-agent.js'
import { errorMessage } from '../db/health.js'
import { IMDB_ID_PATTERN } from '../helpers.js'

const IDS_AT_ONCE = 250
const PAUSE_MS = { withContact: 1000, withoutContact: 7000 }

export function imdbIdsEnabled(env = process.env) {
  return String(env.WIKIDATA_IMDB_IDS || 'on').toLowerCase() !== 'off'
}

// Wikidata's IMDb ids for films by TMDB id: [[tmdb_id, imdb_id]]
export async function wikidataImdbIds(tmdbIds, fetchImpl = fetch) {
  const rows = await sparql(`SELECT ?tmdb ?imdb WHERE { VALUES ?tmdb { ${tmdbIds.map((id) => `"${Number(id)}"`).join(' ')} } ?film wdt:P4947 ?tmdb; wdt:P345 ?imdb . }`, fetchImpl)
  return rows.map((row) => [Number(row.tmdb.value), row.imdb.value])
}

// The pairs with one id for one film and one film for one id
function withoutDoubles(pairs) {
  const idsOf = new Map()
  const filmsOf = new Map()
  const add = (map, key, value) => map.set(key, (map.get(key) || new Set()).add(value))
  for (const [film, id] of pairs) {
    add(idsOf, film, id)
    add(filmsOf, id, film)
  }
  return [...idsOf].map(([film, ids]) => [film, [...ids][0]]).filter(([film, id]) => idsOf.get(film).size === 1 && filmsOf.get(id).size === 1)
}

// findByImdbId: TMDB's titles with an IMDb id, { movie, tv } (TMDBClient.findByImdbId)
// Returns { asked, filled, doubtful }: films asked about, given an id, and left out because the id
// is another title's. Never throws: the update it is part of does not fail over it, and what was
// missed is asked again next time.
export async function fillImdbIds({ findByImdbId, ask = wikidataImdbIds, pauseMs = wikimediaPauseMs(PAUSE_MS), log = console }) {
  const stats = { asked: 0, filled: 0, doubtful: 0 }
  try {
    const films = await db.select({ tmdb_id: titles.tmdb_id }).from(titles)
      .where(and(eq(titles.media_type, 'movie'), eq(titles.imdb_id, ''), sql`COALESCE(${titles.poster_path}, '') <> ''`))
      .orderBy(titles.tmdb_id)
    const pairs = []
    for (let i = 0; i < films.length; i += IDS_AT_ONCE) {
      if (i > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs))
      const ids = films.slice(i, i + IDS_AT_ONCE).map((film) => film.tmdb_id)
      pairs.push(...await ask(ids))
      stats.asked += ids.length
    }
    const found = withoutDoubles(pairs.filter(([, id]) => IMDB_ID_PATTERN.test(id)))
    const taken = new Set(found.length === 0 ? [] : (await db.select({ imdb_id: titles.imdb_id }).from(titles).where(inArray(titles.imdb_id, found.map(([, id]) => id)))).map((row) => row.imdb_id))
    const sure = []
    for (const [film, id] of found) {
      const there = taken.has(id) ? null : await findByImdbId(id)
      if (there && !there.tv && (!there.movie || there.movie === film)) sure.push({ tmdb_id: film, imdb_id: id })
      else stats.doubtful++
    }
    if (sure.length > 0) {
      const { rowCount } = await db.execute(sql`UPDATE titles AS t SET imdb_id = v.imdb_id, imdb_source = 'wikidata'
        FROM jsonb_to_recordset(${JSON.stringify(sure)}::jsonb) AS v(tmdb_id integer, imdb_id text)
        WHERE t.tmdb_id = v.tmdb_id AND t.media_type = 'movie' AND t.imdb_id = ''`)
      stats.filled = rowCount
    }
    log.log(`[imdb] ${stats.asked} films without an IMDb id: ${stats.filled} found on Wikidata, ${stats.doubtful} left out as doubtful`)
  } catch (error) {
    log.warn(`[imdb] asking Wikidata for IMDb ids failed, tried again at the next update: ${errorMessage(error)}`)
  }
  return stats
}
