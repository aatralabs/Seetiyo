// Test database configuration — shared by vitest.config.js and the global setup.
// Tests delete rows from titles, language_classifications and catalog_results,
// so they must never run against the development database.

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/seetiyo_test'

export function databaseName(url) {
  return new URL(url).pathname.replace(/^\//, '')
}

export function assertTestDatabase(url) {
  const name = databaseName(url || '')
  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against database "${name}": tests delete data. ` +
      'Point TEST_DATABASE_URL at a database whose name ends in "_test".'
    )
  }
}
