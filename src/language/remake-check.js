// Tamil remake check for dub detection.
//
// Tamil cinema remakes many Telugu, Hindi, Malayalam and Kannada hits (Pokiri became
// Pokkiri, Drishyam became Papanasam). A remade film is almost never also released dubbed
// in Tamil, but it has every signal the dub model looks for, so it scored as a likely dub.
//
// TMDB has no "remake of" link, so the check works in two steps:
//   1. TMDB: Tamil films released after the film that credit its director or writer for
//      the story ("Original Story", "Story", "Novel"). That credit marks a remake, but not
//      of which film: a director may have had several films remade.
//   2. Wikipedia: the Tamil film's article intro names the film it remakes ("It is a
//      remake of the 2006 Telugu film Pokiri"). Wikidata maps the TMDB id to the article.
// Only the yes/no answer is kept. Network failures throw, so the caller can retry later; a
// "slow down" from Wikimedia throws WikimediaBusyError like every other read (remake-links.js).

import { fetchWikimedia, sparql } from './remake-links.js'

const WIKIPEDIA_SUMMARY = 'https://en.wikipedia.org/api/rest_v1/page/summary/'

const MAX_PEOPLE = 4
const MAX_TAMIL_FILMS = 6
const CREATIVE_JOBS = /^(director|writer|screenplay|story|original story|novel|author)$/i
const STORY_CREDITS = /^(original story|story|novel|book|characters)$/i

// Lowercase, without accents or punctuation, single-spaced: "Bāhubali: The Beginning" -> "bahubali the beginning"
export function normalizeTitle(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// Whether a Wikipedia intro says the article's film is a remake of a film with one of these titles
export function mentionsRemakeOf(text, titles) {
  const names = [...new Set(titles.map(normalizeTitle).filter(Boolean))]
  if (!text || names.length === 0) return false
  for (const sentence of String(text).split(/(?<=[.!?])\s+/)) {
    const plain = ` ${normalizeTitle(sentence)} `
    if (!/ remake /.test(plain)) continue
    if (names.some((name) => plain.includes(` ${name} `))) return true
  }
  return false
}

// Tamil films that credit one of the film's director or writers for the story, released after it
export async function tamilStoryCredits(film, client) {
  const crew = await client.getMovieCrew(film.id)
  const people = [...new Map(crew.filter((c) => CREATIVE_JOBS.test(c.job || '')).map((c) => [c.id, c])).keys()].slice(0, MAX_PEOPLE)
  const after = film.release_date || ''
  const found = new Map()
  for (const personId of people) {
    for (const credit of await client.getPersonMovieCrew(personId)) {
      if (credit.original_language !== 'ta' || credit.id === film.id) continue
      if (!STORY_CREDITS.test(credit.job || '')) continue
      if (!credit.release_date || credit.release_date <= after) continue
      found.set(credit.id, { tmdb_id: credit.id, title: credit.title })
    }
  }
  return [...found.values()].slice(0, MAX_TAMIL_FILMS)
}

// English Wikipedia article titles for TMDB movie ids, via Wikidata (P4947 = TMDB movie id)
async function wikipediaTitles(tmdbIds, fetchImpl = fetch) {
  if (tmdbIds.length === 0) return new Map()
  const values = tmdbIds.map((id) => `"${Number(id)}"`).join(' ')
  const rows = await sparql(`SELECT ?tmdb ?article WHERE { VALUES ?tmdb { ${values} } ?film wdt:P4947 ?tmdb . ?article schema:about ?film ; schema:isPartOf <https://en.wikipedia.org/> . }`, fetchImpl)
  const titles = new Map()
  for (const row of rows) {
    const article = row.article?.value?.split('/wiki/')[1]
    if (article) titles.set(Number(row.tmdb.value), decodeURIComponent(article))
  }
  return titles
}

// The Tamil film that remakes this film ({ tmdb_id, title }), or null.
// film: { id, title, original_title, release_date }
export async function findTamilRemake(film, { client, fetchImpl = fetch } = {}) {
  const candidates = await tamilStoryCredits(film, client)
  if (candidates.length === 0) return null
  const articles = await wikipediaTitles(candidates.map((c) => c.tmdb_id), fetchImpl)
  const titles = [film.title, film.original_title]
  for (const candidate of candidates) {
    const article = articles.get(candidate.tmdb_id)
    if (!article) continue
    const response = await fetchWikimedia(fetchImpl, WIKIPEDIA_SUMMARY + encodeURIComponent(article), 'application/json')
    const summary = response ? await response.json() : null
    if (mentionsRemakeOf(summary?.extract, titles)) return candidate
  }
  return null
}
