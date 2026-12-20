// Small helpers the server shares. This file imports nothing, so any file may use it.

// A map whose values are kept for a while. max: the most values kept; past it the oldest
// set goes first.
export class TtlCache {
  #entries = new Map() // key -> { value, expiresAt }

  constructor(ttlMs, max = Infinity) {
    this.ttlMs = ttlMs
    this.max = max
  }

  // The value kept under key, or undefined: none, or past its time
  get(key) {
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    return Date.now() < entry.expiresAt ? entry.value : undefined
  }

  // Keeps value under key for ttlMs (the cache's time unless given); returns value
  set(key, value, ttlMs = this.ttlMs) {
    this.#entries.delete(key)
    this.#entries.set(key, { value, expiresAt: Date.now() + ttlMs })
    while (this.#entries.size > this.max) this.#entries.delete(this.#entries.keys().next().value)
    return value
  }

  delete(key) {
    this.#entries.delete(key)
  }

  clear() {
    this.#entries.clear()
  }

  get size() {
    return this.#entries.size
  }
}

// What someone typed to search for: without hidden control characters (PostgreSQL refuses a
// null character in a text), trimmed
export function searchText(text) {
  return String(text ?? '').replace(/\p{Cc}/gu, ' ').trim()
}

// A whole number from the environment, held between min and max; fallback when unset or not
// a number
export function envInt(name, fallback, min, max) {
  const value = parseInt(process.env[name], 10)
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback
}

// YYYY-MM-DD of a moment (UTC)
export function isoDate(date = new Date()) {
  return date.toISOString().slice(0, 10)
}

// YYYY-MM-DD of today plus days (negative: days ago), UTC
export function isoDateInDays(days) {
  return isoDate(new Date(Date.now() + days * 86400000))
}

// A title's id in our database. The media type is part of it: a film and a series may share
// a TMDB id.
export function titleId(mediaType, tmdbId) {
  return `${mediaType}_tmdb_${tmdbId}`
}

export const IMDB_ID_PATTERN = /^tt\d+$/

// The parts that have text, as paragraphs; undefined when none has
export function paragraphs(...parts) {
  return parts.filter(Boolean).join('\n\n') || undefined
}

// Lower-case letters and digits joined by dashes: 'Sci-Fi & Fantasy' -> 'sci-fi-fantasy'
export function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// A name someone typed, tidied: control characters and runs of spaces become one space, cut
// to max characters; null when nothing is left
export function tidyName(name, max) {
  return Array.from(name.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') || null
}

// Today in India, where the audience is: YYYY-MM-DD
export function todayInIndia(now = Date.now()) {
  return isoDate(new Date(now + 5.5 * 3600000))
}
