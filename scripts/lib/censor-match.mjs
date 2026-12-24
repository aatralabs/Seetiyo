// Which films a certificate of India's film censor board (CBFC) proves to have a Tamil dub, for
// scripts/censor-dubs.mjs. The board certifies each language version of a film on its own, so a
// Telugu film with a Tamil certificate was dubbed. A certificate has a name and a length, no id,
// and film names repeat, so a match needs more than the name (provenDubs). Pure.

// The board's names of the languages looked at, as TMDB's codes
const LANGUAGES = { TAMIL: 'ta', TELUGU: 'te', MALAYALAM: 'ml', KANNADA: 'kn', HINDI: 'hi', HINDUSTANI: 'hi', URDU: 'hi' }
const MIN_MINUTES = 60
// How far the length of a certificate may be from TMDB's: cuts, songs and speed differ
const NEAR_MINUTES = 12
// The Tamil version and the film's own were measured by the same board: closer
const TWIN_MINUTES = 8
// Without a certificate in the film's own language to compare with
const EXACT_MINUTES = 3

// CSV rows as objects, from an iterable of text chunks (the file is over 100 MB)
export async function* parseCsv(chunks) {
  let header = null
  let row = []
  let field = ''
  let quoted = false
  // a quote inside a quoted field: the end of it, or the first of two that mean one
  let quote = false
  const endRow = () => {
    row.push(field)
    field = ''
    const done = row
    row = []
    if (header) return Object.fromEntries(header.map((name, i) => [name, done[i] ?? '']))
    header = done
    return null
  }
  for await (const chunk of chunks) {
    for (const char of chunk) {
      if (quote) {
        quote = false
        if (char === '"') { field += '"'; continue }
        quoted = false
      }
      if (quoted) {
        if (char === '"') quote = true
        else field += char
      } else if (char === '"') quoted = true
      else if (char === ',') { row.push(field); field = '' }
      else if (char === '\n') {
        const done = endRow()
        if (done) yield done
      } else if (char !== '\r') field += char
    }
  }
  if (field || row.length) {
    const done = endRow()
    if (done) yield done
  }
}

// A name as compared: capitals and digits only, without what the board adds to it
const plain = (name) => String(name || '').toUpperCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/\([^)]*\)/g, ' ').replace(/\bDUBBED\b.*$|\b[23]-?D\b|\bIMAX\b|\bREVISED\b/g, ' ')
  .replace(/&/g, ' AND ').replace(/[^A-Z0-9]+/g, ' ').trim().replace(/^(?:THE|A|AN) /, '').replaceAll(' ', '')

// The names a film can be certified under. One with letters of another script has none: what is
// left of it in capitals and digits would be another name ("100" of "100 ഡേയ്സ്").
export function certificateNames(film) {
  const latin = [film.title, film.original_title].filter((name) => name && !/(?!\p{Script=Latin})\p{L}/u.test(name))
  return [...new Set(latin.map(plain))].filter((name) => name.length > 1)
}

// A row of the file as { number, name, language, year, minutes, dubbed }, or null when it is no
// Indian film in one of LANGUAGES: a trailer, a short film, a film from abroad (F in its number)
export function readCertificate(row) {
  const number = String(row['Certificate No'] || '').trim()
  const title = String(row['Movie Name'] || '')
  const language = LANGUAGES[/^[A-Z]+/.exec(String(row['Movie Language'] || '').trim().toUpperCase())?.[0]]
  const minutes = parseFloat(/[\d.]+/.exec(String(row['Certified Length'] || ''))?.[0]) || 0
  const short = /-[A-Z]{3}-(\d\d)\b/.exec(row['Certificate Date'] || '')?.[1]
  const name = plain(title)
  if (!language || !short || minutes < MIN_MINUTES || name.length < 2) return null
  if (/^[CDV]F/i.test(number) || /TRAILER|TEASER|PROMO|\bSONGS?\b/i.test(title)) return null
  return { number, name, language, year: Number(short) + (Number(short) > 40 ? 1900 : 2000), minutes, dubbed: /\bDUBB/i.test(title) }
}

// films: { id, title, original_title, language, year, runtime }, Tamil films included, since a
// name one of them has proves nothing; certificates: from readCertificate. A Tamil certificate
// proves the dub of the film with its name and length when the film's own language has one of the
// same length from the year it came out; or, without one, when the length is the same to a few
// minutes and no other film has the name. Returns [{ id, title, year, certificate }].
export function provenDubs(films, certificates) {
  const filmsNamed = Map.groupBy(films.flatMap((film) => certificateNames(film).map((name) => ({ name, film }))), (one) => one.name)
  const certified = Map.groupBy(certificates, (one) => one.name)
  const proven = new Map()
  for (const certificate of certificates) {
    if (certificate.language !== 'ta') continue
    const named = (filmsNamed.get(certificate.name) || []).map((one) => one.film)
    if (!certificate.dubbed && named.some((film) => film.language === 'ta')) continue
    const fits = named.filter((film) => film.language !== 'ta' && film.runtime > 0 && certificate.year >= film.year - 1
      && Math.abs(certificate.minutes - film.runtime) <= NEAR_MINUTES)
    const twins = fits.filter((film) => certified.get(certificate.name).some((own) => own.language === film.language
      && own.year >= film.year - 1 && own.year <= film.year + 2 && Math.abs(own.minutes - certificate.minutes) <= TWIN_MINUTES))
    const alone = named.length === 1 && fits.length === 1
      && (certificate.dubbed || Math.abs(certificate.minutes - fits[0].runtime) <= EXACT_MINUTES)
    const film = twins.length === 1 ? twins[0] : twins.length === 0 && alone ? fits[0] : null
    if (film && !proven.has(film.id)) proven.set(film.id, { id: film.id, title: film.title, year: film.year, certificate: certificate.number })
  }
  return [...proven.values()]
}
