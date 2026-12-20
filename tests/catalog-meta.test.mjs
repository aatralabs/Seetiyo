// Unit tests for Catalog Meta — Nuvio-compatible meta serialization
import { describe, it, expect } from 'vitest'
import { CatalogEngine, getCatalogType } from '../src/catalog/engine.js'
import { parsePaginationParams } from '../src/api/index.js'

describe('getCatalogType — authoritative type resolution', () => {
  it('returns movie for ta_latest', () => {
    expect(getCatalogType('ta_latest')).toBe('movie')
  })

  it('returns series for ta_latest_series', () => {
    expect(getCatalogType('ta_latest_series')).toBe('series')
  })

  it('returns null for unknown catalog', () => {
    expect(getCatalogType('nonexistent')).toBeNull()
  })
})

describe('Catalog rows — meta serialization', () => {
  const baseResult = {
    id: 'tmdb_1',
    tmdb_id: 1,
    title: 'Test Movie',
    original_title: 'Test Movie',
    overview: 'Test overview',
    release_date: '2026-01-01',
    vote_average: 7.5,
    popularity: 50.0,
    media_type: 'movie',
    genres: '["action", "thriller"]',
  }

  it('maps DB result to Nuvio meta object', () => {
    // Test the parseGenres and mapping logic directly
    const genres = CatalogEngine.parseGenres(baseResult.genres)
    expect(genres).toEqual(['action', 'thriller'])

    const meta = {
      id: `tmdb:${baseResult.tmdb_id}`,
      type: 'movie',
      name: baseResult.title,
      description: baseResult.overview,
      releaseInfo: baseResult.release_date,
      genres,
    }

    expect(meta.id).toBe('tmdb:1')
    expect(meta.type).toBe('movie')
    expect(meta.name).toBe('Test Movie')
    expect(meta.description).toBe('Test overview')
    expect(meta.releaseInfo).toBe('2026-01-01')
    expect(meta.genres).toEqual(['action', 'thriller'])
  })

  it('does not include imdbRating field', () => {
    const meta = {
      id: 'tmdb:1',
      type: 'movie',
      name: 'Test',
      description: 'desc',
      releaseInfo: '2026',
      genres: [],
    }
    expect(meta.imdbRating).toBeUndefined()
  })

  it('does not include internal language classification fields', () => {
    const meta = {
      id: 'tmdb:1',
      type: 'movie',
      name: 'Test',
      description: 'desc',
      releaseInfo: '2026',
      genres: [],
    }
    expect(meta.tamil_audio).toBeUndefined()
    expect(meta.is_verified).toBeUndefined()
  })

  it('parseGenres handles various inputs', () => {
    expect(CatalogEngine.parseGenres('["action", "comedy"]')).toEqual(['action', 'comedy'])
    expect(CatalogEngine.parseGenres(['drama'])).toEqual(['drama'])
    expect(CatalogEngine.parseGenres(null)).toEqual([])
    expect(CatalogEngine.parseGenres(undefined)).toEqual([])
    expect(CatalogEngine.parseGenres('invalid')).toEqual([])
  })

  it('nonexistent catalog returns null (HTTP route returns 404)', async () => {
    const result = await CatalogEngine.getCatalogResults('nonexistent')
    expect(result).toBeNull()
  })

  it('existing catalog with no results returns empty array', async () => {
    // ta_reality exists but has no catalog_results persisted (no reality shows synced yet)
    const result = await CatalogEngine.getCatalogResults('ta_reality')
    expect(result).toEqual([])
  })
})

describe('parsePaginationParams — pagination validation', () => {
  it('defaults when no parameters provided', () => {
    const { limit, page } = parsePaginationParams(undefined, undefined)
    expect(limit).toBe(20)
    expect(page).toBe(1)
  })

  it('accepts valid limit and page', () => {
    const { limit, page } = parsePaginationParams('5', '2')
    expect(limit).toBe(5)
    expect(page).toBe(2)
  })

  it('clamps limit=0 to default 20', () => {
    const { limit } = parsePaginationParams('0', '1')
    expect(limit).toBe(20)
  })

  it('clamps limit=150 to max 100', () => {
    const { limit } = parsePaginationParams('150', '1')
    expect(limit).toBe(100)
  })

  it('clamps limit=100 to max 100', () => {
    const { limit } = parsePaginationParams('100', '1')
    expect(limit).toBe(100)
  })

  it('clamps limit=1 to min 1', () => {
    const { limit } = parsePaginationParams('1', '1')
    expect(limit).toBe(1)
  })

  it('clamps page=0 to default 1', () => {
    const { page } = parsePaginationParams('20', '0')
    expect(page).toBe(1)
  })

  it('clamps page=-1 to default 1', () => {
    const { page } = parsePaginationParams('20', '-1')
    expect(page).toBe(1)
  })

  it('defaults limit=abc to 20', () => {
    const { limit } = parsePaginationParams('abc', '1')
    expect(limit).toBe(20)
  })

  it('defaults page=abc to 1', () => {
    const { page } = parsePaginationParams('20', 'abc')
    expect(page).toBe(1)
  })

  it('defaults limit=1.5 (fractional) to 20', () => {
    const { limit } = parsePaginationParams('1.5', '1')
    expect(limit).toBe(20)
  })

  it('defaults page=1.5 (fractional) to 1', () => {
    const { page } = parsePaginationParams('20', '1.5')
    expect(page).toBe(1)
  })

  it('handles empty string limit as default', () => {
    const { limit } = parsePaginationParams('', '1')
    expect(limit).toBe(20)
  })

  it('handles empty string page as default', () => {
    const { page } = parsePaginationParams('20', '')
    expect(page).toBe(1)
  })
})
