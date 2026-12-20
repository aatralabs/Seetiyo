// The update jobs of a server on Cloudflare, on GitHub Actions (src/worker/github-updates.js),
// started by the Worker's Cron Triggers: the schedule the status pages show, the scheduled start,
// and Update now
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { CRON_JOBS, githubUpdates, githubScheduleStatus, startGithubUpdate, startScheduledUpdate } from '../src/worker/github-updates.js'
import { UPDATE_TIMES, nextUpdateTime, lastUpdateTime, updateTimesText } from '../src/worker/update-times.js'
import { databaseParts } from '../scripts/hide-database.mjs'

const workflow = readFileSync(new URL('../.github/workflows/update.yml', import.meta.url), 'utf8')

// The cron of a timetable entry
const cronOf = ({ minute, hours }) => `${minute} ${hours.join(',')} * * *`
const ENV = { UPDATES_REPO: 'someone/seetiyo', UPDATES_TOKEN: 'github_pat_example' }

describe('the schedule', () => {
  it('runs every job at 00:00 and the 12-hour ones at 12:00', () => {
    expect(CRON_JOBS).toEqual({ '0 0 * * *': 'daily', '0 12 * * *': 'sync' })
    expect(cronOf(UPDATE_TIMES.sync)).toBe('0 0,12 * * *')
    expect(cronOf(UPDATE_TIMES.dubs)).toBe('0 0 * * *')
  })

  it('is kept by the server: the workflow has no clock of its own, and knows every job', () => {
    expect(workflow).not.toMatch(/^\s*schedule:/m)
    expect(workflow).toMatch(/daily\) tasks="sync archive dubs remakes"/)
    expect(workflow).toMatch(/sync\) tasks="sync archive"/)
    // every job the Worker or the owner page may ask for is one the workflow offers and knows
    const options = JSON.parse(/options:\s*(\[[^\]]*\])/.exec(workflow)[1].replace(/(\w+)/g, '"$1"'))
    for (const job of new Set([...Object.values(CRON_JOBS), 'sync', 'dubs', 'archive', 'all'])) {
      expect(options).toContain(job)
      expect(workflow).toMatch(new RegExp(`^\\s+${job}\\) tasks=`, 'm'))
    }
  })

  it('gives the next run of each job', () => {
    const at = (iso) => nextUpdateTime('sync', new Date(iso)).toISOString()
    expect(at('2026-12-10T23:50:00Z')).toBe('2026-12-11T00:00:00.000Z')
    expect(at('2026-12-11T00:00:00Z')).toBe('2026-12-11T12:00:00.000Z')
    expect(at('2026-12-11T12:30:00Z')).toBe('2026-12-12T00:00:00.000Z')
    expect(at('2026-12-31T23:59:00Z')).toBe('2027-01-01T00:00:00.000Z')
    expect(nextUpdateTime('dubs', new Date('2026-12-11T03:00:00Z')).toISOString()).toBe('2026-12-12T00:00:00.000Z')
    expect(nextUpdateTime('archive', new Date('2026-12-11T01:00:00Z')).toISOString()).toBe('2026-12-11T12:00:00.000Z')

    const last = (job, iso) => lastUpdateTime(job, new Date(iso)).toISOString()
    expect(last('sync', '2026-12-11T00:00:00Z')).toBe('2026-12-11T00:00:00.000Z')
    expect(last('sync', '2026-12-11T11:59:00Z')).toBe('2026-12-11T00:00:00.000Z')
    expect(last('sync', '2026-12-11T12:30:00Z')).toBe('2026-12-11T12:00:00.000Z')
    expect(last('dubs', '2026-12-11T23:59:00Z')).toBe('2026-12-11T00:00:00.000Z')
    expect(last('sync', '2027-01-01T00:00:00Z')).toBe('2027-01-01T00:00:00.000Z')
    expect(updateTimesText('sync')).toBe('00:00 and 12:00 UTC')
    expect(updateTimesText('dubs')).toBe('00:00 UTC')
  })

  it('is shown once UPDATES_REPO and UPDATES_TOKEN let the Worker start the jobs', () => {
    expect(githubScheduleStatus({}, new Date('2026-12-11T01:00:00Z'))).toMatchObject({ enabled: false, next: {} })
    expect(githubScheduleStatus({ UPDATES_REPO: 'someone/seetiyo' }, new Date('2026-12-11T01:00:00Z'))).toMatchObject({ enabled: false, next: {} })
    const status = githubScheduleStatus(ENV, new Date('2026-12-11T01:00:00Z'))
    expect(status.enabled).toBe(true)
    expect(status.next.sync.toISOString()).toBe('2026-12-11T12:00:00.000Z')
    expect(status.next.dubs.toISOString()).toBe('2026-12-12T00:00:00.000Z')
    expect(status.every).toEqual({ sync: 12 * 3600000, dubs: 24 * 3600000, archive: 12 * 3600000 })
    expect(status.times).toEqual({ sync: '00:00 and 12:00 UTC', dubs: '00:00 UTC', archive: '00:00 and 12:00 UTC' })
  })
})

describe('the workflow, whose logs everyone can read', () => {
  it('starts by hand or by the server alone, never for a pull request', () => {
    const triggers = /\non:\n([\s\S]*?)\n# One update/.exec(workflow)[1]
    expect(triggers.match(/^ {2}[a-z_]+:/gm)).toEqual(['  workflow_dispatch:'])
  })

  it('gives the secrets to the steps that use them, not to the packages being installed', () => {
    const [before, steps] = workflow.split(/\n {4}steps:\n/)
    expect(before.replace(/^ *#.*$/gm, '')).not.toContain('secrets.')
    const install = steps.split(/\n {6}- /).find((step) => step.includes('npm ci'))
    expect(install).not.toContain('secrets.')
    // the database's parts are hidden before anything connects to it
    expect(steps.indexOf('hide-database.mjs')).toBeGreaterThan(0)
    expect(steps.indexOf('hide-database.mjs')).toBeLessThan(steps.indexOf('migrate.mjs'))
  })

  it('hides the parts of the database address an error may name', () => {
    expect(databaseParts('postgresql://postgres.abcdef:p%40ss%25word@db.example.com:5432/postgres'))
      .toEqual(['db.example.com', 'p%40ss%25word', 'p@ss%word', 'postgres.abcdef', 'abcdef'])
    // a word as common as "postgres" would blank out half the log
    expect(databaseParts('postgresql://postgres:postgres@localhost:5432/seetiyo')).toEqual([])
    expect(databaseParts('not an address')).toEqual([])
    expect(databaseParts(undefined)).toEqual([])
  })
})

describe('the settings', () => {
  it('take a repository as owner/name, and a token only with it', () => {
    expect(githubUpdates(ENV)).toEqual({ repo: 'someone/seetiyo', token: 'github_pat_example' })
    expect(githubUpdates({ UPDATES_REPO: 'https://github.com/someone/seetiyo', UPDATES_TOKEN: 'x' })).toEqual({ repo: null, token: null })
    expect(githubUpdates({ UPDATES_TOKEN: 'x' })).toEqual({ repo: null, token: null })
    expect(githubUpdates({ UPDATES_REPO: 'someone/seetiyo' })).toEqual({ repo: 'someone/seetiyo', token: null })
  })
})

describe('Update now', () => {
  it('starts the workflow on the main branch with the job', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }))
    expect(await startGithubUpdate('sync', { env: ENV, fetchImpl })).toEqual({ started: true })
    const [url, options] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.github.com/repos/someone/seetiyo/actions/workflows/update.yml/dispatches')
    expect(options.method).toBe('POST')
    expect(options.headers.Authorization).toBe('Bearer github_pat_example')
    expect(JSON.parse(options.body)).toEqual({ ref: 'main', inputs: { job: 'sync' } })
  })

  it('says what to fix when GitHub refuses, and asks nothing without a token', async () => {
    const answer = (status, message) => vi.fn(async () => Response.json({ message }, { status }))
    expect((await startGithubUpdate('sync', { env: ENV, fetchImpl: answer(401, 'Bad credentials') })).message).toMatch(/did not accept UPDATES_TOKEN.*Bad credentials/)
    expect((await startGithubUpdate('sync', { env: ENV, fetchImpl: answer(403, 'Resource not accessible') })).message).toMatch(/Actions: read and write/)
    expect((await startGithubUpdate('sync', { env: ENV, fetchImpl: answer(404, 'Not Found') })).message).toMatch(/no update\.yml workflow in someone\/seetiyo/)
    const offline = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND') })
    expect(await startGithubUpdate('sync', { env: ENV, fetchImpl: offline })).toEqual({ started: false, message: expect.stringMatching(/could not be reached/), again: true })
    const unused = vi.fn()
    expect((await startGithubUpdate('sync', { env: { UPDATES_REPO: 'someone/seetiyo' }, fetchImpl: unused })).started).toBe(false)
    expect(unused).not.toHaveBeenCalled()
  })
})

describe('the scheduled start', () => {
  const ok = () => new Response(null, { status: 204 })
  const jobOf = (fetchImpl, call = 0) => JSON.parse(fetchImpl.mock.calls[call][1].body).inputs.job

  it('starts the job due at each Cron Trigger', async () => {
    const fetchImpl = vi.fn(async () => ok())
    expect(await startScheduledUpdate('0 0 * * *', { env: ENV, fetchImpl })).toBe('daily')
    expect(jobOf(fetchImpl)).toBe('daily')
    expect(await startScheduledUpdate('0 12 * * *', { env: ENV, fetchImpl })).toBe('sync')
    expect(jobOf(fetchImpl, 1)).toBe('sync')
    await expect(startScheduledUpdate('5 3 * * *', { env: ENV, fetchImpl })).rejects.toThrow(/No update is set/)
  })

  it('tries again while GitHub is out of reach, and not when GitHub refuses', async () => {
    let calls = 0
    const flaky = vi.fn(async () => (++calls < 3 ? new Response('busy', { status: 503 }) : ok()))
    expect(await startScheduledUpdate('0 12 * * *', { env: ENV, fetchImpl: flaky, waitMs: 1 })).toBe('sync')
    expect(flaky).toHaveBeenCalledTimes(3)

    const down = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND') })
    await expect(startScheduledUpdate('0 12 * * *', { env: ENV, fetchImpl: down, waitMs: 1, tries: 4 })).rejects.toThrow(/sync update did not start: GitHub could not be reached/)
    expect(down).toHaveBeenCalledTimes(4)

    const refused = vi.fn(async () => Response.json({ message: 'Bad credentials' }, { status: 401 }))
    await expect(startScheduledUpdate('0 0 * * *', { env: ENV, fetchImpl: refused, waitMs: 1 })).rejects.toThrow(/daily update did not start: GitHub did not accept UPDATES_TOKEN/)
    expect(refused).toHaveBeenCalledTimes(1)

    const unused = vi.fn()
    await expect(startScheduledUpdate('0 0 * * *', { env: {}, fetchImpl: unused })).rejects.toThrow(/not both set/)
    expect(unused).not.toHaveBeenCalled()
  })
})
