// What differs between the two ways Seetiyo runs: as a Node server (server.js, Docker) and on
// Cloudflare Workers (cloudflare.js). The Node behaviour is the default here; each entry point
// fills in its own with setRuntime().
import { getRuntimeKey } from 'hono/adapter'

export const ON_CLOUDFLARE = getRuntimeKey() === 'workerd'

const hooks = {
  // The visitor's address for a request (a Hono context), or null when there is none
  remoteAddress: () => null,
  // This computer's address on the home network, or null when it has none to give (a server on
  // Cloudflare, or in a container)
  networkAddress: async () => null,
  // Work that may finish after the answer has gone (noting a link as used, a slow dub check).
  // A Node server simply lets it run; Cloudflare stops a request's work once it has answered,
  // unless it is told to wait for it.
  background: (promise) => promise,
  // Whether a cache in front of the app keeps good answers for the time their
  // Cloudflare-CDN-Cache-Control header says: Workers Cache on Cloudflare.
  // A Node server has none; the apps' own Cache-Control is the same either way.
  edgeCache: false,
  // Clears that cache's answers under the given paths (an install link's, after a save)
  purgeCached: async () => {},
  // Clears its answers that carry any of these tags (src/worker/edge-tags.js), after a correction
  purgeTags: async () => {},
  // (tmdbId, name) => a series' episode list of that name, out of a cache every visitor shares
  // (src/worker/episode-cache.js); null where there is none: the database is read
  keptEpisodes: null,
  // (kind, asked, version) => the body of an answer that many install links share, or null when
  // there is none, out of such a cache too (src/worker/shared-answers.js); null where there is none
  sharedAnswers: null,
}

export function setRuntime(overrides) {
  Object.assign(hooks, overrides)
}

export const remoteAddress = (c) => hooks.remoteAddress(c)
export const networkAddress = () => hooks.networkAddress()
export const background = (promise) => hooks.background(promise)
export const edgeCaching = () => hooks.edgeCache
export const purgeCached = (pathPrefixes) => hooks.purgeCached(pathPrefixes)
export const purgeTags = (tags) => hooks.purgeTags(tags)
export const keptEpisodes = () => hooks.keptEpisodes
export const sharedAnswers = () => hooks.sharedAnswers
