// Search by a person's name: who, of the people in the library, a search may mean. The
// engine's search then counts their films and series as matches (engine.js).
//
// - Everyone with MIN_TITLES stored titles is kept as one derived value (src/db/derived.js):
//   their names by sound (name-sound.js), best known first. The database picks from that list
//   the few a search may mean (possible): the whole of it, hundreds of KB, is never sent.
// - A whole name counts as much as a title that starts with the words ("clear"). A part of a
//   name ("anirudh") or its start ("rajini") counts less, so that a search for a title keeps
//   its titles first.
// - How close the name is and how well known the person is are weighed together: "rahman" is
//   A.R. Rahman before anyone called only Rahman. Someone little known is found by the whole
//   name alone, so that the words of a title ("master") do not bring up strangers.

import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { derivedValue, keptPart } from '../db/derived.js'
import { titles, languageClassifications, people, titlePeople } from '../db/schema.js'
import { nameSounds } from './name-sound.js'
import { STAR_NAMES } from './star-names.js'

const LIST = 'searched-people'
const MIN_TITLES = 3
// How many of them count as well known
const KNOWN = 600
const MAX_PEOPLE = 3
// What a whole name, whole words of one and the start of one are worth, so that "shankar" is
// the director Shankar before Yuvan Shankar Raja, and "rahman" A.R. Rahman before Rahman; and
// how much of the best one's worth another person needs to be meant as well
const WORTH = { 3: 1, 2: 0.12, 1: 0.08 }
const SHARE = 0.2
// Shorter than this says too little: a whole name or word of one, and the start of one
const MIN_SOUND = 3
const MIN_START = 5

// [[person id, how well known, names by sound (words with spaces, names with '|')], …], best
// known first: a lead counts in full, the tenth name of a cast a tenth, and a much-watched
// title more than an obscure one; Tamil titles ten times, as Tamil people are looked for here
function searchedPeople() {
  return derivedValue(LIST, async () => {
    const { rows } = await db.execute(sql`
      SELECT p.id, p.name, sum((ln(2 + COALESCE(t.vote_count, 0)) / (CASE WHEN tp.role = 'cast' THEN 1 + tp.position ELSE 1 END)
        * (CASE WHEN c.tamil_audio = 'original' THEN 10 ELSE 1 END))::numeric)::float AS known
      FROM ${titlePeople} tp
      JOIN ${people} p ON p.id = tp.person_id
      JOIN ${titles} t ON t.id = tp.title_id
      JOIN ${languageClassifications} c ON c.title_id = t.id
      GROUP BY p.id, p.name
      HAVING count(DISTINCT t.id) >= ${MIN_TITLES}
      ORDER BY known DESC, p.id`)
    return rows.map(({ id, name, known }) => [id, Math.round(known),
      [...new Set([name, ...(STAR_NAMES[id] || [])].map((each) => nameSounds(each).join(' ')).filter(Boolean))].join('|')])
  })
}

// How closely a search's sound fits one name: 3 the whole name, 2 whole words of it (next to
// each other, or a first and a last name with others between), 1 the start of it or of a word
function closeness(sounds, asked, joined) {
  const words = sounds.split(' ')
  if (words.join('') === joined) return 3
  let best = 0
  for (let from = 0; from < words.length; from++) {
    const rest = words.slice(from).join('')
    if (!rest.startsWith(joined)) continue
    for (let to = from + 1; to <= words.length; to++) if (words.slice(from, to).join('') === joined) return 2
    if (joined.length >= MIN_START) best = 1
  }
  if (asked.length > 1) {
    let next = 0
    for (const word of words) if (word === asked[next]) next++
    if (next === asked.length) return 2
  }
  return best
}

// The entries of the list a search may mean, as [place in the list, entry]: no one meantBy finds
// is missing, and it decides. Someone well known is one whose names hold the search's sound or
// all its words; anyone else has it as a whole name.
async function possible(asked, joined) {
  const names = sql`replace(person ->> 2, ' ', '')`
  const some = await keptPart(LIST, sql`(
    SELECT COALESCE(jsonb_agg(jsonb_build_array(at - 1, person) ORDER BY at), '[]')
    FROM jsonb_array_elements(value -> 'value') WITH ORDINALITY list(person, at)
    WHERE CASE WHEN at <= ${KNOWN}
      THEN position(${joined} IN ${names}) > 0 OR (${sql.join(asked.map((word) => sql`position(${word} IN person ->> 2) > 0`), sql` AND `)})
      ELSE position(${`|${joined}|`} IN '|' || ${names} || '|') > 0 END)`)
  return some ?? [...(await searchedPeople()).entries()]
}

// The people a search means: { ids, clear }, best first; clear when it is the whole name of a
// well-known person. null for none.
export async function peopleNamed(query) {
  const asked = nameSounds(query)
  const joined = asked.join('')
  return joined.length < MIN_SOUND ? null : meantBy(await possible(asked, joined), query)
}

// The same, from entries of the list, each with its place in it
export function meantBy(entries, query) {
  const asked = nameSounds(query)
  const joined = asked.join('')
  if (joined.length < MIN_SOUND) return null
  const found = []
  for (const [index, [id, known, names]] of entries) {
    const fit = index < KNOWN ? Math.max(...names.split('|').map((each) => closeness(each, asked, joined)))
      : names.split('|').some((each) => each.replaceAll(' ', '') === joined) ? 3 : 0
    if (fit) found.push({ id, fit, worth: known * WORTH[fit], isKnown: index < KNOWN })
  }
  if (found.length === 0) return null
  const best = found.reduce((one, other) => (other.worth > one.worth ? other : one))
  const meant = found.filter((person) => person === best || (person.fit >= best.fit && person.worth >= best.worth * SHARE))
    .sort((a, b) => b.worth - a.worth).slice(0, MAX_PEOPLE)
  return { ids: meant.map((person) => person.id), clear: best.fit === 3 && best.isKnown }
}
