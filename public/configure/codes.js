// Edit codes on the setup page, read the way the server reads them (src/config/saved-links.js):
// a code the server made, typed loosely, and a code the person chose, with its proof. The proof
// (PBKDF2-SHA256, 600,000 rounds, salted with the link) is slow to work out on purpose, and is
// worked out here, in the browser, so the server only checks it. Loaded before page.js.
(() => {
  'use strict'

  // The words of a code the server makes: words.js, loaded first
  const WORDS = new Set(globalThis.SeetiyoWords.split(' '))
  const CODE_WORDS = 5
  const PROOF_ROUNDS = 600000

  // A code as it was typed or pasted, without the words the page's Save puts before it
  const bare = (input) => input.replace(/^\s*seetiyo edit code:\s*/i, '')

  // A code the server made, made canonical (mango-tiger-crisp-ocean-plank), or null when it
  // cannot be one
  function cleanMade(input) {
    if (typeof input !== 'string' || input.length > 80) return null
    const words = bare(input).toLowerCase().split(/[^a-z]+/).filter(Boolean)
    if (words.length !== CODE_WORDS || !words.every((word) => WORDS.has(word))) return null
    return words.join('-')
  }

  // A chosen code made canonical: capitals and extra spaces do not matter
  function ownCanonical(input) {
    if (typeof input !== 'string' || input.length > 200) return ''
    return input.normalize('NFC').replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
  }

  // Whether a chosen code keeps to the rules: min to max characters, not all the same one, and
  // not one that reads as a code the server made (it would be taken for one)
  function ownFits(input, min, max) {
    const code = ownCanonical(input)
    const length = Array.from(code).length
    return length >= min && length <= max && new Set(code).size > 1 && !cleanMade(code)
  }

  const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  // The proof of a chosen code for a link, or null where the browser cannot work it out (a page
  // opened over plain http has no Web Crypto): the code itself is then sent, and the server
  // works the proof out
  async function ownProof(input, link) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle
    if (!subtle) return null
    try {
      const encode = (text) => new TextEncoder().encode(text)
      const key = await subtle.importKey('raw', encode(ownCanonical(input)), 'PBKDF2', false, ['deriveBits'])
      const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encode('seetiyo-own-code:' + link), iterations: PROOF_ROUNDS }, key, 256)
      return base64url(new Uint8Array(bits))
    } catch {
      return null
    }
  }

  globalThis.SeetiyoCodes = { bare, cleanMade, ownCanonical, ownFits, ownProof }
})()
