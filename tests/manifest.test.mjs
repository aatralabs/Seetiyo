// Unit tests for the row list: Nuvio orders home rows by addon id + type + row id, so ids
// and types must never change
import { describe, it, expect } from 'vitest'
import { ALL_CATALOGS, CATALOG_IDS, catalogById, getCatalogType } from '../src/catalog/engine.js'

const idsOfType = (type) => ALL_CATALOGS.filter((catalog) => catalog.type === type).map((catalog) => catalog.id)

describe('Manifest — the rows', () => {
  it('has 21 rows: 17 home rows, 2 search rows and 2 more', () => {
    expect(ALL_CATALOGS).toHaveLength(21)
    expect(new Set(CATALOG_IDS).size).toBe(CATALOG_IDS.length)
  })

  it('keeps every row id and type, in home order with search last', () => {
    expect(CATALOG_IDS).toEqual([
      'ta_latest', 'ta_latest_series', 'ta_reality', 'ta_mixed_trending', 'ta_mixed_popular',
      'ta_mixed_top_rated', 'ta_upcoming', 'ta_mixed_dubbed_latest_indian', 'ta_mixed_dubbed_latest_global',
      'ta_mixed_dubbed', 'ta_mixed_action', 'ta_mixed_comedy', 'ta_mixed_romance', 'ta_classics',
      'ta_mixed_animation', 'ta_mixed_dubbed_animation', 'en_popular', 'en_series', 'en_animation',
      'ta_search_movies', 'ta_search_series',
    ])
    expect(idsOfType('series')).toEqual(['ta_latest_series', 'ta_reality', 'en_series', 'ta_search_series'])
  })

  it('gives every row a name and looks rows up by id', () => {
    for (const catalog of ALL_CATALOGS) {
      expect(catalog.name).toBeTruthy()
      expect(catalogById(catalog.id)).toBe(catalog)
      expect(getCatalogType(catalog.id)).toBe(catalog.type)
    }
    expect(catalogById('ta_dubbed_latest')).toBeUndefined()
    expect(getCatalogType('ta_action')).toBeNull()
  })
})
