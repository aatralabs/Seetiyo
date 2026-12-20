// Readable database errors and a startup wait for the database.
//
// Drizzle reports a failed query as "Failed query: <the whole SQL> params: ...", with the
// real reason (connection refused, wrong password, ...) in error.cause. These helpers turn
// that into one line a person can act on.

// Where DATABASE_URL points, without the password: "localhost:5432/seetiyo"
export function databaseLocation(connectionString = process.env.DATABASE_URL) {
  try {
    const url = new URL(connectionString)
    return `${url.hostname}:${url.port || 5432}${url.pathname}`
  } catch {
    return 'the database in DATABASE_URL'
  }
}

// A connection lost while it is taken from the pool (a transaction, an update job's lock) says so
// with an 'error' event of its own, and Node ends the process when nobody listens. The pool
// listens only to connections it holds idle, so each one gets a listener for good: the query at
// work, or the next one, fails with the reason, and whoever made it deals with that.
export function surviveLostConnections(pool) {
  pool.on('connect', (client) => client.on('error', () => {}))
  return pool
}

// The underlying PostgreSQL / network error of a (possibly wrapped) error
function rootCause(error) {
  let current = error
  for (let depth = 0; current?.cause && depth < 5; depth++) current = current.cause
  return current
}

// One line saying what went wrong with the database, or null when it is not a database
// connection problem. AggregateError (Node tries IPv4 and IPv6) carries the code too.
export function describeDatabaseError(error, connectionString = process.env.DATABASE_URL) {
  const cause = rootCause(error)
  const code = cause?.code || cause?.errors?.find?.((e) => e?.code)?.code
  const where = databaseLocation(connectionString)
  switch (code) {
    case 'ECONNREFUSED':
      return `Can't reach the database at ${where}: nothing is listening there. Is PostgreSQL running (for Docker: start Docker Desktop, then \`docker start seetiyo-postgres\`)?`
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Can't reach the database at ${where}: that host name does not resolve. Check DATABASE_URL.`
    case 'ETIMEDOUT':
    case 'ECONNRESET':
      return `Can't reach the database at ${where}: the connection timed out. Is the host right and PostgreSQL up?`
    case '28P01':
    case '28000':
      return `The database at ${where} refused the login: check the user name and password in DATABASE_URL.`
    case '3D000':
      return `The database at ${where} does not exist: create it, or fix the name in DATABASE_URL.`
    case '57P03':
      return `The database at ${where} is still starting up.`
    default:
      if (/timeout exceeded when trying to connect|Connection terminated/i.test(cause?.message || '')) {
        return `Can't reach the database at ${where}: the connection timed out. Is PostgreSQL running?`
      }
      return null
  }
}

// An error's message for a log line or a job's error note. A failed query's message is
// "Failed query: <the whole SQL> params: <its values>"; the database's reason (its cause)
// says what went wrong in one line. Any other error keeps its own message.
export function errorMessage(error) {
  const message = String(error?.message || error)
  if (!message.startsWith('Failed query:')) return message
  return error?.cause?.message ? `database: ${error.cause.message}` : 'database query failed'
}

// A short message for any error: the database description when it is one, else the
// underlying message without the SQL that Drizzle puts in front of it
export function shortErrorMessage(error) {
  const described = describeDatabaseError(error)
  if (described) return described
  const cause = rootCause(error)
  if (cause && cause !== error && cause.message) return cause.message
  const message = String(error?.message || error)
  return message.startsWith('Failed query:') ? 'database query failed' : message
}

// Waits until `pool` answers a query. While it does not, logs one clear line per distinct
// problem and retries every `retryMs`. Gives up (throws) only for problems a retry cannot
// fix (wrong password, missing database) or after `timeoutMs` (0 = wait forever).
export async function waitForDatabase(pool, { retryMs = 5000, timeoutMs = 0, log = console } = {}) {
  const started = Date.now()
  let lastMessage = null
  for (;;) {
    try {
      await pool.query('SELECT 1')
      if (lastMessage) log.log(`[db] Connected to ${databaseLocation()}`)
      return
    } catch (error) {
      const message = describeDatabaseError(error) || `Database check failed: ${shortErrorMessage(error)}`
      const cause = rootCause(error)
      const permanent = ['28P01', '28000', '3D000'].includes(cause?.code)
      if (permanent) throw new Error(message, { cause: error })
      if (message !== lastMessage) {
        log.error(`[db] ${message} Retrying every ${Math.round(retryMs / 1000)}s...`)
        lastMessage = message
      }
      if (timeoutMs && Date.now() - started >= timeoutMs) throw new Error(message, { cause: error })
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
}
