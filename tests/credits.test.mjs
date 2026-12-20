// Cast and crew on details pages (TMDB credits → Stremio cast/director/writer + Nuvio's app_extras)
import { describe, it, expect } from 'vitest'
import { normalizeCredits, normalizeDetailsExtras } from '../src/tmdb/client.js'
import { applyCredits, applyDetailsExtras } from '../src/catalog/engine.js'

describe('cast and crew', () => {
  it('reads movie credits: billing order, photos, directors and writers', () => {
    const credits = normalizeCredits({
      cast: [
        { name: 'Second', character: 'B', order: 1, profile_path: null },
        { name: 'Lead', character: 'A', order: 0, profile_path: '/lead.jpg' },
      ],
      crew: [
        { name: 'Dir', job: 'Director', profile_path: '/dir.jpg' },
        { name: 'Pen', job: 'Screenplay' },
        { name: 'Pen', job: 'Story' },
        { name: 'Cam', job: 'Director of Photography' },
      ],
    })
    expect(credits.cast).toEqual([
      { name: 'Lead', character: 'A', photo: 'https://image.tmdb.org/t/p/w185/lead.jpg' },
      { name: 'Second', character: 'B', photo: null },
    ])
    expect(credits.directors).toEqual([{ name: 'Dir', photo: 'https://image.tmdb.org/t/p/w185/dir.jpg' }])
    expect(credits.writers).toEqual([{ name: 'Pen', photo: null }])
  })

  it('reads series aggregate credits: roles, jobs, most episodes first', () => {
    const credits = normalizeCredits({
      cast: [{ name: 'Host', order: 0, roles: [{ character: 'Himself', episode_count: 90 }] }],
      crew: [
        { name: 'Rare', jobs: [{ job: 'Director', episode_count: 2 }], total_episode_count: 2 },
        { name: 'Main', jobs: [{ job: 'Director', episode_count: 80 }], total_episode_count: 80 },
      ],
    })
    expect(credits.cast).toEqual([{ name: 'Host', character: 'Himself', photo: null }])
    expect(credits.directors.map((p) => p.name)).toEqual(['Main', 'Rare'])
  })

  it('puts names in cast/director/writer and people with photos in app_extras', () => {
    const meta = applyCredits({ id: 'tt1' }, {
      cast: [{ name: 'Lead', character: 'A', photo: 'p.jpg' }], directors: [{ name: 'Dir', photo: null }], writers: [],
    })
    expect(meta.cast).toEqual(['Lead'])
    expect(meta.director).toEqual(['Dir'])
    expect(meta.writer).toBeUndefined()
    expect(meta.app_extras.cast[0]).toEqual({ name: 'Lead', character: 'A', photo: 'p.jpg' })
    expect(meta.links).toEqual([
      { name: 'Lead', category: 'Cast', url: 'stremio:///search?search=Lead' },
      { name: 'Dir', category: 'Directors', url: 'stremio:///search?search=Dir' },
    ])
    expect(applyCredits({ id: 'tt2' }, null)).toEqual({ id: 'tt2' })
    expect(applyCredits({ id: 'tt3' }, { cast: [], directors: [], writers: [] })).toEqual({ id: 'tt3' })
  })
})

describe('details page extras', () => {
  const movie = {
    runtime: 163, status: 'Released', original_language: 'ta', homepage: 'https://leo.example',
    spoken_languages: [{ iso_639_1: 'ta', english_name: 'Tamil' }, { iso_639_1: 'en', english_name: 'English' }],
    production_countries: [{ iso_3166_1: 'IN', name: 'India' }],
    release_dates: { results: [
      { iso_3166_1: 'US', release_dates: [{ type: 3, certification: 'R' }] },
      { iso_3166_1: 'IN', release_dates: [{ type: 4, certification: '' }, { type: 3, certification: 'UA' }] },
    ] },
    videos: { results: [
      { site: 'YouTube', key: 'teaser1', type: 'Teaser', official: true, iso_639_1: 'ta' },
      { site: 'Vimeo', key: 'x', type: 'Trailer' },
      { site: 'YouTube', key: 'enTrailer', type: 'Trailer', official: true, iso_639_1: 'en', name: 'English Trailer' },
      { site: 'YouTube', key: 'taTrailer', type: 'Trailer', official: true, iso_639_1: 'ta', name: 'Tamil Trailer' },
      { site: 'YouTube', key: 'clip', type: 'Clip' },
    ] },
    credits: { cast: [{ name: 'Vijay', character: 'Parthiban', order: 0 }], crew: [{ name: 'Lokesh', job: 'Director' }] },
  }

  it('reads runtime, status, country, language, Indian age rating, trailers and people', () => {
    const extras = normalizeDetailsExtras(movie, 'movie')
    expect(extras).toMatchObject({ runtime: '163 min', status: 'Released', country: 'India', language: 'Tamil', ageRating: 'UA', website: 'https://leo.example' })
    expect(extras.trailers.map((t) => t.key)).toEqual(['taTrailer', 'enTrailer', 'teaser1'])
    expect(extras.credits.cast[0].name).toBe('Vijay')
  })

  it('series: episode runtime, origin country names, content rating, aggregate credits', () => {
    const extras = normalizeDetailsExtras({
      episode_run_time: [], last_episode_to_air: { runtime: 45 }, status: 'Returning Series', original_language: 'ta',
      origin_country: ['IN'], content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] },
      aggregate_credits: { cast: [{ name: 'Host', roles: [{ character: 'Self' }] }] },
    }, 'tv')
    expect(extras).toMatchObject({ runtime: '45 min', status: 'Returning Series', country: 'India', language: 'Tamil', ageRating: 'TV-14', trailers: [], website: null })
    expect(extras.credits.cast[0].character).toBe('Self')
  })

  it('missing data gives no fields, not empty ones', () => {
    const meta = applyDetailsExtras({ id: 'tt1', name: 'X' }, normalizeDetailsExtras({}, 'movie'))
    expect(meta).toEqual({ id: 'tt1', name: 'X' })
    expect(applyDetailsExtras({ id: 'tt2' }, null)).toEqual({ id: 'tt2' })
  })

  it('writes the fields Nuvio reads: trailers, ageRating, app_extras.certification', () => {
    const meta = applyDetailsExtras({ id: 'tt3' }, normalizeDetailsExtras(movie, 'movie'))
    expect(meta.trailers[0]).toEqual({ source: 'taTrailer', type: 'Trailer', name: 'Tamil Trailer', site: 'YouTube', official: true })
    expect(meta.trailerStreams[0]).toEqual({ ytId: 'taTrailer', title: 'Tamil Trailer' })
    expect(meta.ageRating).toBe('UA')
    expect(meta.app_extras.certification).toBe('UA')
    expect(meta.app_extras.cast[0].name).toBe('Vijay')
    expect(meta.runtime).toBe('163 min')
  })
})
