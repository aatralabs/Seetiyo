// Film remakes for details pages: "Remake of Pokiri (2006, Telugu)" on Pokkiri, and
// "Remade as Dhruva (2016, Telugu), One (2017, Bengali)" on Thani Oruvan.
//
// TMDB has no remake link, so this reads two free sources (Wikimedia, no key):
//   1. Wikidata: the film's English Wikipedia article and release year (by TMDB id), and
//      films linked to it by "based on" (P144) that have a TMDB id.
//   2. Wikipedia: the article's text, kept to two narrow sentence patterns:
//        "... is a remake of the 2006 Telugu film Pokiri" (the opening section only)
//        "... was remade in Telugu as Dhruva (2016) and in Bengali as One (2017)"
//      Only linked film articles count; Wikidata turns them into TMDB ids.
// A found film must be on the right side in time (an original is older, a remake newer),
// so a sentence about some other film rarely gets through.
// Network failures throw (the caller retries the film later); a 429 throws a
// WikimediaBusyError so a batch can stop and leave Wikimedia alone for a while.

// Wikimedia asks automated clients to identify themselves
import { wikimediaUserAgent } from './wikimedia-agent.js'

const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql'
const WIKIPEDIA_HTML = 'https://en.wikipedia.org/api/rest_v1/page/html/'
const TIMEOUT_MS = 20000
const MAX_REMAKES = 8

// TMDB language codes of our stored films, for the pair rows
const LANGUAGE_NAMES = { ta: 'Tamil', te: 'Telugu', hi: 'Hindi', ml: 'Malayalam', kn: 'Kannada', bn: 'Bengali', mr: 'Marathi', pa: 'Punjabi', gu: 'Gujarati', or: 'Odia', en: 'English', ko: 'Korean', ja: 'Japanese', zh: 'Chinese', fr: 'French', es: 'Spanish', it: 'Italian', de: 'German', ms: 'Malay', si: 'Sinhala', as: 'Assamese', ur: 'Urdu', ne: 'Nepali', th: 'Thai', id: 'Indonesian', tr: 'Turkish', ru: 'Russian' }

// Wikidata names some languages differently from us ("Bangla"); one name per language on pages
const LANGUAGE_ALIASES = { Bangla: 'Bengali', Oriya: 'Odia' }

const LANGUAGE_CODES = new Intl.DisplayNames(['en'], { type: 'language' })

// "Bangla" → "Bengali", "Hindi/Bangla" → "Hindi/Bengali"; also used for pairs already stored
export function languageName(label) {
  if (!label) return label
  // Wikidata's names start with a capital, bar a few ("tamil"); TMDB gives a code ("ta")
  const named = (name) => (/^[a-z]{2}$/.test(name) ? LANGUAGE_CODES.of(name) : name.charAt(0).toUpperCase() + name.slice(1))
  return label.split('/').map((name) => LANGUAGE_ALIASES[name] || named(name)).join('/')
}

export class WikimediaBusyError extends Error {}

// For a background job's reads: ask() again after busyWaitMs each time Wikimedia says it is
// busy. After maxBusy such answers in a row (counted over all the job's reads; a good answer
// starts the count again) the busy error is thrown with stopJob set: the job stops for this run.
export function busyRetries({ busyWaitMs = 60_000, maxBusy = 3, onBusy = () => {} } = {}) {
  let inARow = 0
  return async (ask) => {
    for (;;) {
      try {
        const result = await ask()
        inARow = 0
        return result
      } catch (error) {
        if (!(error instanceof WikimediaBusyError)) throw error
        if (++inARow >= maxBusy) {
          error.stopJob = true
          throw error
        }
        onBusy(error)
        if (busyWaitMs > 0) await new Promise((resolve) => setTimeout(resolve, busyWaitMs))
      }
    }
  }
}

// After a "slow down" answer nothing is read for people opening titles for this long (or for
// as long as Wikimedia says in Retry-After, at most an hour)
const BUSY_PAUSE_MS = 10 * 60 * 1000
const BUSY_PAUSE_MAX_MS = 60 * 60 * 1000
let busyUntil = 0

function noteBusy(response) {
  const seconds = Number(response.headers?.get?.('retry-after'))
  const pause = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, BUSY_PAUSE_MAX_MS) : BUSY_PAUSE_MS
  busyUntil = Math.max(busyUntil, Date.now() + pause)
}

// An English Wikipedia article as HTML (Response), or null when there is no such page
export function wikipediaPage(article, fetchImpl) {
  return fetchWikimedia(fetchImpl, WIKIPEDIA_HTML + encodeURIComponent(article.replace(/ /g, '_')), 'text/html')
}

// Every read of Wikipedia and Wikidata goes through here (remake links, the Tamil remake
// check in remake-check.js, the dub check in wiki-dub.js), so each one identifies itself and
// a "slow down" from any of them pauses the reads made for people opening titles.
// Returns the response, or null for a page that doesn't exist.
export async function fetchWikimedia(fetchImpl, url, accept) {
  const response = await fetchImpl(url, { headers: { 'User-Agent': wikimediaUserAgent(), Accept: accept }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.status === 429) {
    noteBusy(response)
    throw new WikimediaBusyError(`${new URL(url).hostname} asked us to slow down (429)`)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`)
  return response
}

// Reads started by someone opening a title (dub-detector.js detectTitleDub). Many people can
// open new titles at once, so these go one at a time with a gap between them, and at most a
// few wait: the page only waits some seconds anyway. Returns the task's result, or null when
// it was skipped (too many waiting, or Wikimedia asked us to slow down); the daily run reads
// a skipped title later. WIKIPEDIA_OPEN_GAP_MS sets the gap (default 1500).
const OPEN_MAX_WAITING = 3
let openChain = Promise.resolve()
let openWaiting = 0
let openLastEnd = 0

function openGapMs() {
  const raw = process.env.WIKIPEDIA_OPEN_GAP_MS
  const value = Number(raw)
  return raw && Number.isFinite(value) && value >= 0 ? value : 1500
}

export function wikimediaForOpening(task) {
  if (Date.now() < busyUntil || openWaiting >= OPEN_MAX_WAITING) return Promise.resolve(null)
  openWaiting++
  const run = openChain.then(async () => {
    try {
      if (Date.now() < busyUntil) return null
      const wait = openLastEnd + openGapMs() - Date.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      return await task()
    } finally {
      openWaiting--
      openLastEnd = Date.now()
    }
  })
  openChain = run.catch(() => {})
  return run
}

// For tests
export function resetWikimediaPacing() {
  busyUntil = 0
  openLastEnd = 0
}

export async function sparql(query, fetchImpl) {
  const response = await fetchWikimedia(fetchImpl, `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(query)}`, 'application/sparql-results+json')
  return response ? (await response.json()).results?.bindings || [] : []
}

const yearOf = (value) => (value ? Number(String(value).slice(0, 4)) || null : null)
const articleOf = (iri) => decodeURIComponent(String(iri).split('/wiki/')[1] || '').replace(/_/g, ' ')
const articleIri = (title) => `<https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':')}>`

// Rows of { key, tmdb, label, date, langLabel } → Map key → { tmdb_id, title, year, language }
// A film with several release dates gets the earliest; several languages are joined (at most two).
function collectFilms(rows) {
  const films = new Map()
  for (const row of rows) {
    const key = row.key.value
    const film = films.get(key) || { tmdb_id: Number(row.tmdb.value), title: row.label?.value || null, year: null, languages: [] }
    const year = yearOf(row.date?.value)
    if (year && (!film.year || year < film.year)) film.year = year
    const language = languageName(row.langLabel?.value?.replace(/ language$/, ''))
    if (language && !/^Q\d+$/.test(language) && !film.languages.includes(language)) film.languages.push(language)
    films.set(key, film)
  }
  for (const film of films.values()) {
    film.language = film.languages.slice(0, 2).join('/') || null
    delete film.languages
  }
  return films
}

// Plain triple patterns only (no label service): these queries stay fast
const FILM_FIELDS = `?n wdt:P4947 ?tmdb .
    OPTIONAL { ?n wdt:P577 ?date }
    OPTIONAL { ?n wdt:P364 ?langItem . ?langItem rdfs:label ?langLabel FILTER(lang(?langLabel) = "en") }
    OPTIONAL { ?n rdfs:label ?label FILTER(lang(?label) = "en") }`

// The film's article, its earliest year, and the films "based on" links give as its
// originals (of) and remakes (as)
async function filmFacts(tmdbId, fetchImpl) {
  const rows = await sparql(`SELECT ?film ?article ?myDate WHERE {
    ?film wdt:P4947 "${Number(tmdbId)}" .
    OPTIONAL { ?film wdt:P577 ?myDate }
    OPTIONAL { ?article schema:about ?film ; schema:isPartOf <https://en.wikipedia.org/> }
  }`, fetchImpl)
  if (rows.length === 0) return null
  const years = rows.map((row) => yearOf(row.myDate?.value)).filter(Boolean)
  const item = rows[0].film.value.split('/entity/')[1]
  const article = rows.find((row) => row.article)?.article.value
  // The optimizer hint keeps Wikidata to the order written, starting from this one film. Left
  // to itself, it starts from every film with a TMDB id: 3 to 60 seconds instead of under one,
  // and checks cut off by the timeout (December 2026).
  const linkedRows = /^Q\d+$/.test(item || '')
    ? await sparql(`SELECT ?key ?tmdb ?label ?date ?langLabel WHERE {
      hint:Query hint:optimizer "None" .
      VALUES ?film { wd:${item} }
      { ?film wdt:P144 ?n . BIND("of" AS ?rel) } UNION { ?n wdt:P144 ?film . BIND("as" AS ?rel) }
      ${FILM_FIELDS}
      BIND(CONCAT(?rel, STR(?n)) AS ?key)
    }`, fetchImpl)
    : []
  const linked = collectFilms(linkedRows)
  const pick = (rel) => [...linked.entries()].filter(([key]) => key.startsWith(rel)).map(([, film]) => film)
  return { article: article ? articleOf(article) : null, year: years.length ? Math.min(...years) : null, of: pick('of'), as: pick('as') }
}

// Films (with a TMDB id) for Wikipedia article titles: Map article → film
async function filmsForArticles(articles, fetchImpl) {
  if (articles.length === 0) return new Map()
  const rows = await sparql(`SELECT ?key ?tmdb ?label ?date ?langLabel WHERE {
    VALUES ?key { ${articles.map(articleIri).join(' ')} }
    ?key schema:about ?n .
    ${FILM_FIELDS}
  }`, fetchImpl)
  const byIri = collectFilms(rows)
  // The article's name (without "(2016 film)") is the name the film is known by; Wikidata's
  // English label is sometimes the original's (Bangalore Naatkal is labelled Bangalore Days)
  return new Map([...byIri.entries()].map(([iri, film]) => [articleOf(iri), { ...film, title: articleOf(iri).replace(/\s*\([^)]*\)$/, '') || film.title }]))
}

// The attributes of an HTML tag, quoted values included. Wikipedia's HTML keeps page source
// (with ">" in it) in data-mw attributes, so a tag doesn't end at the first ">": matched
// that way, the rest of the attribute would be read as the article's text.
export const TAG_ATTRIBUTES = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`
const NOT_PROSE = new RegExp(String.raw`<(table|figure|style|sup)\b${TAG_ATTRIBUTES}>[\s\S]*?<\/\1>`, 'g')
const PARAGRAPH = new RegExp(String.raw`<p\b${TAG_ATTRIBUTES}>[\s\S]*?<\/p>`, 'g')
const LINK = new RegExp(String.raw`<a\b(${TAG_ATTRIBUTES})>[\s\S]*?<\/a>`, 'g')
const ANY_TAG = new RegExp(`<${TAG_ATTRIBUTES}>`, 'g')
// A link to another article ("./Pokiri"), not to a section, a file or another site
const ARTICLE_HREF = /(?:^|\s)href="\.\/([^"#?]+)"/

// Sentences that mention a remake, from an article's paragraphs (no tables, notes or
// reference lists), with each link replaced by a {{n}} marker. lead: the opening section only.
function remakeSentences(html, { lead = false } = {}) {
  let body = String(html || '')
  if (lead) {
    const next = body.search(/<section[^>]*data-mw-section-id="[1-9]/)
    if (next > 0) body = body.slice(0, next)
  }
  body = body.replace(NOT_PROSE, '')
  const sentences = []
  for (const [paragraph] of body.matchAll(PARAGRAPH)) {
    const links = []
    const text = paragraph
      .replace(LINK, (anchor, attributes) => {
        const href = ARTICLE_HREF.exec(attributes)
        if (!href) return anchor
        links.push(decodeURIComponent(href[1]).replace(/_/g, ' '))
        return ` {{${links.length - 1}}} `
      })
      .replace(ANY_TAG, ' ')
      .replace(/&[a-z#0-9]+;/gi, ' ')
      .replace(/\s+/g, ' ')
    for (const sentence of text.split(/(?<=[.!?])\s+(?=[A-Z{])/)) {
      if (/\bremake|\bremade\b/i.test(sentence)) sentences.push({ text: sentence, links })
    }
  }
  return sentences
}

// Linked articles named as the film's original ("a remake of ... X", opening section) and
// as its remakes ("remade ... as X", "the Hindi remake, titled X"), in the order they appear.
// Each remake comes with the links before it in its sentence (subjects): when one of them is
// another film, the sentence is about that film ("the Telugu film Manmadhudu was remade in
// Kannada as Aishwarya", in Ghajini's article) and the caller drops it.
export function remakeMentions(html) {
  const of = []
  const as = []
  for (const { text, links } of remakeSentences(html, { lead: true })) {
    for (const match of text.matchAll(/\b(?:a|an|the|is|was|official|its) (?:\S+ ){0,2}remake of\b((?:\s+\S+){0,16})/gi)) {
      for (const link of match[1].matchAll(/\{\{(\d+)\}\}/g)) of.push(links[Number(link[1])])
    }
  }
  const linksIn = (text, links) => [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => links[Number(m[1])])
  for (const { text, links } of remakeSentences(html)) {
    // "remade in Telugu as Dhruva", "remade in Hindi under Vikram Vedha", "remake, also titled X"
    for (const match of text.matchAll(/\b(?:remade\b([^.;]{0,300})|remake\b([^.;]{0,40}?\b(?:titled|named|called)\b[^.;]{0,60}))/gi)) {
      const clause = match[1] ?? match[2]
      const subjects = linksIn(text.slice(0, match.index), links)
      for (const link of clause.matchAll(/\b(?:as|titled|named|called|under)\s+(?:(?:the|a)\s+)?(?:\S+\s+){0,3}?\{\{(\d+)\}\}/gi)) {
        as.push({ article: links[Number(link[1])], subjects })
      }
    }
  }
  const seen = new Set()
  return { of: [...new Set(of)], as: as.filter((m) => !seen.has(m.article) && seen.add(m.article)) }
}

// Remake pairs for one of our films: [{ original_*, remake_* }] (tmdb_id, title, year, language).
// film: { tmdb_id, title, release_date, tmdb_language }. [] when Wikimedia knows nothing.
// tmdbFacts(tmdbId): { year, language } (TMDB code) for a found film Wikidata has no date or
// language for, or null.
export async function findRemakeLinks(film, { fetchImpl = fetch, tmdbFacts = async () => null } = {}) {
  const fillYears = async (films) => {
    for (const f of films) {
      if (!f || (f.year && f.language)) continue
      const facts = await tmdbFacts(f.tmdb_id)
      f.year ||= facts?.year || null
      f.language ||= LANGUAGE_NAMES[facts?.language] || null
    }
  }
  const facts = await filmFacts(film.tmdb_id, fetchImpl)
  if (!facts) return []
  const me = {
    tmdb_id: film.tmdb_id,
    title: film.title,
    year: yearOf(film.release_date) || facts.year,
    language: LANGUAGE_NAMES[film.tmdb_language] || null,
  }
  if (!me.year) return []

  await fillYears([...facts.of, ...facts.as])
  let originals = [...facts.of]
  let remakes = [...facts.as]
  if (facts.article) {
    const page = await wikipediaPage(facts.article, fetchImpl)
    if (page) {
      const mentions = remakeMentions(await page.text())
      const films = await filmsForArticles([...new Set([...mentions.of, ...mentions.as.flatMap((m) => [m.article, ...m.subjects])])], fetchImpl)
      await fillYears([...mentions.of, ...mentions.as.map((m) => m.article)].map((a) => films.get(a)))
      // the first film the opening section calls the original; every film named as a remake
      const firstOriginal = mentions.of.map((a) => films.get(a)).find((f) => f && f.year && f.year < me.year)
      if (firstOriginal) originals.push(firstOriginal)
      // a sentence whose subject is another film is about that film's remake, not this one's
      const aboutAnotherFilm = (m) => m.subjects.some((a) => films.get(a) && films.get(a).tmdb_id !== me.tmdb_id)
      remakes.push(...mentions.as.filter((m) => !aboutAnotherFilm(m)).map((m) => films.get(m.article)).filter(Boolean))
    }
  }

  const valid = (f) => f && f.tmdb_id !== me.tmdb_id && f.title && f.year
  const unique = (list) => [...new Map(list.map((f) => [f.tmdb_id, f])).values()]
  originals = unique(originals.filter((f) => valid(f) && f.year < me.year))
  const originalIds = new Set(originals.map((f) => f.tmdb_id))
  remakes = unique(remakes.filter((f) => valid(f) && f.year > me.year && !originalIds.has(f.tmdb_id))).slice(0, MAX_REMAKES)

  const pair = (original, remake) => ({
    original_tmdb_id: original.tmdb_id, original_title: original.title, original_year: original.year, original_language: original.language,
    remake_tmdb_id: remake.tmdb_id, remake_title: remake.title, remake_year: remake.year, remake_language: remake.language,
  })
  return [...originals.map((original) => pair(original, me)), ...remakes.map((remake) => pair(me, remake))]
}
