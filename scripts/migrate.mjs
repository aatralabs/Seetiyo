// Usage: npm run db:migrate
import { DATABASE_URL } from './lib/env.mjs'
import { runMigrations } from '../src/db/migrate.js'

try {
  await runMigrations(DATABASE_URL)
} catch (error) {
  console.error('[migrate] Failed:', error.message)
  process.exitCode = 1
}
