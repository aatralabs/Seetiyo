// The pictures of the collection tiles that change by themselves, "Birthday Stars" and "New
// on OTT" (coverBackdrop in browse.js). The collections file gives the apps a link to this
// server, the same for good; behind it is the backdrop chosen now, fetched from TMDB. The
// apps keep a picture for an hour, then ask again with its ETag and get the new one when it
// has changed, so a tile follows its list without a new import.
// A square tile gets an SVG that holds the backdrop cut to a square in its middle: Nuvio TV
// stretches a picture to fill its tile, and both Nuvio apps draw SVG.
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { TMDB_IMAGE_BASE_URL } from '../tmdb/client.js'
import { coverBackdrop, LIVE_COVERS } from './browse.js'

// tile: the picture on the home screen (wide, or square as an SVG); hero: across the top of
// the opened folder
const VARIANTS = {
  'tile.jpg': { size: 'w780' },
  'tile.svg': { size: 'w780', square: true },
  'hero.jpg': { size: 'w1280' },
}
const KEPT_IMAGES = 8
const FETCH_TIMEOUT_MS = 15000
const images = new Map() // TMDB image link -> { bytes, type }, the last few

const typeOf = (path) => (path.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg')

async function tmdbImage(size, path) {
  const url = `${TMDB_IMAGE_BASE_URL}${size}${path}`
  const kept = images.get(url)
  if (kept) return kept
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`TMDB image answered ${res.status}`)
  const image = { bytes: Buffer.from(await res.arrayBuffer()), type: typeOf(path) }
  images.set(url, image)
  while (images.size > KEPT_IMAGES) images.delete(images.keys().next().value)
  return image
}

// The backdrop, centred and cut to a square
function squareSvg(image) {
  const href = `data:${image.type};base64,${image.bytes.toString('base64')}`
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="600" height="600" viewBox="0 0 600 600"><image x="0" y="0" width="600" height="600" preserveAspectRatio="xMidYMid slice" xlink:href="${href}"/></svg>`
}

// The link a folder of the collections file gives for a live cover
export const coverLink = (baseUrl, language, cover, variant) => `${baseUrl}/covers/${language}/${cover}/${variant}`

// { body, type, etag } for a cover's picture now, or { etag, notModified } when the app's copy
// (ifNoneMatch) is it; null when there is no such cover or no picture for it yet. Throws when
// TMDB can't be reached.
export async function coverImage({ language, cover, variant, ifNoneMatch = null }) {
  const how = Object.hasOwn(VARIANTS, variant) ? VARIANTS[variant] : null
  if (!how || !LIVE_COVERS.includes(cover)) return null
  const path = await coverBackdrop(cover, language)
  if (!path) return null
  const etag = `W/"${createHash('sha256').update(`${variant}:${path}`).digest('base64url').slice(0, 16)}"`
  if (ifNoneMatch && ifNoneMatch.split(',').map((tag) => tag.trim()).includes(etag)) return { etag, notModified: true }
  const image = await tmdbImage(how.size, path)
  return how.square ? { body: squareSvg(image), type: 'image/svg+xml', etag } : { body: image.bytes, type: image.type, etag }
}
