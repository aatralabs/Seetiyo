// Fetches TMDB signals for every title in labels.json into signals.json
// (with --tv: labels-tv.json into signals-tv.json, for the series model).
// Only the derived signals are stored (no TMDB text or artwork). They are TMDB data all the same,
// so the files stay on this computer (.gitignore): fetch them again before each training, and
// delete them when done; TMDB allows keeping its data six months at most.
// Usage: npm run dubs:fetch [-- --tv]   (needs TMDB_API_KEY)

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TMDBClient } from '../../src/tmdb/client.js'
import { extractDubSignals, extractTvDubSignals } from '../../src/language/dub-signals.js'

const dir = fileURLToPath(new URL('.', import.meta.url))
const tv = process.argv.includes('--tv')
const suffix = tv ? '-tv' : ''
const apiKey = process.env.TMDB_API_KEY
if (!apiKey) {
  console.error('TMDB_API_KEY is not set')
  process.exit(1)
}
const client = new TMDBClient(apiKey)
const { titles } = JSON.parse(readFileSync(`${dir}labels${suffix}.json`, 'utf8'))

// Either TMDB credential works: an API key goes as api_key, a Read Access Token as a bearer token
const bearer = apiKey.startsWith('eyJ')

async function resolve(label) {
  if (label.tmdb_id) return label.tmdb_id
  const url = new URL(`https://api.themoviedb.org/3/search/${tv ? 'tv' : 'movie'}`)
  url.search = new URLSearchParams({ ...(bearer ? {} : { api_key: apiKey }), query: label.q, [tv ? 'first_air_date_year' : 'primary_release_year']: String(label.year) })
  const response = await fetch(url, bearer ? { headers: { Authorization: `Bearer ${apiKey}` } } : {})
  if (!response.ok) throw new Error(`TMDB search answered ${response.status} for ${label.q}`)
  const data = await response.json()
  const match = (data.results || [])
    .filter((result) => !label.lang || result.original_language === label.lang)
    .sort((a, b) => b.vote_count - a.vote_count)[0]
  return match?.id ?? null
}

const rows = []
for (const label of titles) {
  const tmdbId = await resolve(label)
  if (!tmdbId) {
    console.warn(`not found: ${label.q} (${label.year})`)
    continue
  }
  const details = tv ? await client.getSeriesDubDetails(tmdbId) : await client.getMovieDubDetails(tmdbId)
  if (!details) {
    console.warn(`no details: ${label.q} (${tmdbId})`)
    continue
  }
  const signals = tv ? extractTvDubSignals(details) : extractDubSignals(details)
  rows.push({ q: label.q, title: details.title || details.name, tmdb_id: tmdbId, dubbed: label.dubbed, signals })
}
writeFileSync(`${dir}signals${suffix}.json`, JSON.stringify({ fetched_at: new Date().toISOString().slice(0, 10), rows }, null, 1) + '\n')
console.log(`${rows.length}/${titles.length} titles written to scripts/dub-eval/signals${suffix}.json`)
