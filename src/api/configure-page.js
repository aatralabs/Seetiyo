// The setup page (GET /configure, and /s1.<id>/configure or /u1.<token>/configure from an
// install link). The server writes the page's screens and its data; public/configure/page.js
// shows one screen at a time and does the rest, styled by public/configure/page.css. No build
// step. Row and preset data come from src/config/user-config.js; the page posts settings to
// POST /api/config, which validates them and makes the link, and saves a saved link's changes
// with POST /api/config/saved/save.
//
// The screens, each a <section class="screen">:
//   make     Set up: Quick setup (a starting point, who is watching, Create) or Build your own
//            (Rows, Who is watching, Discover, Keys, Create, a step at a time), beside the home
//            screen as it will look; the same screen changes a link's settings
//   install  the link, once made or when shown again: how to install it
//   change   Change an existing setup: the edit code or the link, to open a link's settings
//   saved    a saved link's changes are saved

import { CINEMA_DAYS } from '../catalog/streaming.js'
import { scriptJson, pageHead, pageHeader, siteFooter } from './page-shell.js'

const TICK = '<span class="ready-tick" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>'

// What search engines and link previews say of the setup page (the home page says what
// Seetiyo is: SHARE_DESCRIPTION in page-shell.js)
const SETUP_DESCRIPTION = 'Set up Seetiyo in about two minutes: pick a starting point, shape your home screen of Tamil films and series, and install your link in Nuvio or Stremio. No account.'

// Search words to try in "Add a row": a star, a director, a music director, a festival, a genre
// Add a row's kinds to look through, in this order; people are found by name
const BROWSE_KINDS = [['Streaming', 'Streaming'], ['Genre', 'Genres'], ['Decade', 'Decades'], ['Festival', 'Festivals'], ['Birthdays', 'Birthdays']]

const COLLECTIONS_LIST = `<ul class="rows colls" id="colls-list" aria-label="Your collections"></ul>
<p class="hint" id="new-collection-hint" hidden></p>
<p class="status" id="coll-move-status" role="status"></p>
<p class="status" id="collections-status" role="status"></p>
<div class="coll-editor" id="coll-editor" hidden>
<div class="named">
<label for="coll-name">Name</label>
<input class="field" type="text" id="coll-name" maxlength="40" autocomplete="off" spellcheck="false">
</div>
<p class="hint" id="coll-about"></p>
<div class="named">
<label for="tile-input">Add a tile</label>
<input class="field" type="search" id="tile-input" autocomplete="off" spellcheck="false" placeholder="A star, service or genre" aria-describedby="tile-help" aria-controls="tile-results">
</div>
<p class="hint" id="tile-help">Tiles keep their own shape: photos for people, logos for services, film pictures for genres, decades and festivals. One kind to a collection looks tidiest.</p>
<p class="status" id="tile-status" role="status"></p>
<div class="results" id="tile-results" hidden></div>
<h3 class="tiles-title" id="coll-tiles-title" tabindex="-1">Tiles</h3>
<ul class="rows tiles" id="coll-tiles" aria-labelledby="coll-tiles-title"></ul>
<p class="hint" id="coll-empty" hidden>No tiles yet: add some above.</p>
<p class="status" id="tile-move-status" role="status"></p>
<div class="editor-actions">
<button type="button" class="btn" id="coll-reset">Back to the ready-made tiles</button>
<button type="button" class="btn" id="coll-delete">Delete this collection</button>
<button type="button" class="btn primary" id="coll-done">Done</button>
</div>
<div class="confirm" id="coll-confirm" role="group" aria-labelledby="coll-confirm-text" hidden>
<p id="coll-confirm-text"></p>
<div class="pair">
<button type="button" class="btn danger" id="coll-delete-yes">Delete</button>
<button type="button" class="btn" id="coll-delete-no">Keep it</button>
</div>
</div>
</div>`
// Every Nuvio takes the collections as pasted text: its app in its own settings, a TV on the page
// its Manage from phone opens
const COLLECTIONS_COPY = `<button type="button" class="btn primary" id="copy-collections-text">Copy my collections</button>
<p class="status" id="collections-text-status" role="status"></p>
<textarea class="field" id="collections-text" readonly rows="6" aria-label="Your collections, to copy" hidden></textarea>
<p class="hint" id="colls-alone" hidden></p>
<ul class="hint list">
<li><b>In the Nuvio app:</b> Settings &rarr; Content &amp; Discovery &rarr; Collections &rarr; Import, and paste. <b>This replaces every collection already in the app.</b></li>
<li><b>For a TV:</b> copy them on your phone. On the TV&rsquo;s Addons screen choose Manage from phone, and on the page that opens on your phone: Collections &rarr; Import, paste, Import, then Save Changes. The ones you made in Nuvio stay.</li>
</ul>`
const COLLECTIONS_NOTES = `<ul class="hint list">
<li>Turn off Nuvio's &ldquo;Show catalog type&rdquo;: tile names already say Movies or Series.</li>
<li>What is inside a tile is always up to date.</li>
<li>Nuvio keeps collections for each profile, and puts a new one below your rows unless it is pinned to the top.</li>
</ul>`

// Collections for Nuvio: a screen of its own (/collections, or /s1.<id>/collections for a saved
// link), all off until turned on. With a saved link they are kept with its settings; without
// one, this device remembers them.
const COLLECTIONS_DESCRIPTION = 'Tamil collections for Nuvio: rows of tiles on your home screen for streaming services, stars, directors, genres, decades and festivals, each opening its list.'
function collectionsScreen() {
  return `<section class="screen" id="screen-collections" aria-labelledby="colls-title" hidden>
<div class="make-head colls-head">
<h1 class="display" id="colls-title" tabindex="-1">Collections for Nuvio</h1>
<div class="make-words">
<p class="lead">A collection is a row of tiles on Nuvio&rsquo;s home screen, one for each service, star, genre or festival: press a tile and its list opens. Turn on the ones you want.</p>
<p class="hint">Only Nuvio shows them, with Seetiyo installed in it. In Stremio the same lists are on Discover.</p>
</div>
</div>
<div class="colls-grid" id="colls-grid">
<div class="colls-main">
<div class="colls-saved" id="colls-saved" hidden>
<p class="callout" id="colls-saved-text">Saved with your setup. After a change, press Save, then copy them and import again in Nuvio.</p>
</div>
<div class="callout colls-making" id="colls-making" hidden>
<p>These are saved with your setup when you press <b>Create my install link</b>.</p>
<button type="button" class="btn" id="colls-back-setup">Back to your setup</button>
</div>
<section class="card colls-card" aria-labelledby="colls-list-title">
<div class="colls-top"><h2 class="part-h" id="colls-list-title">Your collections</h2>
<button type="button" class="btn" id="new-collection">New collection</button></div>
<p class="hint" id="colls-follow">Press one to see its tiles. Import again, and ready-made ones pick up new services and stars.</p>
${COLLECTIONS_LIST}
</section>
<div class="card colls-keep" id="colls-keep" hidden>
<h2 class="part-h" id="colls-keep-title">Already set up?</h2>
<p id="colls-mine" hidden><a class="btn" id="colls-mine-link" href="/collections">Open the collections of my setup</a></p>
<div class="line">
<input class="field" type="text" id="colls-have-input" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Edit code or install link" aria-label="Your edit code or install link">
<button type="button" class="btn" id="colls-have-open">Open</button>
</div>
<p class="hint" id="colls-keep-text">Open it, and your collections are saved with it, to change from any device.</p>
<p class="status" id="colls-have-status" role="status"></p>
</div>
</div>
<!-- beside the list on a wide screen: how to import, or the tiles of the collection pressed (page.js puts the editor in) -->
<section class="card colls-panel" id="colls-panel" aria-labelledby="coll-tiles-title" hidden></section>
<aside class="card colls-import" id="colls-import" aria-labelledby="colls-import-title">
<h2 class="part-h" id="colls-import-title">Import into Nuvio</h2>
<p class="hint" id="colls-import-wait">Turn on a collection, and how to get it into Nuvio shows here.</p>
<div class="colls-ways" id="colls-ways" hidden>
${COLLECTIONS_COPY}
${COLLECTIONS_NOTES}
</div>
</aside>
</div>
<!-- on a phone or a tablet, the bar at the foot of the window once one is on: page.js puts Copy my collections in it, or Back to your setup, or the card of unsaved changes -->
<div class="peek-bar full" id="colls-bar" hidden>
<p class="bar-count" id="colls-bar-count" role="status"></p>
</div>
</section>`
}

// ============ Set up: one screen, the home screen beside the choices ============
// Who is watching first, for both ways; then two ways, as tabs: Quick setup (a starting point,
// and Create), which a new setup opens with, and Build your own (Rows, Discover, Keys, Create, a
// step at a time). Your home screen stays beside them (on a phone, a sheet over the page): the rows
// as they will show, only to look at; they are changed in Rows. Each part is on the page once and names,
// in data-in, the way or the steps it belongs to; public/configure/page.js shows the parts of
// the one chosen. The same screen changes a link's settings. Collections have a screen of
// their own.

// Hide films still only in cinemas: one setting with a switch in each way to set up, Quick setup
// (quick-in-cinemas) and the filters of Build your own (hide-in-cinemas)
const cinemasSwitch = (id) => `<label class="switch-line"><input type="checkbox" role="switch" class="sw" id="${id}"><span>Hide films still only in cinemas<small>A new film shows once it is online anywhere, or ${CINEMA_DAYS} days after its release. Search still finds it.</small></span></label>`

// The keys come first only where the server needs one: elsewhere they are optional, and a first
// step of two empty boxes looks like something everyone has to have
const KEYS_STEP = { key: 'keys', name: 'Keys' }
const CHOICE_STEPS = [
  { key: 'rows', name: 'Rows' },
  { key: 'discover', name: 'Discover &amp; filters' },
]
const stepsFor = (requireKey) => [...(requireKey ? [KEYS_STEP, ...CHOICE_STEPS] : [...CHOICE_STEPS, KEYS_STEP]), { key: 'create', name: 'Create' }]

// See it, on a phone and where the two ways leave little room beside them
const EYE = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>'

function make({ filterChoices, requireKey }) {
  const kinds = BROWSE_KINDS.map(([group, name]) => [group, name, filterChoices.filter((choice) => choice.group === group).length]).filter(([, , count]) => count)
  return `<section class="screen" id="screen-make" aria-labelledby="make-title" hidden>
<div class="studio">
<div class="flow" id="flow">
<div class="make-head">
<h1 class="display" id="make-title" tabindex="-1">Make your home screen</h1>
<div class="make-words">
<p class="lead" id="make-lead"><span class="wide-words">${requireKey ? 'A starting point is already picked. Add your TMDB key and create your link, or change anything first.' : 'A starting point is already picked. Create your link now, or change anything first.'}</span><span class="phone-words">${requireKey ? 'A starting point is picked: add your TMDB key, then create your link.' : 'A starting point is picked: create your link, or change it first.'}</span></p>
<p class="hint" id="make-have">Already set up? <button type="button" class="link-btn" data-go="change">Change an existing setup</button></p>
<p class="hint" id="make-link" hidden><button type="button" class="link-btn" id="show-my-link">Show my install link</button></p>
<p class="hint draft-note" id="draft-note" hidden>Your setup from before is back, as you left it on this device. <button type="button" class="link-btn" id="draft-fresh">Start afresh</button></p>
</div>
</div>
<section class="part part-who" id="part-who" aria-labelledby="who-title">
<!-- on a phone, in Build your own: what was chosen here in one line, which opens the rest -->
<button type="button" class="who-fold" id="who-fold" aria-expanded="false" aria-controls="who-row"><span class="visually-hidden">Who is watching: </span><span class="who-now" id="who-now"></span><span class="who-change" id="who-change">Change</span></button>
<div class="who-row" id="who-row">
<h2 class="part-h" id="who-title">Who is watching?</h2>
<fieldset class="chips">
<legend class="visually-hidden">Age limit</legend>
<div class="chip-set" id="ages"></div>
</fieldset>
<label class="switch-line" id="adult-line"><input type="checkbox" role="switch" class="sw" id="hide-adult"><span>Hide adult titles<small>Erotic films and web series; it catches most, not every one.</small></span></label>
</div>
<p class="hint" id="age-from" hidden><span id="age-from-words"></span> <button type="button" class="link-btn" id="age-from-back"></button></p>
<p class="hint" id="age-about" hidden></p>
</section>
<div class="ways">
<div class="ways-line">
<div class="modes" id="modes" role="tablist" aria-label="How to set up">
<button type="button" class="mode" role="tab" id="mode-quick" aria-selected="true" aria-controls="stage"><span class="mode-name">Quick setup</span><span class="mode-about">Pick a starting point, and you&rsquo;re ready</span></button>
<button type="button" class="mode" role="tab" id="mode-build" aria-selected="false" aria-controls="stage" tabindex="-1"><span class="mode-name">Build your own</span><span class="mode-about">Choose every row and option, step by step</span></button>
</div>
<button type="button" class="peek-side" id="peek-side" aria-controls="preview">${EYE}<span class="peek-side-name">Your home screen</span><span class="peek-side-count" id="peek-side-count"></span><span class="peek-see">See it</span></button>
</div>
<div class="steps-line">
<nav class="step-tabs" id="steps" aria-label="Steps" hidden>
<ol>${stepsFor(requireKey).map((step) => `<li><button type="button" class="step" data-step="${step.key}"><span class="step-name">${step.name}</span> <span class="step-count" id="step-count-${step.key}"></span></button></li>`).join('')}</ol>
</nav>
</div>

<div class="stage" id="stage" role="tabpanel" aria-labelledby="mode-quick">
<section class="part part-start" data-in="quick" aria-labelledby="start-title">
<h2 class="part-h" id="start-title">Pick a starting point</h2>
<div class="starts" id="presets" role="radiogroup" aria-labelledby="start-title"></div>
<p class="hint" id="preset-about"></p>
<p class="status ok" id="preset-undo" role="status" hidden><span id="preset-undo-words"></span> <button type="button" class="link-btn" id="preset-undo-btn">Undo</button></p>
<!-- what most people leave as it is, folded away; page.js says beside it what is on, and puts Keep my settings only in the link here for a new setup -->
<details class="code-more" id="quick-options">
<summary>More options <span id="quick-options-on"></span></summary>
<div class="quick-options" id="quick-options-in">
${cinemasSwitch('quick-in-cinemas')}
</div>
</details>
</section>

<div class="rows-step" data-in="rows">
<section class="part part-add" data-in="rows" aria-labelledby="add-title">
<h2 class="part-h"><label for="add-input" id="add-title">Add a row</label></h2>
<p class="hint" id="add-help"><span class="wide-words">Type a star, a director or music director, or any word; or look through every streaming service, genre, decade and festival. To add an MDBList list, search for it or paste its link.</span><span class="phone-words">Type a star, a director, any word or an MDBList link, or pick a kind of row below.</span></p>
<input class="field big-field" type="search" id="add-input" autocomplete="off" spellcheck="false" placeholder="Type a name or a word" aria-describedby="add-help" aria-controls="add-results">
<div class="browse" id="add-browse" role="group" aria-label="Look through a kind of row">${kinds.map(([group, name, count]) => `<button type="button" class="try-btn" data-browse="${group}" aria-pressed="false">${name} <span class="browse-count">${count}</span></button>`).join('')}</div>
<div class="results" id="add-results" hidden></div>
<div class="added-line">
<p class="status" id="add-status" role="status"></p>
<button type="button" class="link-btn" id="add-first" aria-describedby="add-status" hidden>Put it first</button>
</div>
<div class="spare" id="spare-part">
<h3 class="spare-h" id="spare-title">More rows to add</h3>
<ul class="spare-rows" id="rows-off" aria-labelledby="spare-title"></ul>
</div>
</section>
<section class="part part-rows" id="part-rows" data-in="rows" aria-labelledby="rows-title">
<h2 class="part-h" id="rows-title">Your rows</h2>
<p class="hint" id="rows-help"><span class="wide-words"><span id="rows-from-words"></span> <button type="button" class="link-btn" id="rows-from-quick">Quick setup</button>. Drag by the handle or use the arrow keys; the pencil renames, the cross takes one off</span><span class="phone-words">Drag by the handle; the pencil renames or moves, the cross takes one off</span><span id="rows-clear-words">, or <button type="button" class="link-btn" id="rows-clear">take them all off</button><span class="wide-words"> to start from none</span></span>.<span id="rows-reset-words"> Or go <button type="button" class="link-btn" id="rows-reset">back to Recommended</button>.</span></p>
<p class="hint" id="rows-nuvio" hidden>Nuvio keeps its own order, with new rows last. <a href="/help#row-order" target="_blank" rel="noopener">How to get the order here in Nuvio</a></p>
<ul class="rows edit-rows" id="rows" aria-labelledby="rows-title"></ul>
<p class="status visually-hidden" id="move-status" role="status"></p>
<p class="msg warn" id="no-rows" hidden>No rows are on: Seetiyo will only add search to your app. Add a row, or pick a starting point.</p>
</section>
</div>


<section class="part" id="part-discover" data-in="discover" aria-labelledby="discover-title">
<div class="part-h-line"><h2 class="part-h" id="discover-title">Discover lists</h2>
<p class="hint discover-reset" id="discover-reset-words" hidden><button type="button" class="link-btn" id="discover-reset">Back to the defaults</button> for the lists, filters and search</p>
<p class="status ok discover-reset" id="discover-undo" hidden>Lists, filters and search are back to the defaults. <button type="button" class="link-btn" id="discover-undo-btn">Undo</button></p></div>
<p class="hint">Lists on the app&rsquo;s Discover screen, each with a drop-down to pick from: a genre, a year, a service, a star. Collections for Nuvio are made from them.</p>
<div class="discover-groups" id="discover">
<section class="discover-group" aria-labelledby="discover-by-title"><h3 class="discover-group-h" id="discover-by-title">By title <small class="discover-holds" id="discover-titles-holds"></small></h3><ul class="switches discover-grid" id="discover-titles"></ul></section>
<section class="discover-group" aria-labelledby="discover-by-person"><h3 class="discover-group-h" id="discover-by-person">By person <small class="discover-holds" id="discover-people-holds"></small></h3><ul class="switches discover-grid" id="discover-people"></ul></section>
</div>
</section>


<div class="discover-more" data-in="discover">
<section class="part" id="part-filters" data-in="discover" aria-labelledby="filters-title">
<div class="part-h-line"><h2 class="part-h" id="filters-title">Filters</h2>
<p class="hint filters-about" id="filters-about">For your home rows, the Discover lists and search. By year still offers every year.</p></div>
<div class="filter-switches">
<label class="switch-line"><input type="checkbox" role="switch" class="sw" id="hide-upcoming"><span>Hide titles not released yet<small>The Upcoming row still shows them.</small></span></label>
${cinemasSwitch('hide-in-cinemas')}
</div>
<fieldset class="chips">
<legend>Minimum TMDB rating</legend>
<div class="chip-set" id="ratings"></div>
<p class="hint rating-about" id="rating-about">Titles too new to be rated are hidden too.</p>
</fieldset>
<fieldset class="chips year-chips">
<legend>Only titles released in or after</legend>
<div class="chip-set" id="years"><input class="field year-other" type="number" id="min-year" inputmode="numeric" min="1900" step="1" placeholder="Other" aria-label="Another year"></div>
</fieldset>
</section>
<section class="part" id="part-search" data-in="discover" aria-labelledby="search-title">
<h2 class="part-h" id="search-title">In your app&rsquo;s search</h2>
<label class="switch-line"><input type="checkbox" role="switch" class="sw" id="search"><span>Search<small>Find any film or series in Seetiyo from your app&rsquo;s search.</small></span></label>
</section>
</div>

<section class="part" id="part-keys" data-in="keys" aria-labelledby="keys-title">
<h2 class="part-h" id="keys-title">Your keys</h2>
<p class="hint" id="keys-about">${requireKey ? 'This server needs your TMDB key; the MDBList key is optional.' : 'Both keys are optional on this server; with none, press Next.'} A pasted key is checked at once; Enter checks a typed one and goes on.</p>
<div class="field-block">
<label for="tmdb-key">TMDB key</label>
<div class="line">
<input class="field" type="password" id="tmdb-key" autocomplete="off" spellcheck="false" placeholder="Paste your key" enterkeyhint="next" aria-describedby="key-status key-help">
<button type="button" class="btn" id="toggle-key" aria-pressed="false">Show</button>
<button type="button" class="btn" id="test-key">Test</button>
</div>
<p class="status" id="key-status" role="status"></p>
<p class="hint" id="key-help"></p>
</div>
<div class="field-block">
<label for="mdblist-key">MDBList key</label>
<div class="line">
<input class="field" type="password" id="mdblist-key" autocomplete="off" spellcheck="false" placeholder="Paste your key" enterkeyhint="next" aria-describedby="mdblist-status mdblist-help">
<button type="button" class="btn" id="toggle-mdblist" aria-pressed="false">Show</button>
<button type="button" class="btn" id="test-mdblist">Test</button>
</div>
<p class="status" id="mdblist-status" role="status"></p>
<p class="hint" id="mdblist-help">Sign in at <a href="https://mdblist.com/preferences/#api" target="_blank" rel="noopener noreferrer">mdblist.com &rarr; Preferences &rarr; API</a> and copy your API key. It lets you add any MDBList list as a row, and gives Nuvio its ratings.</p>
</div>
</section>


<div class="create-step" data-in="create">
<section class="part" id="part-check" data-in="create" aria-labelledby="check-title">
<h2 class="part-h" id="check-title">Check your setup</h2>
<dl class="check" id="check-list"></dl>
</section>
<!-- a link's settings: where they are kept, in a part of its own (a new setup has it on the Create card) -->
<section class="part" id="part-storage" data-in="create" aria-labelledby="storage-title">
<h2 class="part-h" id="storage-title">Where your settings are kept</h2>
<p class="hint" id="storage-hint" hidden></p>
</section>
</div>

<section class="part part-create" id="part-create" data-in="quick create" aria-label="Create your link">
<div class="create-card">
<div class="make-sum">
<p class="make-sum-main" id="create-summary"></p>
<label class="switch-line keep-line" id="keep-line"><input type="checkbox" role="switch" class="sw" id="keep-in-link"><span>Keep my settings only in the link<small id="keep-about">This server then keeps no copy of your settings, you get no edit code, and after each change you install a new link.</small></span></label>
<p class="hint" id="create-hint"></p>
</div>
<button type="button" class="btn primary big" id="create">Create my install link</button>
<p class="status" id="create-status" role="status"></p>
</div>
</section>
</div>

<!-- the bar at the foot of each way and step, in the same place on every one: Back and Next, and in Quick setup the way to Build your own; page.js puts Create my install link in it where a link can be made (narrower, these are in the bar at the foot of the window: peek-bar) -->
<div class="step-nav" id="step-nav" hidden>
<p class="hint quick-more" id="quick-more">Want to choose every row, Discover lists, filters or your keys? <button type="button" class="link-btn" id="go-build">Build your own</button></p>
<button type="button" class="btn" id="step-back">Back</button>
<button type="button" class="btn primary" id="step-next">Next</button>
</div>
</div>
</div>

<section class="preview" id="preview" aria-labelledby="preview-title">
<div class="preview-in">
<div class="preview-head">
<h2 class="part-h" id="preview-title">Your home screen</h2>
<p class="preview-count" id="preview-count"></p>
<button type="button" class="btn preview-close" id="preview-close">Done</button>
</div>
<p class="hint preview-help" id="preview-help">As your app will show it. To change the rows, use <b>Build your own</b>, then <b>Rows</b>.</p>
<p class="status ok" id="age-note" role="status" hidden></p>
<ul class="home-rows" id="preview-rows" tabindex="0" aria-label="Rows on your home screen"></ul>
<p class="hint" id="preview-empty" hidden>No rows yet: only search.</p>
</div>
</section>
</div>

<!-- on a phone or a tablet, the bar at the foot of the window: page.js puts Back, Next and Create in it, or the card of unsaved changes -->
<div class="peek-bar" id="peek-bar">
<button type="button" class="peek" id="peek-open">${EYE}<span class="peek-text"><span class="visually-hidden">Your home screen: </span><span class="peek-see-words">See it </span><span class="peek-count" id="peek-count"></span></span></button>
</div>
</section>`
}

// ============ The link: how to install it ============

function install({ ownCode }) {
  return `<section class="screen" id="screen-install" aria-labelledby="ready-title" hidden>
<div class="cols cols-one">
<div class="main-col">
<div class="card install-card" id="install">
<div class="ready-head">
${TICK}
<div><h1 class="display" id="ready-title" tabindex="-1">Your link is ready</h1><p class="muted" id="ready-sub">Install it in your app.</p></div>
<div class="ready-acts" id="ready-acts" hidden>
<button type="button" class="btn primary" data-go="make">Change my settings</button>
<button type="button" class="btn" data-go="collections">Collections</button>
</div>
</div>
<div class="install-grid">
<div class="install-get">
<div class="get-btns">
<a class="btn primary big" id="open-nuvio" href="#">Install in Nuvio</a>
<a class="btn big" id="open-stremio" href="#">Install in Stremio</a>
<button type="button" class="btn big" id="copy">Copy link</button>
</div>
<p class="status" id="open-status" role="status"></p>
<p class="status" id="copy-status" role="status"></p>
<input class="field" type="text" id="install-link" aria-label="Your link" readonly hidden>
<p class="hint" id="link-reach" hidden></p>
<h2 class="label">Where to paste the link</h2>
<ul class="hint list">
<li><b>Nuvio:</b> Settings &rarr; Content &amp; Discovery &rarr; Addons, into Addon URL, on each profile that should have it. On a TV? <a href="/help#nuvio" target="_blank">See how</a>.</li>
<li><b>Stremio:</b> the search box on its Addons screen. <span id="stremio-here" hidden>On this computer, <button type="button" class="link-btn" id="copy-stremio">copy Stremio&rsquo;s own link</button>. </span><span id="stremio-after">After a change, install the new link the same way.</span></li>
</ul>
<p class="hint">Don&rsquo;t share your link unless you need to: it works with your keys.</p>
</div>
<div class="install-keep">
<div class="edit-code" id="edit-code-box" hidden>
<div class="code-line"><p><span id="edit-code-label">Edit code</span><code id="edit-code"></code></p><button type="button" class="btn" id="copy-code">Copy</button><button type="button" class="btn" id="save-code" aria-label="Save the edit code in another app" hidden>Save</button></div>
<p class="hint" id="edit-code-help"></p>
<p class="status" id="code-status" role="status"></p>
<details class="code-more" id="code-more">
<summary>More<span>change the code, forget it, delete the link</span></summary>
<p class="hint code-acts"><button type="button" class="link-btn" id="own-code-open" aria-controls="own-code" aria-expanded="false">Choose my own code</button> <button type="button" class="link-btn" id="new-code">Make a new code</button></p>
<div class="own-code" id="own-code" hidden>
<label for="own-code-input">Your own edit code</label>
<div class="line">
<input class="field" type="text" id="own-code-input" maxlength="60" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="own-code-help">
<button type="button" class="btn primary" id="own-code-save">Use it</button>
</div>
<p class="hint" id="own-code-help">${ownCode.min} to ${ownCode.max} characters; capital letters do not matter. On another device, paste your link first, then give this code.</p>
</div>
<p class="hint code-acts"><button type="button" class="link-btn" id="forget-code">Forget the code on this device</button> <button type="button" class="link-btn" id="delete-link" aria-controls="delete-confirm">Delete this link</button></p>
<div class="confirm" id="delete-confirm" role="group" aria-labelledby="delete-confirm-text" hidden>
<p id="delete-confirm-text">Delete this link from the server, with your settings and keys? It stops working in every app it is installed in.</p>
<div class="pair">
<button type="button" class="btn danger" id="delete-yes">Delete</button>
<button type="button" class="btn" id="delete-no">Keep it</button>
</div>
</div>
</details>
</div>
<div class="codebox" id="link-only-box" hidden>
<h2 class="label">Your settings are only in this link</h2>
<ul class="list">
<li>Press Copy link and keep it in your notes: the server has no copy, and there is no edit code.</li>
<li>To change them, open Set up, choose Change an existing setup and paste the link. You get a new one to install, and remove the old one from your app.</li>
</ul>
</div>
</div>
<section class="install-next" aria-labelledby="next-title">
<h2 class="label" id="next-title">Next</h2>
<ul class="next">
<li id="next-collections"><button type="button" class="link-btn" id="install-collections">Add collections</button><span class="hint">Rows of tiles for Nuvio: streaming services, stars and festivals.</span></li>
<li><a href="/help#nuvio" target="_blank">Nuvio&rsquo;s own settings</a><span class="hint">A few of them suit Seetiyo better.</span></li>
<li><button type="button" class="link-btn" id="check-it">Check it works</button><span class="hint" id="check-it-about">How many of its rows have titles, and whether your TMDB key works.</span>
<div class="check-it-result" id="check-it-result" role="status" hidden></div></li>
</ul>
</section>
<section class="in-link" aria-labelledby="install-summary-title">
<h2 class="label" id="install-summary-title">In this link</h2>
<dl class="sumlist" id="install-summary"></dl>
</section>
</div>
<div class="actions">
<button type="button" class="btn quiet" id="install-change">Change my settings</button>
<button type="button" class="btn quiet" id="install-child">Make one for a child</button>
<div class="right"><a class="btn" href="/">Done</a></div>
</div>
</div>
</div>
</div>
</section>`
}

// ============ Coming back: the code or the link, a link's settings, saved ============

function change() {
  return `<section class="screen" id="screen-change" aria-labelledby="change-title" hidden>
<div class="solo">
<section class="card">
<h1 class="display" id="change-title" tabindex="-1">Change your settings</h1>
<div class="step" id="change-find">
<p class="step-intro">Enter the edit code you got when you made your link. If you kept your settings only in the link, paste the link itself.</p>
<label class="label" for="have-link-input">Your edit code or your link</label>
<div class="line">
<input class="field" type="text" id="have-link-input" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="mango-tiger-crisp-ocean-plank or https://…/manifest.json" aria-describedby="have-link-status have-link-help">
<button type="button" class="btn primary" id="have-link-open">Open</button>
</div>
<p class="status" id="have-link-status" role="status"></p>
<p class="hint" id="have-link-help">Five words with dashes; capital letters don&rsquo;t matter. A code you chose yourself goes with its link: paste the link, then give the code. A whole code or link opens as soon as it is pasted.</p>
<div class="callout"><strong>Lost your code?</strong>Make a new link instead: set Seetiyo up again and install the new link. The old link keeps working in your apps until you remove it there.</div>
<div class="actions"><a class="btn quiet" href="/">Cancel</a><div class="right"><button type="button" class="btn" data-go="make">Make a new link</button></div></div>
</div>
<div class="step" id="unlock" hidden>
<p class="step-intro">This link&rsquo;s settings are saved on this server. Enter its edit code to change them.</p>
<label class="label" for="code-input">Your edit code</label>
<div class="line">
<input class="field code" type="text" id="code-input" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="60" placeholder="mango-tiger-crisp-ocean-plank" aria-describedby="unlock-status unlock-help">
<button type="button" class="btn primary" id="unlock-button">Open</button>
</div>
<p class="status" id="unlock-status" role="status"></p>
<p class="hint" id="unlock-help">You got it when the link was made: five words with dashes, or a code you chose. Capital letters don&rsquo;t matter. A pasted code opens at once.</p>
<div class="callout"><strong>Lost your code?</strong>Make a new link from these settings: your rows and collections come along, and you add your keys again. <button type="button" class="link-btn" id="start-over">Make a new link from these settings</button></div>
<div class="actions"><a class="btn quiet" href="/">Cancel</a><div class="right"><button type="button" class="btn" id="show-link">Show the install link</button></div></div>
</div>
</section>
</div>
</section>

<section class="screen" id="screen-saved" aria-labelledby="saved-title" hidden>
<div class="solo">
<section class="card">
<div class="ready-head">
${TICK}
<div><h1 class="display" id="saved-title" tabindex="-1">Saved</h1><p class="muted">Your link stays the same.</p></div>
</div>
<ul class="list roomy">
<li>Nuvio gets the changes at its next start (on a TV, at its next start or within 6 hours). Nothing to install again.</li>
<li>In Stremio, install the same link again: Stremio doesn&rsquo;t fetch addons again by itself.</li>
<li>New collection tiles reach Nuvio when you import your collections again.</li>
</ul>
<div class="actions"><a class="btn quiet" href="/">Done</a><div class="right"><button type="button" class="btn" id="saved-link">See your link</button><button type="button" class="btn" id="saved-back">Back to my settings</button></div></div>
</section>
</div>
</section>`
}

// Your link, when this device has none to show: a link it made or opened with its settings
// saved on this server is remembered (page.js) and shown instead of this
function noLink() {
  return `<section class="screen" id="screen-nolink" aria-labelledby="nolink-title" hidden>
<div class="solo">
<section class="card">
<h1 class="display" id="nolink-title" tabindex="-1">Your link</h1>
<p class="step-intro">This device does not know your link yet. Paste your install link, or type your edit code.</p>
<label class="label" for="nolink-input">Your link or your edit code</label>
<div class="line">
<input class="field" type="text" id="nolink-input" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://&hellip;/manifest.json or mango-tiger-crisp-ocean-plank" aria-describedby="nolink-status nolink-help">
<button type="button" class="btn primary" id="nolink-open">Open</button>
</div>
<p class="status" id="nolink-status" role="status"></p>
<p class="hint" id="nolink-help">Lost both? Make a new link. The old one keeps working in your apps until you remove it there.</p>
<div class="actions"><div class="right"><button type="button" class="btn" data-go="make">Make a new link</button></div></div>
</section>
</div>
</section>`
}

// collections: { choices: [{ key, title, about, pinned, lists }], limits: { own, tiles, chosen } } (src/catalog/collections.js)
// discoverLists: [{ key, label, optional, about, names, types }] (DISCOVER_LISTS in src/catalog/browse.js)
// assets: { css, js, words, codes } addresses of the page's files, with a version so a new release is fetched
// ownCode: { min, max }, the lengths a chosen edit code may have (src/config/saved-links.js)
// saved: the saved link the page was opened from, { link, manifest_url, configure_url,
// collections_url, keys: { tmdb, mdblist } (whether each is saved) }; its
// settings come in initial without the keys. keptInLink: opened from a link holding its settings.
// statusPage: the outside status page (STATUS_PAGE_URL), or null; baseUrl: this server's address,
// for the link preview (none on a page opened from an install link, which is the person's own);
// indexable: search engines may list the plain setup page (never one opened from a link)
export function renderConfigurePage({ rows, filterChoices = [], presets, initial, requireKey, notice, attribution, collections = { choices: [], limits: { own: 0, tiles: 0, chosen: 0 } }, ageLimits = [], discoverLists = [], saved = null, keptInLink = false, statusPage = null, baseUrl = null, indexable = false, ownCode = { min: 8, max: 40 }, start = 'make', assets = { css: '/configure/page.css', js: '/configure/page.js', words: '/configure/words.js', codes: '/configure/codes.js' } }) {
  const fromLink = Boolean(saved || keptInLink || notice)
  // start: the screen the page opens on, Set up ('make'), Collections ('collections') or Your
  // link ('link')
  const onCollections = start === 'collections'
  const onLink = start === 'link'
  // the page's own screen first: search engines read Set up and Collections as two pages, and the
  // script shows one screen at a time, wherever it stands
  const screens = [make({ ownCode, filterChoices, requireKey }), collectionsScreen()]
  if (onCollections) screens.reverse()
  const data = scriptJson({ rows, filterChoices, presets, initial, requireKey, notice, collections, ageLimits, discoverLists, saved, keptInLink, ownCode, start: onCollections || onLink ? start : 'make' })
  const title = onLink ? 'Your link - Seetiyo' : onCollections
    ? (fromLink ? 'Your collections - Seetiyo' : 'Tamil collections for Nuvio - Seetiyo')
    : (fromLink ? 'Your settings - Seetiyo' : 'Set up Tamil rows for Nuvio and Stremio - Seetiyo')
  return `${pageHead({ title, description: onCollections ? COLLECTIONS_DESCRIPTION : SETUP_DESCRIPTION, styles: [assets.css], script: [assets.words, assets.codes, assets.js], share: fromLink || onLink || !baseUrl ? null : { baseUrl, path: onCollections ? '/collections' : '/configure' }, indexable: indexable && !fromLink && !onLink })}
<body class="setup-page">
${pageHeader(onLink ? 'link' : onCollections ? 'collections' : 'configure')}

<main id="main" class="wrap">
<div class="notice" id="notice" role="status" hidden></div>
<noscript><p class="notice">The setup needs JavaScript. Turn it on for this page, or use another browser.</p></noscript>
${screens.join('\n')}
${install({ ownCode })}
${change()}
${noLink()}
</main>

${siteFooter({ attribution, statusPage })}
<div class="save-bar" id="save-bar" hidden>
<p class="status" id="save-status" role="status"></p>
<button type="button" class="btn quiet" id="discard">Discard</button>
<button type="button" class="btn primary" id="save">Save changes</button>
</div>
<script type="application/json" id="setup-data">${data}</script>
</body>
</html>`
}
