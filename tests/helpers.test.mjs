// The small shared helpers (src/helpers.js)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { TtlCache, envInt, searchText, isoDate, isoDateInDays, titleId, paragraphs, slug, tidyName, IMDB_ID_PATTERN } from '../src/helpers.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('TtlCache', () => {
  it('keeps a value for its time, and a set may give its own time', () => {
    vi.useFakeTimers()
    const cache = new TtlCache(1000)
    expect(cache.set('a', null)).toBeNull()
    cache.set('b', 'short', 100)
    expect(cache.get('a')).toBeNull() // null is a kept value, not a miss
    vi.advanceTimersByTime(150)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBeNull()
    vi.advanceTimersByTime(900)
    expect(cache.get('a')).toBeUndefined()
  })

  it('drops the oldest past its size', () => {
    const cache = new TtlCache(60_000, 2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 3) // set again: now the newest
    cache.set('c', 4)
    expect([cache.get('a'), cache.get('b'), cache.get('c'), cache.size]).toEqual([3, undefined, 4, 2])
    cache.delete('a')
    cache.clear()
    expect(cache.size).toBe(0)
  })
})

describe('small helpers', () => {
  it('searchText leaves out hidden control characters', () => {
    expect(searchText(' \u0000vi\u0000jay\r\n')).toBe('vi jay')
    expect(searchText('விஜய்')).toBe('விஜய்')
    expect(searchText(null)).toBe('')
  })

  it('envInt holds a number between its limits', () => {
    vi.stubEnv('SEETIYO_TEST_INT', '900')
    expect(envInt('SEETIYO_TEST_INT', 5, 1, 100)).toBe(100)
    vi.stubEnv('SEETIYO_TEST_INT', 'lots')
    expect(envInt('SEETIYO_TEST_INT', 5, 1, 100)).toBe(5)
    vi.stubEnv('SEETIYO_TEST_INT', '0')
    expect(envInt('SEETIYO_TEST_INT', 5, 0, 100)).toBe(0)
  })

  it('dates, ids, paragraphs and the IMDb id pattern', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T20:00:00Z'))
    expect(isoDate()).toBe('2026-12-12')
    expect(isoDateInDays(-12)).toBe('2026-11-30')
    expect(isoDateInDays(20)).toBe('2027-01-01')
    expect(titleId('tv', 42)).toBe('tv_tmdb_42')
    expect(paragraphs(null, 'one', '', 'two')).toBe('one\n\ntwo')
    expect(paragraphs(null, undefined)).toBeUndefined()
    expect(['tt0111161', 'tt', 'tmdb:1', 'xtt1'].map((id) => IMDB_ID_PATTERN.test(id))).toEqual([true, false, false, false])
  })

  it('slugs and tidied names', () => {
    expect(['Sci-Fi & Fantasy', 'Science Fiction', ' 90s! '].map(slug)).toEqual(['sci-fi-fantasy', 'science-fiction', '90s'])
    expect(tidyName('  My\tfamily\u0007 \n row ', 60)).toBe('My family row')
    expect(tidyName('தமிழ் படங்கள்', 4)).toBe('தமிழ')
    expect(tidyName(' \n ', 60)).toBeNull()
  })
})
