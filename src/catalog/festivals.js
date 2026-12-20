// Festival releases: the films that came out for Pongal, Tamil New Year or Deepavali.
//
// Tamil cinema keeps its big films for these days, so "what came out for Pongal" is a list
// people ask for. Nobody tags films that way: TMDB has a release date and nothing more. A film
// counts as a festival release when its release date falls in the festival's window of that
// year: the days up to the festival on which its films open. The windows were read off the
// library's own release dates (December 2026): on 14 January there are ten times the films
// of an ordinary day, and the days before it are well above one too.
//
// Pongal and Tamil New Year keep their date every year (the solar calendar; it moves by a
// day at most). Deepavali follows the moon, so its date is a table.

// Deepavali as kept in Tamil Nadu (Naraka Chaturdashi, the day before the new moon of
// Aippasi; North India's Diwali is the same day or the next), 1940 to 2040, as month-day.
// Worked out from the positions of the sun and moon by scripts/deepavali-dates.mjs, which
// also says how it was checked. One year is set by hand, 1963: the new moon of 17 October
// fell within hours of the sun entering Libra, which is where the rule gets decided, and
// Deepavali was kept a month later, on 15 November (Karpagam opened for it).
const FIRST_DEEPAVALI_YEAR = 1940
const DEEPAVALI = [
  '10-30', '10-19', '11-07', '10-28', '10-16', '11-03', '10-23', '11-11', '10-31', '10-21', // 1940s
  '11-09', '10-29', '10-17', '11-05', '10-25', '11-13', '11-01', '10-22', '11-10', '10-31', // 1950s
  '10-19', '11-07', '10-27', '11-15', '11-03', '10-23', '11-11', '11-01', '10-21', '11-09', // 1960s
  '10-29', '10-18', '11-04', '10-25', '11-13', '11-02', '10-22', '11-10', '10-30', '10-20', // 1970s
  '11-06', '10-26', '11-14', '11-04', '10-23', '11-11', '11-01', '10-21', '11-08', '10-28', // 1980s
  '10-17', '11-05', '10-24', '11-13', '11-02', '10-23', '11-10', '10-30', '10-19', '11-07', // 1990s
  '10-26', '11-14', '11-04', '10-24', '11-11', '11-01', '10-21', '11-08', '10-27', '10-17', // 2000s
  '11-05', '10-26', '11-13', '11-02', '10-22', '11-10', '10-29', '10-18', '11-06', '10-27', // 2010s
  '11-14', '11-04', '10-24', '11-12', '10-31', '10-20', '11-08', '10-28', '10-17', '11-05', // 2020s
  '10-25', '11-13', '11-02', '10-22', '11-09', '10-30', '10-18', '11-06', '10-27', '11-15', // 2030s
  '11-03', // 2040
]

// Deepavali of a year as YYYY-MM-DD, or null for a year outside the table
export function deepavaliDate(year) {
  const day = DEEPAVALI[year - FIRST_DEEPAVALI_YEAR]
  return day ? `${year}-${day}` : null
}

// The festivals, in the order of the year.
//   fixed: the window as month-day, the same every year. It starts a day before the films
//     open in India: TMDB's date is the first release anywhere, and a big film's shows abroad
//     often start the evening before (Good Bad Ugly, 10 April 2025, is 9 April on TMDB;
//     Parasakthi, 10 January 2026, is 9 January). The 9th is a quiet day otherwise.
//   moving: the festival's date for a year, with the days before and after it that count.
//     Deepavali films open on the day or on the Friday before it, three days back at most.
//     One more day each side: the table can be a day off for a year it was not checked
//     against, and so can a release date on TMDB.
//   also: other names the festival goes by, accepted where a name is read
export const FESTIVALS = [
  { key: 'pongal', label: 'Pongal', fixed: { from: '01-09', to: '01-15' } },
  { key: 'newyear', label: 'Tamil New Year', fixed: { from: '04-09', to: '04-14' }, also: ['puthandu'] },
  { key: 'diwali', label: 'Diwali', moving: { date: deepavaliDate, before: 4, after: 1 }, also: ['deepavali'] },
]

const simple = (text) => String(text ?? '').toLowerCase().replace(/[^a-z]+/g, '')

// A festival by its key, its name or another name for it ("pongal", "Tamil New Year",
// "Deepavali"), or null
export function festivalNamed(name) {
  const wanted = simple(name)
  if (!wanted) return null
  return FESTIVALS.find((festival) => festival.key === wanted || simple(festival.label) === wanted || (festival.also || []).includes(wanted)) || null
}

const DAY_MS = 86400000
const shifted = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

// A festival's release window in one year: { from, to } as YYYY-MM-DD, or null when the
// festival's date for that year is not known
export function festivalWindow(festival, year) {
  if (festival.fixed) return { from: `${year}-${festival.fixed.from}`, to: `${year}-${festival.fixed.to}` }
  const day = festival.moving.date(year)
  return day ? { from: shifted(day, -festival.moving.before), to: shifted(day, festival.moving.after) } : null
}

// Every release date that counts for a festival that moves, in all the years its date is
// known up to `lastYear`: what a database query compares release dates with
export function movingFestivalDates(festival, lastYear) {
  const dates = []
  for (let year = FIRST_DEEPAVALI_YEAR; year <= lastYear; year++) {
    const window = festivalWindow(festival, year)
    if (!window) continue
    for (let day = window.from; day <= window.to; day = shifted(day, 1)) dates.push(day)
  }
  return dates
}

// Whether a release date (YYYY-MM-DD) is within a festival's window of its year
export function isFestivalRelease(festival, releaseDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(releaseDate || ''))) return false
  const window = festivalWindow(festival, Number(releaseDate.slice(0, 4)))
  return Boolean(window) && releaseDate >= window.from && releaseDate <= window.to
}
