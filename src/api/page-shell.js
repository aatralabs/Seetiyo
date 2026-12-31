// What every Seetiyo page shares: safe text helpers, the head (no inline script or style,
// nothing from other sites), the header with the links between the pages, and the footer.
// The pages: the home page (home-page.js), what is new on OTT (new-page.js), whether a title is in
// Tamil (dub-check-page.js), the setup page (configure-page.js), /status and /owner
// (status-page.js), /help (help-page.js) and the ones for an address that is not here or a server
// that cannot answer (problem-page.js).

import { VERSION, REPOSITORY_URL } from '../version.js'
import { publicFile } from './public-files.js'

// JSON safe inside <script>: no "</script>", no HTML comment openers, no U+2028/2029
// Built from char codes so no raw separator character sits in this source file
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), 'g')
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), 'g')

export function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(LINE_SEPARATOR, '\\u' + '2028')
    .replace(PARAGRAPH_SEPARATOR, '\\u' + '2029')
}

// The foot of every page: the logo, the links between the pages and to the code, and the
// credits: TMDB's approved logo (public/brand/tmdb.svg, unmodified, smaller than Seetiyo's
// own) with the TMDB notice and the JustWatch credit, then Wikipedia's
// attribution: DATA_ATTRIBUTION (src/api/http.js); statusPage: the outside status page, or null
export function siteFooter({ attribution, statusPage = null }) {
  return `<footer class="site-foot">
<div class="wrap foot-grid">
<div class="foot-brand">
<picture>
<source srcset="/brand/lockup-light.svg" media="(prefers-color-scheme: light)">
<img src="/brand/lockup-dark.svg" alt="Seetiyo" width="143" height="28">
</picture>
<p>Films and series on your home screen. Open source.</p>
</div>
<nav class="foot-links" aria-label="More from Seetiyo">
<p class="foot-title">Seetiyo</p>
<a href="/">Home</a>
<a href="/new">New on OTT</a>
<a href="/dub-check">Dub check</a>
<a href="/configure">Set up</a>
<a href="/collections">Collections</a>
<a href="/link">Your link</a>
<a href="/help">Help</a>
<a href="/status">Server status</a>${statusPage ? `\n<a href="${escapeHtml(statusPage)}" rel="noreferrer">Outside status page</a>` : ''}
<a href="/help#server">Run your own</a>
<a href="${escapeHtml(REPOSITORY_URL)}" rel="noreferrer">Source code</a>
</nav>
<div class="foot-credits">
<p class="foot-title">Credits</p>
<img class="tmdb-logo" src="/brand/tmdb.svg" alt="TMDB" width="154" height="20">
<p>${escapeHtml(attribution)}</p>
<p>Dub clues and film remakes also come from Wikipedia and Wikidata, and more dubs from <a href="https://github.com/Tetrax-10/Tamil-dubbed-Movies-and-TV-shows-database" rel="noreferrer">Tetrax-10&rsquo;s list</a>, <a href="https://anilumi.in/hindi-dub" rel="noreferrer">AniLumi (anilumi.in)</a>, <a href="https://dubdb.fandom.com" rel="noreferrer">DubDB</a> and <a href="https://github.com/diagram-chasing/censor-board-cuts" rel="noreferrer">CBFC Watch</a> (censor certificates, <a href="https://opendatacommons.org/licenses/odbl/1-0/" rel="noreferrer">ODbL</a>).</p>
<p>Streaming availability information about Tamil audio is provided by <a href="https://www.movieofthenight.com/about/api" rel="noreferrer">Streaming Availability API by Movie of the Night</a>.</p>
</div>
</div>
<div class="wrap foot-base">
<span>Version ${escapeHtml(VERSION)}</span>
<span>Seetiyo lists and describes titles; it does not play them. Not affiliated with Nuvio or Stremio.</span>
</div>
</footer>`
}

export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])

// What a shared link to a page shows (WhatsApp, Telegram, Reddit and the like): the words and
// the picture public/brand/share.jpg (1200 by 630), at this server's own address.
// The titles and descriptions of the pages say Tamil, unlike the pages themselves: people search
// for it by language. Name each new language in them when its rows arrive
export const SHARE_TITLE = 'Seetiyo: cinema, right on your home screen'
export const SHARE_DESCRIPTION = 'A Tamil addon for Nuvio and Stremio: movies, series and dubs, new releases and your favourite stars, as rows on your home screen. No account, no sign-up.'

// poster: { url, alt } of a page about one title, shown in place of that picture
function shareTags({ baseUrl, path, title, description, poster = null }) {
  const url = escapeHtml(`${baseUrl}${path}`)
  const picture = poster
    ? { url: poster.url, width: 500, height: 750, alt: poster.alt, card: 'summary' }
    : { url: `${baseUrl}/brand/share.jpg`, width: 1200, height: 630, alt: 'The Seetiyo logo and the words Cinema, right on your home screen, beside three columns of film posters', card: 'summary_large_image' }
  const image = escapeHtml(picture.url)
  return `<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Seetiyo">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="${picture.width}">
<meta property="og:image:height" content="${picture.height}">
<meta property="og:image:alt" content="${escapeHtml(picture.alt)}">
<meta name="twitter:card" content="${picture.card}">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${image}">
`
}

// styles: the stylesheets' addresses, in order; script: the page's script, or its scripts in
// order, or null; description: the page's summary for search and link previews; share: the
// link preview, { baseUrl, path, title?, poster? } of the page's address without any install link in it;
// indexable: search engines may list the page (searchIndexing() in src/api/http.js); pictures:
// the page opens on TMDB's pictures, so the browser connects to them at once. Every page
// also runs the header's own script (public/pages/header.js), at its version
const HEADER_SCRIPT = '/pages/header.js'
const headerScript = () => { const file = publicFile(HEADER_SCRIPT); return file ? `${HEADER_SCRIPT}?v=${file.etag.slice(1, 11)}` : HEADER_SCRIPT }
export function pageHead({ title, styles, script = null, description = SHARE_DESCRIPTION, share = null, indexable = false, pictures = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="${indexable ? 'index, follow' : 'noindex, nofollow'}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#160c14" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#fbf3e4" media="(prefers-color-scheme: light)">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
${share ? shareTags({ ...share, title: share.title || SHARE_TITLE, description }) : ''}<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/baloo2-800-latin.woff2" as="font" type="font/woff2" crossorigin>
${pictures ? '<link rel="preconnect" href="https://image.tmdb.org">\n' : ''}${styles.map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`).join('\n')}
${[headerScript(), script].flat().filter(Boolean).map((src) => `<script src="${escapeHtml(src)}" defer></script>\n`).join('')}</head>`
}

// The site's name for search engines, which otherwise may show its address instead: data in the
// home page, not a script that runs
export const siteName = (baseUrl) => `<script type="application/ld+json">${scriptJson({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Seetiyo', url: `${baseUrl}/` })}</script>`

const PAGES = [
  { key: 'home', href: '/', label: 'Home' },
  { key: 'new', href: '/new', label: 'New on OTT' },
  { key: 'dub-check', href: '/dub-check', label: 'Dub check' },
  { key: 'configure', href: '/configure', label: 'Set up' },
  { key: 'collections', href: '/collections', label: 'Collections' },
  { key: 'link', href: '/link', label: 'Your link' },
  { key: 'help', href: '/help', label: 'Help' },
  { key: 'status', href: '/status', label: 'Status' },
]

// current: the key of the page it heads (the owner page has none of its own). On a computer the
// links sit in a row beside the logo; on a phone the row is hidden, and Set up and a Menu (a
// plain <details>, so it opens without a script) take its place on the same line
export function pageHeader(current = null) {
  const link = (page, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${page.href}"${page.key === current ? ' aria-current="page"' : ''}>${page.label}</a>`
  const links = PAGES.map((page) => link(page)).join('')
  const setUp = PAGES.find((page) => page.key === 'configure')
  return `<a class="skip" href="#main">Skip to content</a>
<header class="top">
<div class="wrap top-line">
<a href="/" class="logo-link" aria-label="Seetiyo home">
<picture>
<source srcset="/brand/lockup-light.svg" media="(prefers-color-scheme: light)">
<img class="logo" src="/brand/lockup-dark.svg" alt="Seetiyo" width="163" height="32">
</picture>
</a>
<nav class="top-nav" aria-label="Seetiyo pages">${links}</nav>
<div class="top-phone">
${link(setUp, 'top-quick')}
<details class="top-menu">
<summary>Menu</summary>
<nav class="top-menu-list" aria-label="Seetiyo pages">${links}</nav>
</details>
</div>
</div>
</header>`
}
