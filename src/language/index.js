// The language states a title can be in, and their order when rows are ranked.
// Nothing here decides a state: TMDB's original-language rule does for Tamil originals and
// English titles (classification-service.js), and automatic dub detection for Tamil dubs
// (dub-detector.js; a detected dub is shown as 'dubbed' when rows are built).

export const LanguageState = {
  ORIGINAL: 'original', // made in Tamil
  DUBBED: 'dubbed', // made in another language, with a Tamil dub
  ENGLISH_FALLBACK: 'english_fallback', // made in English
  UNVERIFIED: 'unverified', // another language, no Tamil dub known
  UNKNOWN: 'unknown', // not classified yet
}

const RANK = {
  [LanguageState.ORIGINAL]: 3,
  [LanguageState.DUBBED]: 2,
  [LanguageState.ENGLISH_FALLBACK]: 1,
}

export const LanguageClassifier = {
  // Higher ranks come first: Tamil original, Tamil dubbed, English, then the rest
  getRank(state) {
    return RANK[state] || 0
  },
}
