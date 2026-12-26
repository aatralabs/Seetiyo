// The answer to "Is it in Tamil?" for one title (src/language/tamil-answer.js): the same evidence
// and the same rules as its details page in the apps
import { describe, it, expect } from 'vitest'
import { tamilAnswer } from '../src/language/tamil-answer.js'

const film = (more = {}) => ({ media_type: 'movie', tmdb_language: 'en', is_adult: false, release_date: '2020-01-01', ...more })
const series = (more = {}) => film({ media_type: 'tv', ...more })
const answer = (title, signals, score = 0.98) => tamilAnswer(title, signals ? { score, signals } : null, { movie: 0.9, tv: 0.9 })

describe('is it in Tamil', () => {
  it('a Tamil original is, whatever else is known', () => {
    expect(answer(film({ tmdb_language: 'ta' }), null)).toMatchObject({ kind: 'tamil', reasons: ['Made in Tamil.'] })
  })

  it('yes when something states the dub, with everything that does, where to hear it first', () => {
    expect(answer(film(), { listed_dub: true, audio_tamil: 'Netflix', stated_dub: 'DubDB', wikipedia_tamil_dub: true, tamil_release: true })).toEqual({
      kind: 'yes',
      reasons: ['Tamil audio on Netflix in India.', 'Named in a public list of Tamil dubs.', 'Stated by DubDB.', 'Its Wikipedia article says so.', 'It has a Tamil release on TMDB.'],
    })
    expect(answer(film(), { owner_dub: true }, 1)).toEqual({ kind: 'yes', reasons: ['Checked by hand.'] })
  })

  it('probably, never yes, when only the estimate says so', () => {
    const found = answer(series(), { media_type: 'tv', original_language: 'ja', genres: ['Animation'], first_air_year: 2021 }, 0.92)
    expect(found.kind).toBe('likely')
    expect(found.reasons[0]).toMatch(/^Our estimate: \d+%\.$/)
    expect(found.reasons.join(' ')).toContain('What speaks for it: ')
  })

  it('probably, too, when TMDB only has a Tamil description or names Tamil among its languages: neither says there is a dub', () => {
    for (const [signals, sign] of [[{ tamil_overview: true }, 'a Tamil description on TMDB'], [{ spoken_tamil: true }, 'Tamil among its languages on TMDB']]) {
      expect(answer(film(), signals)).toEqual({ kind: 'likely', reasons: [`It has ${sign}, as many dubbed titles do.`] })
    }
  })

  it('says when the Tamil version is another film', () => {
    expect(answer(film({ tmdb_language: 'te' }), { original_language: 'te', listed_dub: true, tamil_remake: { tmdb_id: 77, title: 'Ghilli' } }, 0)).toEqual({ kind: 'remade', reasons: ['The Tamil version is another film: Ghilli.'], remake: { tmdb_id: 77, title: 'Ghilli' } })
  })

  it('no only when a person checked it; else that nothing we know of says so, and why', () => {
    expect(answer(film(), { owner_dub: false, listed_dub: true }, 0)).toEqual({ kind: 'no', reasons: ['Checked by hand: it has no Tamil dub.'] })
    expect(answer(film(), { original_language: 'en', genres: ['Drama'] }, 0.1)).toEqual({ kind: 'unknown', reasons: ['None of our sources names a Tamil dub of it. That is no proof that there is none.'] })
    expect(answer(series(), { media_type: 'tv', original_language: 'ja', genres: ['Animation'], audio_without_tamil: true }, 0.3).reasons).toEqual(['It streams in India without Tamil audio.', 'None of our sources names a Tamil dub of it. That is no proof that there is none.'])
    expect(answer(series(), { media_type: 'tv', original_language: 'en', genres: ['Drama'], no_tamil_audio: 'AniLumi' }, 0.3).reasons[0]).toBe('AniLumi lists its audio languages, and Tamil is not one of them.')
  })

  it('unchecked is not the same as unknown', () => {
    expect(answer(film(), null)).toEqual({ kind: 'unchecked', reasons: ['We have not checked this one yet.'] })
  })

  it('an adult title gets no answer', () => {
    expect(answer(film({ is_adult: true }), { listed_dub: true })).toBeNull()
    expect(answer(film(), { adult: true, listed_dub: true }, 0)).toBeNull()
  })
})
