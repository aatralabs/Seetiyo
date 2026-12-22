// Why a title is shown as a Tamil dub or isn't, in words (explainDub), and a record of what came
// and went (recordDubChanges), both for the owner page (src/api/changes.js).
//
// dub_detections.shown_since says since when a title is shown as a dub. After each dub run it is
// compared with what is shown now, and every difference is written to dub_changes with its reason
// at that moment: a later run may score the title on other evidence. The dubs shown when a server
// first keeps this record are not news, so they are only marked.

import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { allCorrections, hideKey } from '../db/corrections.js'
import { isoDate } from '../helpers.js'
import { animeWithoutTamil, dubbedGenres, dubEstimate, dubThresholds, estimateBar, isIndianDailySoap, isUnscripted, lacksDubEvidence, tmdbTamilSign } from './dub-signals.js'

const SETTING_KEY = 'dub_changes_since'
const KEEP_DAYS = 90
const BATCH = 500

const percent = (score) => `${Math.round(score * 100)}%`
const count = (n) => Number(n).toLocaleString('en-US')
const earned = (s) => `earned $${count(Math.round(s.revenue_usd / 1e6))} million`
const dubbedKind = (s) => `a kind often dubbed (${dubbedGenres(s).join(', ')})`

// What each clue of the two models means. A clue without words here is never named.
const CLUES = {
  movie: {
    indian_votes: (s) => `well known (${count(s.vote_count)} TMDB votes)`,
    foreign_revenue: earned,
    indian_revenue: earned,
    translations: (s) => `described in ${s.translation_count} languages on TMDB`,
    release_countries: (s) => `released in ${s.release_country_count} ${s.release_country_count === 1 ? 'country' : 'countries'}`,
    india_theatrical: () => 'shown in Indian cinemas',
    india_other_language_release: () => 'released in India in another Indian language',
    tamil_title: () => 'a Tamil title on TMDB',
    tamil_overview: () => 'a Tamil description on TMDB',
    tamil_alt_title: () => 'a Tamil name on TMDB',
    tamil_release: () => 'a Tamil release on TMDB',
    commercial_genre: dubbedKind,
  },
  tv: {
    indian: () => 'an Indian series',
    india_rating: () => 'rated for India',
    streaming_original: (s) => `on a service that dubs its shows (${s.networks.join(', ')})`,
    kids: () => 'a kids’ show',
    anime: () => 'anime',
    animation: () => 'animation',
    commercial_genre: dubbedKind,
    streaming_era: (s) => `from ${s.first_air_year}, when services dub widely`,
    spoken_tamil: () => 'Tamil among its languages on TMDB',
    tamil_text: () => 'a Tamil name or description on TMDB',
  },
}

// The clues that lifted an estimate the most, in words, strongest first
export function dubClues(signals, mediaType, limit = 3) {
  return dubEstimate(signals).parts
    .filter(([name, value]) => value > 0.05 && CLUES[mediaType][name])
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => CLUES[mediaType][name](signals))
}

// The rule of the detector that keeps a title out whatever its estimate, or null
function ruledOut(signals, tv, no) {
  if (signals.tamil_remake) return no('Wikipedia', `Remade in Tamil${signals.tamil_remake.title ? ` as ${signals.tamil_remake.title}` : ''}, so the Tamil version is another film.`)
  if (tv && isUnscripted(signals)) return no('Rule', 'A reality, talk or news show: those are remade, not dubbed.')
  if (tv && isIndianDailySoap(signals)) return no('Rule', 'A daily soap: those are remade, not dubbed.')
  return null
}

// { shown, source, reason }: source is where the answer comes from: Public list, the name of
// a source that states the dub (AniLumi, DubDB; stated-dubs.js) or of a streaming service that
// has it with Tamil audio (streaming-audio.js), Streaming services, Wikipedia,
// TMDB, Estimate, You (the owner's correction), Rule (one of Seetiyo's own) or Not checked yet.
// unreleased: true for one that is shown from its release on.
// title: { tmdb_language, is_adult, release_date }, or null when it is not in the library;
// detection: { score, signals }, or null when never checked.
// Same rules as applyDetectedDubs (src/catalog/engine.js).
export function explainDub(mediaType, title, detection, thresholds = dubThresholds()) {
  const no = (source, reason) => ({ shown: false, source, reason })
  const tv = mediaType === 'tv'
  if (title?.tmdb_language === 'ta') return no('Rule', 'A Tamil original, not a dub.')
  if (!detection) return no('Not checked yet', 'It is when someone opens it, or when the daily run comes across it.')
  const { score } = detection
  const signals = tv ? { ...detection.signals, media_type: 'tv' } : detection.signals
  const threshold = tv ? thresholds.tv : thresholds.movie
  if (!Number.isFinite(threshold)) return no('Rule', 'Dub detection is off on this server.')
  if (signals.owner_dub === false) return no('You', 'You said it is not a dub.')
  if (title?.is_adult || (signals.adult && !signals.owner_dub)) return no('Rule', 'Marked adult: never shown as a dub.')
  if (signals.owner_dub !== true) {
    const rule = ruledOut(signals, tv, no)
    if (rule) return rule
  }

  const estimate = percent(dubEstimate(signals).estimate)
  const clues = dubClues(signals, mediaType)
  const why = clues.length ? ` What speaks for it: ${clues.join('; ')}.` : ''
  if (!(score >= threshold)) {
    if (signals.no_tamil_audio) return no(signals.no_tamil_audio, 'It lists the audio languages of this title, and Tamil is not one of them.')
    if (animeWithoutTamil(signals)) return no('Streaming services', 'It streams in India without Tamil audio, and no list of anime dubs names it.')
    return lacksDubEvidence(signals)
      ? no('Public list', 'The list does not name it, and it has no Tamil sign of its own on TMDB or Wikipedia.')
      : no('Estimate', `${estimate} likely, and nothing confirms it: the estimate alone needs ${percent(estimateBar(signals, threshold))}.`)
  }
  if (!title) return no('Rule', 'Not in the library.')
  if (!title.release_date || title.release_date > isoDate()) return { ...no('Rule', 'Not released yet: it counts as a dub from its release.'), unreleased: true }
  const yes = (source, reason) => ({ shown: true, source, reason })
  if (signals.owner_dub === true) return yes('You', 'You said it is a dub.')
  // strongest first, as the score ranks them (scoreWithWeights in dub-signals.js)
  if (signals.listed_dub === true) return yes('Public list', `The list names it. The estimate alone: ${estimate}.`)
  if (signals.stated_dub) return yes(signals.stated_dub, `It states a Tamil dub. The estimate alone: ${estimate}.`)
  if (signals.audio_tamil) return yes(signals.audio_tamil, `It has this with Tamil audio in India. The estimate alone: ${estimate}.`)
  if (signals.wikipedia_tamil_dub === true) return yes('Wikipedia', `Its article states a Tamil dub. The estimate alone: ${estimate}.`)
  const sign = tmdbTamilSign(signals)
  if (sign) return yes('TMDB', `It has ${sign}. The estimate alone: ${estimate}.`)
  return yes('Estimate', `${estimate} likely, not confirmed by anything else.${why}`)
}

// Whether a detection d with its title t is shown as a dub, in SQL (t's columns null: not in the library)
export const shownSql = (thresholds) => {
  const limit = (n) => sql`${Number.isFinite(n) ? n : 2}::real`
  return sql`(t.id IS NOT NULL AND t.tmdb_language IS DISTINCT FROM 'ta' AND t.is_adult IS NOT TRUE
    AND COALESCE(t.release_date, '') <> '' AND t.release_date <= ${isoDate()}
    AND d.score >= CASE WHEN d.media_type = 'tv' THEN ${limit(thresholds.tv)} ELSE ${limit(thresholds.movie)} END)`
}

// The day this server began to keep the record, or null
export async function dubChangesSince() {
  const { rows } = await db.execute(sql`SELECT value FROM app_settings WHERE key = ${SETTING_KEY}`)
  return rows[0]?.value ?? null
}

// Writes down which titles began or stopped being shown as dubs since the last time. The first
// time it only marks what is shown. Returns { added, removed }.
export async function recordDubChanges({ thresholds = dubThresholds() } = {}) {
  const shown = shownSql(thresholds)
  if (await dubChangesSince() === null) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE dub_detections AS d SET shown_since = d.checked_at FROM titles t WHERE t.id = d.id AND ${shown}`)
      await tx.execute(sql`INSERT INTO app_settings (key, value) VALUES (${SETTING_KEY}, ${isoDate()}) ON CONFLICT (key) DO NOTHING`)
    })
    return { added: 0, removed: 0 }
  }
  const { rows } = await db.execute(sql`
    SELECT d.id, d.tmdb_id, d.media_type, d.score, d.signals, (t.id IS NOT NULL) AS in_library, t.title, t.release_date, t.tmdb_language, t.is_adult
    FROM dub_detections d LEFT JOIN titles t ON t.id = d.id
    WHERE ${shown} IS DISTINCT FROM (d.shown_since IS NOT NULL)`)
  const made = rows.length ? await allCorrections() : null
  const changes = rows.map((row) => {
    const { shown: now, source, reason } = made.has(hideKey(row.id))
      ? { shown: false, source: 'You', reason: 'You hid it.' }
      : explainDub(row.media_type, row.in_library ? row : null, row, thresholds)
    return {
      title_id: row.id, tmdb_id: row.tmdb_id, media_type: row.media_type, title: row.title, shown: now, source, reason,
      year: Number((row.release_date || '').slice(0, 4)) || null, language: row.signals.original_language ?? null,
    }
  })
  for (let i = 0; i < changes.length; i += BATCH) {
    // one statement: a title is marked and written down, or neither, and only by whoever marks it
    // (a correction can come while the daily run writes). A title that has left the library
    // keeps the name it was written down with before.
    await db.execute(sql`
      WITH v AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(changes.slice(i, i + BATCH))}::jsonb)
          AS v(title_id text, tmdb_id int, media_type text, title text, shown boolean, source text, reason text, year smallint, language text)),
        marked AS (UPDATE dub_detections d SET shown_since = CASE WHEN v.shown THEN now() END FROM v
          WHERE d.id = v.title_id AND (d.shown_since IS NOT NULL) <> v.shown RETURNING d.id)
      INSERT INTO dub_changes (title_id, tmdb_id, media_type, title, year, language, shown, source, reason)
      SELECT v.title_id, v.tmdb_id, v.media_type,
        COALESCE(v.title, (SELECT c.title FROM dub_changes c WHERE c.title_id = v.title_id ORDER BY c.changed_at DESC LIMIT 1), 'TMDB ' || v.tmdb_id),
        v.year, v.language, v.shown, v.source, v.reason
      FROM v JOIN marked ON marked.id = v.title_id`)
  }
  await db.execute(sql`DELETE FROM dub_changes WHERE changed_at < now() - make_interval(days => ${KEEP_DAYS})`)
  const added = changes.filter((change) => change.shown).length
  return { added, removed: changes.length - added }
}
