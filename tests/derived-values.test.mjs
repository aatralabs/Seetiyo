// Values worked out from the whole library (src/db/derived.js): one worked out while the
// library changed is given but not kept, in this process or in another one
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db, pool } from '../src/db/index.js'
import { derivedValues } from '../src/db/schema.js'
import { derivedValue, forgetDerived, forgetDerivedValues, keptPart, REVISION_KEY } from '../src/db/derived.js'

const KEY = 'test:derived-race'
const OTHER_KEY = 'test:derived-race-2'
const stored = async () => (await db.select().from(derivedValues).where(eq(derivedValues.key, KEY))).map((row) => row.value.value)
const revision = async () => (await db.select().from(derivedValues).where(eq(derivedValues.key, REVISION_KEY)))[0]?.value ?? 0
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A second process (the GitHub job beside the Worker): its own module copies and connections
let other
let otherDatabase
beforeAll(async () => {
  vi.resetModules()
  other = await import('../src/db/derived.js')
  otherDatabase = await import('../src/db/index.js')
})

afterAll(async () => {
  vi.restoreAllMocks()
  await db.delete(derivedValues).where(inArray(derivedValues.key, [KEY, OTHER_KEY]))
  await otherDatabase.pool.end()
})

describe('a part of a kept value', () => {
  const wanted = sql`(SELECT jsonb_agg(each) FROM jsonb_array_elements(value -> 'value') each WHERE each ->> 'name' = ${'wanted'})`
  const list = [{ name: 'wanted', n: 1 }, ...Array.from({ length: 500 }, (_, n) => ({ name: `other ${n}`, text: 'x'.repeat(100) }))]

  it('is picked in the database: the whole value is not sent', async () => {
    await forgetDerivedValues()
    await derivedValue(KEY, async () => list)
    const asked = vi.spyOn(pool, 'query')
    expect(await keptPart(KEY, wanted)).toEqual([{ name: 'wanted', n: 1 }])
    const answers = await Promise.all(asked.mock.results.map(({ value }) => value))
    asked.mockRestore()
    expect(answers).toHaveLength(1)
    expect(JSON.stringify(answers[0].rows).length).toBeLessThan(500)
  })

  it('is undefined when nothing is kept, or what is kept is from before a rebuild or a day old', async () => {
    await forgetDerivedValues()
    expect(await keptPart(KEY, wanted)).toBeUndefined()
    await derivedValue(KEY, async () => list)
    expect(await keptPart(KEY, wanted)).toHaveLength(1)
    await db.update(derivedValues).set({ updated_at: new Date(Date.now() - 25 * 60 * 60_000) }).where(eq(derivedValues.key, KEY))
    expect(await keptPart(KEY, wanted)).toBeUndefined()
    await db.update(derivedValues).set({ updated_at: new Date() }).where(eq(derivedValues.key, KEY))
    await db.update(derivedValues).set({ value: sql`to_jsonb((${derivedValues.value} #>> '{}')::bigint + 1)` }).where(eq(derivedValues.key, REVISION_KEY))
    expect(await keptPart(KEY, wanted)).toBeUndefined()
  })

  it('reading one sees a rebuild by another process, so what is in memory from before it is not used', async () => {
    await forgetDerivedValues()
    await derivedValue(KEY, async () => ({ n: 'old' }))
    await other.forgetDerivedValues()
    await keptPart(OTHER_KEY, sql`value`)
    expect(await derivedValue(KEY, async () => ({ n: 'new' }))).toEqual({ n: 'new' })
  })
})

describe('derived values', () => {
  it('keeps a value worked out, in memory and in the table', async () => {
    forgetDerived()
    await db.delete(derivedValues).where(eq(derivedValues.key, KEY))
    let builds = 0
    expect(await derivedValue(KEY, async () => ({ n: ++builds }))).toEqual({ n: 1 })
    expect(await derivedValue(KEY, async () => ({ n: ++builds }))).toEqual({ n: 1 })
    expect(await stored()).toEqual([{ n: 1 }])
  })

  it('a working out that fails partway is never kept, in memory or in the table', async () => {
    forgetDerived()
    await db.delete(derivedValues).where(eq(derivedValues.key, KEY))
    const partial = { genres: ['Action'] }
    const failing = async () => {
      partial.genres.push('Drama')
      throw new Error('database: connection lost')
    }
    // two requests at once share the failed working out: both get the error, neither a list
    const [first, second] = await Promise.allSettled([derivedValue(KEY, failing), derivedValue(KEY, failing)])
    expect(first).toMatchObject({ status: 'rejected', reason: { message: 'database: connection lost' } })
    expect(second).toMatchObject({ status: 'rejected', reason: { message: 'database: connection lost' } })
    expect(await stored()).toEqual([])
    // the next request works it out again rather than giving anything left over
    let builds = 0
    expect(await derivedValue(KEY, async () => ({ genres: ['Action', 'Drama', 'Horror'], n: ++builds }))).toEqual({ genres: ['Action', 'Drama', 'Horror'], n: 1 })
    expect(await stored()).toEqual([{ genres: ['Action', 'Drama', 'Horror'], n: 1 }])
  })

  it('a value worked out while the library changed is given, not kept', async () => {
    forgetDerived()
    await db.delete(derivedValues).where(eq(derivedValues.key, KEY))
    // the rows are rebuilt while the value is being worked out
    const value = await derivedValue(KEY, async () => {
      await later(5)
      forgetDerived()
      return { n: 'old' }
    })
    expect(value).toEqual({ n: 'old' })
    expect(await stored()).toEqual([])
    // the next request works it out again, from the library as it is now
    expect(await derivedValue(KEY, async () => ({ n: 'new' }))).toEqual({ n: 'new' })
    expect(await stored()).toEqual([{ n: 'new' }])
  })

  it('forgetting raises the revision every process shares and deletes the values, keeping the revision', async () => {
    await derivedValue(KEY, async () => ({ n: 1 }))
    const before = await revision()
    await forgetDerivedValues()
    expect(await revision()).toBe(before + 1)
    expect(await stored()).toEqual([])
  })

  it('a value another process worked out from the library as it was never overwrites the fresh one', async () => {
    await forgetDerivedValues()
    // the Worker starts working the value out...
    let release
    const slow = new Promise((resolve) => { release = resolve })
    const worker = derivedValue(KEY, async () => { await slow; return { n: 'stale' } })
    await later(20)
    // ...the job rebuilds the rows, forgets every value and works it out again...
    await other.forgetDerivedValues()
    expect(await other.derivedValue(KEY, async () => ({ n: 'fresh' }))).toEqual({ n: 'fresh' })
    // ...and then the Worker's working out ends: given to its request, but not kept
    release()
    expect(await worker).toEqual({ n: 'stale' })
    expect(await stored()).toEqual([{ n: 'fresh' }])
    // the Worker's next request reads the fresh value
    expect(await derivedValue(KEY, async () => ({ n: 'built again' }))).toEqual({ n: 'fresh' })
  })

  it('a request arriving while a working out from before another process’s rebuild is still running gets the fresh value', async () => {
    await forgetDerivedValues()
    let release
    const slow = new Promise((resolve) => { release = resolve })
    const first = derivedValue(KEY, async () => { await slow; return { n: 'stale' } })
    await later(20)
    await other.forgetDerivedValues()
    expect(await other.derivedValue(KEY, async () => ({ n: 'fresh' }))).toEqual({ n: 'fresh' })
    // the old working out is still running: a new request does not join it
    expect(await derivedValue(KEY, async () => ({ n: 'built again' }))).toEqual({ n: 'fresh' })
    release()
    expect(await first).toEqual({ n: 'stale' })
    // and the old one, ending, leaves nothing behind in memory or in the table
    expect(await derivedValue(KEY, async () => ({ n: 'built again' }))).toEqual({ n: 'fresh' })
    expect(await stored()).toEqual([{ n: 'fresh' }])
  })

  it('a request about to join a working out reads the revision afresh, not through a read begun before the rebuild', async () => {
    await forgetDerivedValues()
    await derivedValue(OTHER_KEY, async () => ({ n: 'other' }))
    // a working out under the current revision, still running
    let release
    const slow = new Promise((resolve) => { release = resolve })
    const first = derivedValue(KEY, async () => { await slow; return { n: 'stale' } })
    await later(20)
    // an ordinary revision check (memory 16 seconds old) whose answer is held back
    const execute = db.execute.bind(db)
    let answer
    vi.spyOn(db, 'execute').mockImplementationOnce((query) => {
      // (sent now: Drizzle sends a query only when it is awaited)
      const result = Promise.resolve(execute(query))
      return new Promise((resolve) => { answer = () => resolve(result) })
    })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 16_000)
    const held = derivedValue(OTHER_KEY, async () => ({ n: 'other' }))
    vi.mocked(Date.now).mockRestore()
    await later(20)
    // the other process rebuilds the rows after that read was made
    await other.forgetDerivedValues()
    expect(await other.derivedValue(KEY, async () => ({ n: 'fresh' }))).toEqual({ n: 'fresh' })
    const joining = derivedValue(KEY, async () => ({ n: 'built again' }))
    await later(20)
    answer()
    await held
    await later(20)
    release()
    expect(await joining).toEqual({ n: 'fresh' })
    expect(await first).toEqual({ n: 'stale' })
  })

  it('memory is trusted 15 seconds from when the revision read began, not from when its slow answer came', async () => {
    await forgetDerivedValues()
    expect(await derivedValue(KEY, async () => ({ n: 'before' }))).toEqual({ n: 'before' })
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      // 16 seconds on, a request starts a revision read whose answer takes 10 seconds
      clock += 16_000
      const execute = db.execute.bind(db)
      let answer
      vi.spyOn(db, 'execute').mockImplementationOnce((query) => {
        // (sent now: Drizzle sends a query only when it is awaited)
        const result = Promise.resolve(execute(query))
        return new Promise((resolve) => { answer = () => resolve(result) })
      })
      const slow = derivedValue(KEY, async () => ({ n: 'unused' }))
      await later(20)
      // the other process rebuilds the rows just after that read was made
      await other.forgetDerivedValues()
      await other.derivedValue(KEY, async () => ({ n: 'after' }))
      clock += 10_000
      answer()
      // within 15 seconds of the read's start, memory still answers (the read missed the rebuild)
      expect(await slow).toEqual({ n: 'before' })
      // 15.5 seconds after the read began (5.5 after its answer), the revision is read again
      clock += 5_500
      expect(await derivedValue(KEY, async () => ({ n: 'unused' }))).toEqual({ n: 'after' })
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('a request coming more than 15 seconds after a revision read began does not wait on it, but reads afresh', async () => {
    await forgetDerivedValues()
    expect(await derivedValue(KEY, async () => ({ n: 'before' }))).toEqual({ n: 'before' })
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      // 16 seconds on, a request starts a revision read that hangs
      clock += 16_000
      const execute = db.execute.bind(db)
      let answer
      vi.spyOn(db, 'execute').mockImplementationOnce((query) => {
        // (sent now: Drizzle sends a query only when it is awaited)
        const result = Promise.resolve(execute(query))
        return new Promise((resolve) => { answer = () => resolve(result) })
      })
      const hung = derivedValue(KEY, async () => ({ n: 'unused' }))
      await later(20)
      // the other process rebuilds the rows just after that read was made
      await other.forgetDerivedValues()
      await other.derivedValue(KEY, async () => ({ n: 'after' }))
      // 15.5 seconds after that read began, still unanswered, a new request comes
      clock += 15_500
      expect(await derivedValue(KEY, async () => ({ n: 'unused' }))).toEqual({ n: 'after' })
      // the old read, answered at last, changes nothing
      answer()
      await hung
      expect(await derivedValue(KEY, async () => ({ n: 'unused' }))).toEqual({ n: 'after' })
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('a second request at a cold start, before the first one’s read is answered, shares its working out', async () => {
    await forgetDerivedValues()
    // a new process (a new Worker copy): it has not read the revision yet
    vi.resetModules()
    const fresh = await import('../src/db/derived.js')
    const freshDatabase = await import('../src/db/index.js')
    try {
      const execute = freshDatabase.db.execute.bind(freshDatabase.db)
      let answer
      vi.spyOn(freshDatabase.db, 'execute').mockImplementationOnce((query) => {
        // (sent now: Drizzle sends a query only when it is awaited)
        const result = Promise.resolve(execute(query))
        return new Promise((resolve) => { answer = () => resolve(result) })
      })
      let builds = 0
      const build = async () => { builds++; await later(10); return { n: builds } }
      const first = fresh.derivedValue(KEY, build)
      const second = fresh.derivedValue(KEY, build)
      await later(30)
      answer()
      expect(await Promise.all([first, second])).toEqual([{ n: 1 }, { n: 1 }])
      expect(builds).toBe(1)
    } finally {
      vi.restoreAllMocks()
      await freshDatabase.pool.end()
    }
  })

  it('requests under the same revision still share one working out', async () => {
    await forgetDerivedValues()
    let builds = 0
    let release
    const slow = new Promise((resolve) => { release = resolve })
    const build = async () => { builds++; await slow; return { n: builds } }
    const first = derivedValue(KEY, build)
    await later(20)
    const second = derivedValue(KEY, build)
    await later(20)
    release()
    expect(await Promise.all([first, second])).toEqual([{ n: 1 }, { n: 1 }])
    expect(builds).toBe(1)
  })

  it('a stored value from before the revision was raised is not used', async () => {
    await forgetDerivedValues()
    await derivedValue(KEY, async () => ({ n: 'before' }))
    // a value written under the old revision as the revision was raised (the write raced the raise)
    const [row] = await db.select().from(derivedValues).where(eq(derivedValues.key, KEY))
    await other.forgetDerivedValues()
    forgetDerived()
    await later(5)
    await db.insert(derivedValues).values({ ...row, updated_at: new Date() })
    expect(await derivedValue(KEY, async () => ({ n: 'after' }))).toEqual({ n: 'after' })
  })

  it('memory is checked against the shared revision: another process’s rebuild is seen within 15 seconds', async () => {
    await forgetDerivedValues()
    expect(await derivedValue(KEY, async () => ({ n: 'first' }))).toEqual({ n: 'first' })
    await other.forgetDerivedValues()
    await other.derivedValue(KEY, async () => ({ n: 'second' }))
    // straight after, memory still answers (no read of the table on every request)
    expect(await derivedValue(KEY, async () => ({ n: 'unused' }))).toEqual({ n: 'first' })
    // 15 seconds on, the revision is read again and memory forgotten
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 16_000)
    expect(await derivedValue(KEY, async () => ({ n: 'unused' }))).toEqual({ n: 'second' })
    vi.restoreAllMocks()
  })
})
