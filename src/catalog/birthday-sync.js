// Looks up the birthdays of the best-known people, for the lists of this week's and this
// month's birthday stars (src/catalog/browse.js).
//
// Only the people who can be a birthday star are asked about (BIRTHDAY_STARS, with a margin),
// under two hundred of them. A birthday does not change, but TMDB's data may be kept six months
// at most (src/tmdb/storage-limit.js), so each one is asked about again after
// REFRESH_AFTER_DAYS. One TMDB request per person, so the first run after an update takes a
// minute and later runs ask only about the names that move up and the ones due again.

import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { people } from '../db/schema.js'
import { tmdbClient } from '../tmdb/service.js'
import { LANGUAGES, BIRTHDAY_STARS, MIN_TITLES_OFFERED, rankedPeople, clearBrowseCache } from './browse.js'
import { errorMessage } from '../db/health.js'
import { REFRESH_AFTER_DAYS } from '../tmdb/storage-limit.js'

// Enough for everyone who can be a birthday star in one run
const PEOPLE_PER_RUN = 400
// How far below the stars' cut-off people are asked about, so a name that moves up the list
// is already known
const MARGIN = 20
// Failures in a row that stop the run
const FAILS_BEFORE_STOP = 5

// The ids of the people who can be a birthday star: the best-known actors, directors and
// music directors of each language, and a few more
async function offeredPeople() {
  const ids = new Set()
  for (const language of Object.keys(LANGUAGES)) {
    for (const [facet, count] of Object.entries(BIRTHDAY_STARS)) {
      const ranked = await rankedPeople({ language, media: 'm', facet }, { limit: count + MARGIN, minTitles: MIN_TITLES_OFFERED })
      for (const person of ranked) ids.add(person.id)
    }
  }
  return [...ids]
}

// Asks TMDB for the birthday of each offered person who has none stored, or one looked up more
// than REFRESH_AFTER_DAYS ago, and stores it ('' when TMDB has none, so the person is not
// asked about again until then). A sync step: returns { succeeded, failed, total, errors }.
export async function syncBirthdays({ limit = PEOPLE_PER_RUN } = {}) {
  const result = { succeeded: 0, failed: 0, total: 0, errors: [] }
  const offered = await offeredPeople()
  if (offered.length === 0) return result
  const unknown = await db.select({ id: people.id, name: people.name }).from(people)
    .where(and(inArray(people.id, offered), sql`(${people.birthday} IS NULL OR ${people.birthday_checked_at} IS NULL
      OR ${people.birthday_checked_at} < now() - make_interval(days => ${REFRESH_AFTER_DAYS}))`))
    // never looked up first, then the oldest
    .orderBy(sql`${people.birthday} IS NOT NULL`, sql`${people.birthday_checked_at} ASC NULLS FIRST`, people.id)
    .limit(limit)
  let failsInARow = 0
  for (const person of unknown) {
    result.total += 1
    try {
      const birthday = await tmdbClient.getPersonBirthday(person.id)
      await db.update(people).set({ birthday, birthday_checked_at: sql`now()` }).where(eq(people.id, person.id))
      result.succeeded += 1
      failsInARow = 0
    } catch (error) {
      result.failed += 1
      result.errors.push(`${person.name}: ${errorMessage(error)}`)
      // TMDB is refusing or cannot be reached (or the database writes): the rest would fail
      // the same way, and wait for the next run
      if (++failsInARow >= FAILS_BEFORE_STOP) break
    }
  }
  // the birthday list's drop-down is read from these
  if (result.succeeded > 0) clearBrowseCache()
  console.log(`[birthdays] ${result.succeeded} looked up${result.failed ? `, ${result.failed} failed` : ''}`)
  return result
}
