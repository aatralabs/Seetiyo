// A name by its sound, so that one spelling finds another: "surya" and "Suriya", "ilayaraja"
// and "Ilaiyaraaja", and the name in Tamil letters, "விஜய்" and "Vijay". Tamil writes k and g,
// ch, s and j, t, th and d, p and b with one letter each, so here they are one in English
// letters too; long and short vowels are one as well. Different names can come out the same:
// this finds people (people-search.js), it does not tell them apart.

// Tamil letters. A consonant carries an "a" unless a vowel sign or the dot (pulli) follows it
const TAMIL_VOWELS = { அ: 'a', ஆ: 'a', இ: 'i', ஈ: 'i', உ: 'u', ஊ: 'u', எ: 'e', ஏ: 'e', ஐ: 'a', ஒ: 'o', ஓ: 'o', ஔ: 'av' }
const TAMIL_SIGNS = { 'ா': 'a', 'ி': 'i', 'ீ': 'i', 'ு': 'u', 'ூ': 'u', 'ெ': 'e', 'ே': 'e', 'ை': 'a', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'av', '்': '' }
const TAMIL_CONSONANTS = { க: 'k', ங: 'n', ச: 's', ஞ: 'n', ட: 't', ண: 'n', த: 't', ந: 'n', ப: 'p', ம: 'm', ய: 'y', ர: 'r', ல: 'l', வ: 'v', ழ: 'l', ள: 'l', ற: 'r', ன: 'n', ஜ: 's', ஶ: 's', ஷ: 's', ஸ: 's', ஹ: 'h' }
// An initial is written as the English letter sounds: "ஏ. ஆர்." is A. R.
const TAMIL_INITIALS = { ஏ: 'a', எ: 'a', பி: 'p', சி: 's', டி: 't', இ: 'e', எஃப்: 'p', எப்: 'p', ஜி: 'k', எச்: 'h', எச்ச்: 'h', ஹெச்: 'h', ஐ: 'i', ஜே: 's', ஜெ: 's', கே: 'k', கெ: 'k', எல்: 'l', எம்: 'm', என்: 'n', ஓ: 'o', ஆர்: 'r', எஸ்: 's', யு: 'u', யூ: 'u', வி: 'v', ஒய்: 'y' }

const isTamil = (word) => /[\u0b80-\u0bff]/.test(word)

function tamilSound(word) {
  if (TAMIL_INITIALS[word]) return TAMIL_INITIALS[word]
  // ற்ற is said "tr", ன்ற "ndr"
  const letters = [...word.replace(/ற்ற/g, 'ட்ர').replace(/ன்ற/g, 'ன்ட்ர')]
  let sound = ''
  letters.forEach((letter, index) => {
    if (TAMIL_CONSONANTS[letter]) sound += TAMIL_CONSONANTS[letter] + (letters[index + 1] in TAMIL_SIGNS ? '' : 'a')
    else sound += TAMIL_VOWELS[letter] ?? TAMIL_SIGNS[letter] ?? (/[a-z0-9]/.test(letter) ? letter : '')
  })
  return sound.replace(/(?<=[^aeiou])a$/, letters.at(-1) === 'ை' ? 'ay' : 'a')
}

// The same letters for English spellings, in this order
const ENGLISH_SOUNDS = [
  [/^c$/, 's'], [/^gn|^ny|^kn/, 'n'], [/^jy/, 's'], [/sh|ch/g, 's'], [/zh/g, 'l'], [/[td]h/g, 't'], [/[kg]h/g, 'k'], [/[bp]h/g, 'p'],
  [/c(?=[eiy])/g, 's'], [/[cgq]/g, 'k'], [/x/g, 'ks'], [/[jz]/g, 's'], [/d/g, 't'], [/[bf]/g, 'p'], [/w/g, 'v'],
  [/ee/g, 'i'], [/oo/g, 'u'], [/(?<=.)h$/, ''], [/i(?=[aou])/g, 'iy'], [/ai$/, 'ay'], [/ai/g, 'a'], [/er$/, 'ar'],
]

// What both kinds of letters come to: one letter for a doubled one, and one way for what is
// written in several (Suriya, Surya; Priya, பிரியா; Jeyaram, Jayaram; Mohan, மோகன்)
const SETTLED = [
  [/a[uv]u?(?=[^aeiou])|o[uv](?=[^aeiou])/g, 'av'], [/(.)\1+/g, '$1'],
  [/(?<=[ktp])[iu](?=r[aeiou])/g, ''], [/(?<=s)u(?=v)/g, ''], [/svam[iy]/g, 'sami'], [/iy(?=[aeou])/g, 'y'],
  [/(?<=[aeiou])h(?=[aeiou])/g, 'k'], [/^se(?=[yk])/, 'sa'], [/kris/g, 'krus'], [/(?<=[^aeiou])y$/, 'i'], [/(.)\1+/g, '$1'],
]
const replaceAll = (text, rules) => rules.reduce((left, [from, to]) => left.replace(from, to), text)

function wordSound(word) {
  return replaceAll(isTamil(word) ? tamilSound(word) : replaceAll(word, ENGLISH_SOUNDS), SETTLED)
}

// Initials written as one: "sj suryah", "gv prakash"
const INITIALS_TOGETHER = /^[b-df-hj-np-tv-xz]{2,3}$/

// The sounds of a name's words, in order: "A.R. Rahman" -> ['a', 'r', 'rahman']
export function nameSounds(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u).flatMap((word) => (INITIALS_TOGETHER.test(word) ? [...word] : [word])).map(wordSound).filter(Boolean)
}
