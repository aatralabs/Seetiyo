// The help page (GET /help): how to set Seetiyo up, install it, change it, and what to do when
// something is not right, for the people using a server; and a part for the person running
// one. One topic shows at a time, the one in the address (/help#nuvio) or the first, by CSS
// alone, so it works without a script; public/help/help.js adds the search box and marks the
// topic open. Styled by public/configure/page.css and public/pages/pages.css.
// docs/configure.md has the full detail.
import { escapeHtml, pageHead, pageHeader, siteFooter } from './page-shell.js'
import { REPOSITORY_URL } from '../version.js'
import { OWN_CODE_MIN, OWN_CODE_MAX } from '../config/saved-links.js'

// An answer, found whole by the search box. words: what else people call it, never shown.
const answer = (title, body, words = '') => `<section class="answer"${words ? ` data-words="${escapeHtml(words)}"` : ''}>
<h3>${title}</h3>
${body}
</section>`

// The same, folded until it is pressed. id: its own address (/help#old-rows), which the status
// page links to
const faq = (title, body, words = '', id = '') => `<details class="answer faq"${id ? ` id="${id}"` : ''}${words ? ` data-words="${escapeHtml(words)}"` : ''}>
<summary>${title}</summary>
<div class="faq-body">${body}</div>
</details>`

const steps = (...items) => `<ol class="steps">\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</ol>`
const list = (...items) => `<ul class="list">\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</ul>`

// A topic: its answers in one or two columns, side by side where there is room
const topic = ({ id, title, lead = '', columns }) => `<section class="card topic" id="${id}" aria-labelledby="${id}-title">
<a class="all-topics" href="#topics">All topics</a>
<h2 id="${id}-title" tabindex="-1">${title}</h2>
${lead ? `<div class="topic-lead">${lead}</div>\n` : ''}<div class="topic-cols">
${columns.map((answers) => `<div class="topic-col">\n${answers.filter(Boolean).join('\n')}\n</div>`).join('\n')}
</div>
</section>`

// baseUrl: the address of this server, as install links use it; requireKey: everyone brings
// their own TMDB key (REQUIRE_USER_KEYS); statusPage: the outside status page, or null;
// indexable: search engines may list it (SEARCH_INDEXING)
export function renderHelpPage({ baseUrl, requireKey, statusPage = null, attribution, assets, indexable = false }) {
  const secure = baseUrl.startsWith('https://')
  const outside = statusPage ? `<a href="${escapeHtml(statusPage)}" rel="noreferrer">outside status page</a>` : null

  const topics = [
    {
      id: 'start',
      title: 'Get started',
      lead: '<p>You need Nuvio or Stremio. Making your link takes about two minutes.</p>',
      columns: [
        [
          answer('Set it up', `${steps(
            'Open <a href="/configure">Set up</a> and say who is watching.',
            'Pick a starting point under <b>Quick setup</b>, or choose every row yourself under <b>Build your own</b>.',
            requireKey ? 'Paste your TMDB key: this server asks everyone for their own.' : 'Optional: add a TMDB key of your own under Build your own, then <b>Keys</b>. Your searches and details pages then do not depend on the server&rsquo;s.',
            'Press <b>Create my install link</b>, and install it in <a href="#nuvio">Nuvio</a> or <a href="#stremio">Stremio</a>.',
            'Keep the <b>edit code</b> in your notes. It opens your settings later, on any device.')}
<p><a class="btn primary" href="/configure">Set up Seetiyo</a></p>`, 'begin new install link create'),
        ],
        [
          answer('Getting a TMDB key', steps(
            'Make an account at themoviedb.org.',
            'In Settings &rarr; API, ask for a key: choose Developer and fill in the short form.',
            'Copy the <b>API Key</b> or the <b>API Read Access Token</b>. Either works.'), 'api token'),
          answer('What an MDBList key is for', '<p>It is optional. With one (mdblist.com &rarr; Preferences &rarr; API) you can add MDBList lists as rows. Nuvio&rsquo;s MDBList Ratings takes the same key.</p>', 'api'),
          answer('Stopped half-way?', '<p>A setup with no link yet stays on your device, without its keys. <b>Start afresh</b> clears it.</p>', 'draft lost unfinished'),
        ],
      ],
    },
    {
      id: 'trouble',
      title: 'Something not right?',
      columns: [
        [
          faq('My rows are empty, or a row is missing', '<p>A row shows once the server has titles for it; a new server needs about half an hour. Then close the app and open it again.</p>', 'blank nothing shows', 'rows-empty'),
          faq('I saved a change, but the app shows the old rows', list(
            '<b>Nuvio on a phone, tablet or computer:</b> close it fully (on a phone, swipe it away from your recent apps) and open it again, or press refresh beside Seetiyo in its Addons settings.',
            '<b>Nuvio on a TV:</b> restart it, or wait up to 6 hours.',
            '<b>Stremio:</b> install the same link again.',
            '<b>Collections:</b> copy and import them again.'), 'update refresh not updating', 'old-rows'),
          faq('There are no ratings on titles', '<p>Ratings are a setting of Nuvio&rsquo;s own: turn on MDBList Ratings there, with your MDBList key.</p>', 'imdb rotten tomatoes score'),
          faq('Names say the type twice (&ldquo;Movies - Movies&rdquo;)', '<p>Turn off Nuvio&rsquo;s Show catalog type, on every profile.</p>', 'double series series'),
          faq('I moved rows, but the app keeps the old order', `<p>Nuvio keeps an order of its own, and puts new rows last. Go to Settings &rarr; Layout &rarr; Home Layout (on a TV: Addons &rarr; Reorder home catalogs), and do one of these:</p>${list(
            '<b>On a computer or a TV:</b> turn on Follow addons order. Rows then always come in the order you set here. Newer phone versions have it too.',
            '<b>On a phone without that switch:</b> close Nuvio fully, open it again, then press Reset to Default. It takes the order you set here, but also brings back rows you hid or renamed in Nuvio, and turns Show catalog type on again.',
            '<b>On any of them:</b> drag the rows there.')}`, 'new row went to the bottom last order is wrong reorder sort reset', 'row-order'),
          faq('Install in Nuvio does nothing', '<p>Nuvio on a computer does not open such links. Copy the link and paste it instead: see <a href="#nuvio">Install in Nuvio</a>.</p>', 'button one tap nothing opened'),
        ],
        [
          secure ? '' : faq('The app cannot open my link', '<p>This server&rsquo;s address starts with http://. Nuvio reaches it only on the same Wi-Fi, while the server is running, and Stremio only on the computer that runs it.</p>', 'failed network connection localhost wifi'),
          faq('Nuvio says &ldquo;This link no longer works&rdquo;, or that it needs configuring', '<p>The link was deleted, or the server can no longer read it. <a href="/configure">Set Seetiyo up</a> again and install the new link.</p>', 'broken configuration error', 'link-gone'),
          faq('Details pages open slowly, or pictures do not load', `<p>The apps fetch pictures, and Nuvio more details, straight from TMDB (themoviedb.org). Some internet providers, Jio among them, block it, and Nuvio then waits 5 seconds or more for each title.</p>${list(
            '<b>On an Android phone:</b> in the phone&rsquo;s settings, search for Private DNS and enter <code>one.one.one.one</code>.',
            '<b>On a TV or a computer:</b> set the DNS to 1.1.1.1 or 8.8.8.8 in its network settings.',
            '<b>Long series still slow?</b> In Nuvio&rsquo;s TMDB Enrichment, turn off Episodes and Season posters: Seetiyo sends the episodes already.')}`, 'posters images blank broken slow delay loading spinner jio dns blocked enrichment', 'pictures'),
          faq('A new film is not there yet', '<p>New titles come in twice a day. A film shows in the Latest rows once it is released; before that it is in Upcoming Tamil Movies &amp; Series, a row you can add under Build your own.</p>', 'missing movie release latest update', 'new-film'),
          faq('A dub is missing, or shown by mistake', '<p>No source lists every dub, so Seetiyo works them out from TMDB, Wikipedia and a public list of Tamil dubs, and looks for new ones every day. A title&rsquo;s page says what it goes by: confirmed by Wikipedia, named in the list, very likely, or likely.</p>', 'dubbed language wrong'),
          faq('Nothing plays', '<p>Seetiyo lists titles and says where each one streams. It does not play them.</p>', 'stream video watch source', 'nothing-plays'),
          faq('Is Seetiyo down?', `<p>The <a href="/status">status page</a> says whether this server works, and <b>Check my link</b> there whether your link does. ${outside ? `When this server does not answer at all, its ${outside} says whether it is down.` : 'When nothing loads at all, the server is off or out of reach: tell the person who runs it.'}</p>`, 'offline not working status'),
        ],
      ],
    },
    {
      id: 'nuvio',
      title: 'Install in Nuvio',
      lead: '<p>Nuvio keeps add-ons for each profile: install Seetiyo on every profile that should have it.</p>',
      columns: [
        [
          answer('On a phone, tablet or computer', steps(
            'Tap <b>Install in Nuvio</b> under your link. Or copy the link.',
            'To paste it: Settings &rarr; Content &amp; Discovery &rarr; Addons, into <b>Addon URL</b>, then <b>Install Addon</b>.'), 'add android iphone ios windows mac'),
          answer('On a TV', `${steps(
            'On the TV: Settings &rarr; Content &amp; Discovery &rarr; Addons &rarr; <b>Manage from phone</b>.',
            'Scan the code it shows with your phone. On the page that opens, paste your link under <b>Add addon by URL</b> and press Add.')}
<p class="hint">Link made on a computer? On the phone, open <a href="/configure#change">Change an existing setup</a>, give your edit code and press <b>Show my install link</b>.</p>`, 'television android tv fire google qr manage'),
        ],
        [
          answer('Nuvio settings that suit Seetiyo', `<p class="hint">Set these on every profile that has it.</p>
${list(
    '<b>Show catalog type:</b> off. Names already say Movies or Series.',
    '<b>MDBList Ratings:</b> on, with your MDBList key. Show on hero puts them on the home banner too.',
    '<b>TMDB Enrichment</b> (Settings &rarr; Services): on. It adds Production, Collection and More Like This.',
    'In TMDB Enrichment, <b>Details</b> off: Seetiyo&rsquo;s own show the Indian certificate (U, UA, A). <b>Artwork</b> off keeps its title logos.')}`, 'ratings configuration recommended'),
        ],
      ],
    },
    {
      id: 'stremio',
      title: 'Install in Stremio',
      columns: [
        [
          answer('Install it', steps(
            'Press <b>Install in Stremio</b> under your link. Or copy the link.',
            'To paste it: the search box on Stremio&rsquo;s Addons screen, then install.'), 'add'),
        ],
        [
          answer('What to know', list(
            'After changing your settings, install the same link again: Stremio does not fetch it by itself.',
            'Stremio has no collections. The same lists are on its Discover screen.',
            `On another device it takes only an https:// address.${secure ? '' : ' This server&rsquo;s starts with http://, so here Stremio works only on the computer that runs the server.'}`), 'collections update refresh'),
        ],
      ],
    },
    {
      id: 'collections',
      title: 'Collections in Nuvio',
      lead: '<p>A collection is a row of tiles on Nuvio&rsquo;s home screen, such as one for each streaming service. Turn them on, change them or make your own on the <a href="/collections">Collections</a> page.</p>',
      columns: [
        [
          answer('On a phone, tablet or computer', `${steps(
            'Press <b>Copy my collections</b> on the Collections page.',
            'In Nuvio: Settings &rarr; Content &amp; Discovery &rarr; Collections &rarr; Import, and paste.')}
<p><b>This import replaces every collection already in the app.</b></p>`, 'import collection tiles'),
          answer('On a TV', `${steps(
            'On your phone, press <b>Copy my collections</b> on the Collections page.',
            'On the TV&rsquo;s Addons screen, choose <b>Manage from phone</b> and scan the code it shows.',
            'On the page that opens: Collections &rarr; Import, paste, press Import, then <b>Save Changes</b>.')}
<p>The ones you made in Nuvio stay.</p>`, 'import collection tiles television manage'),
        ],
        [
          answer('After a change', '<p>Press <b>Save</b> on the Collections page, then copy and import them again: Nuvio reads them only when you import. What is inside each tile keeps up to date by itself.</p>', 'update collection'),
          answer('Keeping them', '<p>Open your setup on the Collections page with its edit code, and they are saved with it, to change from any device.</p>', 'save collection'),
        ],
      ],
    },
    {
      id: 'change',
      title: 'Change your settings',
      lead: '<p>Your link stays the same: in Nuvio there is nothing to install again.</p>',
      columns: [
        [
          answer('Make a change', `${steps(
            'Open <a href="/configure#change">Change an existing setup</a> and give your edit code. Or press Configure on Seetiyo in Nuvio.',
            'Change anything, then press <b>Save changes</b>.')}
${list(
    '<b>Nuvio</b> has it the next time it starts; on a TV, within 6 hours.',
    '<b>Stremio:</b> install the same link again.')}`, 'edit update settings rows'),
          answer('See your link again', '<p><a href="/link">Your link</a> shows the one this device made or opened; on any other, give it your edit code. A link that keeps your settings only in itself is never kept on a device: use the copy you saved.</p>', 'find lost link'),
        ],
        [
          answer('Lost your edit code?', '<p>Open the setup page from your link (Configure on Seetiyo in Nuvio) and press <b>Make a new link from these settings</b>. Your rows and collections come along. Add your keys again, and install the new link.</p>', 'forgot password'),
          answer('An edit code of your own', `<p>On <a href="/link">Your link</a>, press <b>Choose my own code</b> under More, below the code: ${OWN_CODE_MIN} to ${OWN_CODE_MAX} characters. It works only together with your link, so paste the link first. The code the server gives finds your link by itself.</p>`, 'choose password'),
          answer('Deleting your link', '<p><b>Delete this link</b>, under More below the edit code, removes your settings and keys from the server. The link then stops working in every app.</p>', 'remove account'),
        ],
      ],
    },
    {
      id: 'child',
      title: 'A child&rsquo;s profile',
      columns: [
        [
          answer('A link of their own', `${steps(
            'Pick <b>Kids</b> as the starting point, or an age limit under Who is watching. <b>Make one for a child</b>, under a link you made, does the same.',
            'Install that link in the child&rsquo;s Nuvio profile only. Yours stays as it is.')}`, 'kids children age limit parental family'),
        ],
        [
          answer('Keeping it safe', list(
            'It shows only titles certified for that age. One with no certificate is hidden, and so is horror under the two youngest limits.',
            'It covers Seetiyo only: have no other catalog in their profile, and turn off More Like This and Collections in TMDB Enrichment there.',
            'On a TV, put a Profile PIN lock on the grown-ups&rsquo; profiles.'), 'kids children parental adult pin certificate'),
        ],
      ],
    },
    {
      id: 'privacy',
      title: 'What this server keeps',
      columns: [
        [
          answer('Of your link', list(
            '<b>A saved link</b> (the usual kind): your settings, your keys encrypted, your edit code only as a hash that cannot be turned back into it, and the last day an app used the link.',
            '<b>Keep my settings only in the link:</b> nothing. They travel in the link itself.',
            'Don&rsquo;t share your link unless you need to: whoever has it can use Seetiyo with your keys.'), 'privacy data security keys'),
        ],
        [
          answer('Of your visit', list(
            'Requests are counted by network address for up to an hour, to limit how often one place can ask: in memory, or in the database as a code that cannot be turned back into the address.',
            'Links are never written to the server&rsquo;s logs, and the status page shows nothing about anyone.',
            'To find titles the server asks TMDB, and MDBList for your lists, with your own key when you gave one.'), 'privacy data tracking ip address logs cookies'),
        ],
      ],
    },
    {
      id: 'server',
      title: 'Run your own',
      lead: `<p>Seetiyo is open source and runs on any computer with Docker; the README in <a href="${REPOSITORY_URL}" rel="noreferrer">its repository on GitHub</a> has the steps.</p>`,
      columns: [
        [
          faq('Reaching it at home', `${list(
            'On the same Wi-Fi, Nuvio opens the computer&rsquo;s network address, like <code>http://192.168.1.20:3000</code>. Open the setup page at <code>localhost</code> on that computer, and its links carry that address by themselves.',
            '<b>With Docker</b> they cannot: open the page by the network address, or set <code>PUBLIC_URL</code> to it.',
            '<b>The link does not open?</b> Let Node.js (or Docker) through the computer&rsquo;s firewall.',
            '<b>It stopped working one day?</b> The router gave the computer a new address: keep it fixed in the router&rsquo;s settings.',
            'Stremio needs an https:// address on other devices.')}`, 'self host localhost ip network wifi firewall docker'),
          faq('Reaching it from anywhere', `${list(
            '<b>Tailscale Funnel</b> gives the server a lasting https:// address, which Stremio takes too: install Tailscale on the computer, allow Funnel for it, and run <code>tailscale funnel --bg 3000</code>.',
            '<b>Cloudflare Tunnel</b> needs a domain of your own there. Its quick tunnel does not, but its address changes at every start, which breaks installed links.',
            '<b>A name of your own</b> (DuckDNS, or a domain) with Caddy in front for HTTPS. Your router has to pass a port to the computer, and many home connections cannot.')}
<p>Then set <code>PUBLIC_URL</code> to the https:// address, restart, and install the links again from there. The owner page says whether <code>TRUST_PROXY</code> is needed.</p>`, 'self host https internet domain tunnel remote tailscale cloudflare'),
        ],
        [
          faq('The owner page', '<p>Put <code>OWNER_CODE=</code> and a long code of your own in the server&rsquo;s <code>.env</code> file, restart, and open <a href="/owner">/owner</a>. It checks your setup, shows each background job and its errors, and can start an update.</p>', 'self host admin jobs'),
          faq('A status page for your people', '<p><a href="/status">/status</a> is for everyone using your server. It stops when the server does: for one that others rely on, watch it from outside too (an Upptime page on GitHub) and set <code>STATUS_PAGE_URL</code> to that page.</p>', 'self host monitoring upptime'),
        ],
      ],
    },
  ]

  return `${pageHead({ title: 'How to install the Tamil addon in Nuvio and Stremio - Seetiyo', indexable, styles: [assets.css, assets.pagesCss], script: assets.js, description: 'How to install Seetiyo, the Tamil catalog addon, in Nuvio and Stremio, change your settings, set up collections, and fix things that are not right.', share: { baseUrl, path: '/help', title: 'Seetiyo help' } })}
<body data-page="help">
${pageHeader('help')}
<main id="main" class="wrap help-page">
<div class="help-head">
<h1 class="display">Help</h1>
<div class="help-search">
<input class="field" type="search" id="help-search" autocomplete="off" spellcheck="false" placeholder="Search: TV, ratings, edit code&hellip;" aria-label="Search Help" aria-describedby="help-found">
<p class="hint" id="help-found" role="status"></p>
</div>
</div>
<div class="help-grid">
<nav class="topics" id="topics" aria-label="Topics">
<ul>
${topics.map(({ id, title }) => `<li><a href="#${id}">${title}</a></li>`).join('\n')}
</ul>
</nav>
<div class="help-main" id="help-main">
${topics.map(topic).join('\n\n')}
</div>
</div>
</main>
${siteFooter({ attribution, statusPage })}
</body>
</html>`
}
