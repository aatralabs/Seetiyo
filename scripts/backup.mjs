// Backs up what the server cannot get back from TMDB or Wikipedia: the saved links
// (saved_links), the owner's corrections (corrections) and the server's own settings (app_settings,
// which holds the link secret when CONFIG_SECRET is not set). Everything else is filled in again
// by the update jobs.
//
// Usage:
//   npm run db:backup                         writes backups/seetiyo-<date>.json (a second one
//                                             the same day is seetiyo-<date>-2.json, and so on)
//   npm run db:restore -- <file>              puts the links, corrections and settings back
// Another database: node --env-file=.env.other scripts/backup.mjs [restore <file>]
//
// The file holds the links' settings sealed with the link secret, and the edit codes only as
// hashes. Keep it as safely as the secret itself: with CONFIG_SECRET unset, the secret is in
// the file too. A restore adds the links and corrections the database lacks and keeps the ones it
// has, and puts the settings back as they were, so a new database reads the old links. The next
// Tamil dub run puts the corrections into the library.
import './lib/env.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import pg from 'pg'
import { surviveLostConnections } from '../src/db/health.js'

const FORMAT = 'seetiyo-backup'
const LINK_COLUMNS = ['id', 'collections_id', 'settings', 'edit_hash', 'code_key', 'created_at', 'updated_at', 'used_on']
const CORRECTION_COLUMNS = ['id', 'title_id', 'value', 'title', 'made_at']

// Dates stay as written (pg would turn a date into a time in this computer's zone)
pg.types.setTypeParser(pg.types.builtins.DATE, (text) => text)
const pool = surviveLostConnections(new pg.Pool({ connectionString: process.env.DATABASE_URL }))

// Writes a new file and never over another: the local database and the public one may both be
// backed up on one day. Returns its name.
function writeNewFile(day, text) {
  for (let n = 1; ; n++) {
    const name = `seetiyo-${day}${n > 1 ? `-${n}` : ''}.json`
    try {
      writeFileSync(new URL(`../backups/${name}`, import.meta.url), text, { mode: 0o600, flag: 'wx' })
      return name
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
}

async function backup() {
  const links = (await pool.query(`SELECT ${LINK_COLUMNS.join(', ')} FROM saved_links ORDER BY created_at, id`)).rows
  // A database not yet updated to this version has no corrections
  const [{ made }] = (await pool.query("SELECT to_regclass('corrections') IS NOT NULL AS made")).rows
  const corrections = made ? (await pool.query(`SELECT ${CORRECTION_COLUMNS.join(', ')} FROM corrections ORDER BY made_at, id`)).rows : []
  // Without the day the record of dubs began: it belongs to this library, and in a new one every
  // dub would be written down as news
  const settings = (await pool.query("SELECT key, value, created_at FROM app_settings WHERE key <> 'dub_changes_since' ORDER BY key")).rows
  const day = new Date().toISOString().slice(0, 10)
  mkdirSync(new URL('../backups/', import.meta.url), { recursive: true })
  const name = writeNewFile(day, JSON.stringify({ format: FORMAT, version: 1, made_at: new Date().toISOString(), saved_links: links, corrections, app_settings: settings }, null, 1))
  console.log(`[backup] ${links.length} saved links, ${corrections.length} corrections and ${settings.length} settings written to backups/${name}`)
}

// Adds the rows the table lacks. Returns how many those were.
async function addRows(client, table, columns, rows) {
  let added = 0
  for (const row of rows) {
    const result = await client.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT DO NOTHING`,
      columns.map((column) => row[column] ?? null))
    added += result.rowCount
  }
  return added
}

async function restore(path) {
  if (!path) throw new Error('Name the backup file: npm run db:restore -- backups/seetiyo-<date>.json')
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (data.format !== FORMAT || data.version !== 1) throw new Error(`${path} is not a Seetiyo backup`)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const added = await addRows(client, 'saved_links', LINK_COLUMNS, data.saved_links)
    // a backup made before there were corrections has none
    const corrected = await addRows(client, 'corrections', CORRECTION_COLUMNS, data.corrections ?? [])
    for (const setting of data.app_settings) {
      await client.query(`INSERT INTO app_settings (key, value, created_at) VALUES ($1, $2, $3)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`, [setting.key, setting.value, setting.created_at])
    }
    await client.query('COMMIT')
    console.log(`[restore] ${added} saved links added (${data.saved_links.length - added} were there already), ${corrected} corrections added, ${data.app_settings.length} settings put back, from a backup made ${data.made_at}`)
    if (data.app_settings.length) console.log('[restore] Restart the server, so it reads the settings put back.')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {}) // the connection may be what failed
    throw error
  } finally {
    client.release()
  }
}

try {
  const [mode, path] = process.argv.slice(2)
  if (mode === 'restore') await restore(path)
  else if (!mode) await backup()
  else throw new Error(`Unknown command "${mode}": run it with nothing to back up, or with restore <file>`)
} catch (error) {
  console.error(`[backup] ${error.message}`)
  process.exitCode = 1
} finally {
  await pool.end()
}
