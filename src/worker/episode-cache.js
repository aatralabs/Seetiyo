// On Cloudflare, a series' episode list leaves the database once for everyone who opens its page.
// The lists are the largest thing a page holds (some MB for a daily show), each install link has
// pages of its own in the cache in front of the Worker, and a hosted database counts what it
// sends. So the page asks an inner part of the Worker for the list (EpisodeLists in
// src/cloudflare.js, which nobody outside can reach), and Workers Cache, which stands in front of
// that part too, gives what it has kept without running it.
//
// A list goes by its series and what it says (a hash of it). What has that name never changes, so
// it is kept for days and never cleared: a list fetched again has another name only when something
// in it is new, and a running series' list is fetched every day.

import { storedEpisodes } from '../tmdb/details-store.js'

const KEPT_SECONDS = 7 * 86400
const PATH = /^\/episodes\/(\d{1,10})\/([0-9a-f]{32})$/

// The page's side: the list's JSON text, or null when the database has no longer that one. Throws
// when the inner part (lists: its binding) cannot be reached or fails.
export async function askEpisodes(lists, tmdbId, name) {
  if (!lists) throw new Error('the Worker cannot ask its inner part (ctx.exports)')
  const response = await lists.fetch(`https://seetiyo.internal/episodes/${tmdbId}/${name}`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`the inner part answered ${response.status}`)
  return response.text()
}

// The inner part's side
export async function answerEpisodes(request) {
  const asked = request.method === 'GET' ? PATH.exec(new URL(request.url).pathname) : null
  const text = asked ? await storedEpisodes(Number(asked[1]), asked[2]) : null
  return text === null
    ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    : new Response(text, { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${KEPT_SECONDS}` } })
}
