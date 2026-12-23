// Nuvio collections: rows of folders on Nuvio's home screen, made from the lists by genre,
// year, person, streaming service, festival and birthday (src/catalog/browse.js). A folder is a tile (a
// service's logo, a person's photo, a film's backdrop) that opens one or two of those lists.
//
// The server only writes the file Nuvio imports (GET /collections.json); Nuvio keeps it and
// asks for each folder's titles like any other list, through the install link the person
// has. So what is inside a folder is always current and follows that link's preferences,
// while the set of folders is the one in the file: a new service or star appears when the
// file is imported again. Stremio has no collections; there the same lists are on Discover.
//
// A folder finds its list by the addon's id and the list's id, never by an install link, so
// one file serves everyone. Collection and folder ids are stable and carry no name of the
// addon: Nuvio on a TV replaces a collection it already has by id, so importing again
// updates ours and leaves the person's own alone.
//
// Each folder is made from a tile (parseTile): "cast:9701", "ott:sunnxt", "genre:action".
// The ready-made collections (COLLECTION_KINDS) take their tiles from the library by a rule
// of their own, so they follow it. On the configure page a person can edit one, whose tiles
// are then the ones they chose, and make collections of their own (normalizeCollections).
// What they chose travels in their install link and in the collections link
// (collectionsLink), never on this server.
//
// The format is the one Nuvio's phone and TV apps both read (checked against their source,
// December 2026): tile shapes in capitals, a `sources` list per folder, addon sources named
// by addonId, type and catalogId, with the list's choice in `genre`.

import { Buffer } from 'node:buffer'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { derivedValue } from '../db/derived.js'
import { titles, languageClassifications } from '../db/schema.js'
import { TMDB_IMAGE_BASE_URL } from '../tmdb/client.js'
import { coverLink } from './covers.js'
import { ADDON_ID } from '../version.js'
import { CatalogEngine } from './engine.js'
import {
  ALL_SERVICES, BROWSE_CATALOGS, DISCOVER_LISTS, GENRES, LANGUAGES, MIN_TITLES_PER_SERVICE, advertisedBrowseCatalogs, coverBackdrop,
  discoverKey, dubbedChoice, eligibleConditions, personLabels, rankedPeople, streamingOffered,
} from './browse.js'
import { serviceRank } from './streaming.js'
import { FESTIVALS, isFestivalRelease } from './festivals.js'
import { slug, tidyName } from '../helpers.js'

// The collections on offer, in the order they are written to the file. pinned: Nuvio keeps
// the collection above the home rows unless the person asks otherwise.
// title and about: {language} is the language's name ("Tamil").
// lists: the Discover lists its tiles open (DISCOVER_LISTS in browse.js). An install link
// without one of them has the collection's tiles open onto nothing.
export const COLLECTION_KINDS = [
  { key: 'streaming', title: '{language} on OTT', about: 'A tile for each streaming service, and one for everything new on OTT: Tamil films and series, and Tamil dubs', pinned: true, lists: ['ott'] },
  { key: 'occasions', title: '{language} Festivals & Birthdays', about: 'Pongal, Tamil New Year and Diwali releases, and the films of this week’s birthday stars', lists: ['festival', 'birthday'] },
  { key: 'stars', title: '{language} Stars', about: 'The best-known actors, a tile each', lists: ['cast'] },
  { key: 'directors', title: '{language} Directors', about: 'The best-known directors, a tile each', lists: ['director'] },
  { key: 'composers', title: '{language} Music Directors', about: 'The best-known music directors, a tile each', lists: ['composer'] },
  { key: 'genres', title: '{language} by Genre', about: 'Action, comedy, romance, horror and the other genres', lists: ['genre'] },
  { key: 'decades', title: '{language} by Decade', about: 'This decade back to the earliest with enough films', lists: ['year'] },
]
const KIND_KEYS = new Set(COLLECTION_KINDS.map((kind) => kind.key))
const kindNamed = (key) => COLLECTION_KINDS.find((kind) => kind.key === key) || null
const kindTitle = (kind, language = 'ta') => kind.title.replace('{language}', LANGUAGES[language])

// How many folders a collection of people holds, and how many titles a service, genre or
// decade needs to get a folder in a ready-made collection (a tile that opens onto a handful
// of titles is clutter there; a person can still choose it for a collection of their own)
const PEOPLE_FOLDERS = { stars: 24, directors: 18, composers: 12 }
const PEOPLE_FACETS = { stars: 'cast', directors: 'director', composers: 'composer' }
const MIN_FOLDER_TITLES = 20
const MAX_SERVICE_FOLDERS = 12

// A film genre's folder also opens the series of the matching genre, which TMDB names differently
const SERIES_GENRE = { Action: 'Action & Adventure', Adventure: 'Action & Adventure', Fantasy: 'Sci-Fi & Fantasy', 'Science Fiction': 'Sci-Fi & Fantasy', War: 'War & Politics' }
// The series genres no film genre leads to (Kids, Reality…): tiles that open series only
const SERIES_ONLY_GENRES = GENRES.s.filter((genre) => !GENRES.m.includes(genre) && !Object.values(SERIES_GENRE).includes(genre))
// A backdrop tile keeps a few pictures to choose from, so the tiles of a row can differ
const BACKDROP_CHOICES = 12

const image = (size, path) => (path ? `${TMDB_IMAGE_BASE_URL}${size}${path}` : null)

// One list as a folder's source: `option` is the choice the list is opened with (its `genre` extra)
const source = (catalog, option) => ({ provider: 'addon', addonId: ADDON_ID, type: catalog.type, catalogId: catalog.id, genre: option })

// ============ Tiles ============

// A tile is one folder, named "<facet>:<value>":
//   ott:all          what is new on every service    ott:sunnxt       a streaming service
//   cast:9701        an actor's films (a TMDB person id); director:… and composer:… the same
//   genre:action     a genre's films, and the series of the matching genre (genre:reality: series only)
//   year:1990s       a decade's films and series
//   festival:diwali  a festival's releases           birthday:month   this month's birthday stars
// A tile opens the Discover lists of its facet, whose keys are those of DISCOVER_LISTS.
export const PERSON_FACETS = new Set(['cast', 'director', 'composer'])
const TILE_REGEX = /^(ott|cast|director|composer|genre|year|festival|birthday):([a-z0-9-]{1,40})$/
const GENRE_TILES = new Map([...GENRES.m, ...SERIES_ONLY_GENRES].map((genre) => [slug(genre), genre]))
export const TILE_GROUPS = { ott: 'Streaming', cast: 'Actor', director: 'Director', composer: 'Music Director', genre: 'Genre', year: 'Decade', festival: 'Festival', birthday: 'Birthdays' }
// The tile's picture when there is none to show
export const TILE_EMOJI = { ott: '📺', cast: '🎭', director: '🎬', composer: '🎵', genre: '🎞️', year: '🎞️', festival: '🎉', birthday: '🎂' }

// { facet, value } for a tile id, or null when it is not one this version knows
export function parseTile(id, thisYear = new Date().getUTCFullYear()) {
  const match = typeof id === 'string' ? TILE_REGEX.exec(id) : null
  if (!match) return null
  const [, facet, value] = match
  if (PERSON_FACETS.has(facet)) return /^[1-9]\d{0,8}$/.test(value) ? { facet, value: Number(value) } : null
  if (facet === 'ott') return /^[a-z0-9]+$/.test(value) ? { facet, value } : null
  if (facet === 'genre') return GENRE_TILES.has(value) ? { facet, value: GENRE_TILES.get(value) } : null
  if (facet === 'year') {
    const decade = /^(\d{3})0s$/.exec(value)
    return decade && Number(decade[1]) >= 190 && Number(decade[1]) <= Math.floor(thisYear / 10) ? { facet, value } : null
  }
  if (facet === 'festival') return FESTIVALS.some((festival) => festival.key === value) ? { facet, value } : null
  return value === 'month' ? { facet, value } : null
}

// A tile that can become a folder:
//   { id, facet, folderKey, title, group, shape, sources, image?: { size, path }, backdrops?: [path], liveCover?, emoji }
// folderKey: the end of its folder's id ("ta-stars-9701")

// A tile whose picture follows what it opens (coverBackdrop): marked here while there is a
// picture for it, and given links to this server when the file is written (withLiveCovers).
// The emoji stays for a file written without the server's address.
const liveCover = async (cover, language) => ((await coverBackdrop(cover, language)) ? { liveCover: cover } : {})

function withLiveCovers(collection, language, baseUrl) {
  if (!collection.folders.some((folder) => folder.liveCover)) return collection
  return {
    ...collection,
    folders: collection.folders.map(({ liveCover: cover, ...folder }) => (cover && baseUrl ? {
      ...folder,
      coverImageUrl: coverLink(baseUrl, language, cover, folder.tileShape === 'SQUARE' ? 'tile.svg' : 'tile.jpg'),
      heroBackdropUrl: coverLink(baseUrl, language, cover, 'hero.jpg'),
    } : folder)),
  }
}

// The backdrops of the best-known titles first, each once
function backdropsOf(rows) {
  const paths = []
  for (const row of rows) {
    if (row.backdrop_path && !paths.includes(row.backdrop_path)) paths.push(row.backdrop_path)
    if (paths.length >= BACKDROP_CHOICES) break
  }
  return paths
}

// A language's films or series, best known first, with what the genre and decade folders need
function libraryByVotes(language, media) {
  return db.select({ genres: titles.genres, release_date: titles.release_date, backdrop_path: titles.backdrop_path })
    .from(titles)
    .innerJoin(languageClassifications, eq(languageClassifications.title_id, titles.id))
    .where(and(...eligibleConditions({ language, media })))
    .orderBy(sql`COALESCE(${titles.vote_count}, 0) DESC`, sql`COALESCE(${titles.popularity}, 0) DESC`, titles.id)
}

// rows grouped under each key `keysOf(row)` gives, keeping their order
function groupBy(rows, keysOf) {
  const groups = new Map()
  for (const row of rows) {
    for (const key of keysOf(row)) {
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(row)
    }
  }
  return groups
}

// "New on OTT" (every service), then the services: best known first, then by number of
// titles. A tile has a tab for each kind of title the service has: the language's own movies
// and series, then the dubs into it, which the lists give for a choice the drop-down does not
// offer (dubbedChoice). A service with only dubs (Crunchyroll) gets a tile too.
// Ready-made: services of their own with twenty titles, at most twelve. One that is nothing
// but a paid channel inside another shop ("Eros Now Select" on Apple TV) gets no tile there;
// it stays a choice on Discover, and a tile a person can choose.
async function streamingTiles({ language, lists }) {
  const [own, dubbed] = await Promise.all([streamingOffered(language), streamingOffered(language, 'dubbed')])
  const none = { movies: 0, series: 0 }
  const sourcesFor = (option, count, dubs) => [
    count.movies && lists.get('ott:m') ? source(lists.get('ott:m'), option) : null,
    count.series && lists.get('ott:s') ? source(lists.get('ott:s'), option) : null,
    dubs.movies && lists.get('ott:m') ? source(lists.get('ott:m'), dubbedChoice(option)) : null,
    dubs.series && lists.get('ott:s') ? source(lists.get('ott:s'), dubbedChoice(option)) : null,
  ].filter(Boolean)
  const tiles = []
  const ready = []
  const everything = sourcesFor(ALL_SERVICES.label, own.all, dubbed.all)
  if (everything.length > 0) {
    tiles.push({ id: 'ott:all', facet: 'ott', folderKey: 'all', title: 'New on OTT', group: TILE_GROUPS.ott, shape: 'SQUARE', emoji: '🆕', ...await liveCover('new-on-ott', language), sources: everything })
    ready.push('ott:all')
  }
  // every service with titles of either kind, each with both counts
  const services = new Map()
  for (const service of own.services) services.set(service.key, { ...service, dubs: none })
  for (const service of dubbed.services) {
    const known = services.get(service.key)
    services.set(service.key, known ? { ...known, logo_path: known.logo_path || service.logo_path, dubs: service } : { ...service, movies: 0, series: 0, dubs: service })
  }
  const size = (entry) => entry.movies + entry.series + entry.dubs.movies + entry.dubs.series
  const offered = [...services.values()].filter((entry) => size(entry) >= MIN_TITLES_PER_SERVICE)
  offered.sort((a, b) => serviceRank(a.key) - serviceRank(b.key) || size(b) - size(a) || a.label.localeCompare(b.label))
  for (const service of offered) {
    const sources = sourcesFor(service.label, service, service.dubs)
    if (sources.length === 0) continue
    const id = `ott:${service.key}`
    tiles.push({ id, facet: 'ott', folderKey: service.key, title: service.channel ? service.label : service.name, group: TILE_GROUPS.ott, shape: 'SQUARE', image: { size: 'original', path: service.logo_path }, emoji: TILE_EMOJI.ott, sources })
    if (!service.channel && size(service) >= MIN_FOLDER_TITLES && ready.length < MAX_SERVICE_FOLDERS + (ready[0] === 'ott:all' ? 1 : 0)) ready.push(id)
  }
  return { tiles, ready }
}

function personTile(facet, person, list, label) {
  return {
    id: `${facet}:${person.id}`, facet, folderKey: String(person.id), title: person.name, group: TILE_GROUPS[facet], shape: 'POSTER',
    image: { size: 'h632', path: person.profile_path || null }, emoji: TILE_EMOJI[facet], sources: [source(list, label)],
  }
}

// The best-known people with a photo; each folder opens that person's films. Only names the
// list's own drop-down offers, so a folder and the Discover screen mean the same person.
async function peopleTiles({ lists }, kind) {
  const facet = PEOPLE_FACETS[kind]
  const list = lists.get(`${facet}:m`)
  if (!list) return { tiles: [], ready: [] }
  const offered = new Set(list.options)
  const seen = new Set()
  const tiles = []
  for (const person of await rankedPeople(list, { limit: PEOPLE_FOLDERS[kind] * 3, minTitles: 3 })) {
    if (tiles.length >= PEOPLE_FOLDERS[kind]) break
    if (seen.has(person.name)) continue
    seen.add(person.name)
    if (!person.profile_path || !offered.has(person.name)) continue
    tiles.push(personTile(facet, person, list, person.name))
  }
  return { tiles, ready: tiles.map((tile) => tile.id) }
}

// Birthday stars (this month's, which start with this week's: what is inside changes by
// itself), then a tile per festival with releases, in the order of the year; ready-made, those
// with twenty
async function occasionTiles({ language, lists, films }) {
  const tiles = []
  const ready = []
  const birthdays = lists.get('birthday:m')
  // One list, so the folder opens without tabs: Nuvio names a folder's tabs itself, and an
  // "All" tab would deal the films of the week and the month out by turns. The choice is
  // named here and not read from the drop-down, which changes with the month. Its tile is
  // wide like the festivals' beside it: Nuvio sizes each tile by its own shape, so a square
  // one in the row would stand out (and a festival's backdrop can't go square: Nuvio TV
  // stretches a cover to fill its tile).
  if (birthdays) {
    tiles.push({ id: 'birthday:month', facet: 'birthday', folderKey: 'birthdays', title: 'Birthday Stars', group: TILE_GROUPS.birthday, shape: 'LANDSCAPE', emoji: TILE_EMOJI.birthday, ...await liveCover('birthdays', language), sources: [source(birthdays, 'This month')] })
    ready.push('birthday:month')
  }
  const festivals = lists.get('festival:m')
  if (festivals) {
    for (const festival of FESTIVALS) {
      const rows = films.filter((row) => isFestivalRelease(festival, row.release_date))
      if (rows.length === 0 || !festivals.options.includes(festival.label)) continue
      // the latest years first, so the tile shows a recent release of the festival
      const recent = [...rows].sort((a, b) => (b.release_date || '').slice(0, 4).localeCompare((a.release_date || '').slice(0, 4)))
      const id = `festival:${festival.key}`
      tiles.push({ id, facet: 'festival', folderKey: festival.key, title: `${festival.label} Releases`, group: TILE_GROUPS.festival, shape: 'LANDSCAPE', backdrops: backdropsOf(recent), emoji: TILE_EMOJI.festival, sources: [source(festivals, festival.label)] })
      if (rows.length >= MIN_FOLDER_TITLES) ready.push(id)
    }
  }
  return { tiles, ready }
}

// A tile per film genre with films, the series of the genre alongside; then the genres of
// series only. Ready-made: the film genres with twenty films, the fullest first.
function genreTiles({ lists, films, shows }) {
  const movies = lists.get('genre:m')
  const series = lists.get('genre:s')
  const filmsOf = groupBy(films, (row) => CatalogEngine.parseGenres(row.genres))
  const showsOf = groupBy(shows, (row) => CatalogEngine.parseGenres(row.genres))
  const tiles = []
  const counted = []
  if (movies) {
    for (const genre of GENRES.m) {
      const rows = filmsOf.get(genre) || []
      if (rows.length === 0 || !movies.options.includes(genre)) continue
      const sources = [source(movies, genre)]
      const seriesGenre = SERIES_GENRE[genre] || genre
      if (series?.options.includes(seriesGenre)) sources.push(source(series, seriesGenre))
      const id = `genre:${slug(genre)}`
      tiles.push({ id, facet: 'genre', folderKey: slug(genre), title: genre, group: TILE_GROUPS.genre, shape: 'LANDSCAPE', backdrops: backdropsOf(rows), emoji: TILE_EMOJI.genre, sources })
      if (rows.length >= MIN_FOLDER_TITLES) counted.push({ id, films: rows.length })
    }
  }
  if (series) {
    for (const genre of SERIES_ONLY_GENRES) {
      const rows = showsOf.get(genre) || []
      if (rows.length === 0 || !series.options.includes(genre)) continue
      tiles.push({ id: `genre:${slug(genre)}`, facet: 'genre', folderKey: slug(genre), title: genre, group: TILE_GROUPS.genre, shape: 'LANDSCAPE', backdrops: backdropsOf(rows), emoji: TILE_EMOJI.genre, sources: [source(series, genre)] })
    }
  }
  return { tiles, ready: counted.sort((a, b) => b.films - a.films).map((entry) => entry.id) }
}

// A tile per decade with films or series, this decade first, each opening what it has.
// Ready-made: the decades with twenty films.
function decadeTiles({ lists, films, shows }) {
  const movies = lists.get('year:m')
  const series = lists.get('year:s')
  const decadeOf = (row) => (/^\d{4}/.test(row.release_date || '') ? [`${row.release_date.slice(0, 3)}0s`] : [])
  const filmsOf = groupBy(films, decadeOf)
  const showsOf = groupBy(shows, decadeOf)
  const thisDecade = `${String(new Date().getUTCFullYear()).slice(0, 3)}0s`
  const decades = [...new Set([...filmsOf.keys(), ...showsOf.keys()])].filter((decade) => decade <= thisDecade && decade >= '1900s').sort((a, b) => b.localeCompare(a))
  const tiles = []
  const ready = []
  for (const decade of decades) {
    const rows = filmsOf.get(decade) || []
    const sources = []
    if (movies && rows.length > 0) sources.push(source(movies, decade))
    if (series && showsOf.has(decade)) sources.push(source(series, decade))
    if (sources.length === 0) continue
    const id = `year:${decade}`
    tiles.push({ id, facet: 'year', folderKey: decade, title: decade, group: TILE_GROUPS.year, shape: 'LANDSCAPE', backdrops: backdropsOf(rows.length ? rows : showsOf.get(decade)), emoji: TILE_EMOJI.year, sources })
    if (movies && rows.length >= MIN_FOLDER_TITLES) ready.push(id)
  }
  return { tiles, ready }
}

const KIND_TILES = { streaming: streamingTiles, occasions: occasionTiles, stars: peopleTiles, directors: peopleTiles, composers: peopleTiles, genres: genreTiles, decades: decadeTiles }

// Every tile the library has to offer, and the tiles of each ready-made collection, in their
// order. Worked out from the whole library, so it is a derived value (src/db/derived.js): the
// update jobs work it out at the end of their run (workOutTiles), and a request reads some tens of KB.
// Give it another key when what is kept here changes its form.
//   { lists: Map "<facet>:<m|s>" -> list, tiles: Map tile id -> tile, readyMade: Map key -> [tile id] }
async function tileCatalog(language) {
  const kept = await derivedValue(`collection-tiles:${language}`, () => findTiles(language))
  const listIds = new Set(kept.lists)
  return {
    lists: new Map(BROWSE_CATALOGS.filter((catalog) => listIds.has(catalog.id)).map((catalog) => [`${catalog.facet}:${catalog.media}`, catalog])),
    tiles: new Map(kept.tiles.map((tile) => [tile.id, tile])),
    readyMade: new Map(kept.readyMade),
  }
}

// Works the tiles out and keeps them, so that the first request after an update job does not
// have to: the end of a job run
export async function workOutTiles() {
  for (const language of Object.keys(LANGUAGES)) await tileCatalog(language)
}

// What is kept of them, as plain JSON:
//   { lists: [id of a list with something to offer], tiles: [tile], readyMade: [[key, [tile id]]] }
async function findTiles(language) {
  const advertised = (await advertisedBrowseCatalogs()).filter((catalog) => catalog.language === language)
  // the Tamil lists: the tiles open the dubs through them (dubbedChoice), not through the
  // lists of dubs a person can put on Discover
  const lists = new Map(advertised.filter((catalog) => !catalog.audio).map((catalog) => [`${catalog.facet}:${catalog.media}`, catalog]))
  const [films, shows] = await Promise.all([libraryByVotes(language, 'm'), libraryByVotes(language, 's')])
  // each kind only reads what it is given, so they are worked out together
  const found = await Promise.all(COLLECTION_KINDS.map((kind) => KIND_TILES[kind.key]({ language, lists, films, shows }, kind.key)))
  return {
    lists: [...lists.values()].map((list) => list.id),
    tiles: found.flatMap((kind) => kind.tiles),
    readyMade: COLLECTION_KINDS.map((kind, i) => [kind.key, found[i].ready]),
  }
}

// Tiles for people chosen by hand who are not among the ready-made ones: Map tile id -> tile.
// Someone with no film of the language in that role gets none: their tile would open onto nothing.
async function chosenPeople(catalog, ids) {
  const wanted = new Map() // facet -> [person id]
  for (const id of new Set(ids)) {
    const tile = parseTile(id)
    if (!tile || !PERSON_FACETS.has(tile.facet) || catalog.tiles.has(id)) continue
    if (!wanted.has(tile.facet)) wanted.set(tile.facet, [])
    wanted.get(tile.facet).push(tile.value)
  }
  const found = new Map()
  for (const [facet, people] of wanted) {
    const list = catalog.lists.get(`${facet}:m`)
    if (!list) continue
    const ranked = await rankedPeople(list, { limit: people.length, ids: people })
    const labels = await personLabels(list, ranked)
    for (const person of ranked) found.set(`${facet}:${person.id}`, personTile(facet, person, list, labels.get(person.id)))
  }
  return found
}

// A tile as a folder of a collection. used: the backdrops already on the collection's tiles,
// so each shows a different film where it can; taken: the folder ids it already has.
function folderOf(tile, collectionId, sources, used, taken) {
  let id = `${collectionId}-${tile.folderKey}`
  // someone who acts and directs, in one collection twice
  if (taken.has(id)) id = `${id}-${tile.facet}`
  taken.add(id)
  const folder = { id, title: tile.title, tileShape: tile.shape, sources }
  if (tile.backdrops) {
    const path = tile.backdrops.find((entry) => !used.has(entry)) || tile.backdrops[0]
    if (path) {
      used.add(path)
      folder.coverImageUrl = image('w780', path)
      folder.heroBackdropUrl = image('w1280', path)
    }
  } else if (tile.image?.path) {
    folder.coverImageUrl = image(tile.image.size, tile.image.path)
  }
  if (!folder.coverImageUrl) folder.coverEmoji = tile.emoji
  if (tile.liveCover) folder.liveCover = tile.liveCover
  return folder
}

// Which of DISCOVER_LISTS a list id is
const LIST_KEYS = new Map(BROWSE_CATALOGS.map((catalog) => [catalog.id, discoverKey(catalog)]))

// ============ What a person chose ============

export const MAX_OWN_COLLECTIONS = 10
// Tiles in one collection, and the tiles chosen by hand in them all, so that a link holding
// them stays a link an app takes
export const MAX_TILES = 40
export const MAX_CHOSEN_TILES = 200
const MAX_COLLECTION_NAME = 40
const OWN_ID_REGEX = /^[a-z0-9]{8}$/
const OWN_DEFAULT_NAME = 'My collection'

export class CollectionsError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CollectionsError'
  }
}

function cleanTitle(name) {
  if (name === undefined || name === null) return null
  if (typeof name !== 'string') throw new CollectionsError('A collection’s name must be text')
  return tidyName(name, MAX_COLLECTION_NAME)
}

const defaultEntry = (kind) => ({ key: kind.key, on: true, pinned: Boolean(kind.pinned), name: null, tiles: null })

// The collections a person chose, in the order Nuvio is to show them, or null for the
// ready-made ones as they come:
//   { key, on, pinned, name, tiles }  a ready-made collection: name null for its own, tiles
//                                     null while it follows the library
//   { id, on, pinned, name, tiles }   one of the person's own: id 8 letters and digits
// on false: kept for the configure page, left out of the file. A collection with no tiles is
// left out too.
// stored: the choice comes out of a link made earlier, perhaps by an older version. What this
// version does not accept is then dropped, so the rest keeps working; from the configure page
// the same things are errors the person can fix.
// complete (default): a ready-made collection the choice does not mention, one added since it
// was made, comes last and on. A collections link names exactly what it holds (complete false).
export function normalizeCollections(input, { stored = false, complete = true } = {}) {
  if (input === undefined || input === null) return null
  const refuse = (message) => {
    if (!stored) throw new CollectionsError(message)
  }
  if (!Array.isArray(input)) {
    refuse('Collections must be a list')
    return null
  }
  const entries = []
  const seen = new Set()
  let own = 0
  let chosen = 0
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      refuse('A collection must be an object')
      continue
    }
    const readyMade = raw.key !== undefined && raw.key !== null
    const kind = readyMade ? kindNamed(raw.key) : null
    if (readyMade && !kind) {
      refuse(`There is no collection "${String(raw.key).slice(0, 40)}"`)
      continue
    }
    if (!readyMade && !(typeof raw.id === 'string' && OWN_ID_REGEX.test(raw.id))) {
      refuse('A collection of your own needs an id of 8 small letters and digits')
      continue
    }
    const ref = kind ? `key:${kind.key}` : `id:${raw.id}`
    if (seen.has(ref)) continue
    if (!kind && own >= MAX_OWN_COLLECTIONS) {
      refuse(`At most ${MAX_OWN_COLLECTIONS} collections of your own`)
      continue
    }
    seen.add(ref)
    if (!kind) own += 1
    let name = null
    try {
      name = cleanTitle(raw.name)
    } catch (error) {
      if (!stored) throw error
    }
    if (kind && name === kindTitle(kind)) name = null
    if (!kind && !name) {
      refuse('Give each of your collections a name')
      name = OWN_DEFAULT_NAME
    }
    let tiles = kind ? null : []
    if (raw.tiles !== undefined && raw.tiles !== null) {
      if (!Array.isArray(raw.tiles)) {
        refuse('A collection’s tiles must be a list')
      } else {
        tiles = []
        for (const id of raw.tiles) {
          if (!parseTile(id)) {
            refuse(`Unknown tile: ${String(id).slice(0, 40)}`)
            continue
          }
          if (tiles.includes(id)) continue
          if (tiles.length >= MAX_TILES) {
            refuse(`At most ${MAX_TILES} tiles in a collection`)
            break
          }
          if (chosen >= MAX_CHOSEN_TILES) {
            refuse(`At most ${MAX_CHOSEN_TILES} tiles chosen in all your collections together`)
            break
          }
          tiles.push(id)
          chosen += 1
        }
      }
    }
    const on = raw.on !== false
    entries.push(kind
      ? { key: kind.key, on, pinned: raw.pinned === undefined || raw.pinned === null ? Boolean(kind.pinned) : Boolean(raw.pinned), name, tiles }
      : { id: raw.id, on, pinned: Boolean(raw.pinned), name, tiles })
  }
  if (complete) for (const kind of COLLECTION_KINDS) if (!seen.has(`key:${kind.key}`)) entries.push(defaultEntry(kind))
  // the ready-made collections as they come are said by saying nothing
  const asDefault = entries.length === COLLECTION_KINDS.length && entries.every((entry, index) => {
    const kind = COLLECTION_KINDS[index]
    return entry.key === kind.key && entry.on && entry.pinned === Boolean(kind.pinned) && entry.name === null && entry.tiles === null
  })
  return asDefault ? null : entries
}

// Short form, for the install link's token and the collections link: only what differs from
// the defaults. { k: key | i: id, o: 0 when off, p: 1 or 0 when not the default, n: name, t: [tile] }
export function packCollections(entries) {
  if (!entries) return undefined
  return entries.map((entry) => {
    const kind = entry.key ? kindNamed(entry.key) : null
    return {
      k: kind ? kind.key : undefined,
      i: kind ? undefined : entry.id,
      o: entry.on ? undefined : 0,
      p: entry.pinned === Boolean(kind?.pinned) ? undefined : Number(entry.pinned),
      n: entry.name || undefined,
      t: entry.tiles ?? undefined,
    }
  })
}

// The short form back, as normalizeCollections gives it (from a link: what is not accepted is dropped)
export function unpackCollections(packed, { complete = true } = {}) {
  if (!Array.isArray(packed)) return null
  return normalizeCollections(packed.map((entry) => ({
    key: entry?.k, id: entry?.i, on: entry?.o !== 0, pinned: entry?.p === undefined ? undefined : entry.p === 1, name: entry?.n, tiles: entry?.t,
  })), { stored: true, complete })
}

const neededLists = (entry) => (entry.tiles ? [...new Set(entry.tiles.map((id) => parseTile(id)?.facet).filter(Boolean))] : kindNamed(entry.key).lists)
const DISCOVER_KEYS = new Set(DISCOVER_LISTS.map((list) => list.key))
const MAX_CODE_LENGTH = 6000

// The Discover lists a person has on, as a Set, or null when they are not said (every list)
export function discoverListKeys(lists) {
  return Array.isArray(lists) ? new Set(lists.map(String).filter((key) => DISCOVER_KEYS.has(key))) : null
}

// The link Nuvio on a TV imports the chosen collections from, or null when none would be in
// it. fileUrl: this server's /collections.json. lists: the Discover lists the person has on
// (a Set), whose tiles alone are kept, or null for all of them.
// The ready-made collections as they come, in their order, are said in a few words
// ("?only=streaming,stars&pin=stars"); anything else is the choice itself, packed ("?c=").
export function collectionsLink(fileUrl, entries, lists = null) {
  const chosen = (entries || COLLECTION_KINDS.map(defaultEntry)).filter((entry) => entry.on)
  if (chosen.length === 0) return null
  const missing = lists ? [...new Set(chosen.flatMap(neededLists))].filter((key) => !lists.has(key)) : []
  const keyOrder = COLLECTION_KINDS.map((kind) => kind.key)
  const plain = missing.length === 0 && chosen.every((entry, index) => entry.key && entry.name === null && entry.tiles === null
    && (index === 0 || keyOrder.indexOf(entry.key) > keyOrder.indexOf(chosen[index - 1].key)))
  if (plain) {
    const keys = (list) => list.map((entry) => entry.key).join(',')
    const pinned = keys(chosen.filter((entry) => entry.pinned))
    const pinnedByDefault = keys(chosen.filter((entry) => kindNamed(entry.key).pinned))
    const parts = []
    if (chosen.length < COLLECTION_KINDS.length) parts.push(`only=${keys(chosen)}`)
    if (pinned !== pinnedByDefault) parts.push(`pin=${pinned || 'none'}`)
    return parts.length ? `${fileUrl}?${parts.join('&')}` : fileUrl
  }
  const needed = new Set(chosen.flatMap(neededLists))
  const body = { v: 1, c: packCollections(chosen), d: missing.length ? [...lists].filter((key) => needed.has(key)) : undefined }
  return `${fileUrl}?c=${deflateRawSync(JSON.stringify(body)).toString('base64url')}`
}

// What a collections link's "c" holds: { entries, lists }, or null when it is not one
export function readCollectionsCode(code) {
  if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH || !/^[A-Za-z0-9_-]+$/.test(code)) return null
  try {
    const body = JSON.parse(inflateRawSync(Buffer.from(code, 'base64url'), { maxOutputLength: 64 * 1024 }).toString('utf8'))
    if (body?.v !== 1 || !Array.isArray(body.c)) return null
    // null is the ready-made collections as they come; nothing at all is a damaged link
    const entries = unpackCollections(body.c, { complete: false })
    if (entries && entries.length === 0) return null
    return { entries, lists: discoverListKeys(body.d) }
  } catch {
    return null
  }
}

// ============ The file ============

// The collections file for what a person chose (normalizeCollections; null: the ready-made
// ones as they come). Collections switched off, and those left with no tiles, are left out.
//   lists: the Discover lists the person has on (a Set), or null for all: a tile's lists
//          that are off are left out of it, and a tile left with none is left out
//   baseUrl: this server's address as the apps reach it, for the pictures it serves itself
export async function buildChosenCollections(entries, { language = 'ta', baseUrl = null, lists = null } = {}) {
  if (!LANGUAGES[language]) return []
  const catalog = await tileCatalog(language)
  const chosen = (entries || COLLECTION_KINDS.map(defaultEntry)).filter((entry) => entry.on)
  const people = await chosenPeople(catalog, chosen.flatMap((entry) => entry.tiles || []))
  const collections = []
  for (const entry of chosen) {
    const kind = entry.key ? kindNamed(entry.key) : null
    const id = kind ? `${language}-${kind.key}` : `${language}-mine-${entry.id}`
    const used = new Set()
    const taken = new Set()
    const folders = []
    for (const tileId of entry.tiles ?? catalog.readyMade.get(kind.key) ?? []) {
      const tile = catalog.tiles.get(tileId) || people.get(tileId)
      if (!tile) continue
      const sources = lists ? tile.sources.filter((entry) => lists.has(LIST_KEYS.get(entry.catalogId))) : tile.sources
      if (sources.length === 0) continue
      folders.push(folderOf(tile, id, sources, used, taken))
    }
    if (folders.length === 0) continue
    collections.push(withLiveCovers({
      id,
      title: entry.name || kindTitle(kind, language),
      pinToTop: Boolean(entry.pinned),
      focusGlowEnabled: true,
      // A folder opens as a grid with a tab per list (Tamil Movies on OTT · Netflix, Tamil
      // Series on OTT · Netflix…), on the first. No "All" tab: Nuvio would deal the lists'
      // titles out by turns, half of a service's films being dubs. A person can turn it on
      // in Nuvio's collection editor.
      viewMode: 'TABBED_GRID',
      showAllTab: false,
      folders: folders.map((folder) => ({ hideTitle: false, ...folder })),
    }, language, baseUrl))
  }
  return collections
}

// A comma-separated list of collection keys from a link ("streaming,stars"), as a Set of the
// keys that exist; null when the parameter is absent. "none" is the empty set.
export function collectionKeys(text) {
  if (typeof text !== 'string') return null
  return new Set(text.split(',').map((key) => key.trim().toLowerCase()).filter((key) => KIND_KEYS.has(key)))
}

// The ready-made collections file: an array of collections, empty when the library has
// nothing to offer yet.
//   only: Set of collection keys to include (null = all of them)
//   pinned: Set of collection keys Nuvio keeps above the home rows (null = each kind's default)
//   baseUrl: this server's address as the apps reach it, for the pictures it serves itself
export async function buildCollections({ only = null, pinned = null, language = 'ta', baseUrl = null } = {}) {
  const entries = COLLECTION_KINDS.map((kind) => ({ ...defaultEntry(kind), on: !only || only.has(kind.key), pinned: pinned ? pinned.has(kind.key) : Boolean(kind.pinned) }))
  return buildChosenCollections(entries, { language, baseUrl })
}

// What the configure page offers: [{ key, title, about, pinned, lists }]
export function collectionChoices(language = 'ta') {
  return COLLECTION_KINDS.map((kind) => ({ key: kind.key, title: kindTitle(kind, language), about: kind.about, pinned: Boolean(kind.pinned), lists: kind.lists }))
}

// A small picture of a tile, for the configure page
function smallPicture(tile, language) {
  if (tile.backdrops?.length) return image('w300', tile.backdrops[0])
  if (tile.image?.path) return image(tile.image.size === 'original' ? 'w92' : 'w185', tile.image.path)
  if (tile.liveCover) return coverLink('', language, tile.liveCover, 'tile.jpg')
  return null
}

// What the configure page's collection editor offers: every tile the library has, and the
// tiles of each ready-made collection. ids: tiles to describe besides (the people chosen by
// hand in the settings being edited); one that is not known is left out.
//   { tiles: [{ id, title, group, shape, picture, emoji }], readyMade: { key: [tile id] } }
export async function tileChoices({ language = 'ta', ids = [] } = {}) {
  if (!LANGUAGES[language]) return { tiles: [], readyMade: {} }
  const catalog = await tileCatalog(language)
  const people = await chosenPeople(catalog, ids.slice(0, MAX_CHOSEN_TILES))
  const describe = (tile) => ({ id: tile.id, title: tile.title, group: tile.group, shape: tile.shape, picture: smallPicture(tile, language), emoji: tile.emoji })
  return { tiles: [...catalog.tiles.values(), ...people.values()].map(describe), readyMade: Object.fromEntries(catalog.readyMade) }
}
