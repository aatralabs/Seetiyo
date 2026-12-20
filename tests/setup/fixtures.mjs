// Shared test fixtures.

import { eq, sql } from 'drizzle-orm'
import { CatalogEngine, catalogById } from '../../src/catalog/engine.js'
import { db } from '../../src/db/index.js'
import { titles } from '../../src/db/schema.js'
import { extrasTitleColumns, writeTitleExtras } from '../../src/tmdb/extras-store.js'

// Empties language_classifications
export async function clearClassifications(db) {
  await db.execute(sql`TRUNCATE language_classifications`)
}


// Stores a title's extras and its own row's columns, as TMDBService.syncTitle does
export async function storeTitleExtras(titleId, extras, { today } = {}) {
  await db.transaction(async (tx) => {
    await writeTitleExtras(tx, titleId, extras, today ? { today } : {})
    await tx.update(titles).set(extrasTitleColumns(extras)).where(eq(titles.id, titleId))
  })
}

// Builds a row and stores it, as the worker's refresh does: { results } (the stored
// candidates, in order), or null for an unknown row
export async function generateCatalog(catalogId) {
  const results = await CatalogEngine.buildCatalogCandidates(catalogId)
  if (!results) return null
  await CatalogEngine.replaceCatalogResults(catalogId, results)
  return { results }
}

// One page of a search row, as the catalog route pages it: page-based, or an explicit
// offset (Stremio's skip); an empty search gives the stored row. null for an unknown row.
export async function searchCatalogMeta(catalogId, query, limit = 20, page = 1, offset = null, prefs = {}) {
  if (!catalogById(catalogId)) return null
  if (!query || !query.trim()) return CatalogEngine.getCatalogResults(catalogId, limit, page, offset, prefs)
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100)
  const safeOffset = offset !== null && offset !== undefined
    ? Math.max(0, parseInt(offset, 10) || 0)
    : (Math.max(parseInt(page, 10) || 1, 1) - 1) * safeLimit
  const all = await CatalogEngine.searchCatalogAll(catalogId, query, prefs)
  return CatalogEngine.previewsInOrder(all.slice(safeOffset, safeOffset + safeLimit).map((match) => match.titleId))
}
