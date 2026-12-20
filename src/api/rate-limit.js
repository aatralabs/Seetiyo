// In-memory fixed-window rate limiting (single process).
// Each server process counts for itself: with several behind a load balancer every limit is
// multiplied by their number, until this is replaced with a shared store.

import { remoteAddress } from '../runtime.js'

export function createRateLimiter({ name, limit, windowMs, maxKeys = 10000 }) {
  const windows = new Map() // key -> { count, resetAt }

  function prune(now) {
    for (const [key, entry] of windows) {
      if (entry.resetAt <= now) windows.delete(key)
    }
    // Still full: evict the oldest keys (Map preserves insertion order)
    while (windows.size >= maxKeys) {
      windows.delete(windows.keys().next().value)
    }
  }

  function current(key, now) {
    const entry = windows.get(key)
    return entry && entry.resetAt > now ? entry : null
  }

  return {
    name,
    limit,

    // Record one hit; returns whether it is allowed
    take(key) {
      const now = Date.now()
      let entry = current(key, now)
      if (!entry) {
        if (windows.size >= maxKeys) prune(now)
        entry = { count: 0, resetAt: now + windowMs }
        windows.set(key, entry)
      }
      entry.count++
      return {
        allowed: entry.count <= limit,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      }
    },

    // Whether the key's hits are used up, without recording one: seconds left to wait, or 0
    exhausted(key) {
      const now = Date.now()
      const entry = current(key, now)
      return entry && entry.count >= limit ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0
    },

    reset() {
      windows.clear()
    },
  }
}

// The request limits are off only in the tests (Vitest sets VITEST): RATE_LIMIT_DISABLED is a
// switch for them, never one a running server obeys
export function rateLimitingDisabled(env = process.env) {
  return env.VITEST === 'true' && env.RATE_LIMIT_DISABLED === 'true'
}

// How many reverse proxies stand in front of the server: TRUST_PROXY=true means one, a
// number means that many (2 for a CDN in front of your own proxy). 0: none, and forwarded
// headers are ignored, since anyone can send them.
export function trustedProxies(value = process.env.TRUST_PROXY) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'true') return 1
  const count = Number(text)
  return Number.isInteger(count) && count > 0 ? Math.min(count, 10) : 0
}

// One key per household, not per device address: an IPv6 customer has a whole /64 to pick
// addresses from, so those count as one. An IPv4 address written as IPv6 is read as IPv4.
export function addressKey(address) {
  const text = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (!text) return 'unknown'
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return mapped[1]
  if (!text.includes(':')) return text
  const [head, tail] = text.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

// Client address used as the rate-limit key.
// Each proxy adds the address it received the request from to the end of X-Forwarded-For;
// whatever the client itself sent stays at the front. So with N trusted proxies the client
// is the Nth entry from the end, and nothing before it can be believed.
export function clientIp(c) {
  const proxies = trustedProxies()
  if (proxies > 0) {
    const chain = (c.req.header('x-forwarded-for') || '').split(',').map((part) => part.trim()).filter(Boolean)
    if (chain.length > 0) return addressKey(chain[Math.max(0, chain.length - proxies)])
  }
  try {
    const address = remoteAddress(c)
    return address ? addressKey(address) : 'unknown' // none: app.request() in tests
  } catch {
    return 'unknown' // no socket
  }
}

export class RateLimitError extends Error {
  constructor(message, retryAfterSec) {
    super(message)
    this.isRateLimited = true
    this.retryAfterSec = retryAfterSec
  }
}

export function tooManyRequests(c, retryAfterSec, message = 'Too many requests from here. Wait a minute and try again.') {
  c.header('Retry-After', String(retryAfterSec))
  return c.json({ error: message }, 429)
}

// Hono middleware limiting requests per client address
export function rateLimit(limiter, message) {
  return async (c, next) => {
    if (rateLimitingDisabled()) return next()
    const { allowed, retryAfterSec } = limiter.take(`${limiter.name}:${clientIp(c)}`)
    if (!allowed) return tooManyRequests(c, retryAfterSec, message)
    return next()
  }
}
