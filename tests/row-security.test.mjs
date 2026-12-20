// Every table has row-level security, in the code and in a database built from the migrations:
// Supabase offers each table through its own web API, and one without it would be open there
import { describe, it, expect } from 'vitest'
import { sql } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import * as schema from '../src/db/schema.js'
import { db } from '../src/db/index.js'

const tables = Object.values(schema).filter((value) => value instanceof PgTable).map((table) => getTableConfig(table))

describe('row-level security', () => {
  it('is declared for every table in src/db/schema.js', () => {
    expect(tables.length).toBeGreaterThanOrEqual(20)
    expect(tables.filter((table) => !table.enableRLS).map((table) => table.name)).toEqual([])
  })

  it('is on for every table the migrations build', async () => {
    const result = await db.execute(sql`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`)
    expect((result.rows ?? result).map((row) => row.relname)).toEqual([])
  })
})

describe('database functions', () => {
  it('search_fold() runs with no search path, so no other schema can stand in for what it calls', async () => {
    const result = await db.execute(sql`SELECT p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'search_fold'`)
    expect((result.rows ?? result)[0].proconfig).toEqual(['search_path=""'])
    const folded = await db.execute(sql`SELECT search_fold('Bāhubali: The Beginning') AS key`)
    expect((folded.rows ?? folded)[0].key).toBe('bahubalithebeginning')
  })
})
