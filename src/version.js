// The addon's version, from package.json (the one place it is written)
import pkg from '../package.json' with { type: 'json' }

export const VERSION = pkg.version

// Where the code lives, from package.json: the help page links to it
export const REPOSITORY_URL = pkg.homepage.replace(/#.*$/, '')

// The addon's id in its manifest. Apps key what they remember about an addon by it, and a
// Nuvio collection finds the addon's lists through it (src/catalog/collections.js).
export const ADDON_ID = 'community.seetiyo'
