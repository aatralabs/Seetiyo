// Works out Deepavali as kept in Tamil Nadu (Naraka Chaturdashi) for a run of years, from
// the positions of the sun and the moon, and prints them as the table in
// src/catalog/festivals.js. Run it only to extend that table; nothing reads it at run time.
// Usage: node scripts/deepavali-dates.mjs [first year] [last year]   (default 1940 2040)
//
// The rule:
//   - The sun enters sidereal Libra (Tula sankranti, about 17 October; Lahiri ayanamsa).
//   - Deepavali's Amavasya is the first new moon after that moment.
//   - Amavasya begins when the moon is 12 degrees short of the sun (elongation 348).
//   - Tamil Nadu keeps Deepavali on the day whose dawn (taken as 5 a.m. IST) still has
//     Chaturdashi, the day before Amavasya: the IST date of (Amavasya begins - 5 hours).
// Sun and moon: Meeus, Astronomical Algorithms, chapters 25 and 47 (the moon to its largest
// terms, within a few minutes of arc, which is a few minutes of time at a new moon).
//
// How the table was checked (December 2026):
//   - Every year from 2000 to 2025 matches the published Tamil Nadu holiday.
//   - The years whose new moon falls within a day and a half of the sankranti are marked
//     below; they are where the rule gets decided. Each was checked against the library's
//     release dates. One is set by hand: 1963, when the new moon of 17 October came hours
//     after the sankranti and Deepavali was kept a month later, on 15 November (Karpagam
//     opened for it).
//   - Of 42 years whose release dates show a Deepavali spike, 32 agree within a day. The
//     others are recent years in which ordinary Fridays are busier, and their dates are the
//     published ones.

// Years set by hand, as month-day (see above)
const SET_BY_HAND = { 1963: '11-15' }

const rad = Math.PI / 180
const norm = (deg) => ((deg % 360) + 360) % 360
const sin = (deg) => Math.sin(deg * rad)

// Julian day <-> UTC date
const jdOf = (date) => date.getTime() / 86400000 + 2440587.5
const dateOf = (jd) => new Date((jd - 2440587.5) * 86400000)

function sunLongitude(jd) {
  const T = (jd - 2451545.0) / 36525
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(M) + (0.019993 - 0.000101 * T) * sin(2 * M) + 0.000289 * sin(3 * M)
  return norm(L0 + C)
}

// [D, M, M', F, coefficient in millionths of a degree]
const MOON_TERMS = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314], [0, 0, 2, 0, 213618], [0, 1, 0, 0, -185116], [0, 0, 0, 2, -114332],
  [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066], [2, 0, 1, 0, 53322], [2, -1, 0, 0, 45758], [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528], [0, 0, 1, -2, 10980], [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034],
  [4, 0, -2, 0, 8548], [2, 1, -1, 0, -7888], [2, 1, 0, 0, -6766], [1, 0, -1, 0, -5163], [1, 1, 0, 0, 4987], [2, -1, 1, 0, 4036],
  [2, 0, 2, 0, 3994], [4, 0, 0, 0, 3861], [2, 0, -3, 0, 3665], [0, 1, -2, 0, -2689], [2, 0, -1, 2, -2602], [2, -1, -2, 0, 2390],
  [1, 0, 1, 0, -2348], [2, -2, 0, 0, 2236], [0, 1, 2, 0, -2120], [0, 2, 0, 0, -2069], [2, -2, -1, 0, 2048], [2, 0, 1, -2, -1773],
  [2, 0, 0, 2, -1595], [4, -1, -1, 0, 1215], [0, 0, 2, 2, -1110], [3, 0, -1, 0, -892], [2, 1, 1, 0, -810], [4, -1, -2, 0, 759],
  [0, 2, -1, 0, -713], [2, 2, -1, 0, -700], [2, 1, -2, 0, 691], [2, -1, 0, -2, 596], [4, 0, 1, 0, 549], [0, 0, 4, 0, 537],
  [4, -1, 0, 0, 520], [1, 0, -2, 0, -487],
]

function moonLongitude(jd) {
  const T = (jd - 2451545.0) / 36525
  const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T
  const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T
  const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T
  const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T
  const F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T * T
  const E = 1 - 0.002516 * T - 0.0000074 * T * T
  let sum = 0
  for (const [d, m, mp, f, coefficient] of MOON_TERMS) {
    const e = Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1
    sum += coefficient * e * sin(d * D + m * M + mp * Mp + f * F)
  }
  sum += 3958 * sin(119.75 + 131.849 * T) + 1962 * sin(L - F) + 318 * sin(53.09 + 479264.290 * T)
  return norm(L + sum / 1e6)
}

// How far the moon is ahead of the sun, 0-360 (0 at new moon, 348 where Amavasya begins)
const elongation = (jd) => norm(moonLongitude(jd) - sunLongitude(jd))

// The moment near `guess` when a steadily rising angle reaches `target` degrees
function when(angleAt, target, guess, degreesPerDay) {
  let jd = guess
  for (let i = 0; i < 12; i++) {
    let diff = norm(target - angleAt(jd))
    if (diff > 180) diff -= 360
    jd += diff / degreesPerDay
  }
  return jd
}

// Lahiri ayanamsa: the gap between the tropical and the sidereal zodiac
const ayanamsa = (jd) => 23.853 + 0.0139689 * ((jd - 2451545.0) / 365.25)
const siderealSun = (jd) => norm(sunLongitude(jd) - ayanamsa(jd))

const IST = 5.5 / 24
const DAWN = 5 / 24

// Deepavali of a year: { day: 'MM-DD', marginal } where marginal says the new moon fell
// within a day and a half of the sankranti
function deepavali(year) {
  const sankranti = when(siderealSun, 180, jdOf(new Date(Date.UTC(year, 9, 17))), 0.99)
  const newMoons = []
  for (let guess = jdOf(new Date(Date.UTC(year, 8, 25))); guess < jdOf(new Date(Date.UTC(year, 11, 5))); guess += 10) {
    const newMoon = when(elongation, 0, guess, 12.19)
    if (!newMoons.some((known) => Math.abs(known - newMoon) < 1)) newMoons.push(newMoon)
  }
  newMoons.sort((a, b) => a - b)
  const newMoon = newMoons.find((jd) => jd > sankranti)
  const amavasya = when(elongation, 348, newMoon - 1, 12.19)
  const day = dateOf(Math.floor(amavasya + IST - DAWN + 0.5) - 0.5).toISOString().slice(5, 10)
  return { day, marginal: newMoons.some((jd) => Math.abs(jd - sankranti) < 1.5) }
}

const [first = 1940, last = 2040] = process.argv.slice(2).map(Number)
const marginal = []
for (let decade = Math.floor(first / 10) * 10; decade <= last; decade += 10) {
  const days = []
  for (let year = Math.max(decade, first); year <= Math.min(decade + 9, last); year++) {
    const result = deepavali(year)
    if (result.marginal) marginal.push(year)
    days.push(`'${SET_BY_HAND[year] || result.day}'`)
  }
  console.log(`  ${days.join(', ')}, // ${decade}${decade + 9 <= last ? 's' : ''}`)
}
console.log(`\nYears to check by hand (new moon close to the sankranti): ${marginal.join(', ') || 'none'}`)
for (const [year, day] of Object.entries(SET_BY_HAND)) console.log(`Set by hand: ${year} ${day}`)
