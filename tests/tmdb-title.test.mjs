// The name of a title as TMDB gives it (src/tmdb/client.js)
import { describe, it, expect } from 'vitest'
import { TMDBClient } from '../src/tmdb/client.js'

describe('a title’s name', () => {
  const client = new TMDBClient('key')
  const film = (title, original_title) => client.normalizeMovieData({ id: 1, title, original_title }).title
  const series = (name, original_name) => client.normalizeSeriesData({ id: 1, name, original_name }).name

  it('is the original one when TMDB’s English name is in another script and the original is not', () => {
    // the Telugu film G.O.A.T, "goat" in Hindi in TMDB's English name
    expect(film('बकरी।', 'G.O.A.T')).toBe('G.O.A.T')
    expect(series('बकरी।', 'G.O.A.T')).toBe('G.O.A.T')
  })

  it('is TMDB’s English name otherwise', () => {
    expect(film('Eega', 'ఈగ')).toBe('Eega')
    expect(film('Amélie', 'Le Fabuleux Destin d’Amélie Poulain')).toBe('Amélie')
    expect(film('டே 11', 'டே 11')).toBe('டே 11')
    expect(film('WΔZ', 'WΔZ')).toBe('WΔZ')
    expect(film('1917', '1917')).toBe('1917')
    expect(film('बकरी।', undefined)).toBe('बकरी।')
    expect(series('Dark', 'Dark')).toBe('Dark')
  })
})
