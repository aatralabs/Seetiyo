// Writes src/generated/public-files.json for the Cloudflare build: each file in public/ and
// its ETag. Cloudflare serves the files itself; the pages still version their links with it.
// Run it before each build of the Worker (src/cloudflare.js).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readPublicFiles } from '../src/api/public-files.js'

const etags = Object.fromEntries([...readPublicFiles()].map(([path, file]) => [path, file.etag]))
const dir = new URL('../src/generated/', import.meta.url)
const file = new URL('public-files.json', dir)
const text = `${JSON.stringify(etags, null, 2)}\n`
let before = null
try {
  before = readFileSync(file, 'utf8')
} catch {
  // first build
}
// Written only when it changes: wrangler dev watches src/ and would build again
if (text !== before) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, text)
}
console.log(`[public-manifest] ${Object.keys(etags).length} files`)
