// Makes src/language/censor-dubs.json: the Telugu, Malayalam, Kannada and Hindi films that
// India's film censor board certified in Tamil, so a Tamil dub was made (docs/dub-detection.md,
// "Censor certificates"). Run by hand when there are new certificates; the server never reads
// the certificates itself, only the small file made here.
//
// Usage: node --env-file=.env scripts/censor-dubs.mjs <categories.csv>   (needs TMDB_API_KEY)
// categories.csv: data/raw/categories.csv (over 100 MB) from
// https://github.com/diagram-chasing/censor-board-cuts, under the Open Database License. The file
// made here is a database derived from it, so it is under the same licence.

import { createReadStream, writeFileSync } from 'node:fs'
import { TMDBClient } from '../src/tmdb/client.js'
import { certificateNames, parseCsv, provenDubs, readCertificate } from './lib/censor-match.mjs'

const OUT = new URL('../src/language/censor-dubs.json', import.meta.url)
// The films looked at: those a few people have rated on TMDB. Of the Tamil ones every film, since
// they only tell which names prove nothing.
const MIN_VOTES = { te: 3, ml: 3, kn: 3, hi: 10, ta: 1 }
const AT_ONCE = 10

const [file] = process.argv.slice(2)
const apiKey = process.env.TMDB_API_KEY
if (!file || !apiKey) {
  console.error(file ? 'TMDB_API_KEY is not set' : 'Usage: node --env-file=.env scripts/censor-dubs.mjs <categories.csv>')
  process.exit(1)
}
const client = new TMDBClient(apiKey)

// Runs work on every item, AT_ONCE of them at a time
async function each(items, work) {
  const waiting = [...items]
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (waiting.length) await work(waiting.shift())
  }))
}

const certificates = []
for await (const row of parseCsv(createReadStream(file, 'utf8'))) {
  const certificate = readCertificate(row)
  if (certificate) certificates.push(certificate)
}
const tamilNames = new Set(certificates.filter((one) => one.language === 'ta').map((one) => one.name))
console.log(`${certificates.length} certificates of Indian films, ${tamilNames.size} names in Tamil`)

const films = new Map()
const add = (movie) => {
  if (!(movie.original_language in MIN_VOTES) || !movie.release_date || films.has(movie.id)) return
  films.set(movie.id, { id: movie.id, title: movie.title, original_title: movie.original_title, language: movie.original_language, year: Number(movie.release_date.slice(0, 4)), runtime: 0 })
}
for (const [language, votes] of Object.entries(MIN_VOTES)) {
  const list = (page) => client.discoverMoviesRaw({ with_original_language: language, 'vote_count.gte': votes, sort_by: 'vote_count.desc', page })
  const first = await list(1)
  first.results.forEach(add)
  await each(Array.from({ length: Math.min(first.total_pages, 500) - 1 }, (_, i) => i + 2), async (page) => (await list(page)).results.forEach(add))
}

// The films with a name on a Tamil certificate: their length, and every other Indian film TMDB
// knows by that name, however little known
const named = [...films.values()].filter((film) => film.language !== 'ta' && certificateNames(film).some((name) => tamilNames.has(name)))
console.log(`${films.size} films, ${named.length} with a name on a Tamil certificate`)
await each(named, async (film) => {
  film.runtime = (await client.request(`/movie/${film.id}`, { language: 'en-US' }, { missing: null }))?.runtime || 0
  const names = certificateNames(film)
  for (const movie of await client.searchMovie(film.title)) {
    if (certificateNames(movie).some((name) => names.includes(name))) add(movie)
  }
})

const dubs = provenDubs([...films.values()], certificates).sort((a, b) => b.year - a.year || a.id - b.id)
writeFileSync(OUT, `{
  "source": "Certificates of the Central Board of Film Certification (India), collected by the censor-board-cuts project (CBFC Watch): https://github.com/diagram-chasing/censor-board-cuts",
  "license": "Open Database License 1.0 (ODbL): https://opendatacommons.org/licenses/odbl/1-0/",
  "dubs": [
${dubs.map((dub) => `    ${JSON.stringify(dub)}`).join(',\n')}
  ]
}
`)
console.log(`${dubs.length} films certified in Tamil`)
