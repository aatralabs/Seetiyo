// Asking TMDB for a request beyond what the database holds: whether it may, and the limits each
// lookup takes from (a search that also asks TMDB, a title new to us)
// @ts-nocheck

import { keyFingerprint } from '../config/user-config.js'
import { tmdbClient } from '../tmdb/service.js'
import { rateLimiters, requireUserKeys } from './http.js'
import { clientIp, rateLimitingDisabled } from './rate-limit.js'
import { countUsage } from './usage.js'

// Whether a request may ask TMDB: with the person's own key, or with the server's where the
// server answers keyless requests beyond its database (not with REQUIRE_USER_KEYS=true)
export function mayAskTmdb(userKey) {
  return Boolean(userKey) || (!requireUserKeys() && Boolean(tmdbClient.serverApiKey))
}

// Takes one TMDB lookup of a kind ('searchFallback', 'metaFill') from the limits that apply:
// the person's key's own, or this address's and the whole server's. The refusal
// ({ retryAfterSec }) of the first limit that is used up, or null.
export function takeTmdbLookup(c, userKey, kind) {
  if (!rateLimitingDisabled()) {
    const limits = userKey
      ? [[rateLimiters[`${kind}User`], `${kind}User:${keyFingerprint(userKey)}`]]
      : [[rateLimiters[kind], `${kind}:${clientIp(c)}`], [rateLimiters[`${kind}Total`], `${kind}Total`]]
    for (const [limiter, key] of limits) {
      const taken = limiter.take(key)
      if (!taken.allowed) return taken
    }
  }
  countUsage('tmdb_lookup', kind === 'searchFallback' ? 'search' : 'details')
  return null
}
