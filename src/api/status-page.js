// The status pages (src/api/status.js has what they show): GET /status for everyone using the
// server, GET /owner for the person running it. The server writes the shell and, for /status,
// the first figures; public/status/status.js fills them in and keeps them fresh, styled by
// public/configure/page.css and public/pages/pages.css (src/api/page-shell.js has the frame).
import { escapeHtml, scriptJson, pageHead, pageHeader, siteFooter } from './page-shell.js'
import { OWNER_CODE_MIN } from './status.js'
import { ON_CLOUDFLARE } from '../runtime.js'

// assets: { css, pagesCss, js }
const head = (title, assets) => pageHead({ title, styles: [assets.css, assets.pagesCss], script: assets.js })

const figure = (id, label) => `<div><dt>${label}</dt><dd id="${id}">&hellip;</dd></div>`

const count = (id, label) => `<li><b id="${id}">&hellip;</b> ${label}</li>`

// One of the tests this page runs from the visitor's device (public/status/status.js)
const test = (id, name) => `<li data-test="${id}" data-level="wait"><span class="mark" aria-hidden="true"></span><p><strong>${name}</strong> <span class="said">Testing&hellip;</span></p></li>`

// When an update ran, until the script says it: with room for its second line, the time of day,
// so that nothing moves when it comes
const WAITING = '&hellip;<span class="hint">&nbsp;</span>'

// What the page says at once when all is well, word for word what its script says a moment later
// (STATES.ok in public/status/status.js); any other state is the script's to put in words
const WORKING = { title: 'Working', text: 'Seetiyo is working on this server: rows, details and search.' }

// status: publicStatus() at the time of the request; statusPage: the outside status page
// (STATUS_PAGE_URL), or null
export function renderStatusPage({ status, attribution, assets, statusPage = null }) {
  const said = status.state === 'ok' ? WORKING : { title: '&hellip;', text: '&nbsp;' }
  return `${head('Server status - Seetiyo', assets)}
<body data-page="status">
${pageHeader('status')}
<main id="main" class="wrap status-live">
<div class="status-head">
<h1 class="display">Server status</h1>
<p class="hint" id="checked">Checked just now · version ${escapeHtml(status.version)}</p>
</div>
<noscript><p class="notice">The checks need JavaScript. Turn it on for this page, or use another browser.</p></noscript>

<section class="card state-card" aria-labelledby="state-title">
<div class="state" id="state" data-state="${escapeHtml(status.state)}">
<span class="dot" aria-hidden="true"></span>
<div>
<h2 id="state-title">${said.title}</h2>
<p id="state-text">${said.text}</p>
</div>
</div>
<dl class="updates" id="updates">
<div><dt>Last update</dt><dd id="last-update">${WAITING}</dd></div>
<div><dt>Next update</dt><dd id="next-update">${WAITING}</dd></div>
</dl>
${statusPage ? `<p class="outside" id="outside">When this server does not answer at all, this page cannot load either. Keep the <a href="${escapeHtml(statusPage)}" rel="noreferrer">outside status page</a>: it watches the server from elsewhere.</p>` : ''}
</section>

<div class="status-grid">
<section class="card" id="check" aria-labelledby="check-title">
<h2 id="check-title">Check my link</h2>
<button type="button" class="btn primary" id="check-mine" hidden>Check the link on this device</button>
<form class="field-block" id="check-form" novalidate>
<label for="check-input" id="check-label">Paste your install link to see whether it works here. It is not kept.</label>
<div class="line">
<input class="field" type="text" id="check-input" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://&hellip;/manifest.json">
<button type="submit" class="btn primary" id="check-button">Check</button>
</div>
</form>
<div class="check-tells hint" id="check-tells">
<p>It tells you:</p>
<ul>
<li>whether the link works here</li>
<li>how many of its rows have titles</li>
<li>whether TMDB still takes your key, if it has one</li>
</ul>
</div>
<div class="check-result" id="check-result" role="status" hidden></div>
</section>

<section class="card" id="tests-card" aria-labelledby="tests-title">
<div class="card-head"><h2 id="tests-title">Tested from this device</h2><button type="button" class="btn" id="test-again">Test again</button></div>
<p class="verdict" id="verdict" role="status">&hellip;</p>
<ul class="tests" id="tests" data-row="ta_latest" data-search="ta_search_movies">
${test('rows', 'Rows')}
${test('details', 'Details pages')}
${test('search', 'Search')}
${test('pictures', 'Pictures')}
</ul>
<div class="wrong">
<h3 id="wrong-title">What&rsquo;s wrong?</h3>
<ul aria-labelledby="wrong-title">
${[
    ['rows-empty', 'Rows are missing'],
    ['old-rows', 'My changes don&rsquo;t show'],
    ['new-film', 'A new film isn&rsquo;t there'],
    ['link-gone', 'Link no longer works'],
    ['nothing-plays', 'Nothing plays'],
    ['trouble', 'Something else'],
  ].map(([id, label]) => `<li><a href="/help#${id}">${label}</a></li>`).join('\n')}
</ul>
</div>
</section>
</div>

<div class="status-foot">
<ul class="library" id="library" aria-label="The library">
${count('n-films', 'films')}
${count('n-series', 'series')}
${count('n-dubs', 'dubs')}
${count('n-services', 'streaming services')}
<li id="rows-line"></li>
</ul>
<p>Running this server? <a href="/owner">Open the owner page</a></p>
</div>
</main>
${siteFooter({ attribution, statusPage })}
<script type="application/json" id="status-data">${scriptJson(status)}</script>
</body>
</html>`
}

// A topic of the owner page, opened from the list beside it (on a phone, from the list alone), as
// on the help page
const topic = (id, title, body, action = '') => `<section class="card topic" id="${id}" aria-labelledby="${id}-title">
<a class="all-topics" href="#topics">All topics</a>
<div class="card-head"><h2 id="${id}-title" tabindex="-1">${title}</h2>${action}</div>
${body}
</section>`

const OWNER_TOPICS = [
  ['setup', 'Setup', '<ul class="checks" id="checks"></ul>'],
  ['updates', 'Updates', `<p class="status" id="sync-status" role="status"></p>
<p class="hint" id="jobs-note" hidden></p>
<div class="scroll" tabindex="0" role="group" aria-label="Every step of the updates"><table class="kinds figures-table steps-table" id="jobs"></table></div>
<div class="job-errors" id="job-errors" hidden></div>
<p class="hint">Runs and times are of the last 30 days. A step partly done left a few titles for its next run.</p>`, '<button type="button" class="btn primary" id="sync-now">Update now</button>'],
  ['titles', 'Titles', `<div id="t-browse">
<form class="t-find" id="t-form" role="search">
<label class="t-name">Part of a title, or an IMDb id<input class="field" type="search" id="t-q" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="100"></label>
<label>Show<select class="field" id="t-kind">
<option value="all">Everything</option>
<option value="tamil">Tamil originals</option>
<option value="dubs">All dubs</option>
<option value="mine">Dubs: by you</option>
<option value="listed">Dubs: in the public list</option>
<option value="stated">Dubs: stated by AniLumi, DubDB, a streaming service and others</option>
<option value="wikipedia">Dubs: on Wikipedia</option>
<option value="tmdb">Dubs: Tamil on TMDB</option>
<option value="estimated">Dubs: estimated</option>
<option value="remakes">Remakes and their originals</option>
<option value="other">Neither Tamil nor a dub</option>
</select></label>
<label>Type<select class="field" id="t-type"><option value="">Films and series</option><option value="movie">Films</option><option value="tv">Series</option></select></label>
<label>Language<select class="field" id="t-language"><option value="">Any</option></select></label>
<label>Year<input class="field" type="text" id="t-year" inputmode="numeric" maxlength="4" placeholder="Any" autocomplete="off"></label>
<label>Order<select class="field" id="t-sort">
<option value="added">Newest here</option>
<option value="updated">Last updated</option>
<option value="released">Release date</option>
<option value="popular">Most popular</option>
<option value="name">Name</option>
</select></label>
</form>
<p class="status" id="t-status" role="status"></p>
<ul class="t-list" id="t-list"></ul>
<button type="button" class="btn" id="t-more" hidden>Show more</button>
<details class="more" id="t-told" hidden><summary>Reports from visitors <span id="t-told-count"></span></summary><p class="hint">What people said is wrong on the page &ldquo;Is it in Tamil?&rdquo;. Open a title to correct it, or dismiss the report.</p><ul class="t-corrections" id="t-reports"></ul></details>
<details class="more" id="t-made" hidden><summary>Your corrections <span id="t-made-count"></span></summary><ul class="t-corrections" id="t-corrections"></ul></details>
</div>
<div class="t-one" id="t-one" hidden></div>`],
  ['changes', 'What changed', `<div id="c-main" hidden>
<div class="change-pick">
<label for="c-day">Day</label>
<select class="field" id="c-day"></select>
<div class="change-kinds" role="group" aria-label="What to show">
<button type="button" class="btn" data-kind="added">Dubs in <b></b></button>
<button type="button" class="btn" data-kind="removed">Dubs out <b></b></button>
<button type="button" class="btn" data-kind="tamil">New Tamil titles <b></b></button>
</div>
</div>
<table class="kinds why-table" id="c-list"></table>
<button type="button" class="btn" id="c-more" hidden>Show more</button>
</div>
<p class="status" id="c-status" role="status"></p>
<p class="hint" id="c-note"></p>`],
  ['use', 'How it is used', `<dl class="figures">
${figure('u-today', 'Requests today')}
${figure('u-week', 'Requests, 7 days')}
${figure('u-month', 'Requests, 30 days')}
${figure('u-installs', 'App starts, 30 days')}
${figure('u-rows', 'Rows opened, 30 days')}
${figure('u-searches', 'Searches, 30 days')}
${figure('u-details', 'Details pages, 30 days')}
${figure('u-setups', 'Setup page visits, 30 days')}
</dl>
<div class="owner-cols">
<div>
<h3>Requests per day</h3>
<div class="chart" id="u-chart"></div>
<details class="more"><summary>Every day as a table</summary><div class="scroll" tabindex="0" role="group" aria-label="Every day"><table class="kinds figures-table" id="u-days"></table></div></details>
<dl class="facts" id="u-facts"></dl>
</div>
<div>
<h3>Most opened rows, 30 days</h3>
<table class="kinds figures-table" id="u-top"></table>
</div>
</div>
<p class="hint" id="u-note"></p>`],
  ['library', 'Library', `<dl class="figures">
${figure('b-total', 'Titles')}
${figure('b-original', 'Tamil originals')}
${figure('b-dubs', 'Tamil dubs shown')}
${figure('b-english', 'English')}
</dl>
<div class="owner-cols">
<div>
<h3>By language</h3>
<table class="kinds figures-table" id="b-audio"></table>
<h3>Tamil dubs found</h3>
<dl class="figures few">
${figure('d-scored', 'Titles scored')}
${figure('d-strict', 'Shown at strict')}
${figure('d-more', 'Shown at more')}
${figure('d-wiki', 'Confirmed on Wikipedia')}
</dl>
<p class="hint" id="d-note"></p>
</div>
<div>
<h3>What it knows of them</h3>
<dl class="facts" id="b-facts"></dl>
</div>
</div>`],
  ['rows', 'Rows', '<ul class="row-counts" id="r-rows"></ul>'],
  ['links', 'Saved links', `<dl class="figures">
${figure('l-total', 'Saved links')}
${figure('l-week', 'Used this week')}
${figure('l-month', 'Used this month')}
${figure('l-never', 'Never used')}
</dl>
<p class="hint">A link counts as used when an app asks for it, at most once a day. Links that keep their settings in the link are not on the server and not counted.</p>
<div class="cleanup">
<h3>Unused links</h3>
<p class="hint">Unused: no app has asked for it for six months, or none ever has and it is over a month old.</p>
<button type="button" class="btn" id="cleanup">Delete unused links</button>
<div class="confirm" id="cleanup-confirm" hidden>
<p id="cleanup-question"></p>
<div class="pair"><button type="button" class="btn danger" id="cleanup-yes">Delete</button><button type="button" class="btn" id="cleanup-no">Cancel</button></div>
</div>
<p class="status" id="cleanup-status" role="status"></p>
</div>`],
  ['server', 'This server', `<div class="owner-cols">
<div>
<dl class="facts" id="server-facts"></dl>
<p><button type="button" class="link-button" id="owner-forget">Forget the code on this device</button></p>
</div>
<div>
<h3>Database</h3>
<div class="meter-line"><div class="meter" id="db-meter" hidden><span></span></div><p class="hint" id="db-meter-text"></p></div>
<table class="kinds figures-table" id="db-tables"></table>
</div>
</div>`],
]

// state: ownerCodeState(), whether OWNER_CODE is set and long enough
export function renderOwnerPage({ state, attribution, assets, statusPage = null }) {
  let body
  if (state === 'off') {
    body = `<section class="card state-card owner-door" aria-labelledby="off-title">
<h2 id="off-title">The owner page is off</h2>
${ON_CLOUDFLARE
    ? `<p>To turn it on, give the Worker a code of at least ${OWNER_CODE_MIN} characters as a secret:</p>
<pre class="snippet">npx wrangler secret put OWNER_CODE</pre>`
    : `<p>To turn it on, add a code of at least ${OWNER_CODE_MIN} characters to the server&rsquo;s <code>.env</code> file, then restart the server:</p>
<pre class="snippet">OWNER_CODE=choose-a-long-code</pre>`}
<p class="hint">Whoever has the code can see this page, start an update and delete unused links. The page shows no one&rsquo;s settings or keys.</p>
</section>`
  } else if (state === 'short') {
    body = `<section class="card state-card owner-door" aria-labelledby="off-title">
<h2 id="off-title">OWNER_CODE is too short</h2>
<p>${ON_CLOUDFLARE ? `Use at least ${OWNER_CODE_MIN} characters: <code>npx wrangler secret put OWNER_CODE</code>.` : `Use at least ${OWNER_CODE_MIN} characters in <code>.env</code>, then restart the server.`}</p>
</section>`
  } else {
    body = `<section class="card state-card owner-door" id="owner-unlock" aria-labelledby="unlock-title">
<h2 id="unlock-title">Open with your owner code</h2>
<form class="field-block" id="owner-form" novalidate>
<label for="owner-code">${ON_CLOUDFLARE ? 'The Worker&rsquo;s <code>OWNER_CODE</code> secret' : 'The <code>OWNER_CODE</code> from the server&rsquo;s <code>.env</code> file'}</label>
<div class="line">
<input class="field" type="password" id="owner-code" autocomplete="current-password" autocapitalize="off" spellcheck="false" maxlength="200">
<button type="submit" class="btn primary" id="owner-open">Open</button>
</div>
<label class="tick"><input type="checkbox" id="owner-remember" checked> Remember it on this device</label>
<p class="status" id="owner-status" role="status"></p>
</form>
</section>

<div class="owner-report" id="owner-report" hidden>
<section class="card state-card" aria-labelledby="state-title">
<div class="state" id="state">
<span class="dot" aria-hidden="true"></span>
<div>
<h2 id="state-title">&hellip;</h2>
<p id="state-text"></p>
</div>
</div>
<dl class="updates">
<div><dt>Last update</dt><dd id="last-update">&hellip;</dd></div>
<div><dt>Next update</dt><dd id="next-update">&hellip;</dd></div>
</dl>
</section>
<div class="help-grid js" id="owner-grid">
<nav class="topics" id="topics" aria-label="Topics">
<ul>
${OWNER_TOPICS.map(([id, title]) => `<li><a href="#${id}">${title} <span class="note" id="note-${id}"></span></a></li>`).join('\n')}
</ul>
</nav>
<div class="help-main">
${OWNER_TOPICS.map((one) => topic(...one)).join('\n\n')}
</div>
</div>
</div>`
  }
  return `${head('Server owner - Seetiyo', assets)}
<body data-page="owner" data-owner="${escapeHtml(state)}">
${pageHeader()}
<main id="main" class="wrap status-live">
<div class="status-head">
<h1 class="display">Server owner</h1>
<div class="owner-acts" id="owner-acts" hidden><p class="status" id="stats-status" role="status"></p><p class="hint" id="stats-made"></p><button type="button" class="btn" id="owner-refresh">Refresh</button></div>
</div>
<noscript><p class="notice">This page needs JavaScript. Turn it on for this page, or use another browser.</p></noscript>

${body}
</main>
${siteFooter({ attribution, statusPage })}
</body>
</html>`
}
