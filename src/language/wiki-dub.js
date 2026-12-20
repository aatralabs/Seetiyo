// Tamil dubs stated on Wikipedia: evidence for dub detection (dub-detector.js).
//
// The dub model estimates from TMDB clues; Wikipedia often states the fact outright for
// Indian films ("released in Telugu along with dubbed versions in Tamil, Malayalam and
// Hindi", "The Tamil dubbed version was released on ..."). Hollywood articles rarely
// mention Tamil, so a missing sentence is no evidence either way; only a found one counts.
//
// On the hand-labelled set (scripts/dub-eval) these patterns found every dubbed Indian film
// and matched no film labelled "not dubbed" except Manjummel Boys, whose article does say
// it streams dubbed in Tamil. Sentences about remakes ("the Tamil version Papanasam"), the
// soundtrack, Tamil Nadu and the reference list are not counted.
// Network failures throw; a 429 throws WikimediaBusyError (remake-links.js).

import { sparql, TAG_ATTRIBUTES, wikipediaPage } from './remake-links.js'

// Wikidata properties holding TMDB ids
const TMDB_PROPERTY = { movie: 'P4947', tv: 'P4983' }

const TAMIL = String.raw`\bTamil\b(?![- ]Nadu)`
const RELEASE_WORDS = String.raw`(?:released|releases|streaming|premiered|voice|dubb)`
const DUB_PATTERNS = [
  // "dubbed in Telugu, Hindi, Tamil and Malayalam", "dubbing her portions in ... Tamil"
  new RegExp(String.raw`\bdubb(?:ed|ing)\b[^.]{0,80}` + TAMIL, 'i'),
  // "The Tamil dubbed version", "Tamil, Telugu and Hindi dubbed versions"
  new RegExp(TAMIL + String.raw`[^.]{0,60}\bdubb(?:ed|ing)\b`, 'i'),
  // "the film's Tamil version was released", "lent his voice for the Tamil version"
  new RegExp(TAMIL + String.raw`(?:-language)? versions?\b[^.]{0,80}\b` + RELEASE_WORDS, 'i'),
  new RegExp(String.raw`\b` + RELEASE_WORDS + String.raw`[^.]{0,80}\b` + TAMIL + String.raw`(?:-language)? versions?\b`, 'i'),
  // "was released in Telugu, Hindi, Tamil, Malayalam and Kannada languages"
  new RegExp(String.raw`\b(?:released|streaming|premiered)\b[^.]{0,120}\bin\b[^.]{0,60}` + TAMIL, 'i'),
]
const NOT_A_DUB = /\bremade\b|\bremake\b|\bremaking\b|\bsoundtrack\b|\balbum\b|\bRetrieved\b/i

// An article's text: tables, figures, styles and footnote marks removed, tags and entities
// turned into spaces. Tags are matched with their quoted attributes (TAG_ATTRIBUTES).
const NOT_PROSE = new RegExp(String.raw`<(style|table|figure|sup)\b${TAG_ATTRIBUTES}>[\s\S]*?<\/\1>`, 'g')
const ANY_TAG = new RegExp(`<${TAG_ATTRIBUTES}>`, 'g')
export function articleText(html) {
  return String(html || '')
    .replace(NOT_PROSE, ' ')
    .replace(ANY_TAG, ' ')
    .replace(/&#?\w+;/g, ' ')
    .replace(/\s+/g, ' ')
}

// Longer runs are lists or infobox text without full stops, not sentences
const MAX_SENTENCE = 600

// The first sentence of the text that states a Tamil dub, or null
export function tamilDubSentence(text) {
  for (const sentence of String(text || '').split(/(?<=[.!?])\s+(?=[A-Z])/)) {
    if (sentence.length > MAX_SENTENCE || NOT_A_DUB.test(sentence)) continue
    if (DUB_PATTERNS.some((pattern) => pattern.test(sentence))) return sentence.trim()
  }
  return null
}

// English Wikipedia article titles for TMDB ids of one media type ('movie' | 'tv'), via
// Wikidata: Map tmdb id → article title. Titles without an article are left out.
export async function wikipediaArticles(tmdbIds, mediaType, fetchImpl = fetch) {
  if (tmdbIds.length === 0) return new Map()
  const values = tmdbIds.map((id) => `"${Number(id)}"`).join(' ')
  const rows = await sparql(`SELECT ?tmdb ?article WHERE {
    VALUES ?tmdb { ${values} }
    ?item wdt:${TMDB_PROPERTY[mediaType]} ?tmdb .
    ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> .
  }`, fetchImpl)
  const articles = new Map()
  for (const row of rows) {
    const article = decodeURIComponent(String(row.article?.value || '').split('/wiki/')[1] || '')
    if (article) articles.set(Number(row.tmdb.value), article)
  }
  return articles
}

// The sentence of an article that states a Tamil dub, or null (also when the page is gone)
export async function wikipediaTamilDub(article, fetchImpl = fetch) {
  const response = await wikipediaPage(article, fetchImpl)
  if (!response) return null
  return tamilDubSentence(articleText(await response.text()))
}
