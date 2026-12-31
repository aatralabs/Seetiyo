// The home page (GET / in a browser): what Seetiyo is, for someone new, and the two ways in:
// set it up, or change a setup made before. The top fills the window: a film from this
// server's best known and newest behind the words, named beside them (public/home/home.js). Then
// a line on the library, live from this server; one of its rows, as an app shows it; the search of
// "Dub check", to try something before setting anything up, with the best known lists of dubs;
// the apps Seetiyo works in, and where to get them; where the name comes from; and short answers to the first questions, with the button again.
// Styled by public/configure/page.css, like every page.

import { escapeHtml, pageHead, pageHeader, siteFooter, siteName } from './page-shell.js'
import { knownLists, searchForm } from './dub-check-page.js'
import { ALL_CATALOGS } from '../catalog/engine.js'

// The rows whose films take turns behind the top of the page, this server's own: the newest,
// which a visit starts with and sees most of, and the best known
export const HERO_ROWS = ['ta_latest', 'ta_mixed_popular']
// The first of them is also shown as a row, as the apps show it
const SAMPLE = ALL_CATALOGS.find((catalog) => catalog.id === HERO_ROWS[0]).name

// The apps Seetiyo adds rows to, and where each one is got: their own sites
export const APPS = [
  { name: 'Nuvio', url: 'https://nuvio.tv', devices: 'Android phones and tablets, Android TV, and Samsung and LG TVs. Also on iPhone and on computers: see its site.', extra: 'Nuvio also shows <a href="/collections">collections</a>: rows of tiles for streaming services, stars and festivals.' },
  { name: 'Stremio', url: 'https://www.stremio.com/downloads', devices: 'Windows, Mac and Linux, Android phones and TVs, many smart TVs, and in a web browser.', extra: '' },
]

const ANSWERS = [
  ['Does Seetiyo play films?', 'No. It lists and describes films and series: it puts rows on your app&rsquo;s home screen, with posters, details, cast and where each one streams. Playing is up to your app.'],
  ['Do I need an account?', 'No. Setting up gives you one install link for your app. Keep the edit code it shows, and you can change your settings later from any device; the link stays the same.'],
  ['What does the server keep about me?', 'Your settings and any keys you add, encrypted, and your edit code only as a hash. No name, no email. Or keep your settings only in your link, and the server keeps nothing.'],
  ['Is it all right for children?', 'Make a second link for a child&rsquo;s profile with an age limit: a title is judged by its Indian and US certificates, and adult titles are hidden.'],
  ['Can I run my own?', 'Yes. Seetiyo is open source: run it on a computer of your own with Docker, with your own keys. <a href="/help#server">Run your own</a> says how.'],
]

// assets: { css, js } with versions; baseUrl: this server's address, for the link preview;
// indexable: search engines may list it; lists: dubLists()'s
export function renderHomePage({ lists = [], attribution, statusPage = null, baseUrl, indexable = false, assets = { css: '/configure/page.css', js: '/home/home.js' } }) {
  return `${pageHead({ title: 'Seetiyo: Tamil addon for Nuvio and Stremio', styles: [assets.css], script: assets.js, share: { baseUrl, path: '/' }, indexable, pictures: true })}
<body class="has-hero">${indexable ? `\n${siteName(baseUrl)}` : ''}
${pageHeader('home')}

<main id="main">
<section class="hero" aria-labelledby="hero-title">
<div class="hero-art" id="hero-art" data-rows="${HERO_ROWS.join(' ')}" aria-hidden="true"></div>
<div class="wrap hero-inner">
<div class="hero-copy">
<h1 id="hero-title">Cinema, right on your home screen.</h1>
<p class="lead">Seetiyo is a Tamil addon for Nuvio and Stremio, with rows of new releases, dubs, festival hits and the films of your favourite stars<span class="roomy">, kept up to date by themselves</span>.</p>
<div class="cta">
<a class="btn primary big" href="/configure">Set up Seetiyo</a>
<a class="btn big" href="/configure#change"><span>Change<span class="roomy"> an existing</span> setup</span></a>
</div>
<p class="hero-note">More Indian languages on the way.<span class="roomy"> No account.</span></p>
</div>
<p class="hero-film" id="hero-film" hidden></p>
</div>
</section>

<p class="live" id="live" hidden><span class="wrap live-in"><span class="live-dot" aria-hidden="true"></span><span id="live-text"></span> <a href="/status">Server status</a></span></p>

<section class="wrap sample" id="sample" aria-labelledby="sample-title" hidden>
<h2 id="sample-title">Rows like this one.</h2>
<p class="lead">${escapeHtml(SAMPLE)}, as it is right now. Pick the rows you want; they keep themselves up to date in your app.</p>
<ul class="sample-row" id="sample-row" tabindex="0" aria-label="${escapeHtml(SAMPLE)}"></ul>
</section>

<section class="wrap try" aria-labelledby="try-title">
<div>
<h2 id="try-title">Dub check</h2>
<p class="lead">Is it in Tamil? Look up any film or series, with or without an app. Or see <a href="/new">what is new on&nbsp;OTT</a>.</p>
</div>
<div class="try-ask">
${searchForm()}
${knownLists(lists)}</div>
</section>

<section class="band apps" aria-labelledby="apps-title">
<div class="wrap">
<h2 id="apps-title">To add Seetiyo, first get an app.</h2>
<p class="lead band-lead">Seetiyo adds rows to an app you watch with. It works in either of these; get one from its own site.</p>
<div class="app-list">
${APPS.map((app) => `<div class="app">
<h3>${escapeHtml(app.name)}</h3>
<p>${escapeHtml(app.devices)}</p>
${app.extra ? `<p class="hint">${app.extra}</p>\n` : ''}<a class="text-link" href="${escapeHtml(app.url)}" rel="noreferrer">Get ${escapeHtml(app.name)}<span class="visually-hidden"> (its own site)</span></a>
</div>`).join('\n')}
</div>
</div>
</section>

<section class="band name-band" aria-labelledby="name-title">
<div class="wrap name-in">
<img class="name-mark" src="/brand/mark.svg" alt="" width="180" height="134">
<div class="name-copy">
<h2 id="name-title">Named for the whistle.</h2>
<p class="lead">In Indian cinemas the whistles go up when the hero walks in on a first-day show. Seetiyo brings that feeling home: new releases, dubs and the films of your favourite stars, on the home screen of the app you already use.</p>
</div>
</div>
</section>

<section class="band answers" aria-labelledby="answers-title">
<div class="wrap answers-in">
<h2 id="answers-title">Before you start.</h2>
<div class="qa-list">
${ANSWERS.map(([question, answer]) => `<details class="qa">
<summary>${question}</summary>
<p>${answer}</p>
</details>`).join('\n')}
</div>
<div class="cta answers-cta">
<a class="btn primary big" href="/configure">Set up Seetiyo</a>
<a class="text-link" href="/help">More in Help</a>
</div>
</div>
</section>
</main>

${siteFooter({ attribution, statusPage })}
</body>
</html>`
}
