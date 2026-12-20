// Classification service: the only code that writes language_classifications.
//
// TMDB sync calls classifyFromPrimaryLanguage(). It can verify Tamil original and English
// fallback, never a dub: Tamil dubs are found automatically (dub-detector.js, stored in
// dub_detections) and applied when rows are built.

import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { languageClassifications } from '../db/schema.js'
import { LanguageState } from './index.js'

// TMDB's original language verifies Tamil original ('ta') and English fallback ('en') only.
// Any other language is recorded as unverified: it says nothing about a Tamil audio track.
function primaryLanguageClassification(originalLanguage) {
  if (originalLanguage === 'ta') return { tamil_audio: LanguageState.ORIGINAL, is_verified: true }
  if (originalLanguage === 'en') return { tamil_audio: LanguageState.ENGLISH_FALLBACK, is_verified: true }
  return { tamil_audio: LanguageState.UNVERIFIED, is_verified: false }
}

// One statement: a new title gets its row; a stored one is written only when TMDB changed the
// title's original language (a film first entered as Tamil that is Telugu). Returns the rule.
export async function classifyFromPrimaryLanguage(titleId, originalLanguage) {
  const rule = primaryLanguageClassification(originalLanguage)
  const now = new Date()
  await db.insert(languageClassifications)
    .values({ id: `${titleId}-classification`, title_id: titleId, ...rule, last_verified: now })
    .onConflictDoUpdate({
      target: languageClassifications.title_id,
      set: { ...rule, last_verified: now, updated_at: now },
      setWhere: sql`${languageClassifications.tamil_audio} IS DISTINCT FROM ${rule.tamil_audio} OR ${languageClassifications.is_verified} IS DISTINCT FROM ${rule.is_verified}`,
    })
  return rule
}
