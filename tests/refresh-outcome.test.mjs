// A sync whose rows could not be rebuilt is recorded as partial, not completed
import { describe, it, expect, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/index.js'
import { refreshQueue } from '../src/db/schema.js'
import { CatalogEngine } from '../src/catalog/engine.js'
import { SYNC_TASKS, runSync, refreshCatalogs, refreshRowsFromDatabase, DISCOVER_LISTS_NOT_FORGOTTEN } from '../src/worker/tasks.js'
import * as derived from '../src/db/derived.js'

const KIND = 'test_refresh_outcome'

afterEach(async () => {
  vi.restoreAllMocks()
  delete SYNC_TASKS[KIND]
  await db.delete(refreshQueue).where(eq(refreshQueue.kind, KIND))
})

async function lastRun() {
  const [row] = await db.select().from(refreshQueue).where(eq(refreshQueue.kind, KIND))
  return row
}

describe('refresh outcome', () => {
  it('refreshCatalogs returns the catalogs it could not rebuild', async () => {
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockImplementation(async (id) => {
      if (id === 'ta_classics') throw new Error('boom')
      return []
    })
    const replace = vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    expect(await refreshCatalogs(['ta_latest', 'ta_classics'])).toEqual(['ta_classics'])
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('a run whose old Discover lists could not be forgotten is partly done, and says so', async () => {
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockResolvedValue([])
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    vi.spyOn(derived, 'forgetDerivedValues').mockRejectedValue(new Error('connection lost'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await refreshCatalogs(['ta_latest'])).toEqual([DISCOVER_LISTS_NOT_FORGOTTEN])
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => ({ total: 2, succeeded: 2, failed: 0 }) }
    expect(await runSync(KIND)).toBe('partial')
    expect((await lastRun()).error_message).toContain(DISCOVER_LISTS_NOT_FORGOTTEN)
  })

  it('the row rebuild at server start names the rows it could not rebuild, and returns them', async () => {
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockImplementation(async (id) => {
      if (id === 'ta_classics') throw new Error('boom')
      return []
    })
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    vi.spyOn(derived, 'forgetDerivedValues').mockRejectedValue(new Error('connection lost'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await refreshRowsFromDatabase()).toEqual(['ta_classics', DISCOVER_LISTS_NOT_FORGOTTEN])
    const said = errors.mock.calls.map((call) => call.join(' ')).find((line) => line.includes('Rows rebuilt at start'))
    expect(said).toContain(`except: ta_classics, ${DISCOVER_LISTS_NOT_FORGOTTEN}`)
    expect(logs.mock.calls.some((call) => String(call[0]).includes('Rows rebuilt at start'))).toBe(false)
  })

  it('records a sync as partial when rows fail to rebuild, and completed when all succeed', async () => {
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => ({ total: 2, succeeded: 2, failed: 0 }) }
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    const build = vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockImplementation(async (id) => {
      if (id === 'ta_latest') throw new Error('boom')
      return []
    })
    expect(await runSync(KIND)).toBe('partial')
    expect(await lastRun()).toMatchObject({ status: 'partial', error_message: 'rows not rebuilt: ta_latest' })

    build.mockResolvedValue([])
    expect(await runSync(KIND)).toBe('completed')
    expect(await lastRun()).toMatchObject({ status: 'completed', error_message: null })
  })

  it('keeps title failures and row failures in one message', async () => {
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => ({ total: 4, succeeded: 3, failed: 1 }) }
    vi.spyOn(CatalogEngine, 'replaceCatalogResults').mockResolvedValue()
    vi.spyOn(CatalogEngine, 'buildCatalogCandidates').mockImplementation(async (id) => {
      if (id === 'ta_classics') throw new Error('boom')
      return []
    })
    expect(await runSync(KIND)).toBe('partial')
    expect(await lastRun()).toMatchObject({ status: 'partial', error_message: '1/4 titles failed; rows not rebuilt: ta_classics' })
  })

  it('records a thrown sync as failed', async () => {
    SYNC_TASKS[KIND] = { label: 'Test', run: async () => { throw new Error('TMDB down') } }
    expect(await runSync(KIND)).toBe('failed')
    expect(await lastRun()).toMatchObject({ status: 'failed', error_message: 'TMDB down' })
  })
})
