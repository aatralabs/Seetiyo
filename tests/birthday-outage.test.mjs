// The birthday lookups when TMDB goes down partway through a run (src/catalog/birthday-sync.js):
// they stop after five failures in a row, at any point, and the rest wait for the next run
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { inArray } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { people } from '../src/db/schema.js'
import { tmdbClient } from '../src/tmdb/service.js'

const IDS = Array.from({ length: 25 }, (_, i) => 997000 + i)

// The people who can be a birthday star, without building a library of films for them
vi.mock('../src/catalog/browse.js', async (original) => ({
  ...(await original()),
  rankedPeople: vi.fn(async ({ language, facet }) => (language === 'ta' && facet === 'cast' ? IDS.map((id) => ({ id })) : [])),
}))
const { syncBirthdays } = await import('../src/catalog/birthday-sync.js')

const cleanup = () => db.delete(people).where(inArray(people.id, IDS))
const birthdays = async () => Object.fromEntries((await db.select({ id: people.id, birthday: people.birthday }).from(people).where(inArray(people.id, IDS))).map((row) => [row.id, row.birthday]))

beforeAll(async () => {
  await cleanup()
  await db.insert(people).values(IDS.map((id) => ({ id, name: `Star ${id}` })))
})
afterAll(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

describe('birthday lookups during a TMDB outage', () => {
  it('a success after four failures starts the count again; five in a row stop the run, and the rest wait', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // asked in id order: 1-10 answer, 11-14 fail, 15 answers, 16-20 fail (TMDB is down from here)
    const asked = []
    vi.spyOn(tmdbClient, 'getPersonBirthday').mockImplementation(async (id) => {
      asked.push(id)
      const n = asked.length
      if (n <= 10 || n === 15) return '1980-01-01'
      throw new Error('TMDB request failed: timed out')
    })
    const result = await syncBirthdays()
    // four failures did not stop it; the fifth in a row did, after the 20th
    expect(asked).toEqual(IDS.slice(0, 20))
    // succeeded and failed both counted: the library step reports the run as partly done
    expect(result).toMatchObject({ succeeded: 11, failed: 9, total: 20 })
    expect(result.errors).toHaveLength(9)

    const after = await birthdays()
    const looked = [...IDS.slice(0, 10), IDS[14]]
    for (const id of IDS) expect(after[id], `person ${id}`).toBe(looked.includes(id) ? '1980-01-01' : null)

    // the next run asks about exactly those left: the nine that failed and the five never asked
    asked.length = 0
    tmdbClient.getPersonBirthday.mockImplementation(async (id) => {
      asked.push(id)
      return '1990-02-02'
    })
    const next = await syncBirthdays()
    expect(asked).toEqual(IDS.filter((id) => !looked.includes(id)))
    expect(next).toMatchObject({ succeeded: 14, failed: 0, total: 14 })
  })
})
