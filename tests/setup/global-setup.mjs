// Vitest global setup: builds an isolated test database from the migrations.
// 1. Drops and recreates the test database (it must be named *_test)
// 2. Applies the versioned migrations in drizzle/ — the same path production uses
// 3. Fails if src/db/schema.js and the migrations disagree (run `npm run db:generate`)

import { createRequire } from 'node:module'
import pg from 'pg'
import { TEST_DATABASE_URL, assertTestDatabase, databaseName } from './test-db.mjs'

async function recreateDatabase(url) {
  const name = databaseName(url)
  const maintenanceUrl = new URL(url)
  maintenanceUrl.pathname = '/postgres'
  const maintenance = new pg.Client({ connectionString: maintenanceUrl.toString() })
  await maintenance.connect()
  try {
    const quoted = `"${name.replace(/"/g, '""')}"`
    await maintenance.query(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`)
    await maintenance.query(`CREATE DATABASE ${quoted}`)
  } finally {
    await maintenance.end()
  }
}

export default async function setup() {
  assertTestDatabase(TEST_DATABASE_URL)
  process.env.DATABASE_URL = TEST_DATABASE_URL

  await recreateDatabase(TEST_DATABASE_URL)

  // Imported after DATABASE_URL is set: src/db/index.js reads it at import time
  const { runMigrations } = await import('../../src/db/migrate.js')
  await runMigrations(TEST_DATABASE_URL, { log: () => {} })

  // drizzle-kit's ESM build uses dynamic require(), which fails under Vite; load the CJS build
  const { pushSchema } = createRequire(import.meta.url)('drizzle-kit/api')
  const schema = await import('../../src/db/schema.js')
  const { db, pool } = await import('../../src/db/index.js')

  try {
    const drift = await pushSchema(schema, db)
    if (drift.statementsToExecute.length > 0) {
      throw new Error(
        'src/db/schema.js and drizzle/ migrations are out of sync. Run `npm run db:generate`.\n' +
        drift.statementsToExecute.join('\n')
      )
    }
  } finally {
    await pool.end()
  }
}
