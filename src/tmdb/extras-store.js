// Stores what a sync keeps about a title beyond its own row (normalizeStoredExtras in
// client.js): who worked on it, where it streams, its certificate and its translations.
// One transaction per title, or one statement for a title new to us, so a title never has half
// of it.

import { eq, getTableColumns, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { people, streamingProviders, titleDetails, titlePeople, titles, titleStreaming, titleTranslations } from '../db/schema.js'
import { classifyFromPrimaryLanguage } from '../language/classification-service.js'
import { keepSyncedExtras, newDetails } from './details-store.js'
import { isoDate } from '../helpers.js'

const byId = (a, b) => a.id - b.id

// What is stored for a title's streaming services, given what was stored before and what TMDB
// lists now ({ IN: { '119': ['flatrate'] } }). A service the title is still on keeps the day
// it was first seen there; a new one gets today; and on the first check of a title nothing
// gets a day (null), because it may have been there for years.
export function mergeStreaming(previous, current, { today = isoDate(), firstCheck = false } = {}) {
  const merged = {}
  for (const [region, services] of Object.entries(current || {})) {
    merged[region] = {}
    for (const [providerId, kinds] of Object.entries(services)) {
      const known = previous?.[region]?.[providerId]
      merged[region][providerId] = { kinds, since: known ? known.since ?? null : (firstCheck ? null : today) }
    }
  }
  return merged
}

// The day a title was first seen on any service, per country ({ IN: '2026-12-04' }), given
// what was stored and what TMDB lists now. A country gets today when the title had no
// service there at the last check; keeps its day while the title stays on any service there
// (a renamed service, or a move from one to another, changes nothing); and is left out when
// the day is not known: the title was already streaming there the first time we looked.
export function mergeStreamingSince(previousSince, previousProviders, current, { today = isoDate(), firstCheck = false } = {}) {
  const since = {}
  for (const [region, services] of Object.entries(current || {})) {
    if (Object.keys(services || {}).length === 0) continue
    const wasStreaming = Object.keys(previousProviders?.[region] || {}).length > 0
    if (!wasStreaming) {
      if (!firstCheck) since[region] = today
    } else if (previousSince?.[region]) {
      since[region] = previousSince[region]
    }
  }
  return since
}

// The columns of the title's own row that come with its extras
export function extrasTitleColumns(extras) {
  return {
    age_rating: extras.ageRating ?? null,
    runtime: extras.minutes ?? null,
    extras_synced_at: sql`now()`,
  }
}

// The rows of a title's extras. People and services are shared by many titles and written by
// concurrent syncs: always in id order, so two of them never wait on each other in a circle
const personsOf = (extras) => [...new Map(extras.people.map((entry) => [entry.person.id, entry.person])).values()].sort(byId)
const servicesOf = (extras) => [...extras.providers].sort(byId)
const creditsOf = (titleId, extras) => extras.people.map((entry) => ({
  id: `${titleId}:${entry.role}:${entry.person.id}`,
  title_id: titleId,
  person_id: entry.person.id,
  role: entry.role,
  position: entry.position,
}))
const translationsOf = (titleId, extras) => extras.translations.map((translation) => ({
  id: `${titleId}:${translation.language}`,
  title_id: titleId,
  language: translation.language,
  title: translation.title,
  overview: translation.overview,
}))

const writePeople = (tx, persons) => tx.insert(people).values(persons).onConflictDoUpdate({
  target: people.id,
  set: {
    name: sql`excluded.name`,
    profile_path: sql`excluded.profile_path`,
    known_for: sql`excluded.known_for`,
    popularity: sql`excluded.popularity`,
    updated_at: sql`now()`,
  },
})

// Stores a title new to us with all that belongs to it, its language included, in one statement:
// a hosted database counts every statement, and someone is waiting for the page. columns: its
// row's. Returns the stored row, or null when the title turned out to be stored already (someone
// else opened it in the same moment): then it is for the caller to bring it up to date.
// The title comes first and the people after it, as in the transaction of a sync. A service we
// know keeps its name, which the syncs renew.
export async function storeNewTitle(columns, extras, mediaType) {
  const { id } = columns
  const insert = (table, rows) => db.insert(table).values(rows).onConflictDoNothing()
  const persons = personsOf(extras)
  const services = servicesOf(extras)
  const translations = translationsOf(id, extras)
  const parts = [
    persons.length && writePeople(db, persons),
    persons.length && insert(titlePeople, creditsOf(id, extras)),
    services.length && insert(streamingProviders, services),
    insert(titleStreaming, { title_id: id, providers: mergeStreaming(null, extras.streaming, { firstCheck: true }), digital_dates: extras.digitalDates, streaming_since: {} }),
    translations.length && insert(titleTranslations, translations),
    extras.details && insert(titleDetails, newDetails(id, mediaType, columns.release_date, extras.details)),
    classifyFromPrimaryLanguage(id, columns.tmdb_language),
  ].filter(Boolean)
  const { rows: [row] } = await db.execute(sql`WITH new_title AS ${insert(titles, columns).returning()},
    ${sql.join(parts.map((part, index) => sql`${sql.identifier(`part_${index}`)} AS ${part}`), sql`, `)}
    SELECT * FROM new_title`)
  if (!row) return null
  return Object.fromEntries(Object.entries(getTableColumns(titles)).map(([key, column]) => [key, row[column.name] === null ? null : column.mapFromDriverValue(row[column.name])]))
}

// Writes the extras in a transaction the caller holds (TMDBService.syncTitle writes the
// title's row in the same one).
// mediaType and releaseDate: the title's, for how long its details page's extras stay fresh
// isNew: the title's row was made in this same transaction, so nothing is stored for it yet and
// there is nothing to clear or compare with
export async function writeTitleExtras(tx, titleId, extras, { today = isoDate(), mediaType = 'movie', releaseDate = null, isNew = false } = {}) {
  const persons = personsOf(extras)
  if (persons.length) await writePeople(tx, persons)
  if (!isNew) await tx.delete(titlePeople).where(eq(titlePeople.title_id, titleId))
  if (persons.length) await tx.insert(titlePeople).values(creditsOf(titleId, extras)).onConflictDoNothing()

  const services = servicesOf(extras)
  if (services.length) {
    await tx.insert(streamingProviders).values(services).onConflictDoUpdate({
      target: streamingProviders.id,
      set: { name: sql`excluded.name`, logo_path: sql`excluded.logo_path`, updated_at: sql`now()` },
    })
  }
  const [stored] = isNew ? []
    : await tx.select({ providers: titleStreaming.providers, streaming_since: titleStreaming.streaming_since }).from(titleStreaming).where(eq(titleStreaming.title_id, titleId))
  const providers = mergeStreaming(stored?.providers, extras.streaming, { today, firstCheck: !stored })
  const since = mergeStreamingSince(stored?.streaming_since, stored?.providers, extras.streaming, { today, firstCheck: !stored })
  await tx.insert(titleStreaming).values({ title_id: titleId, providers, digital_dates: extras.digitalDates, streaming_since: since })
    .onConflictDoUpdate({ target: titleStreaming.title_id, set: { providers, digital_dates: extras.digitalDates, streaming_since: since, checked_at: sql`now()` } })

  if (!isNew) await tx.delete(titleTranslations).where(eq(titleTranslations.title_id, titleId))
  if (extras.translations.length) await tx.insert(titleTranslations).values(translationsOf(titleId, extras)).onConflictDoNothing()

  if (extras.details) await keepSyncedExtras(titleId, mediaType, releaseDate, extras.details, tx)
}
