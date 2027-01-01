// What the cache in front of the Worker keeps for everyone on Cloudflare (src/worker/shared-answers.js)
// goes by this version: once rows, titles or the day changed it is a new one, and nothing made
// under the one before is given again. It is made new before the answers of each link are cleared
// (src/worker/edge-cache.js, src/api/owner-titles.js): a link asking just after that clear must not
// get the old answer out of the shared ones, to keep for hours.
// It is the time it was made, in the table of the clears.

import { sql } from 'drizzle-orm'
import { db, latestOnly } from './index.js'
import { cacheClears } from './schema.js'
import { isoDate, todayInIndia } from '../helpers.js'

const SHARED_ID = 'shared'

// As a column of another read ('0' before the first)
export const sharedVersion = sql`COALESCE((SELECT (extract(epoch FROM cleared_at) * 1000)::bigint::text FROM cache_clears WHERE id = ${SHARED_ID}), '0')`

export async function readSharedVersion() {
  const { rows: [row] } = await db.execute(sql`SELECT ${sharedVersion} AS version WHERE ${latestOnly}`)
  return row.version
}

export async function renewSharedVersion(now = new Date()) {
  const value = { cleared_at: now, utc_day: isoDate(now), india_day: todayInIndia(now.getTime()) }
  await db.insert(cacheClears).values({ id: SHARED_ID, ...value }).onConflictDoUpdate({ target: cacheClears.id, set: value })
}
