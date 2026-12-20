// Limits counted in the database (attempt_counts), shared by every copy of the server: wrong
// edit codes, edit codes that find no link, wrong owner codes and new saved links. On
// Cloudflare many copies answer at once, and a count kept in memory (rate-limit.js) would
// count inside one copy only, so a guesser would get ten tries from each.
// The same as createRateLimiter, but take(), exhausted() and reset() return promises.
//
// A guess is counted before it is checked (take), and given back when it was right (giveBack):
// counting only wrong guesses, after checking them, would let a burst of guesses sent at once
// all pass before any of them was counted.
//
// No network address or link id is stored: a key such as "ownerCode:203.0.113.7" is kept as
// "ownerCode:" and a hash of the rest keyed with the server's secret, which cannot be turned
// back into the address (an unkeyed hash of an IPv4 address could, by trying them all).

import { createHmac } from 'node:crypto'
import { sql, like, lt } from 'drizzle-orm'
import { db } from '../db/index.js'
import { attemptCounts } from '../db/schema.js'
import { background } from '../runtime.js'
import { getConfigSecret } from '../config/secret.js'

// "name:rest" -> "name:<hash of rest>"
export async function storedKey(key) {
  const split = key.indexOf(':')
  const name = split < 0 ? '' : key.slice(0, split)
  const rest = split < 0 ? key : key.slice(split + 1)
  const hash = createHmac('sha256', await getConfigSecret()).update(`attempts:${rest}`).digest('base64url').slice(0, 32)
  return `${name}:${hash}`
}

// Counts whose hour is up are deleted now and then, without holding up a request
const SWEEP_EVERY_MS = 60 * 60_000
let lastSweep = 0
function sweep() {
  const now = Date.now()
  if (now - lastSweep < SWEEP_EVERY_MS) return
  lastSweep = now
  background(db.delete(attemptCounts).where(lt(attemptCounts.reset_at, sql`now()`))
    .catch((error) => console.warn(`[limits] could not delete old counts: ${error.message}`)))
}

const secondsLeft = (seconds) => Math.max(1, Math.ceil(Number(seconds)))

export function createSharedRateLimiter({ name, limit, windowMs }) {
  const window = sql`make_interval(secs => ${windowMs / 1000})`
  return {
    name,
    limit,

    // Records one hit, starting a new hour when the last one is up: { allowed, retryAfterSec }
    async take(key) {
      sweep()
      key = await storedKey(key)
      const { rows } = await db.execute(sql`
        INSERT INTO ${attemptCounts} (key, count, reset_at) VALUES (${key}, 1, now() + ${window})
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN ${attemptCounts.reset_at} <= now() THEN 1 ELSE ${attemptCounts.count} + 1 END,
          reset_at = CASE WHEN ${attemptCounts.reset_at} <= now() THEN now() + ${window} ELSE ${attemptCounts.reset_at} END
        RETURNING count, extract(epoch FROM reset_at - now()) AS seconds`)
      const [row] = rows
      return { allowed: row.count <= limit, retryAfterSec: secondsLeft(row.seconds) }
    },

    // Gives back a hit that take() counted (the guess was right, or no guess at all)
    async giveBack(key) {
      key = await storedKey(key)
      await db.execute(sql`
        UPDATE ${attemptCounts} SET count = greatest(${attemptCounts.count} - 1, 0)
        WHERE key = ${key} AND reset_at > now()`)
    },

    // Seconds to wait when the key's hits are used up, without recording one; else 0
    async exhausted(key) {
      key = await storedKey(key)
      const { rows } = await db.execute(sql`
        SELECT extract(epoch FROM reset_at - now()) AS seconds FROM ${attemptCounts}
        WHERE key = ${key} AND reset_at > now() AND count >= ${limit}`)
      return rows.length ? secondsLeft(rows[0].seconds) : 0
    },

    // Forgets every count of this limit (tests)
    async reset() {
      await db.delete(attemptCounts).where(like(attemptCounts.key, `${name}:%`))
    },
  }
}
