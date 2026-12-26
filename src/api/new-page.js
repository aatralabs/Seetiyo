// "New on Tamil OTT" (GET /new): the films and series that reached the streaming services in the
// last 30 days, the newest first: Tamil ones, then those dubbed into Tamil. A page to look at and
// to share, for anyone, without the addon; it leads to the setup page.
// What it shows is newOnStreaming (src/catalog/browse.js). It runs no script of its own.
// Styled by public/configure/page.css, like every page, and public/pages/new.css.

import { escapeHtml, pageHead, pageHeader, siteFooter } from './page-shell.js'
import { answerPath } from './in-tamil-page.js'
import { countryName } from '../catalog/streaming.js'
import { NEW_DAYS } from '../catalog/browse.js'
import { isoDate } from '../helpers.js'

const LANGUAGE_NAMES = new Intl.DisplayNames(['en'], { type: 'language' })
function languageName(code) {
  try {
    return LANGUAGE_NAMES.of(code)
  } catch {
    return ''
  }
}

const inUtc = (day, options) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' })
// "in India", "in the United States"
const inCountry = (country) => `in ${/^(?:United |Netherlands|Philippines|Maldives)/.test(countryName(country)) ? 'the ' : ''}${countryName(country)}`
const SERVICES_NAMED = 2
// "Netflix", "Netflix and ZEE5", "Netflix, ZEE5 and 2 more"
function serviceList(services) {
  const more = services.length - SERVICES_NAMED
  return more > 0 ? `${services.slice(0, SERVICES_NAMED).join(', ')} and ${more} more` : services.join(' and ')
}

// Posters the first screen shows are fetched at once, the rest as the page scrolls to them
const FIRST_POSTERS = 6

// A dub leads to its answer on "Is it in Tamil?", which says where the Tamil audio is
function release(title, country, index, dub) {
  const kind = title.type === 'tv' ? 'series' : 'film'
  const language = title.language === 'ta' ? '' : languageName(title.language)
  const what = language ? `${language} ${kind}` : kind[0].toUpperCase() + kind.slice(1)
  const link = dub ? `href="${answerPath(title.type, title.tmdb_id)}"` : `href="https://www.themoviedb.org/${title.type}/${title.tmdb_id}/watch?locale=${country}" rel="noreferrer"`
  return `<li class="release">
<a ${link}>
<span class="release-poster"><img src="https://image.tmdb.org/t/p/w342${escapeHtml(title.poster)}" alt="" width="342" height="513"${index < FIRST_POSTERS ? '' : ' loading="lazy"'}>
<time datetime="${title.day}"><b>${inUtc(title.day, { day: 'numeric' })}</b> ${inUtc(title.day, { month: 'short' }).slice(0, 3)}</time></span>
<span class="release-name">${escapeHtml(title.name)}</span>
<span class="release-where">${escapeHtml(title.audio ? `Tamil audio on ${title.audio}` : serviceList(title.services))}</span>
<span class="release-kind">${escapeHtml(what)}</span>${dub ? '' : '<span class="visually-hidden"> (where to watch, on TMDB)</span>'}
</a>
</li>`
}

const releases = (id, heading, words, list, country, { from = 0, dubs = false } = {}) => (list.length === 0 ? '' : `<section class="wrap releases" aria-labelledby="${id}">
<h2 id="${id}">${heading}</h2>
${words ? `<p class="lead">${words}</p>\n` : ''}<ul class="release-list">
${list.map((title, i) => release(title, country, from + i, dubs)).join('\n')}
</ul>
</section>
`)

// found: newOnStreaming()'s answer; country: the two letters of the country it is for;
// assets: { css, newCss } with versions; baseUrl and indexable as on the home page
export function renderNewPage({ found, country, attribution, statusPage = null, baseUrl, indexable = false, assets = { css: '/configure/page.css', newCss: '/pages/new.css' } }) {
  const { original, dubbed } = found
  const names = [...original, ...dubbed].slice(0, 3).map((title) => title.name)
  const description = `${names.length > 0 ? `${names.join(', ')} and more: ` : ''}Tamil films, series and dubs that reached Netflix, Prime Video, JioHotstar and other services ${inCountry(country)} in the last ${NEW_DAYS} days, with the date and the service.`
  const title = `New Tamil OTT releases, ${inUtc(isoDate(), { month: 'long', year: 'numeric' })}`
  return `${pageHead({ title: `${title} - Seetiyo`, styles: [assets.css, assets.newCss], description, share: { baseUrl, path: '/new', title }, indexable, pictures: true })}
<body>
${pageHeader('new')}

<main id="main" class="new-page">
<div class="wrap new-top">
<div>
<h1>New on Tamil OTT</h1>
<p class="lead">What reached the streaming services ${escapeHtml(inCountry(country))} in the last ${NEW_DAYS} days, the newest first. Updated twice a day. Pick one to see where to watch it.</p>
</div>
<p class="new-ways">${original.length > 0 && dubbed.length > 0 ? '<a class="text-link" href="#new-dubbed">Dubbed into Tamil</a>\n' : ''}<a class="text-link" href="#new-add">Get this in your app</a></p>
</div>
${original.length + dubbed.length === 0 ? `<p class="wrap new-none">Nothing new in the last ${NEW_DAYS} days that this server knows of. A new server fills up after its first updates.</p>\n` : ''}${releases('new-tamil', 'Tamil films and series', '', original, country)}${releases('new-dubbed', 'Dubbed into Tamil', 'Each has a Tamil dub that a service, a public list or another source names. Where we know which service has the Tamil audio, it says so; on others, check the audio languages before you start.', dubbed, country, { from: original.length, dubs: true })}<section class="band new-add" id="new-add" aria-labelledby="new-add-title">
<div class="wrap">
<h2 id="new-add-title">Have this on your home screen.</h2>
<p class="lead band-lead">Seetiyo adds rows of films and series to Nuvio and Stremio, and keeps them up to date. In Build your own, add the row &ldquo;New on OTT&rdquo;.</p>
<div class="cta">
<a class="btn primary big" href="/configure">Set up Seetiyo</a>
<a class="text-link" href="/">What is Seetiyo?</a>
</div>
</div>
</section>
</main>

${siteFooter({ attribution, statusPage })}
</body>
</html>`
}
