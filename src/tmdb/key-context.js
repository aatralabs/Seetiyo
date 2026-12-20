// Per-request TMDB key: a configured install link carries the user's own key, and TMDB
// calls made while serving that user's request use it instead of the server's key.
import { AsyncLocalStorage } from 'node:async_hooks'

const context = new AsyncLocalStorage()

export function withTmdbKey(key, fn) {
  return key ? context.run({ tmdbKey: key }, fn) : fn()
}

export function currentTmdbKey() {
  return context.getStore()?.tmdbKey || null
}
