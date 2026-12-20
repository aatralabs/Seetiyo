// Readable database errors and the startup wait for the database
import { describe, it, expect, vi } from 'vitest'
import { describeDatabaseError, shortErrorMessage, errorMessage, databaseLocation, waitForDatabase } from '../src/db/health.js'
import { pool } from '../src/db/index.js'

const URL_WITH_PASSWORD = 'postgresql://postgres:secret@localhost:5432/seetiyo'
// Drizzle's wrapper: the whole SQL in the message, the real reason in cause
const drizzleError = (cause) => Object.assign(new Error('Failed query: insert into "catalogs" ... params: ta_latest,...'), { cause })
const quietLog = () => ({ log: vi.fn(), error: vi.fn() })

describe('database errors', () => {
  it('a log line gives a failed query in one line, and leaves other errors as they are', () => {
    expect(errorMessage(drizzleError(new Error('Cannot use a pool after calling end on the pool')))).toBe('database: Cannot use a pool after calling end on the pool')
    expect(errorMessage(drizzleError(undefined))).toBe('database query failed')
    const tmdb = new Error('TMDB request failed after 3 tries', { cause: new Error('fetch failed') })
    expect(errorMessage(tmdb)).toBe('TMDB request failed after 3 tries')
    expect(errorMessage('plain text')).toBe('plain text')
  })

  it('names where the database is, never the password', () => {
    expect(databaseLocation(URL_WITH_PASSWORD)).toBe('localhost:5432/seetiyo')
    expect(databaseLocation('not a url')).toBe('the database in DATABASE_URL')
  })

  it('turns a refused connection behind Drizzle\'s SQL dump into one line', () => {
    const message = describeDatabaseError(drizzleError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), URL_WITH_PASSWORD)
    expect(message).toContain("Can't reach the database at localhost:5432/seetiyo")
    expect(message).toContain('Docker')
    expect(message).not.toContain('secret')
    expect(message).not.toContain('insert into')
  })

  it('reads the code from AggregateError (IPv4 and IPv6 both refused)', () => {
    const aggregate = Object.assign(new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })], ''), {})
    expect(describeDatabaseError(drizzleError(aggregate), URL_WITH_PASSWORD)).toContain("Can't reach")
  })

  it('explains a wrong password and a missing database', () => {
    expect(describeDatabaseError({ code: '28P01' }, URL_WITH_PASSWORD)).toContain('refused the login')
    expect(describeDatabaseError({ code: '3D000' }, URL_WITH_PASSWORD)).toContain('does not exist')
  })

  it('other errors: the real reason, without the SQL', () => {
    expect(describeDatabaseError(new Error('boom'))).toBe(null)
    expect(shortErrorMessage(drizzleError(new Error('column "x" does not exist')))).toBe('column "x" does not exist')
    expect(shortErrorMessage(new Error('Failed query: select 1'))).toBe('database query failed')
    expect(shortErrorMessage(new Error('plain'))).toBe('plain')
  })
})

describe('waiting for the database at startup', () => {
  it('retries until the database answers, saying why once', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    const pool = { query: vi.fn().mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockResolvedValue({}) }
    const log = quietLog()
    await waitForDatabase(pool, { retryMs: 1, log })
    expect(pool.query).toHaveBeenCalledTimes(3)
    expect(log.error).toHaveBeenCalledTimes(1) // same problem twice: logged once
    expect(log.error.mock.calls[0][0]).toContain("Can't reach the database")
    expect(log.log.mock.calls[0][0]).toContain('Connected')
  })

  it('stops at once when retrying cannot help (wrong password)', async () => {
    const pool = { query: vi.fn().mockRejectedValue(Object.assign(new Error('auth'), { code: '28P01' })) }
    await expect(waitForDatabase(pool, { retryMs: 1, log: quietLog() })).rejects.toThrow('refused the login')
    expect(pool.query).toHaveBeenCalledTimes(1)
  })

  it('gives up after the timeout when one is set', async () => {
    const pool = { query: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })) }
    await expect(waitForDatabase(pool, { retryMs: 1, timeoutMs: 5, log: quietLog() })).rejects.toThrow("Can't reach")
  })

  it('logs nothing when the database is up', async () => {
    const log = quietLog()
    await waitForDatabase({ query: vi.fn().mockResolvedValue({}) }, { log })
    expect(log.error).not.toHaveBeenCalled()
    expect(log.log).not.toHaveBeenCalled()
  })
})

describe('a connection lost while it is in use', () => {
  it('fails its query and nothing else: the server goes on', async () => {
    const lost = []
    const onLost = (error) => lost.push(error)
    process.on('uncaughtException', onLost)
    try {
      // as a transaction or an update job holds one
      const client = await pool.connect()
      const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid')
      const ended = new Promise((resolve) => client.once('end', resolve))
      await pool.query('SELECT pg_terminate_backend($1)', [pid])
      await ended
      await expect(client.query('SELECT 1')).rejects.toThrow()
      client.release(true)
      expect((await pool.query('SELECT 1 AS one')).rows[0].one).toBe(1)
      expect(lost).toEqual([])
    } finally {
      process.off('uncaughtException', onLost)
    }
  })
})
