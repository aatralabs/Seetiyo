// Database schema for Seetiyo addon
// Using Drizzle ORM with PostgreSQL. Every table has row-level security (.enableRLS()): Supabase
// offers each table through its own web API, and with security on and no policies it gets nothing
// there. Seetiyo connects as the tables' owner, which security does not hold back.

import { sql } from 'drizzle-orm'
import { pgTable, text, integer, smallint, real, boolean, timestamp, date, index, uniqueIndex, jsonb, check } from 'drizzle-orm/pg-core'

const tz = { withTimezone: true }

// Content titles table - primary metadata from TMDB
export const titles = pgTable('titles', {
  id: text('id').primaryKey(),
  tmdb_id: integer('tmdb_id').notNull(),
  title: text('title').notNull(),
  original_title: text('original_title'),
  overview: text('overview'),
  release_date: text('release_date'),
  vote_average: real('vote_average'),
  vote_count: integer('vote_count'),
  popularity: real('popularity'),
  tmdb_language: text('tmdb_language'), // TMDB's original language
  media_type: text('media_type').notNull(), // 'movie' or 'tv'
  status: text('status'), // TMDB's: Released, Rumored, Planned, In Production, Returning Series, Ended, Canceled …
  // Series: air date of the most recent episode that has aired (YYYY-MM-DD); null for movies
  last_aired: text('last_aired'),
  // Series only: TMDB's show type (Scripted, Miniseries, Reality, Talk Show, News, Documentary,
  // Video); '' when TMDB has none. Reality, Talk Show and News go to the reality row only.
  // 'TV Serial' is ours: a TV channel's serial, in no row or list (src/catalog/tv-serials.js)
  series_type: text('series_type'),
  // Erotic/adult title (src/language/adult.js); null until synced with TMDB keywords
  is_adult: boolean('is_adult'),
  // TMDB title logo (relative path). null = not looked up yet; '' = TMDB has none
  logo_path: text('logo_path'),
  // IMDb id (tt…). null = not looked up yet; '' = TMDB has none
  imdb_id: text('imdb_id'),
  // Whose id it is: 'wikidata' when TMDB has none and it was found there (src/tmdb/imdb-ids.js);
  // null = TMDB's
  imdb_source: text('imdb_source'),
  // TMDB artwork paths (relative paths, e.g. /abc123.jpg)
  poster_path: text('poster_path'),
  backdrop_path: text('backdrop_path'),
  // Genres (stored as JSON text array of genre names)
  genres: text('genres'),
  // The youngest age the title is certified for: 0 (everyone), 7, 13, 16 or 18, the stricter
  // of its Indian and US certificates (src/catalog/age-rating.js). Null: no certificate we
  // can read. An install link with an age limit shows only titles at or under it.
  age_rating: smallint('age_rating'),
  // A film's running time in minutes; null for a series, or when TMDB has none. The rows and
  // lists leave out short films by it (isShortFilm in src/catalog/engine.js)
  runtime: smallint('runtime'),
  // When the people, streaming services, certificate and translations below were last
  // stored (src/tmdb/extras-store.js); null = never, so the next sync fetches them
  extras_synced_at: timestamp('extras_synced_at', tz),
  // What search matches against: the title and the original title without case, accents,
  // spaces or punctuation, so "bahubali" finds "Bāhubali" and "kgf" finds "K.G.F".
  // PostgreSQL keeps it up to date itself (search_fold() is created in drizzle/0000_seetiyo.sql).
  search_key: text('search_key').generatedAlwaysAs(sql`search_fold("title") || '|' || coalesce(search_fold("original_title"), '')`),
  // API metadata
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
}, (t) => [
  index('titles_tmdb_id_idx').on(t.tmdb_id),
  // Titles are served under their IMDb id when they have one (meta requests for tt…)
  index('titles_imdb_id_idx').on(t.imdb_id),
  index('titles_media_type_idx').on(t.media_type),
  // "Contains" search without reading every row (needs the pg_trgm extension)
  index('titles_search_key_trgm_idx').using('gin', t.search_key.op('gin_trgm_ops')),
]).enableRLS()

// People from TMDB credits: the main cast, directors, series creators and music composers
// of stored titles (title_people says who did what)
export const people = pgTable('people', {
  id: integer('id').primaryKey(), // TMDB person id
  name: text('name').notNull(),
  profile_path: text('profile_path'), // TMDB photo (relative path)
  known_for: text('known_for'), // TMDB department: Acting, Directing, Sound …
  popularity: real('popularity'),
  // Date of birth (YYYY-MM-DD), looked up for the best-known people only: the list of this
  // week's and this month's birthday stars reads it (src/catalog/birthday-sync.js).
  // null = not looked up; '' = TMDB has none
  birthday: text('birthday'),
  // When it was looked up: again after REFRESH_AFTER_DAYS, deleted after DELETE_AFTER_DAYS
  // (src/tmdb/storage-limit.js)
  birthday_checked_at: timestamp('birthday_checked_at', tz),
  updated_at: timestamp('updated_at', tz).defaultNow().notNull(),
  // The name as search compares it (search_fold: no capitals, accents, spaces or dots), so
  // "a r rahman" finds "A.R. Rahman" without folding every name on every search
  search_key: text('search_key').generatedAlwaysAs(sql`search_fold("name")`),
}).enableRLS()

// Who worked on a title. Replaced as a whole each time the title's details are fetched.
export const titlePeople = pgTable('title_people', {
  id: text('id').primaryKey(), // '<title_id>:<role>:<person_id>'
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  person_id: integer('person_id').notNull().references(() => people.id),
  role: text('role').notNull(), // 'cast' | 'director' | 'creator' | 'composer'
  position: integer('position').notNull(), // 0 = first billed / most credited
}, (t) => [
  index('title_people_title_id_idx').on(t.title_id),
  // "Every title with this actor / by this director"
  index('title_people_person_role_idx').on(t.person_id, t.role),
  check('title_people_role', sql`"role" IN ('cast', 'director', 'creator', 'composer')`),
]).enableRLS()

// Streaming services TMDB names (its watch-provider data comes from JustWatch)
export const streamingProviders = pgTable('streaming_providers', {
  id: integer('id').primaryKey(), // TMDB provider id
  name: text('name').notNull(),
  logo_path: text('logo_path'),
  updated_at: timestamp('updated_at', tz).defaultNow().notNull(),
}).enableRLS()

// Where a title can be streamed, for every country TMDB lists (one row per title).
// providers: { IN: { "119": { kinds: ['flatrate'], since: '2026-12-08' } } }. kinds are
// TMDB's: flatrate (subscription), free, ads. since: the day we first saw the title on that
// service there; null when it was already there the first time we looked.
// digital_dates: { IN: '2022-07-08' }: the first digital release TMDB lists per country.
// streaming_since: { IN: '2026-12-04' }: the day we first saw the title on any service in
// that country (the lists by streaming service are ordered by it). A country is missing when the title
// was already streaming there the first time we looked, since the day is not known then; and
// it goes when the title leaves every service there, so that coming back counts as new.
// Unlike the day kept per service, it is not reset when a service is renamed or the title
// moves from one service to another.
export const titleStreaming = pgTable('title_streaming', {
  title_id: text('title_id').primaryKey().references(() => titles.id, { onDelete: 'cascade' }),
  providers: jsonb('providers').notNull(),
  digital_dates: jsonb('digital_dates').notNull(),
  streaming_since: jsonb('streaming_since').notNull().default({}),
  checked_at: timestamp('checked_at', tz).defaultNow().notNull(),
}).enableRLS()

// A title's name and description in another language, where TMDB has them (Tamil today).
// Only kept when there is something to show: TMDB leaves a translation empty when it is the
// same as the original.
export const titleTranslations = pgTable('title_translations', {
  id: text('id').primaryKey(), // '<title_id>:<language>'
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  language: text('language').notNull(), // ISO 639-1, e.g. 'ta'
  title: text('title'),
  overview: text('overview'),
}, (t) => [
  index('title_translations_title_id_idx').on(t.title_id),
]).enableRLS()

// Tamil language classification - our differentiated feature
export const languageClassifications = pgTable('language_classifications', {
  id: text('id').primaryKey(),
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  // Language classification
  tamil_audio: text('tamil_audio').notNull(), // 'original', 'dubbed', 'unverified', 'english_fallback', 'unknown'
  last_verified: timestamp('last_verified'),
  is_verified: boolean('is_verified').default(false),
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
}, (t) => [
  // Exactly one classification per title
  uniqueIndex('language_classifications_title_id_unique').on(t.title_id),
  index('language_classifications_is_verified_idx').on(t.is_verified),
]).enableRLS()

// The titles of each home row, in order, as the update jobs last built them. The rows
// themselves (their names, what they hold) are defined in src/catalog/engine.js.
export const catalogResults = pgTable('catalog_results', {
  id: text('id').primaryKey(),
  catalog_id: text('catalog_id').notNull(),
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  // Position in catalog
  position: integer('position').notNull(),
  // Sort metrics
  sort_score: real('sort_score'),
  // Freshness
  fetched_at: timestamp('fetched_at').defaultNow(),
}, (t) => [
  // Catalog reads: WHERE catalog_id = ? ORDER BY position
  index('catalog_results_catalog_position_idx').on(t.catalog_id, t.position),
  index('catalog_results_title_id_idx').on(t.title_id),
]).enableRLS()

// Source membership snapshots, e.g. "this title is #12 in TMDB's weekly trending list".
// Each source is replaced as a whole on refresh; a failed fetch keeps the previous snapshot.
// (A single-column key is used instead of a composite primary key: drizzle-kit's
// pushSchema, which the test drift check uses, cannot introspect composite keys.)
export const titleSourceRankings = pgTable('title_source_rankings', {
  id: text('id').primaryKey(), // '<source>:<title_id>'
  source: text('source').notNull(), // 'tmdb_trending_movie_week' | 'tmdb_trending_tv_week'
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  rank: integer('rank').notNull(), // 1-based position in the source list
}, (t) => [
  uniqueIndex('title_source_rankings_source_title_unique').on(t.source, t.title_id),
  index('title_source_rankings_title_id_idx').on(t.title_id),
]).enableRLS()

// Automatic Tamil dub detection (src/language/dub-detector.js). One row per checked title,
// including titles that scored too low to show, so they are not refetched every run.
// No foreign key: a low-scoring title is never added to `titles`. id uses the titles.id
// format ('movie_tmdb_<id>'), so catalogs join on it.
export const dubDetections = pgTable('dub_detections', {
  id: text('id').primaryKey(),
  tmdb_id: integer('tmdb_id').notNull(),
  media_type: text('media_type').notNull(), // 'movie' or 'tv'
  score: real('score').notNull(), // 0..1: estimated probability of a Tamil audio version
  signals: jsonb('signals').notNull(), // extractDubSignals() output; lets a new model rescore offline
  model_version: text('model_version').notNull(),
  checked_at: timestamp('checked_at', tz).defaultNow().notNull(),
  // Since when it is shown as a Tamil dub (src/language/dub-changes.js); null: it isn't
  shown_since: timestamp('shown_since', tz),
}, (t) => [
  index('dub_detections_score_idx').on(t.score),
  check('dub_detections_score_range', sql`"score" >= 0 AND "score" <= 1`),
]).enableRLS()

// The titles that began (shown) or stopped being shown as Tamil dubs, and why, for the owner page;
// kept 90 days (src/language/dub-changes.js). No foreign key: a title can leave the library.
export const dubChanges = pgTable('dub_changes', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  title_id: text('title_id').notNull(),
  tmdb_id: integer('tmdb_id').notNull(),
  media_type: text('media_type').notNull(),
  title: text('title').notNull(),
  year: smallint('year'),
  language: text('language'),
  shown: boolean('shown').notNull(),
  source: text('source').notNull(), // Public list, a source's name (AniLumi), Wikipedia, TMDB, Estimate, You or Rule
  reason: text('reason').notNull(),
  changed_at: timestamp('changed_at', tz).defaultNow().notNull(),
}, (t) => [
  index('dub_changes_changed_at_idx').on(t.changed_at),
  index('dub_changes_title_id_idx').on(t.title_id),
]).enableRLS()

// What the owner set by hand on the owner page (src/db/corrections.js), kept apart from TMDB's data
// because every sync writes that anew. id: 'dub:<title id>' (value: whether it is a Tamil dub),
// 'hide:<title id>' (never stored or shown) or 'remake:<original TMDB id>:<remake TMDB id>' (that
// film is no remake of the other). title: what it was called then, for the list of corrections.
export const corrections = pgTable('corrections', {
  id: text('id').primaryKey(),
  title_id: text('title_id').notNull(),
  value: boolean('value').notNull().default(true),
  title: text('title').notNull(),
  made_at: timestamp('made_at', tz).defaultNow().notNull(),
}).enableRLS()

// What visitors of the page "Dub check" said of a title (src/catalog/dub-check.js), for the
// owner page: says 'dub' (it has a Tamil dub) or 'no-dub', and how often. Nothing about who said
// it. Gone once the owner dismisses it or corrects the title.
export const dubReports = pgTable('dub_reports', {
  id: text('id').primaryKey(), // "<title_id>:<says>"
  title_id: text('title_id').notNull().references(() => titles.id, { onDelete: 'cascade' }),
  says: text('says').notNull(),
  count: integer('count').default(1).notNull(),
  first_at: timestamp('first_at', tz).defaultNow().notNull(),
  last_at: timestamp('last_at', tz).defaultNow().notNull(),
}, (t) => [
  index('dub_reports_title_id_idx').on(t.title_id),
]).enableRLS()

// Film remakes, from Wikipedia and Wikidata (src/language/remake-links.js): one row per
// original/remake pair, shown on both films' details pages. source_tmdb_id: the film whose
// check found the pair (a recheck of that film replaces its pairs).
export const remakeLinks = pgTable('remake_links', {
  original_tmdb_id: integer('original_tmdb_id').notNull(),
  remake_tmdb_id: integer('remake_tmdb_id').notNull(),
  original_title: text('original_title').notNull(),
  original_year: integer('original_year'),
  original_language: text('original_language'),
  remake_title: text('remake_title').notNull(),
  remake_year: integer('remake_year'),
  remake_language: text('remake_language'),
  source_tmdb_id: integer('source_tmdb_id').notNull(),
  created_at: timestamp('created_at', tz).defaultNow().notNull(),
}, (t) => [
  uniqueIndex('remake_links_pair_idx').on(t.original_tmdb_id, t.remake_tmdb_id),
  index('remake_links_remake_idx').on(t.remake_tmdb_id),
  index('remake_links_source_idx').on(t.source_tmdb_id),
  check('remake_links_distinct', sql`"original_tmdb_id" <> "remake_tmdb_id"`),
]).enableRLS()

// Films whose remakes were looked up (movies only), so each is checked once a while
export const remakeChecks = pgTable('remake_checks', {
  tmdb_id: integer('tmdb_id').primaryKey(),
  links_found: integer('links_found').notNull(),
  checked_at: timestamp('checked_at', tz).defaultNow().notNull(),
}).enableRLS()

// Server-wide settings generated at runtime, e.g. the install-link encryption secret
// when CONFIG_SECRET is not set (src/config/secret.js), and what the jobs remember between
// runs. Never exposed over HTTP, but for the key search engines know the server by
// (indexnow_key, src/api/search-engines.js), which opens nothing.
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  created_at: timestamp('created_at', tz).defaultNow().notNull(),
}).enableRLS()

// Settings saved on the server behind a fixed install link, /s1.<id>/manifest.json
// (src/config/saved-links.js). settings: sealed with the config secret like an install link's
// token, so the table alone shows no keys. edit_hash: what the edit code that changes them is
// checked by, never the code itself (src/config/saved-links.js). collections_id: the fixed link Nuvio on a TV imports the collections from,
// /collections/<collections_id>.json, which holds no keys and does not give the install link
// away. used_on: the last day an app used the link (written at most once a day).
// code_key: a keyed hash (HMAC) of an edit code the server made, so that code alone finds its
// link; null for a code the person chose, which works only together with the link.
export const savedLinks = pgTable('saved_links', {
  id: text('id').primaryKey(),
  collections_id: text('collections_id').notNull().unique(),
  settings: text('settings').notNull(),
  edit_hash: text('edit_hash').notNull(),
  code_key: text('code_key').unique(),
  created_at: timestamp('created_at', tz).defaultNow().notNull(),
  updated_at: timestamp('updated_at', tz).defaultNow().notNull(),
  used_on: date('used_on'),
}).enableRLS()

// Refresh queue - background sync scheduling
export const refreshQueue = pgTable('refresh_queue', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull().unique(), // a sync task name (src/worker/tasks.js SYNC_TASKS), 'dubs', 'remakes' or 'archive'
  status: text('status').default('pending').notNull(), // completed, partial, failed; pending = work left over (the archive between two batches)
  started_at: timestamp('started_at'),
  completed_at: timestamp('completed_at'),
  error_message: text('error_message'),
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
}).enableRLS()

// Wrong codes and new links counted per hour, shared by every copy of the server (on Cloudflare
// many copies answer at once, and a count kept in memory would count inside one copy only).
// key: the limit's name and a hash of what it counts, keyed with the server's secret
// ("editCode:<hash>", never the link id or address itself); reset_at: when the hour is up and
// counting starts again (src/api/shared-limits.js).
export const attemptCounts = pgTable('attempt_counts', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  reset_at: timestamp('reset_at', tz).notNull(),
}).enableRLS()

// Values worked out from the whole library that requests keep needing (the Discover
// drop-downs, the streaming services on offer, the stars whose birthday is known), kept so
// that a new server process reads a few KB instead of working them out again
// (src/db/derived.js). The update jobs work them out again after each run.
export const derivedValues = pgTable('derived_values', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updated_at: timestamp('updated_at', tz).notNull(),
}).enableRLS()

// How the server is used, counted per day for the owner page (src/api/usage.js): one row per
// day, event and key, such as id "2026-12-12|row|ta_latest". Totals only: no addresses, no
// link ids, nothing about a person. day: the day in India. Kept 180 days.
export const usageCounts = pgTable('usage_counts', {
  id: text('id').primaryKey(),
  day: date('day').notNull(),
  event: text('event').notNull(),
  key: text('key').notNull(),
  count: integer('count').notNull(),
}, (t) => [
  index('usage_counts_day_idx').on(t.day),
]).enableRLS()

// Every run of an update job, kept 30 days, for the owner page's history (refresh_queue keeps
// each kind's latest run only)
export const jobRuns = pgTable('job_runs', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  status: text('status').notNull(),
  started_at: timestamp('started_at', tz).notNull(),
  completed_at: timestamp('completed_at', tz).notNull(),
  error_message: text('error_message'),
}, (t) => [
  index('job_runs_completed_at_idx').on(t.completed_at),
]).enableRLS()

// What a details page shows beyond the title's own row, kept so that it is not asked of TMDB
// at every opening (src/tmdb/details-store.js). extras: cast and crew, runtime, status,
// country, language, age rating, trailers (normalizeDetailsExtras); videos: a series' episode
// list. Each is used until its fresh_until, then asked of TMDB again when the page is opened;
// fetched_at is when it came from TMDB (the owner page's oldest TMDB data). The sync writes the
// extras whenever it fetches a title's details, and the daily fill those still missing.
export const titleDetails = pgTable('title_details', {
  title_id: text('title_id').primaryKey().references(() => titles.id, { onDelete: 'cascade' }),
  extras: jsonb('extras'),
  extras_fresh_until: timestamp('extras_fresh_until', tz),
  extras_fetched_at: timestamp('extras_fetched_at', tz),
  videos: jsonb('videos'),
  videos_fresh_until: timestamp('videos_fresh_until', tz),
  videos_fetched_at: timestamp('videos_fetched_at', tz),
}).enableRLS()

// The daily fill of details pages (src/tmdb/details-fill.js): when each title was last filled or
// tried, so that the fill takes titles never filled first, gives failures another try after
// those, and leaves a title TMDB says it does not have alone for a while. No TMDB data: only times.
export const detailsFills = pgTable('details_fills', {
  title_id: text('title_id').primaryKey().references(() => titles.id, { onDelete: 'cascade' }),
  filled_at: timestamp('filled_at', tz), // the last fill that was stored
  tried_at: timestamp('tried_at', tz).notNull(), // the last try, filled or not
  failures: integer('failures').default(0).notNull(), // failed tries since the last fill
  missing: boolean('missing').default(false).notNull(), // TMDB said it has no such title at the last try
}).enableRLS()

// When the cache in front of the Worker was last cleared, and the dates then (src/worker/edge-cache.js)
export const cacheClears = pgTable('cache_clears', {
  id: text('id').primaryKey(),
  cleared_at: timestamp('cleared_at', tz).notNull(),
  utc_day: text('utc_day').notNull(),
  india_day: text('india_day').notNull(),
}).enableRLS()
