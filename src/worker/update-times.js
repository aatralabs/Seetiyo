// When the update jobs run, in UTC: every 12-hour job at 00:00 and 12:00, every daily one at
// 00:00, one after another. Both kinds of server keep this timetable: on Node the built-in
// scheduler (src/worker/scheduler.js), on Cloudflare its Cron Triggers.

const HOUR_MS = 3600000

export const UPDATE_TIMES = {
  sync: { minute: 0, hours: [0, 12], everyMs: 12 * HOUR_MS },
  dubs: { minute: 0, hours: [0], everyMs: 24 * HOUR_MS },
}
UPDATE_TIMES.archive = UPDATE_TIMES.sync

const slot = (now, day, hour, minute) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + day, hour, minute))

// The next time a job is due after `now`
export function nextUpdateTime(job, now = new Date()) {
  const { minute, hours } = UPDATE_TIMES[job]
  for (let day = 0; day <= 1; day++) {
    for (const hour of hours) {
      const at = slot(now, day, hour, minute)
      if (at > now) return at
    }
  }
  return null // not reached: every job runs at least once a day
}

// The last time a job was due, at or before `now`
export function lastUpdateTime(job, now = new Date()) {
  const { minute, hours } = UPDATE_TIMES[job]
  for (let day = 0; day >= -1; day--) {
    for (const hour of [...hours].reverse()) {
      const at = slot(now, day, hour, minute)
      if (at <= now) return at
    }
  }
  return null // not reached
}

// "00:00 and 12:00 UTC"
export function updateTimesText(job) {
  const { minute, hours } = UPDATE_TIMES[job]
  const times = hours.map((hour) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`)
  return `${times.join(' and ')} UTC`
}
