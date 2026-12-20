// The age a title is certified for, and the age limit of an install link (a kids profile).
//
// A title's age is the youngest age its certificates allow: 0 (everyone), 7, 13, 16 or 18.
// It is worked out when the title is fetched from TMDB and stored (titles.age_rating), from
// the Indian and the US certificate together: the stricter of the two counts. One country
// is not enough: TMDB lists "Law & Order: Special Victims Unit" and "Criminal Minds" as U in
// India, and "The Shawshank Redemption" too; their US certificates (TV-14, R) say otherwise.
// A title with no certificate we can read has no age (null), and an install link with an
// age limit never shows it: for a child, unknown is not the same as suitable.

// India (CBFC; the streaming services use the same letters). The plain UA of before 2024 had
// no age; it advised guidance under 12, so it stands with U/A 13+.
const INDIA = { U: 0, 'UA7+': 7, UA: 13, 'UA13+': 13, 'UA16+': 16, A: 18, S: 18 }

// United States (films: MPA; series: TV Parental Guidelines). PG stands with U/A 7+: it is
// what most family animation carries. TV-PG does not: it covers sitcoms and talk shows made
// for adults, so it stands with 13. TV-14 is past a limit of 13.
const UNITED_STATES = { G: 0, 'TV-Y': 0, 'TV-G': 0, 'TV-Y7': 7, 'TV-Y7-FV': 7, PG: 7, 'TV-PG': 13, 'PG-13': 13, 'TV-14': 16, R: 18, 'NC-17': 18, 'TV-MA': 18 }

const AGES = { IN: INDIA, US: UNITED_STATES }

// The countries whose certificates are read, the audience's own first
export const CERTIFICATE_COUNTRIES = ['IN', 'US']

// The limits an install link can set: the age of the child it is for, and what that allows
// in Indian certificates
export const AGE_LIMITS = [
  { age: 0, label: 'Under 7', allows: 'U only, no horror' },
  { age: 7, label: '7 to 12', allows: 'U and U/A 7+, no horror' },
  { age: 13, label: '13 to 15', allows: 'up to U/A 13+, and the older UA' },
  { age: 16, label: '16 and 17', allows: 'everything except A' },
]
const LIMIT_AGES = new Set(AGE_LIMITS.map((limit) => limit.age))

// The limit a kids profile gets unless the person picks another
export const KIDS_AGE_LIMIT = 7

// The two youngest limits leave out horror as well, whatever the certificate says. India's
// censor board has certified horror films U ("Chandramukhi", "Kanchana 2"): a U there says
// the film needed no cuts, not that a child of six should watch it. TMDB's genre names; its
// series genres have no horror, so this is about films.
const GENRES_NOT_FOR_CHILDREN = ['Horror']
const CHILD_LIMIT = 7

// The genres a limit leaves out: a list of TMDB genre names, empty for the older limits and
// for no limit
export function genresHiddenUnder(limit) {
  return limit !== null && limit !== undefined && limit <= CHILD_LIMIT ? GENRES_NOT_FOR_CHILDREN : []
}

// Whether a title is of a genre the limit leaves out. genres: as stored, a JSON list of
// names in text ('["Horror","Thriller"]'), or the list itself. The name is looked for with
// its quotes, the way the database does it (userFilterConditions in engine.js).
export function hasHiddenGenre(genres, limit) {
  const text = Array.isArray(genres) ? JSON.stringify(genres) : String(genres || '')
  return genresHiddenUnder(limit).some((name) => text.includes(JSON.stringify(name)))
}

// TMDB spells Indian certificates several ways ("U/A 7+", "UA 7+", "ua7+"): one spelling
const spelling = (certification) => String(certification || '').toUpperCase().replace(/[\s/]+/g, '')

// The age one certificate stands for, or null when it is not one we know (NR, a typo, none)
export function certificateAge(country, certification) {
  const age = AGES[country]?.[spelling(certification)]
  return age === undefined ? null : age
}

// A title's age from its certificates by country ({ IN: 'U', US: 'PG-13' }): the highest
// age any of them gives, or null when none of them is readable
export function ageRating(certificates) {
  let age = null
  for (const country of CERTIFICATE_COUNTRIES) {
    const known = certificateAge(country, certificates?.[country])
    if (known !== null && (age === null || known > age)) age = known
  }
  return age
}

// An age limit from settings: one of AGE_LIMITS' ages, null for none, undefined for anything else
export function parseAgeLimit(value) {
  if (value === null || value === undefined || value === '') return null
  // a number, or a number as the configure page's drop-down sends it ("7"); never true/false
  const age = typeof value === 'number' ? value : (typeof value === 'string' && /^\d{1,2}$/.test(value.trim()) ? Number(value) : NaN)
  return LIMIT_AGES.has(age) ? age : undefined
}

// A limit kept in an install link that this version does not offer (another version made the
// link): the nearest stricter limit it does offer, so a kids profile never opens up
export function nearestStricterAgeLimit(value) {
  const age = Number(value)
  const within = [...LIMIT_AGES].filter((limit) => limit <= age)
  return within.length ? Math.max(...within) : Math.min(...LIMIT_AGES)
}

// Whether a title may be shown under a limit: it has an age, and the age is within it
export function withinAgeLimit(ageRatingOfTitle, limit) {
  if (limit === null || limit === undefined) return true
  return ageRatingOfTitle !== null && ageRatingOfTitle !== undefined && ageRatingOfTitle <= limit
}
