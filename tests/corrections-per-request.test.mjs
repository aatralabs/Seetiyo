// The owner's corrections on Cloudflare (src/db/corrections.js): a request reads them once,
// however many of its steps ask, and the next request reads them anew
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest'
import pg from 'pg'

vi.mock('../src/runtime.js', async (original) => ({ ...(await original()), ON_CLOUDFLARE: true }))

import { databaseOver, db, setDatabase } from '../src/db/index.js'
import { corrections } from '../src/db/schema.js'
import { allCorrections, deleteCorrection, isHidden, saveCorrection } from '../src/db/corrections.js'
import { eq } from 'drizzle-orm'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
let request
const newRequest = () => { request = { pool, db: databaseOver(pool) } }
setDatabase(() => request)
const HIDE = { id: 'hide:movie_tmdb_998101', title_id: 'movie_tmdb_998101', title: 'Hidden' }

beforeEach(newRequest)
afterAll(async () => {
  vi.restoreAllMocks()
  newRequest()
  await db.delete(corrections).where(eq(corrections.id, HIDE.id))
  await pool.end()
})

describe('corrections on Cloudflare', () => {
  it('one request reads them once; another reads them anew', async () => {
    const statements = vi.spyOn(pg.Client.prototype, 'query')
    await Promise.all([isHidden('movie_tmdb_1'), allCorrections()])
    await isHidden('movie_tmdb_2')
    expect(statements).toHaveBeenCalledTimes(1)
    newRequest()
    await isHidden('movie_tmdb_1')
    expect(statements).toHaveBeenCalledTimes(2)
    statements.mockRestore()
  })

  it('a correction made or taken back shows at once in the same request, and in the next', async () => {
    expect(await isHidden(HIDE.title_id)).toBe(false)
    await saveCorrection(HIDE)
    expect(await isHidden(HIDE.title_id)).toBe(true)
    newRequest()
    expect(await isHidden(HIDE.title_id)).toBe(true)
    await deleteCorrection(HIDE.id)
    expect(await isHidden(HIDE.title_id)).toBe(false)
  })

  it('a read that failed is not kept', async () => {
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementationOnce(() => { throw new Error('gone') })
    await expect(isHidden('movie_tmdb_1')).rejects.toThrow()
    expect(await isHidden('movie_tmdb_1')).toBe(false)
    spy.mockRestore()
  })
})
