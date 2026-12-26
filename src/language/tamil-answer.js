// "Is it in Tamil?" for one title, in words, for the page of that name (src/api/in-tamil-page.js).
// The evidence and the rules are those of the dubs in the rows (dub-signals.js); what differs is
// that everything that states the dub is named, not only the strongest, and that a guess is
// never a yes.

import { dubClues } from './dub-changes.js'
import { animeWithoutTamil, dubEstimate, dubThresholds, statesDub, tmdbTamilSign } from './dub-signals.js'

const NOTHING = 'None of our sources names a Tamil dub of it. That is no proof that there is none.'

// What states the dub, the service that has it first: that is where to hear it
function evidence(signals) {
  return [
    signals.owner_dub === true && 'Checked by hand.',
    signals.audio_tamil && `Tamil audio on ${signals.audio_tamil} in India.`,
    signals.listed_dub === true && 'Named in a public list of Tamil dubs.',
    signals.stated_dub && `Stated by ${signals.stated_dub}.`,
    signals.wikipedia_tamil_dub === true && 'Its Wikipedia article says so.',
    signals.tamil_release && 'It has a Tamil release on TMDB.',
  ].filter(Boolean)
}

// { kind, reasons, remake? }, or null for an adult title, which the page never shows. kind:
//   tamil      made in Tamil
//   yes        something states the dub
//   likely     only the estimate says so, or a Tamil sign on TMDB that is no proof of a dub
//   remade     the Tamil version is another film (remake: { tmdb_id, title })
//   no         the server's owner checked it
//   unknown    nothing says so
//   unchecked  never looked at
// title: { media_type, tmdb_language, is_adult }; detection: { score, signals } or null
export function tamilAnswer(title, detection, thresholds = dubThresholds()) {
  if (title.is_adult) return null
  if (title.tmdb_language === 'ta') return { kind: 'tamil', reasons: ['Made in Tamil.'] }
  if (!detection?.signals) return { kind: 'unchecked', reasons: ['We have not checked this one yet.'] }
  const tv = title.media_type === 'tv'
  const signals = tv ? { ...detection.signals, media_type: 'tv' } : detection.signals
  if (signals.owner_dub === false) return { kind: 'no', reasons: ['Checked by hand: it has no Tamil dub.'] }
  if (signals.adult && signals.owner_dub !== true) return null
  const remake = signals.tamil_remake
  if (remake && signals.owner_dub !== true) return { kind: 'remade', reasons: [`The Tamil version is another film${remake.title ? `: ${remake.title}` : ''}.`], remake }
  if (statesDub(signals)) return { kind: 'yes', reasons: evidence(signals) }
  if (detection.score >= (tv ? thresholds.tv : thresholds.movie)) {
    const sign = tmdbTamilSign(signals)
    if (sign) return { kind: 'likely', reasons: [`It has ${sign}, as many dubbed titles do.`] }
    const clues = dubClues(signals, tv ? 'tv' : 'movie')
    return {
      kind: 'likely',
      reasons: [`Our estimate: ${Math.round(dubEstimate(signals).estimate * 100)}%.`, ...(clues.length ? [`What speaks for it: ${clues.join('; ')}.`] : [])],
    }
  }
  const without = signals.no_tamil_audio ? `${signals.no_tamil_audio} lists its audio languages, and Tamil is not one of them.`
    : animeWithoutTamil(signals) || signals.audio_without_tamil ? 'It streams in India without Tamil audio.' : null
  return { kind: 'unknown', reasons: [without, NOTHING].filter(Boolean) }
}
