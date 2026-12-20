// Genre discovery: explicit TMDB genre ids per media type feed the genre, animation,
// classics and English animation rows
import { describe, it, expect, beforeEach, vi } from 'vitest'
import app from '../src/api/index.js'
import { catalogById, normalizeGenreTokens } from '../src/catalog/engine.js'
import TMDBService, { tmdbClient } from '../src/tmdb/service.js'
import { TAMIL_GENRE_DISCOVERY, ENGLISH_ANIMATION_FAMILY, anyOfGenres } from '../src/tmdb/genres.js'

const empty = { results: [], page: 1, total_pages: 1, total_results: 0 }
const mediaTypesOf = (catalog) => [catalog.filter.media_type].flat()
const DISCOVERY = [...Object.values(TAMIL_GENRE_DISCOVERY), ENGLISH_ANIMATION_FAMILY]

beforeEach(() => vi.restoreAllMocks())

describe('genre map', () => {
  it('every discovered genre satisfies the genre filter of each row it feeds', () => {
    for (const config of DISCOVERY) {
      for (const catalogId of config.catalogs) {
        const catalog = catalogById(catalogId)
        expect(catalog, catalogId).toBeDefined()
        const accepted = new Set(catalog.filter.genre)
        for (const mediaType of mediaTypesOf(catalog)) {
          for (const genre of config[mediaType] || []) {
            const tokens = [...normalizeGenreTokens([genre.name])]
            expect(tokens.some((t) => accepted.has(t)), `${genre.name} (${mediaType}) -> ${catalogId}`).toBe(true)
          }
        }
      }
    }
  })

  it('every served genre row has a discovery query for each of its media types', async () => {
    const manifest = await (await app.request('/manifest.json')).json()
    // Dubbed rows fill from automatic dub detection, never from TMDB discovery
    const genreRows = manifest.catalogs.map((c) => catalogById(c.id))
      .filter((c) => c.filter.genre && c.filter.tamil_audio !== 'dubbed')
    expect(genreRows.length).toBeGreaterThan(0)
    for (const catalog of genreRows) {
      const config = DISCOVERY.find((d) => d.catalogs.includes(catalog.id))
      expect(config, catalog.id).toBeDefined()
      for (const mediaType of mediaTypesOf(catalog)) {
        expect(config[mediaType]?.length, `${catalog.id} ${mediaType}`).toBeGreaterThan(0)
      }
    }
  })

  it('uses TV genres for series: TV has no Thriller or Romance genre', () => {
    expect(anyOfGenres(TAMIL_GENRE_DISCOVERY.action.tv)).toBe('10759')
    expect(anyOfGenres(TAMIL_GENRE_DISCOVERY.romance.tv)).toBe('18')
  })
})

describe('genre sync', () => {
  it('queries Tamil movies and series with the mapped genres', async () => {
    const movies = vi.spyOn(tmdbClient, 'discoverMovies').mockResolvedValue(empty)
    const series = vi.spyOn(tmdbClient, 'discoverSeries').mockResolvedValue(empty)
    await TMDBService.syncTamilGenre('action', 'movie')
    await TMDBService.syncTamilGenre('comedy', 'tv')
    expect(movies.mock.calls[0][0]).toMatchObject({ with_original_language: 'ta', with_genres: '28|53', sort_by: 'popularity.desc' })
    expect(series.mock.calls[0][0]).toMatchObject({ with_original_language: 'ta', with_genres: '35|10751|10762' })
  })

  it('rejects an unknown genre group', async () => {
    await expect(TMDBService.syncTamilGenre('western', 'movie')).rejects.toThrow('Unknown genre group')
  })

  it('classics: established Tamil movies at least 10 years old, every page up to the last, repeats synced once', async () => {
    const lastYear = new Date().getFullYear() - 10
    const discover = vi.spyOn(tmdbClient, 'discoverMovies').mockImplementation(async ({ page }) =>
      ({ results: page === 1 ? [{ id: 1 }, { id: 2 }] : [{ id: 2 }, { id: 3 }], page, total_pages: 2 }))
    const sync = vi.spyOn(TMDBService, 'syncMovie').mockResolvedValue({ id: 'x' })

    const result = await TMDBService.syncList('classics')
    expect(discover).toHaveBeenCalledTimes(2)
    expect(discover.mock.calls[0][0]).toMatchObject({
      with_original_language: 'ta', primary_release_date_lte: `${lastYear}-12-31`, vote_count_gte: 10,
    })
    expect(sync.mock.calls.map((call) => call[0])).toEqual([1, 2, 3])
    expect(result).toMatchObject({ succeeded: 3, total: 3 })
  })

  it('English animation & family: English movies in Animation or Family', async () => {
    const discover = vi.spyOn(tmdbClient, 'discoverMovies').mockResolvedValue(empty)
    await TMDBService.syncList('english_animation')
    expect(discover.mock.calls[0][0]).toMatchObject({ with_original_language: 'en', with_genres: '16|10751', vote_count_gte: 50 })
  })
})
