// The owner's corrections (the corrections table, made on the owner page): this title is a Tamil
// dub or is not, that film is no remake of this one, this title is hidden. They are kept apart
// from what TMDB, Wikipedia and the detector say, because every update writes that anew, and they
// outrank it wherever it is written:
//   - a dub: in the signals of its check (owner_dub), src/language/dub-detector.js;
//   - no remake: left out where remakes are saved, src/language/remake-job.js;
//   - hidden: never stored (TMDBService.syncTitle), so in no row, list or search, and left out of
//     the matches TMDB gives a search (src/catalog/search-fallback.js).

import { eq } from 'drizzle-orm'
import { db } from './index.js'
import { corrections } from './schema.js'
import { ON_CLOUDFLARE } from '../runtime.js'

// The update jobs ask for each title they store, often far from the database: a Node process
// keeps the few corrections there are for a minute. On Cloudflare each request asks anew.
const KEEP_MS = ON_CLOUDFLARE ? 0 : 60_000
let kept = null // { until, map: Promise }

export const dubKey = (titleId) => `dub:${titleId}`
export const hideKey = (titleId) => `hide:${titleId}`
export const remakeKey = (originalId, remakeId) => `remake:${originalId}:${remakeId}`

// Every correction: Map id → { id, title_id, value, title, made_at }
export function allCorrections() {
  if (kept && kept.until > Date.now()) return kept.map
  const map = db.select().from(corrections).then((rows) => new Map(rows.map((row) => [row.id, row])))
  if (KEEP_MS) {
    kept = { until: Date.now() + KEEP_MS, map }
    map.catch(() => { kept = null })
  }
  return map
}

export function forgetCorrections() {
  kept = null
}

export async function saveCorrection({ id, title_id, value = true, title }) {
  await db.insert(corrections).values({ id, title_id, value, title }).onConflictDoUpdate({ target: corrections.id, set: { value, title, made_at: new Date() } })
  forgetCorrections()
}

// The correction taken back, or null when there was none
export async function deleteCorrection(id) {
  const [row] = await db.delete(corrections).where(eq(corrections.id, id)).returning()
  forgetCorrections()
  return row ?? null
}

export const isHidden = async (titleId) => (await allCorrections()).has(hideKey(titleId))
