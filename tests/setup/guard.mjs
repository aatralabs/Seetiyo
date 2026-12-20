// Runs in every test worker before any test file is loaded.
// Last line of defence against a test run wiping the development database.
import pg from 'pg'
import { assertTestDatabase } from './test-db.mjs'

assertTestDatabase(process.env.DATABASE_URL)

// Values another test file worked out from its own titles (src/db/derived.js) are not this
// file's: each file starts without them
const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  await client.query('DELETE FROM derived_values')
} finally {
  await client.end()
}
