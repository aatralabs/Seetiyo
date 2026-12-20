// What the status pages show (docs/configure.md, "Server status").
//
// /status is for everyone using this server: is it up, how big is the library, when were the
// rows last updated. It shows nothing about anyone's links or settings. Read once a minute
// at most.
//
// /owner is for the person running the server, opened with OWNER_CODE from .env: the setup
// checks, every background job with its errors, how many saved links there are and how many
// are used, and a few actions (update now, delete unused links).
//
// Neither can say the server is down when the whole server is: nothing answers then. A server
// people rely on is also watched from outside (a free monitor on GitHub), and STATUS_PAGE_URL
// names that watcher's page, so people know where to look before they need it.

import { createHash, timingSafeEqual } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { titles, languageClassifications, dubDetections, catalogResults, refreshQueue } from '../db/schema.js'
import { eligibleConditions, streamingRowChoices } from '../catalog/browse.js'
import { DEFAULT_ROW_IDS, LINK_PATTERN } from '../config/user-config.js'
import { savedLinkCounts } from '../config/saved-links.js'
import { TMDBClient, serverTmdbKey } from '../tmdb/client.js'
import { SYNC_TASKS } from '../worker/tasks.js'
import { currentScheduler, schedulerConfig } from '../worker/scheduler.js'
import { jobRunning } from '../worker/job-lock.js'
import { githubUpdates, githubScheduleStatus } from '../worker/github-updates.js'
import { oldestTmdbDataDays } from '../worker/retention.js'
import { REFRESH_AFTER_DAYS, DELETE_AFTER_DAYS } from '../tmdb/storage-limit.js'
import { wikimediaContact } from '../language/wikimedia-agent.js'
import { shortErrorMessage } from '../db/health.js'
import { trustedProxies } from './rate-limit.js'
import { isLocalHost } from './http.js'
import { VERSION } from '../version.js'
import { ON_CLOUDFLARE } from '../runtime.js'
import { TtlCache } from '../helpers.js'

// How a setting is changed here: in .env and a restart, or on Cloudflare as a Worker secret
export const settingHow = (name) => (ON_CLOUDFLARE ? `set ${name} with npx wrangler secret put ${name}` : `put ${name} in .env, then restart`)

const HOUR_MS = 3600000

// The outside status page (STATUS_PAGE_URL): an http(s) address, or null when unset or not one
export function statusPageUrl(value = process.env.STATUS_PAGE_URL) {
  const text = String(value ?? '').trim()
  if (!text || text.length > 300) return null
  try {
    const url = new URL(text)
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

// The background jobs (src/worker/scheduler.js) and what each records in refresh_queue
const SYNC_KINDS = Object.keys(SYNC_TASKS)
export const JOBS = [
  { job: 'sync', label: 'Rows and library', kinds: SYNC_KINDS },
  { job: 'dubs', label: 'Tamil dubs and remakes', kinds: ['dubs', 'remakes'] },
  { job: 'archive', label: 'Older titles', kinds: ['archive'] },
]

// The scheduler of this process; on Cloudflare, GitHub's (src/worker/github-updates.js); or what
// the settings say when there is none (a test)
function scheduleNow() {
  const scheduler = currentScheduler()
  if (scheduler) return scheduler.status()
  if (ON_CLOUDFLARE) return githubScheduleStatus()
  const config = schedulerConfig()
  return { enabled: false, off: 'not running here', running: null, next: {}, every: { sync: config.syncIntervalMs, dubs: config.dubIntervalMs, archive: config.syncIntervalMs }, times: {} }
}

// ============ /status, for everyone ============

const publicCache = new TtlCache(60_000)

// Forgets the figures of /status and the TMDB key checks
export function clearStatusCache() {
  publicCache.clear()
  keyChecks.clear()
}

async function libraryCount(media, audio) {
  const [row] = await db.select({ n: sql`count(*)::int` }).from(titles)
    .leftJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .leftJoin(dubDetections, eq(dubDetections.id, titles.id))
    .where(and(...eligibleConditions({ language: 'ta', media, audio })))
  return row.n
}

// The last update of the rows: when the sync last finished a step, and whether a step failed
async function lastSync() {
  const runs = await db.select({ status: refreshQueue.status, completed_at: refreshQueue.completed_at })
    .from(refreshQueue).where(inArray(refreshQueue.kind, SYNC_KINDS))
  const done = runs.filter((run) => run.completed_at && run.status !== 'failed').map((run) => run.completed_at.getTime())
  return { at: done.length ? new Date(Math.max(...done)) : null, failed: runs.some((run) => run.status === 'failed') }
}

// { state, reason, version, database, library, rows, updated_at, update_failed, updating,
//   next_update, automatic, checked_at }
// state: 'ok'; 'warn' with reason 'failed' (the last update had a failed step), 'late' (no
// update for more than two intervals) or 'never'; 'down' (the database does not answer)
export async function publicStatus() {
  const cached = publicCache.get('status')
  if (cached) return cached
  let value
  try {
    value = await readPublicStatus()
  } catch (error) {
    console.error(`[status] ${shortErrorMessage(error)}`)
    // not kept: the next look may find the database back
    return { state: 'down', reason: 'database', version: VERSION, database: 'down', checked_at: new Date().toISOString() }
  }
  return publicCache.set('status', value)
}

async function readPublicStatus() {
  const [films, series, dubs, services, filled, sync, lockHeld] = await Promise.all([
    libraryCount('m'),
    libraryCount('s'),
    libraryCount('x', 'dubbed'),
    streamingRowChoices().then((choices) => Math.max(0, choices.length - 1)),
    db.selectDistinct({ id: catalogResults.catalog_id }).from(catalogResults).where(inArray(catalogResults.catalog_id, DEFAULT_ROW_IDS)),
    lastSync(),
    jobRunning(),
  ])
  const schedule = scheduleNow()
  const late = sync.at && Date.now() - sync.at.getTime() > 2 * schedule.every.sync + HOUR_MS
  const reason = !sync.at ? 'never' : sync.failed ? 'failed' : late ? 'late' : null
  return {
    state: reason ? 'warn' : 'ok',
    reason,
    version: VERSION,
    database: 'ok',
    library: { films, series, dubs, services },
    rows: { filled: filled.length, total: DEFAULT_ROW_IDS.length },
    updated_at: sync.at?.toISOString() ?? null,
    update_failed: sync.failed,
    updating: Boolean(schedule.running) || lockHeld,
    next_update: schedule.next.sync?.toISOString() ?? null,
    automatic: schedule.enabled,
    checked_at: new Date().toISOString(),
  }
}

// ============ "Check my link" ============

const LINK_IN_TEXT = new RegExp(`(?:^|/)(${LINK_PATTERN})(?=/|$)`)

// The install link in what a person pasted: { link ('s1.…', 'u1.…', or '' for the plain
// link), host and origin (of the server it names, or null) }, or null when it is not one.
// stremio:// links are https links under another name.
export function linkFromText(text) {
  const value = String(text ?? '').trim()
  if (!value || value.length > 7000) return null
  let url = null
  try {
    url = new URL(value.replace(/^stremio:\/\//i, 'https://'))
  } catch { /* the link alone, without the server */ }
  const path = url ? url.pathname : value
  const match = path.match(LINK_IN_TEXT)
  const server = url && /^https?:$/.test(url.protocol) ? { host: url.host, origin: url.origin } : { host: null, origin: null }
  if (match) return { link: match[1], ...server }
  if (server.host && url.pathname === '/manifest.json') return { link: '', ...server }
  return null
}

// ============ /owner, for the person running the server ============

export const OWNER_CODE_MIN = 12

// 'off' (no OWNER_CODE), 'short' (under twelve characters: the page stays shut) or 'on'
export function ownerCodeState(env = process.env) {
  const code = String(env.OWNER_CODE ?? '').trim()
  if (!code) return 'off'
  return code.length < OWNER_CODE_MIN ? 'short' : 'on'
}

const digest = (text) => createHash('sha256').update(String(text)).digest()

export function ownerCodeMatches(input, env = process.env) {
  if (ownerCodeState(env) !== 'on' || typeof input !== 'string' || input.length > 200) return false
  return timingSafeEqual(digest(input.trim()), digest(String(env.OWNER_CODE).trim()))
}

// Whether TMDB takes a key: 'ok', 'refused' or 'unreachable'. Kept ten minutes per key.
const keyChecks = new TtlCache(10 * 60_000, 500) // sha256 of the key -> answer

export async function tmdbKeyCheck(key) {
  const id = digest(key).toString('hex')
  const kept = keyChecks.get(id)
  if (kept) return kept
  let value
  try {
    value = (await TMDBClient.verifyApiKey(key)) ? 'ok' : 'refused'
  } catch {
    // not kept: TMDB may answer the next time
    return 'unreachable'
  }
  return keyChecks.set(id, value)
}

const hours = (ms) => {
  const h = Math.round(ms / HOUR_MS)
  return `${h} hour${h === 1 ? '' : 's'}`
}

// "At 00:00 and 12:00 UTC; Tamil dubs at 00:00 UTC." from the schedule's times, or its intervals
function whenUpdates(schedule) {
  const when = (job) => (schedule.times?.[job] ? `at ${schedule.times[job]}` : `every ${hours(schedule.every[job])}`)
  const rows = when('sync')
  return `${rows[0].toUpperCase()}${rows.slice(1)}; Tamil dubs ${when('dubs')}.`
}

// The setup checks: [{ level: 'ok' | 'warn' | 'info', title, detail }]
// baseUrl: the address install links get (linkBaseUrl in http.js);
// headers: the request's, to see whether it came through a proxy
async function setupChecks({ baseUrl, headers, databaseSize, env = process.env }) {
  const checks = []
  const add = (level, title, detail = '') => checks.push({ level, title, detail })

  add('ok', 'The database answers', `It holds ${databaseSize}.`)

  const key = serverTmdbKey(env.TMDB_API_KEY)
  if (!key) {
    add('warn', 'The server has no TMDB key', `Rows are not updated without one. Get one free from themoviedb.org (Settings, API), and ${settingHow('TMDB_API_KEY')}.`)
  } else {
    const result = await tmdbKeyCheck(key)
    if (result === 'ok') add('ok', 'The server’s TMDB key works')
    else if (result === 'refused') add('warn', 'TMDB refuses the server’s key', `Rows stop updating. Check the key, and ${settingHow('TMDB_API_KEY')}.`)
    else add('warn', 'TMDB could not be reached', 'The server may be offline, or TMDB down for a moment. This page asks again when you refresh it.')
  }

  // TMDB's terms allow keeping its data six months at most; the daily dub run deletes what is
  // older than DELETE_AFTER_DAYS, so a day more means that run is not working
  try {
    const days = await oldestTmdbDataDays()
    const age = `${days} day${days === 1 ? '' : 's'}`
    if (days <= DELETE_AFTER_DAYS + 1) add('ok', `The oldest TMDB data stored is ${age} old`, `TMDB allows six months. The daily dub run fetches titles, dub checks, birthdays and remakes again after ${REFRESH_AFTER_DAYS} days and deletes what is older than ${DELETE_AFTER_DAYS}.`)
    else add('warn', `Some TMDB data stored is ${age} old`, `TMDB allows six months. The daily dub run deletes what is older than ${DELETE_AFTER_DAYS} days: see under Updates whether it fails.`)
  } catch { /* the database line above says whether it answers */ }

  const schedule = scheduleNow()
  if (ON_CLOUDFLARE) {
    const { repo, token } = githubUpdates()
    if (token) add('ok', 'Rows update on GitHub', `${whenUpdates(schedule)} Cloudflare starts the Update workflow of ${repo} on time.`)
    else if (repo) add('warn', 'Rows are not updated', `Cloudflare starts each update on GitHub with a token: ${settingHow('UPDATES_TOKEN')}.`)
    else add('warn', 'Rows are not updated', 'The updates run on GitHub, and Cloudflare starts them. Set UPDATES_REPO and UPDATES_TOKEN (src/worker/github-updates.js says what they are).')
  } else if (schedule.enabled) add('ok', 'Rows update by themselves', whenUpdates(schedule))
  else if (schedule.off === 'SCHEDULER=off') add('info', 'Automatic updates are off (SCHEDULER=off)', 'Run npm run worker from cron, or remove SCHEDULER=off and restart.')
  else if (schedule.off === 'no usable TMDB_API_KEY') add('warn', 'Automatic updates are off', 'They start once the server has a TMDB key.')
  else add('info', 'This process does not run updates')

  let url = null
  try {
    url = new URL(baseUrl)
  } catch { /* checked below */ }
  const local = url && isLocalHost(url.hostname)
  if (url?.protocol === 'https:') add('ok', 'Install links use HTTPS', baseUrl)
  else if (local) add('warn', `Install links use ${baseUrl}`, 'Only apps on this computer can use them. Open the setup page by the computer’s network address, or set PUBLIC_URL.')
  else add('info', 'Install links use http://', 'Apps on your home network can use them. Away from home, and for Stremio’s web app, the server needs an https:// address.')

  const outside = statusPageUrl(env.STATUS_PAGE_URL)
  if (outside) add('ok', 'An outside status page is named', `${outside} (STATUS_PAGE_URL). The addon\u2019s description, the setup page and /status point to it.`)
  else if (String(env.STATUS_PAGE_URL || '').trim()) add('warn', 'STATUS_PAGE_URL is not a web address', 'It must start with https:// or http://. Until it does, nothing points to it.')
  else add('info', 'No outside status page', 'If the whole server stops, /status stops with it. For a server other people use, watch it from outside and set STATUS_PAGE_URL to that page (docs/configure.md).')

  const publicUrl = String(env.PUBLIC_URL || '').trim()
  if (publicUrl) add('ok', 'PUBLIC_URL is set', publicUrl)
  else add('info', 'PUBLIC_URL is not set', `Links use the address the setup page was opened with, or this computer\u2019s network address when that is localhost (${baseUrl}). Set PUBLIC_URL so every link uses one address.`)

  const proxied = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded'].some((name) => headers[name])
  const trusted = trustedProxies(env.TRUST_PROXY) > 0
  if (ON_CLOUDFLARE) add('ok', 'Visitor addresses come from Cloudflare', 'Limits count each visitor by the address Cloudflare gives; TRUST_PROXY is not needed.')
  else if (proxied && !trusted) add('warn', 'A proxy is in front, but TRUST_PROXY is not set', 'Everyone shares one set of limits, and links may get the wrong address. Set TRUST_PROXY=true (or the number of proxies), then restart.')
  else if (proxied) add('ok', 'Behind a proxy, and TRUST_PROXY is set')
  else if (trusted) add('warn', 'TRUST_PROXY is set, but this visit came without a proxy', 'If the server can be reached without the proxy, visitors can fake their address. Let only the proxy reach it.')

  if (wikimediaContact(env.WIKIMEDIA_CONTACT)) add('ok', 'WIKIMEDIA_CONTACT is set')
  else add('warn', 'WIKIMEDIA_CONTACT is not set', 'Wikipedia allows about 10 requests a minute without it and 200 with it, so confirmed dubs and remakes fill in slowly. Set it to a web or email address of yours.')

  if (env.CONFIG_SECRET) add('ok', 'CONFIG_SECRET is set', 'Keep a copy of it somewhere safe: every link depends on it.')
  else add('info', 'The link secret is kept in the database', 'It was made on the first start, and every link depends on it: back up the database, or copy the secret into CONFIG_SECRET (docs/configure.md).')

  if (env.REQUIRE_USER_KEYS === 'true') add('info', 'Everyone brings their own TMDB key', 'REQUIRE_USER_KEYS=true.')
  else add('info', 'People can install without a TMDB key of their own', 'The server’s key serves them. REQUIRE_USER_KEYS=true asks everyone for their own.')

  return checks
}

function formatBytes(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let value = Number(bytes)
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

// Everything the owner page shows:
// { version, node, started_at, checks, schedule: { enabled, off, running, other_process },
//   jobs: [{ job, label, every_ms, times (null for a job run every_ms), next, kinds: [{ kind, status, started_at, completed_at, error }] }],
//   links: { total, week, month, never, unused }, database: { size, bytes } }
export async function ownerStatus({ baseUrl, headers = {}, env = process.env }) {
  const [sizeRows, runs, links, lockHeld] = await Promise.all([
    db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`),
    db.select().from(refreshQueue),
    savedLinkCounts(),
    jobRunning(),
  ])
  const bytes = Number((sizeRows.rows ?? sizeRows)[0].bytes)
  const schedule = scheduleNow()
  const byKind = new Map(runs.map((run) => [run.kind, run]))
  const iso = (date) => date?.toISOString() ?? null
  const jobs = JOBS.map(({ job, label, kinds }) => ({
    job,
    label,
    every_ms: schedule.every[job],
    times: schedule.times?.[job] ?? null,
    next: iso(schedule.next[job]),
    kinds: kinds.map((kind) => {
      const run = byKind.get(kind)
      return { kind, status: run?.status ?? null, started_at: iso(run?.started_at), completed_at: iso(run?.completed_at), error: run?.error_message || null }
    }),
  }))
  return {
    version: VERSION,
    node: process.version,
    started_at: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    checks: await setupChecks({ baseUrl, headers, databaseSize: formatBytes(bytes), env }),
    schedule: { enabled: schedule.enabled, off: schedule.off, running: schedule.running, other_process: lockHeld && !schedule.running },
    jobs,
    links,
    database: { size: formatBytes(bytes), bytes },
  }
}
