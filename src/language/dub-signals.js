// Tamil dub detection: signals, features and score (pure; no database or network).
//
// No free source states which films have a Tamil audio track (TMDB lists only the
// original version's languages), so the detector estimates it from what TMDB does have:
// how big the release was, how widely it was localised, and whether anyone recorded a
// Tamil title, translation or release for it. The weights in dub-model.json are fitted
// on a hand-labelled set (scripts/dub-eval) and can be refitted with `npm run dubs:train`.

// Series have their own signals, features and model (dub-model-tv.json): TMDB has no
// release dates or box office for TV, and almost no Tamil translations, so the series
// model leans on who made the show (streaming originals and kids channels are the ones
// dubbed into Tamil), its genres, origin, age and reach.

import { isAdultTitle } from './adult.js'
import model from './dub-model.json' with { type: 'json' }
import tvModel from './dub-model-tv.json' with { type: 'json' }

// Indian languages other than Tamil (TMDB ISO 639-1 codes)
export const INDIAN_LANGUAGES = new Set(['te', 'kn', 'ml', 'hi', 'mr', 'bn', 'pa', 'gu', 'or', 'as'])

// Genres the Indian dubbing market favours, and genres it rarely dubs
const COMMERCIAL_GENRES = new Set(['Action', 'Adventure', 'Science Fiction', 'Fantasy', 'Animation', 'Family', 'Horror'])
const NICHE_GENRES = new Set(['Drama', 'Romance', 'Music', 'History', 'Documentary'])

// Tamil script (U+0B80 to U+0BFF)
const TAMIL_SCRIPT = /[஀-௿]/

// Evidence first, the estimate last. A title counts as a Tamil dub on the strongest of: the
// owner's correction, the list of Tamil dubs (dub-list.js), Tamil audio on a streaming service
// (streaming-audio.js), a source that states the dub (stated-dubs.js), its Wikipedia article, a
// Tamil sign of its own on TMDB; and only without any of them on the estimate, when that alone
// reaches the level's cut-off (SHOWN_LEVELS). Measured on the live library (2026-12-22): of
// titles from abroad with a Tamil description on TMDB, the list named 84 of 85; of those the
// estimate put at 0.8 or more, 76%. A Tamil title alone is weaker (people translate titles of
// films never dubbed: Barbie, Breaking Bad), so it is only one of the estimate's clues.
// The rules' name is part of the model version, so stored scores are made again when they change.
const RULES = 'evidence-first'
export const DUB_MODEL_VERSION = `${model.version}+${RULES}`
export const DUB_TV_MODEL_VERSION = `${tvModel.version}+${RULES}`
// The model's own levels: how likely a title must look to be worth checking further (its
// Wikipedia article, its remakes) and to be kept in the library
export const DUB_LEVELS = Object.freeze({ ...model.thresholds })
export const DUB_TV_LEVELS = Object.freeze({ ...tvModel.thresholds })
// The scores of evidence, strongest first, each above every level of SHOWN_LEVELS
export const LISTED_DUB_SCORE = 0.98
export const STATED_DUB_SCORE = 0.975
export const WIKIPEDIA_DUB_SCORE = 0.97
export const TMDB_SIGN_SCORE = 0.96
// The most a series from abroad without any evidence of a dub gets, or a title whose own service
// has it without Tamil audio (no_tamil_audio, stated-dubs.js; animeWithoutTamil): below every level
export const NO_EVIDENCE_SCORE = 0.3
// How likely the estimate alone must be for a title to be shown, at each DUB_DETECTION_LEVEL
export const SHOWN_LEVELS = Object.freeze({ strict: 0.95, balanced: 0.9, more: 0.8 })

// Titles that no source of evidence covers: cartoons, anime and kids' shows, and Indian series.
// The list names few of them and their Wikipedia articles rarely say (Doraemon, Pokémon, Panchayat
// and Scam 1992 have nothing that confirms a Tamil dub), so there the estimate alone keeps the
// model's own levels instead of SHOWN_LEVELS, and the details page says it is not confirmed.
export function fewSourcesFor(signals) {
  const genres = signals.genres || []
  if (genres.includes('Animation') || genres.includes('Kids') || signals.kids_channel) return true
  return signals.media_type === 'tv' && INDIAN_LANGUAGES.has(signals.original_language)
}

// How likely the estimate alone must be at a shown cut-off: that cut-off, or for a title no
// source covers, the model's own level of the same name
export function estimateBar(signals, shownThreshold) {
  const level = Object.keys(SHOWN_LEVELS).find((name) => SHOWN_LEVELS[name] === shownThreshold)
  return fewSourcesFor(signals) && level ? dubLevels(signals.media_type)[level] : shownThreshold
}

// The estimate of a title no source covers, put on the shown scale: each of the model's levels
// lands on the shown level of the same name, and below the model's lowest nothing changes (so the
// titles worth checking further stay the same). Always below any evidence.
function onShownScale(estimate, levels) {
  if (estimate < levels.more) return estimate
  const steps = [[levels.more, SHOWN_LEVELS.more], [levels.balanced, SHOWN_LEVELS.balanced], [levels.strict, SHOWN_LEVELS.strict], [1, 0.955]]
  for (let i = 1; i < steps.length; i++) {
    const [[from, low], [to, high]] = [steps[i - 1], steps[i]]
    if (estimate <= to) return low + ((high - low) * (estimate - from)) / (to - from)
  }
  return 0.955
}

// A Tamil sign of a title's own on TMDB that counts as evidence, in words, or null: a Tamil
// release, Tamil among a series' spoken languages, or a Tamil description. Right in all the hand-
// labelled titles that have one, and in 95 of 97 on the live library (docs/dub-detection.md).
export function tmdbTamilSign(signals) {
  if (signals.tamil_release) return 'a Tamil release on TMDB'
  if (signals.spoken_tamil) return 'Tamil among its languages on TMDB'
  if (signals.tamil_overview) return 'a Tamil description on TMDB'
  return null
}

// Whether something says in so many words that there is a dub. A Tamil description on TMDB, or Tamil
// among a title's languages there, does not: many dubbed titles have them, and so do others.
export function statesDub(signals) {
  if (!signals || signals.owner_dub === false) return false
  return signals.owner_dub === true || signals.listed_dub === true || Boolean(signals.audio_tamil || signals.stated_dub || signals.tamil_release)
    || signals.wikipedia_tamil_dub === true
}

// Whether anything states the dub, so that it rests on more than the estimate: a correction by the
// owner, a list, a service, another source, Wikipedia, or a Tamil sign on TMDB. For what is told
// to everyone (the page of new releases), where a guess has no place.
export function hasDubEvidence(signals) {
  if (!signals || signals.owner_dub === false) return false
  return signals.owner_dub === true || signals.listed_dub === true || Boolean(signals.audio_tamil || signals.stated_dub)
    || signals.wikipedia_tamil_dub === true || tmdbTamilSign(signals) !== null
}

// The model's score thresholds of each level, by media type (not what is shown: SHOWN_LEVELS)
export function dubLevels(mediaType) {
  return mediaType === 'tv' ? DUB_TV_LEVELS : DUB_LEVELS
}

// Model version a stored detection should have, by media type
export function dubModelVersion(mediaType) {
  return mediaType === 'tv' ? DUB_TV_MODEL_VERSION : DUB_MODEL_VERSION
}

// Signals from a TMDB movie details payload fetched with
// append_to_response=release_dates,translations,alternative_titles,keywords.
// Stored as-is in dub_detections.signals so a new model can rescore without refetching.
export function extractDubSignals(details) {
  const releaseCountries = details.release_dates?.results || []
  const indianReleases = releaseCountries.find((entry) => entry.iso_3166_1 === 'IN')?.release_dates || []
  const translations = details.translations?.translations || []
  const tamil = translations.find((entry) => entry.iso_639_1 === 'ta')
  const altTitles = details.alternative_titles?.titles || []
  const original = details.original_language || null
  const indianReleaseLanguages = new Set(indianReleases.map((release) => release.iso_639_1).filter(Boolean))

  return {
    original_language: original,
    release_year: Number((details.release_date || '').slice(0, 4)) || null,
    vote_count: details.vote_count || 0,
    popularity: details.popularity || 0,
    revenue_usd: details.revenue || 0,
    genres: (details.genres || []).map((genre) => genre.name),
    translation_count: translations.length,
    release_country_count: releaseCountries.length,
    // 2 = limited and 3 = theatrical release in India
    india_theatrical: indianReleases.some((release) => release.type === 2 || release.type === 3),
    // India release dates tagged with another Indian language: the film was released dubbed
    india_other_language_release: [...indianReleaseLanguages].some((code) => code !== original && INDIAN_LANGUAGES.has(code)),
    tamil_release: releaseCountries.some((entry) => entry.release_dates.some((release) => release.iso_639_1 === 'ta')),
    tamil_title: Boolean(tamil?.data?.title),
    tamil_overview: Boolean(tamil?.data?.overview?.trim()),
    tamil_alt_title: altTitles.some((alt) => /tamil/i.test(alt.type || '') || TAMIL_SCRIPT.test(alt.title || '')),
    adult: isAdultTitle(details),
  }
}

const log10p = (value) => Math.log10(Math.max(0, value || 0) + 1)

// Feature vector for the model; the order must match model.features
export function dubFeatures(signals) {
  const indian = INDIAN_LANGUAGES.has(signals.original_language) ? 1 : 0
  const foreign = 1 - indian
  const genres = signals.genres || []
  const commercial = genres.some((genre) => COMMERCIAL_GENRES.has(genre)) ? 1 : 0
  const niche = !commercial && genres.length > 0 && genres.every((genre) => NICHE_GENRES.has(genre) || genre === 'Comedy') ? 1 : 0
  return {
    indian,
    indian_votes: indian * log10p(signals.vote_count),
    foreign_votes: foreign * log10p(signals.vote_count),
    foreign_revenue: foreign * log10p((signals.revenue_usd || 0) / 1e6),
    indian_revenue: indian * log10p((signals.revenue_usd || 0) / 1e6),
    translations: (signals.translation_count || 0) / 50,
    release_countries: log10p(signals.release_country_count),
    india_theatrical: signals.india_theatrical ? 1 : 0,
    india_other_language_release: signals.india_other_language_release ? 1 : 0,
    tamil_title: signals.tamil_title ? 1 : 0,
    tamil_overview: signals.tamil_overview ? 1 : 0,
    tamil_alt_title: signals.tamil_alt_title ? 1 : 0,
    tamil_release: signals.tamil_release ? 1 : 0,
    commercial_genre: commercial,
    niche_genre: niche,
    hindi: signals.original_language === 'hi' ? 1 : 0,
  }
}

export const FEATURE_NAMES = Object.keys(dubFeatures({ genres: [] }))

// --- Series ---------------------------------------------------------------

// Networks whose shows are commonly released with Tamil audio: the streaming services
// that dub their originals into Indian languages, and kids channels with Tamil feeds.
// Matched on TMDB network names (case-insensitive, whole name).
const DUBBING_STREAMERS = new Set([
  'netflix', 'prime video', 'amazon', 'amazon prime video', 'disney+', 'disney+ hotstar', 'hotstar', 'jiohotstar',
  'jiocinema', 'sonyliv', 'zee5', 'aha', 'mx player', 'amazon minitv', 'voot', 'alt balaji',
])
const KIDS_CHANNELS = new Set([
  'cartoon network', 'pogo', 'nickelodeon', 'nick jr.', 'disney channel', 'disney xd', 'disney junior',
  'hungama tv', 'sony yay', 'chutti tv', 'discovery kids', 'boomerang', 'cbbc', 'cbeebies',
])
// TV genres the Tamil dubbing market favours, and genres it rarely dubs
const TV_COMMERCIAL_GENRES = new Set(['Action & Adventure', 'Sci-Fi & Fantasy', 'Animation', 'Kids', 'Family', 'Mystery', 'War & Politics'])
const TV_NICHE_GENRES = new Set(['Drama', 'Comedy', 'Soap', 'Talk', 'Reality', 'News', 'Documentary', 'Romance'])
// Unscripted formats are remade locally (Bigg Boss has a Tamil edition), not dubbed
const UNSCRIPTED_GENRES = new Set(['Reality', 'Talk', 'News'])
// Indian TV daily soaps (Anupamaa, Kyunki Saas Bhi Kabhi Bahu Thi) are left out: TMDB
// tags them Soap, or they run hundreds of drama/family episodes. Streaming series have
// tens of episodes; kids', fantasy and action serials are not soaps and stay.
const SOAP_GENRES = new Set(['Drama', 'Family', 'Romance', 'Comedy', 'Soap'])
const SOAP_MIN_EPISODES = 100
export function isIndianDailySoap(signals) {
  if (!INDIAN_LANGUAGES.has(signals.original_language)) return false
  const genres = signals.genres || []
  if (genres.includes('Soap')) return true
  return (signals.episode_count || 0) >= SOAP_MIN_EPISODES && genres.length > 0 && genres.every((genre) => SOAP_GENRES.has(genre))
}

// Signals from a TMDB series details payload fetched with
// append_to_response=translations,alternative_titles,content_ratings,keywords
export function extractTvDubSignals(details) {
  const translations = details.translations?.translations || []
  const tamil = translations.find((entry) => entry.iso_639_1 === 'ta')
  const altTitles = details.alternative_titles?.results || details.alternative_titles?.titles || []
  const ratings = details.content_ratings?.results || []
  const networks = (details.networks || []).map((network) => String(network.name || '').trim().toLowerCase())

  return {
    media_type: 'tv',
    original_language: details.original_language || null,
    origin_country: details.origin_country || [],
    first_air_year: Number((details.first_air_date || '').slice(0, 4)) || null,
    episode_count: details.number_of_episodes || 0,
    vote_count: details.vote_count || 0,
    popularity: details.popularity || 0,
    genres: (details.genres || []).map((genre) => genre.name),
    networks,
    streaming_original: networks.some((name) => DUBBING_STREAMERS.has(name)),
    kids_channel: networks.some((name) => KIDS_CHANNELS.has(name)),
    translation_count: translations.length,
    rating_country_count: ratings.length,
    india_rating: ratings.some((entry) => entry.iso_3166_1 === 'IN'),
    spoken_tamil: (details.spoken_languages || []).some((language) => language.iso_639_1 === 'ta'),
    tamil_title: Boolean(tamil?.data?.name),
    tamil_overview: Boolean(tamil?.data?.overview?.trim()),
    tamil_alt_title: altTitles.some((alt) => /tamil/i.test(alt.type || '') || TAMIL_SCRIPT.test(alt.title || '')),
    adult: isAdultTitle(details),
  }
}

// A series from abroad that the list of Tamil dubs doesn't name (listed_dub false; missing means
// the list can't tell yet) and that has no Tamil sign of its own on TMDB or Wikipedia. What is
// left is only the kind of show it is, which says little: most streaming originals are never
// dubbed into Tamil. The list hardly covers anime, cartoons, kids' shows and Indian series, so
// those keep the model's estimate.
export function lacksDubEvidence(signals) {
  if (signals.media_type !== 'tv' || signals.listed_dub !== false) return false
  if (INDIAN_LANGUAGES.has(signals.original_language)) return false
  const genres = signals.genres || []
  if (signals.kids_channel || genres.includes('Kids') || genres.includes('Animation')) return false
  return !(signals.tamil_title || signals.tamil_overview || signals.tamil_alt_title || signals.spoken_tamil || signals.stated_dub || signals.audio_tamil || signals.wikipedia_tamil_dub)
}

// An anime series that streams in India without Tamil audio (streaming-audio.js). Only anime: its
// Tamil dubs are made for the streaming services, while many cartoons, films and Indian series
// were dubbed for TV or cinemas and stream without that dub.
export function animeWithoutTamil(signals) {
  return Boolean(signals.audio_without_tamil) && signals.media_type === 'tv' && signals.original_language === 'ja' && (signals.genres || []).includes('Animation')
}

// Feature vector for the series model; the order must match TV_FEATURE_NAMES
export function tvDubFeatures(signals) {
  const genres = signals.genres || []
  const indian = INDIAN_LANGUAGES.has(signals.original_language) ? 1 : 0
  const animation = genres.includes('Animation') ? 1 : 0
  const commercial = genres.some((genre) => TV_COMMERCIAL_GENRES.has(genre)) ? 1 : 0
  const niche = !commercial && genres.length > 0 && genres.every((genre) => TV_NICHE_GENRES.has(genre) || genre === 'Crime') ? 1 : 0
  const year = signals.first_air_year || 0
  // Vote count, translation count and rating countries are stored but not used: on the
  // labelled set they only told famous US network shows from streaming originals, and
  // learned "less known means dubbed", which ranks unknown shows far too high.
  return {
    indian,
    india_rating: signals.india_rating ? 1 : 0,
    streaming_original: signals.streaming_original ? 1 : 0,
    kids: signals.kids_channel || genres.includes('Kids') ? 1 : 0,
    anime: animation && signals.original_language === 'ja' ? 1 : 0,
    animation,
    commercial_genre: commercial,
    niche_genre: niche,
    // Indian streaming services began dubbing widely into Tamil around 2019
    streaming_era: year >= 2019 ? 1 : 0,
    spoken_tamil: signals.spoken_tamil ? 1 : 0,
    tamil_text: signals.tamil_title || signals.tamil_overview || signals.tamil_alt_title ? 1 : 0,
  }
}

export const TV_FEATURE_NAMES = Object.keys(tvDubFeatures({ genres: [] }))

// The genres of a title that the Tamil dubbing market favours
export const dubbedGenres = (signals) => (signals.genres || []).filter((genre) => (signals.media_type === 'tv' ? TV_COMMERCIAL_GENRES : COMMERCIAL_GENRES).has(genre))

// Reality, talk and news shows
export const isUnscripted = (signals) => (signals.genres || []).some((genre) => UNSCRIPTED_GENRES.has(genre))

// The model's own estimate (0 to 1), before any rule or stated dub, and what each clue adds to
// it: { estimate, parts: [[feature name, amount]] }
export function dubEstimate(signals, weights = signals.media_type === 'tv' ? tvModel.weights : model.weights) {
  const tv = signals.media_type === 'tv'
  const features = tv ? tvDubFeatures(signals) : dubFeatures(signals)
  const parts = (tv ? TV_FEATURE_NAMES : FEATURE_NAMES).map((name) => [name, (weights[name] || 0) * features[name]])
  const z = parts.reduce((sum, [, amount]) => sum + amount, weights.bias || 0)
  return { estimate: 1 / (1 + Math.exp(-z)), parts }
}

// Probability (0 to 1) that a Tamil audio version exists, under the given weights.
// signals.media_type 'tv' selects the series features.
export function scoreWithWeights(signals, weights) {
  if (!signals || signals.original_language === 'ta') return 0
  // The owner said so on the owner page (src/db/corrections.js): above everything else
  if (typeof signals.owner_dub === 'boolean') return signals.owner_dub ? 1 : 0
  // Remade in Tamil (remake-check.js): the Tamil version is the remake, not a dub
  if (signals.tamil_remake) return 0
  // Adult (erotic) titles are never shown as Tamil dubs (adult.js)
  if (signals.adult) return 0
  const tv = signals.media_type === 'tv'
  if (tv && isUnscripted(signals)) return 0
  if (tv && isIndianDailySoap(signals)) return 0
  const { estimate } = dubEstimate(signals, weights)
  // Evidence, strongest first, outranks the estimate. Wikipedia's silence is no evidence (most
  // articles never mention dubs), so false changes nothing (wiki-dub.js).
  if (signals.listed_dub === true) return Math.max(estimate, LISTED_DUB_SCORE)
  if (signals.stated_dub || signals.audio_tamil) return Math.max(estimate, STATED_DUB_SCORE)
  if (signals.wikipedia_tamil_dub === true) return Math.max(estimate, WIKIPEDIA_DUB_SCORE)
  if (tmdbTamilSign(signals)) return Math.max(estimate, TMDB_SIGN_SCORE)
  if (signals.no_tamil_audio || animeWithoutTamil(signals) || lacksDubEvidence(signals)) return Math.min(estimate, NO_EVIDENCE_SCORE)
  return fewSourcesFor(signals) ? onShownScale(estimate, tv ? tvModel.thresholds : model.thresholds) : estimate
}

export function scoreDubSignals(signals) {
  return scoreWithWeights(signals, signals?.media_type === 'tv' ? tvModel.weights : model.weights)
}

// Detection level from DUB_DETECTION_LEVEL: strict | balanced (default) | more | off
export function dubDetectionLevel(env = process.env) {
  const level = String(env.DUB_DETECTION_LEVEL || 'balanced').trim().toLowerCase()
  if (level === 'off' || level in DUB_LEVELS) return level
  return 'balanced'
}

// Minimum score a title needs to be shown as a Tamil dub (Infinity when detection is off), the
// same for films and series: any evidence is above it, the estimate alone must reach it
export function dubThreshold(level = dubDetectionLevel()) {
  return level === 'off' ? Infinity : SHOWN_LEVELS[level]
}

// The minimum scores for films and series at one level
export function dubThresholds(level = dubDetectionLevel()) {
  return { movie: dubThreshold(level, 'movie'), tv: dubThreshold(level, 'tv') }
}
