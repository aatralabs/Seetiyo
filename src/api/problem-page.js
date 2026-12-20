// What a person sees in a browser when there is no page to show: an address that is not here
// ('lost'), a server that could not answer ('failed', the database is down, say) or one asked too
// much from their address ('busy'). Apps get JSON (src/api/index.js). It needs no database, and
// never shows the address asked for, which may hold an install link.
import { pageHead, pageHeader, siteFooter } from './page-shell.js'

const HOME = { href: '/', label: 'Go to the home page' }
const PROBLEMS = {
  lost: {
    status: 404,
    title: 'Page not found',
    heading: 'There is nothing at this address.',
    text: 'It may have been typed wrong, or an install link was cut short when it was copied.',
    ways: [HOME, { href: '/help', label: 'Open Help' }],
  },
  failed: {
    status: 500,
    title: 'Not working just now',
    heading: 'This page could not open just now.',
    text: 'The problem is on the server, not on your device. Wait a minute, then load this page again.',
    ways: [{ href: '/status', label: 'See the server status' }, HOME],
  },
  busy: {
    status: 429,
    title: 'Too many requests',
    heading: 'One moment.',
    text: 'Too many requests came from your connection. Wait a minute, then load this page again.',
    ways: [],
  },
}

// { status, html }
export function renderProblemPage(problem, { attribution, assets, statusPage = null }) {
  const { status, title, heading, text, ways } = PROBLEMS[problem]
  const html = `${pageHead({ title: `${title} - Seetiyo`, styles: [assets.css] })}
<body>
${pageHeader()}
<main id="main" class="wrap lost">
<h1 class="display">${heading}</h1>
<p>${text}</p>
${ways.length ? `<div class="lost-ways">${ways.map((way, i) => `<a class="btn${i ? '' : ' primary'} big" href="${way.href}">${way.label}</a>`).join('')}</div>` : ''}
</main>
${siteFooter({ attribution, statusPage })}
</body>
</html>`
  return { status, html }
}
