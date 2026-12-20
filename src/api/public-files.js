// The files in public/ (logo, icons, background, the link preview picture, the font), read once at start and served as they are.
// Only the files there, by their exact path: nothing a request names can reach elsewhere.
// docs/brand.md describes the brand files.

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative, extname, sep } from 'node:path'

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url))

const CONTENT_TYPES = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
}

// Apps fetch the logo with every list of addons: a day's caching spares them the trip
const CACHE_CONTROL = 'public, max-age=86400'
// An SVG opened on its own is a document: it gets nothing to run or load
const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'"

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? listFiles(path) : [path]
  })
}

// path served ("/brand/logo.png") -> { body, type, etag }
export function readPublicFiles() {
  return new Map(
    listFiles(PUBLIC_DIR)
      .filter((path) => CONTENT_TYPES[extname(path).toLowerCase()])
      .map((path) => {
        const body = readFileSync(path)
        const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`
        return [`/${relative(PUBLIC_DIR, path).split(sep).join('/')}`, { body, type: CONTENT_TYPES[extname(path).toLowerCase()], etag }]
      }),
  )
}

// Read at the first use. On Cloudflare there is no disk to read: Cloudflare serves the files
// itself, and cloudflare.js hands in their ETags (made at deploy) so pages can version links.
let publicFiles = null

export function setPublicFiles(files) {
  publicFiles = files
}

export function publicFile(path) {
  publicFiles ??= readPublicFiles()
  return publicFiles.get(path)
}

export function servePublicFile(c) {
  const file = publicFile(c.req.path)
  if (!file?.body) return c.notFound()
  c.header('Cache-Control', CACHE_CONTROL)
  c.header('ETag', file.etag)
  if (file.type === 'image/svg+xml') c.header('Content-Security-Policy', SVG_POLICY)
  if (c.req.header('if-none-match') === file.etag) return c.body(null, 304)
  c.header('Content-Type', file.type)
  return c.body(file.body)
}

// The manifest's pictures: files on this server, so their address follows the request's
export function brandPictures(baseUrl) {
  return { logo: `${baseUrl}/brand/logo.png`, background: `${baseUrl}/brand/background.png` }
}
