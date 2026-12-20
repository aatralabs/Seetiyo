// The update jobs of a server on Cloudflare run on GitHub Actions
// (.github/workflows/update.yml): the same jobs the Node server's built-in scheduler runs.
// Cloudflare keeps the time (src/worker/update-times.js, the Node server's timetable too): its Cron Triggers
// call the Worker at 00:00 and 12:00 UTC, and the Worker starts the workflow through GitHub's
// API. GitHub's own schedules are not used: GitHub turns them off in a public repository after 60
// days without a commit, and often starts them late. The owner page's Update now starts the
// workflow the same way.
//
// Settings, on Cloudflare:
//   UPDATES_REPO   the GitHub repository whose workflow runs the updates, as owner/name
//   UPDATES_TOKEN  a GitHub token that may start that workflow (fine-grained, "Actions: read and
//                  write" on that repository alone); a secret
// Without both, the rows are not updated.

import { UPDATE_TIMES, nextUpdateTime, updateTimesText } from './update-times.js'

// The workflow's job for each Cron Trigger: at 00:00 the daily jobs too
export const CRON_JOBS = { '0 0 * * *': 'daily', '0 12 * * *': 'sync' }

const WORKFLOW_FILE = 'update.yml'
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function githubUpdates(env = process.env) {
  const repo = REPO_PATTERN.test(env.UPDATES_REPO || '') ? env.UPDATES_REPO : null
  const token = repo && env.UPDATES_TOKEN ? env.UPDATES_TOKEN : null
  return { repo, token }
}

// Starts the workflow now with the given job (sync, dubs, daily, archive or all).
// { started: true } or { started: false, message, again } (GitHub refused, or could not be
// reached; again: worth trying again in a moment)
export async function startGithubUpdate(job, { env = process.env, fetchImpl = fetch } = {}) {
  const { repo, token } = githubUpdates(env)
  if (!token) return { started: false, message: 'UPDATES_REPO and UPDATES_TOKEN are not both set.' }
  let response
  try {
    response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Seetiyo',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main', inputs: { job } }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    return { started: false, message: `GitHub could not be reached (${error.message}). Try again in a minute.`, again: true }
  }
  if (response.ok) return { started: true }
  const said = await response.json().then((body) => body?.message, () => null)
  const why = response.status === 401 ? 'GitHub did not accept UPDATES_TOKEN: it may have expired.'
    : response.status === 403 ? 'UPDATES_TOKEN may not start workflows in that repository: give it "Actions: read and write".'
      : response.status === 404 ? `GitHub found no ${WORKFLOW_FILE} workflow in ${repo} that the token can see. Check UPDATES_REPO, and that the token covers it.`
        : `GitHub answered ${response.status}.`
  return { started: false, message: said ? `${why} (${said})` : why, again: response.status >= 500 || response.status === 429 }
}

// What a Cron Trigger does: starts the update due at that time, trying again for a few minutes
// while GitHub is out of reach. Throws when it does not start, so the failure shows in
// Cloudflare's list of the Worker's cron runs.
export async function startScheduledUpdate(cron, { env = process.env, fetchImpl = fetch, waitMs = 60_000, tries = 4 } = {}) {
  const job = CRON_JOBS[cron]
  if (!job) throw new Error(`No update is set for the cron "${cron}"`)
  for (let attempt = 1; ; attempt++) {
    const result = await startGithubUpdate(job, { env, fetchImpl })
    if (result.started) return job
    if (!result.again || attempt >= tries) throw new Error(`The ${job} update did not start: ${result.message}`)
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
}

// What the status pages show of the schedule on Cloudflare, in the shape of the built-in
// scheduler's status: the timetable, once UPDATES_REPO and UPDATES_TOKEN let the Worker start
// the jobs
export function githubScheduleStatus(env = process.env, now = new Date()) {
  const every = Object.fromEntries(Object.entries(UPDATE_TIMES).map(([job, spec]) => [job, spec.everyMs]))
  const times = Object.fromEntries(Object.keys(UPDATE_TIMES).map((job) => [job, updateTimesText(job)]))
  if (!githubUpdates(env).token) return { enabled: false, off: 'UPDATES_REPO and UPDATES_TOKEN not set', running: null, next: {}, every, times }
  const next = Object.fromEntries(Object.keys(UPDATE_TIMES).map((job) => [job, nextUpdateTime(job, now)]))
  return { enabled: true, off: null, running: null, next, every, times }
}
