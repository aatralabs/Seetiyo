// A TV channel's serial: a daily series made for television (Sun TV, STAR Vijay, Zee Tamil …),
// with hundreds of episodes. They stay out of every row and list; a search by name finds them.
// A series made for a streaming service stays, however many episodes it has (Heart Beat, Office):
// what decides is the channel TMDB names, not the length.

import { sql } from 'drizzle-orm'

// The show type stored for one, in place of TMDB's (titles.series_type)
export const TV_SERIAL = 'TV Serial'

// For a query: leaves the serials out (table: the name the query gives the titles). A series
// whose type is not stored yet is not taken for one.
export const notTvSerialCondition = (table = 'titles') => sql.raw(`COALESCE(${table}.series_type, '') <> '${TV_SERIAL}'`)

// The channels with Tamil series, as TMDB writes their names, in lower case. A streaming service
// is never in here, not even a channel's own (Sun NXT, ZEE5, SonyLIV).
const TV_CHANNELS = new Set([
  'sun tv', 'star vijay', 'zee tamil', 'colors tamil', 'sony vizha', 'kalaignar tv', 'jaya tv',
  'raj tv', 'mega tv', 'vasanth tv', 'dd tamil', 'star maa',
  // Singapore, Malaysia, Sri Lanka
  'mediacorp central', 'mediacorp channel vasantham', 'astro vaanavil', 'astro vinmeen', 'vasantham tv',
])

// Serials TMDB names no channel for, by TMDB id, and Chithi, older than CLASSIC_BEFORE
const KNOWN_SERIALS = new Set([
  40252, // Chithi (1999)
  37688, // Metti Oli
  330106, // Kolangal
  32855, // Thendral
  37650, // Nadhaswaram
  75285, // Vani Rani
  272741, // Mahabharatham (2013)
  327435, // Sembaruthi
  74888, // Tamizh Kadavul Murugan
  214800, // Namma Veettu Ponnu
  281571, // Raja Rani 2
  281569, 281138, // Mouna Raagam 2
  281566, // Eeramaana Rojaavey 2
  281146, // Thaenmozhi B.A
  281144, // Senthoora Poove
  277534, // Thirumathi Hitler
  281078, // Anbudan Kushi
  130488, // Baakiyalakshmi
  281135, // Kaatrukkenna Veli
  276610, // Ninaithale Inikkum
  279177, // Thavamai Thavamirundhu
  279170, // Kannathil Muthamittal
  285358, // Idhu Solla Marandha Kadhai
  285359, // Kanda Naal Mudhal
  285361, // Pachakili
  287436, // Meendum Man Vasanai
  282257, // Chellamma
  236567, // Indira
  278797, // Karthigai Deepam
  235372, // Siragadikka Aasai
  278795, // Anna
  276584, // Naane Varuven
  344535, // Crime Patrol - Kuttrangal Tharum Echarikkai
])

// Channel series from before the daily serial took over are the weekly ones people look back
// on (Marmadesam, Ramany Vs Ramany), and stay
const CLASSIC_BEFORE = '2000-01-01'
const UNSCRIPTED = new Set(['Reality', 'Talk', 'News'])

// details: a series as TMDB sends it (/tv/{id})
export function isTvSerial(details) {
  if (details?.original_language !== 'ta') return false
  if (KNOWN_SERIALS.has(details.id)) return true
  // Reality and talk shows have a row of their own; a miniseries is short
  if (details.type && details.type !== 'Scripted') return false
  const genres = (details.genres || []).map((genre) => genre.name)
  if (genres.some((genre) => UNSCRIPTED.has(genre))) return false
  const networks = (details.networks || []).map((network) => String(network.name || '').trim().toLowerCase())
  if (!networks.length) return genres.includes('Soap')
  if (!networks.some((name) => TV_CHANNELS.has(name))) return false
  // Sketch comedy (Lollu Sabha) is no serial
  if (genres.length === 1 && genres[0] === 'Comedy') return false
  return !(details.first_air_date && details.first_air_date < CLASSIC_BEFORE)
}
