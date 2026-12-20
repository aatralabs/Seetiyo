// Adult (erotic) titles, from TMDB data. TMDB's own adult flag marks only pornographic
// titles, and Indian erotic web series (Mastram, Charmsukh, Gandii Baat) are not flagged,
// have no age rating and plain genres (Drama, Comedy). What does mark them:
//   - the network: ULLU and similar services stream only adult series
//   - TMDB keywords such as "softcore", "erotica" or "pink film"
//   - the description ("erotic", "softcore", "sensual", "steamy") or title ("Emmanuelle")
//   - the US rating NC-17 (adults only)
// Measured on 2026-12-07 against 1,413 films from erotic MDBList lists and 591 normal films
// (TMDB popular and top rated, and this addon's own catalogue): it catches 45% of the erotic
// films (the rest have nothing on TMDB that marks them) and hides 3 normal films, all with
// adult content (9 Songs, A Clockwork Orange, Shanthi Appuram Nithya). Words that also
// appear in mainstream descriptions are left out: "sex" ("romance and sex", "a sex and
// corruption scandal"), "sexy" ("Size Sexy"), "playboy" (a womaniser).
// Used by dub detection (adult titles are never shown as Tamil dubs) and by the
// "Hide adult titles" preference.

// TMDB network names (lowercase, whole name) of streaming services that carry only adult series
const ADULT_NETWORKS = new Set([
  'ullu', 'kooku', 'hotshots', 'primeshots', 'rabbit movies', 'nuefliks', 'fliz movies', 'cineprime',
  'uncut adda', 'feneo', 'hothit', 'voovi', 'primeplay', 'besharams', 'tadka prime', 'yessma',
])
// Not 'erotic thriller', 'sex', 'eroticism', 'seduction', 'threesome' or 'nudity': TMDB puts them
// on mainstream titles too (American Horror Story, Verity, Eyes Wide Shut, Elite, Titanic)
const ADULT_KEYWORDS = new Set([
  'softcore', 'erotica', 'erotic', 'erotic movie', 'erotic drama', 'sexploitation',
  'pink film', 'voyeur', 'nymphomaniac',
])
const ADULT_DESCRIPTION = /\b(erotic|erotica|softcore|sensual|steamy|horny|insatiable|porn|porno|pornographic|emmanuelle|nympho|nymphomaniac)\b/i
const ADULT_TITLE = /\b(erotic|erotica|erotik|porn|porno|softcore|emmanuelle|nympho|nymphomaniac)\b/i
// US ratings that mean adults only (movie release dates; series have no such rating)
const ADULT_RATINGS = new Set(['NC-17', 'X'])

// details: a TMDB movie or series details payload with keywords appended
// (movies: keywords.keywords, series: keywords.results), and for movies release_dates when
// available. List results (no keywords) are judged on what they have.
export function isAdultTitle(details) {
  if (!details) return false
  if (details.adult === true) return true
  if ((details.networks || []).some((network) => ADULT_NETWORKS.has(String(network.name || '').trim().toLowerCase()))) return true
  const keywords = details.keywords?.keywords || details.keywords?.results || []
  if (keywords.some((keyword) => ADULT_KEYWORDS.has(String(keyword.name || '').trim().toLowerCase()))) return true
  if (ADULT_DESCRIPTION.test(details.overview || '')) return true
  if ([details.title, details.name, details.original_title, details.original_name].some((title) => ADULT_TITLE.test(title || ''))) return true
  const us = (details.release_dates?.results || []).find((country) => country.iso_3166_1 === 'US')
  return (us?.release_dates || []).some((release) => ADULT_RATINGS.has(String(release.certification || '').trim()))
}
