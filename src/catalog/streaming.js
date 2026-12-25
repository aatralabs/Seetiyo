// Where a title streams: the country it is shown for, the services by the names people know
// them, and the line on a details page. The data is TMDB's watch-provider data, which comes
// from JustWatch; TMDB's terms require JustWatch to be named as its source wherever it is shown
// (docs/provider-register.md). It says where a title can be watched and nothing about its
// audio: it is never used to decide whether a Tamil dub exists.

import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { streamingProviders, titles, titleStreaming } from '../db/schema.js'
import { isoDate, isoDateInDays } from '../helpers.js'

export const JUSTWATCH_ATTRIBUTION = 'Streaming availability data: JustWatch.'

// The country whose services are shown, and whose arrivals order the lists by streaming
// service: STREAMING_COUNTRY, two letters (IN, US, GB, SG, MY …). India unless set.
export function streamingCountry(env = process.env) {
  const code = String(env.STREAMING_COUNTRY || '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(code) ? code : 'IN'
}

// Films still only in cinemas, for the setting that hides them. A new film is taken for one
// until it is online in any country: on a streaming service there, or its digital release date
// there has come (a film first shown online has that date from its first day). After CINEMA_DAYS
// it is one no longer, whatever is known: by then nearly every film people know is online (the
// better known Tamil films after about 30 days, other Indian ones after 50), and a film on no
// service says nothing about cinemas (many good old films are on none). Series never are.
export const CINEMA_DAYS = 60

// The rule as a condition on titles. A film whose services were never looked up counts as one
// too.
export function onlyInCinemas() {
  return sql`(${titles.media_type} = 'movie' AND COALESCE(${titles.release_date}, '') >= ${isoDateInDays(-CINEMA_DAYS)} AND NOT EXISTS (
    SELECT 1 FROM title_streaming s WHERE s.title_id = ${titles.id} AND (
      EXISTS (SELECT 1 FROM jsonb_each(s.providers) country WHERE country.value <> '{}'::jsonb)
      OR EXISTS (SELECT 1 FROM jsonb_each_text(s.digital_dates) digital WHERE digital.value <= ${isoDate()}))))`
}

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' })
export function countryName(code) {
  try {
    return REGION_NAMES.of(code) || code
  } catch {
    return code
  }
}

const fold = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')

// TMDB's spelling of a service → the name it goes by (keyed without case, spaces or
// punctuation). MX Player became Amazon MX Player; TMDB lists both.
const SERVICE_NAMES = {
  sunnxt: 'Sun NXT',
  zee5: 'ZEE5',
  sonyliv: 'Sony LIV',
  vimoviesandtv: 'Vi Movies & TV',
  manoramamax: 'ManoramaMAX',
  mxplayer: 'Amazon MX Player',
}

// Best known first; every other service follows (by name on a details page, by number of
// titles in a list of services)
const SERVICE_ORDER = ['netflix', 'amazonprimevideo', 'jiohotstar', 'disneyplus', 'zee5', 'sonyliv', 'sunnxt', 'aha']

// A service's place among the best known; the rest share the place after them
export function serviceRank(key) {
  const index = SERVICE_ORDER.indexOf(key)
  return index === -1 ? SERVICE_ORDER.length : index
}

// A service sold inside another shop: "Sonyliv Amazon Channel", "Lionsgate Play Apple TV Channel"
const CHANNEL = /^(.+?)\s+(Amazon|Apple TV|Roku Premium)\s+Channels?$/i
const MAX_NAMED = 4

// TMDB's name for a service → { name, channel }: the service itself, and the shop it is sold
// in when it is a channel. Plans of one service are one service: "Amazon Prime Video with
// Ads", "Netflix Standard with Ads" and "Netflix Kids" are Amazon Prime Video and Netflix.
export function serviceName(tmdbName) {
  let name = String(tmdbName || '').replace(/\s+/g, ' ').trim()
  let channel = null
  const sold = name.match(CHANNEL)
  if (sold) {
    name = sold[1]
    channel = sold[2].replace(/ Premium$/i, '')
  }
  name = name
    .replace(/^Netflix (?:basic|standard|kids)\b.*$/i, 'Netflix')
    .replace(/\s+(?:free\s+)?with ads$/i, '')
    .trim()
  return { name: SERVICE_NAMES[fold(name)] || name, channel }
}

// TMDB's providers folded into the services people know: Map(key -> { key, name, label,
// channel, ids }).
//   providers: [{ id, name }] (TMDB's provider ids and names)
//   key: the service's name without case, spaces or punctuation ('sunnxt'): what a row id and
//     a collection folder call it
//   ids: every TMDB provider that is this service: its plans ("Amazon Prime Video with Ads")
//     and the channels that sell it in another shop ("Sonyliv Amazon Channel")
//   channel: the shop, when the service is only sold as a channel there; label then says so:
//     "AP International South Cinema (Amazon channel)"
export function serviceGroups(providers) {
  const groups = new Map()
  for (const provider of providers || []) {
    const { name, channel } = serviceName(provider.name)
    const key = fold(name)
    if (!key) continue
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { key, name, channel, ids: [provider.id] })
      continue
    }
    group.ids.push(provider.id)
    if (!channel) {
      // sold on its own as well: that is its name, and no shop is mentioned
      if (group.channel) group.name = name
      group.channel = null
    } else if (group.channel && channel < group.channel) {
      group.channel = channel
    }
  }
  for (const group of groups.values()) group.label = group.channel ? `${group.name} (${group.channel} channel)` : group.name
  return groups
}

// The key a service's name folds to ('Sun NXT' -> 'sunnxt'), whichever way it is spelt
export function serviceKey(name) {
  return fold(serviceName(String(name || '').replace(/ [(](?:Amazon|Apple TV|Roku) channel[)]$/i, '')).name)
}

// The day a title reached the streaming services.
//   row: { release_date, streaming_since, digital_date }, the last two for the country shown
// The day we first saw it on a service is the best evidence (recent releases are checked
// daily). TMDB's digital release date stands in when we never saw the arrival, and is
// preferred when it is the earlier of the two and later than the cinema release: then we
// noticed late. A digital date in the future or before the release is ignored. With neither,
// the release day (a title that went straight to streaming, or one nobody dated).
export function streamingArrival(row, today = isoDate()) {
  const digital = row.digital_date && row.digital_date <= today && (!row.release_date || row.digital_date >= row.release_date)
    ? row.digital_date
    : null
  if (row.streaming_since) {
    return digital && digital < row.streaming_since && digital > (row.release_date || '') ? digital : row.streaming_since
  }
  return digital || row.release_date || null
}

// The day a title stands at in a list by streaming service, which has the newest first. A
// recent release (this year's or last year's) stands at the day it reached streaming, so the
// top of a list is what is new on OTT. An older title stands at its release day: an old film
// that turns up on a service, or drops out of JustWatch's records and comes back, is not
// news, and would otherwise sit above this month's arrivals.
export function streamingListDay(row, today = isoDate()) {
  const recentFrom = `${Number(today.slice(0, 4)) - 1}-01-01`
  return (row.release_date || '') >= recentFrom ? streamingArrival(row, today) : (row.release_date || null)
}

// streamingListDay as SQL, '' where it has none, so the database orders a streaming list and
// sends only the page asked for (a Worker has 10 ms of computing for a request). The columns:
// { release, since, digital }, the release date and the country's two streaming dates. Dates
// are 'YYYY-MM-DD' text, compared byte by byte (COLLATE "C") as JavaScript compares them.
export function streamingListDaySql({ release, since, digital }, today = isoDate()) {
  const recentFrom = `${Number(today.slice(0, 4)) - 1}-01-01`
  const r = sql`coalesce(${release}, '') COLLATE "C"`
  const s = sql`nullif(${since}, '') COLLATE "C"`
  const d = sql`(CASE WHEN nullif(${digital}, '') COLLATE "C" <= ${today} AND (${r} = '' OR ${digital} COLLATE "C" >= ${r}) THEN ${digital} END) COLLATE "C"`
  const arrival = sql`CASE WHEN ${s} IS NOT NULL THEN (CASE WHEN ${d} < ${s} AND ${d} > ${r} THEN ${d} ELSE ${s} END) ELSE coalesce(${d}, nullif(${r}, '')) END`
  return sql`coalesce(CASE WHEN ${r} >= ${recentFrom} THEN ${arrival} ELSE nullif(${r}, '') END, '') COLLATE "C"`
}

// A title's services in one country, tidied for showing.
//   services: what is stored for the country: { '119': { kinds: ['flatrate'] }, … }
//   names: Map(TMDB provider id → TMDB's name)
// Returns { subscription: [name], free: [name] }: a service with a subscription plan is
// listed once, under subscription; `free` holds those JustWatch lists as free or free with
// ads only. A channel is left out when the service itself is listed, and named "Sony LIV
// (Amazon channel)" when it is the only way in.
export function streamingServices(services, names) {
  const direct = new Map()
  const channels = new Map()
  for (const [providerId, entry] of Object.entries(services || {})) {
    const tmdbName = names.get(Number(providerId))
    if (!tmdbName) continue
    const { name, channel } = serviceName(tmdbName)
    if (!name) continue
    const key = fold(name)
    const group = channel ? channels : direct
    const known = group.get(key) || { key, name, channel, kinds: new Set() }
    // sold in two shops: one is named, the first by name (Amazon before Apple TV)
    if (channel && channel < known.channel) known.channel = channel
    for (const kind of entry?.kinds || []) known.kinds.add(kind)
    group.set(key, known)
  }
  const listed = [...direct.values()]
  for (const [key, entry] of channels) {
    if (!direct.has(key)) listed.push({ ...entry, name: `${entry.name} (${entry.channel} channel)` })
  }
  const rank = (entry) => {
    const index = SERVICE_ORDER.indexOf(entry.key)
    return (entry.channel ? 1000 : 0) + (index === -1 ? 500 : index)
  }
  listed.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const subscription = listed.filter((entry) => entry.kinds.has('flatrate'))
  const free = listed.filter((entry) => !entry.kinds.has('flatrate') && (entry.kinds.has('free') || entry.kinds.has('ads')))
  return { subscription: subscription.map((entry) => entry.name), free: free.map((entry) => entry.name) }
}

function nameList(names) {
  const shown = names.slice(0, MAX_NAMED)
  const more = names.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]
}

// The line on a details page, or null when the title is on no service in the country:
//   "Streaming on Netflix, Sun NXT and Amazon MX Player. (India; source: JustWatch)"
// Subscription services first. It does not say which are free: JustWatch lists nearly
// everything on JioHotstar as free with ads, which that service's free plan does not bear out.
export function streamingLine(services, names, country = streamingCountry()) {
  const { subscription, free } = streamingServices(services, names)
  const listed = [...subscription, ...free]
  if (listed.length === 0) return null
  return `Streaming on ${nameList(listed)}. (${countryName(country)}; source: JustWatch)`
}

// What that line needs, as columns of a read of title_streaming: the title's services in the
// country, and TMDB's names for them ({ '8': 'Netflix' }); and the line such a row gives, or null
export function streamingColumns(country = streamingCountry()) {
  const services = sql`${titleStreaming.providers} -> ${country}::text`
  return {
    services,
    service_names: sql`(SELECT jsonb_object_agg(p.id, p.name) FROM ${streamingProviders} p WHERE p.id = ANY(ARRAY(
      SELECT key::integer FROM jsonb_object_keys(CASE WHEN jsonb_typeof(${services}) = 'object' THEN ${services} ELSE '{}'::jsonb END) AS key
      WHERE key ~ '^[0-9]{1,9}$')))`,
  }
}
export function streamingLineOf(row, country = streamingCountry()) {
  if (!row?.service_names) return null
  return streamingLine(row.services, new Map(Object.entries(row.service_names).map(([id, name]) => [Number(id), name])), country)
}

// The same line for a stored title, or null
export async function titleStreamingLine(titleId, country = streamingCountry()) {
  const [row] = await db.select(streamingColumns(country)).from(titleStreaming).where(eq(titleStreaming.title_id, titleId))
  return streamingLineOf(row, country)
}
