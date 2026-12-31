// "Dub check" (GET /dub-check): type a film or a series and get the answer, for anyone, without
// the addon. One page to ask on, which also lists what was found, and one page for each title,
// with a link of its own to send on: the answer, what it rests on, where the title streams, and a
// form to say it is wrong. What it knows comes from src/catalog/dub-check.js.
// It runs no script of its own. Styled by public/configure/page.css, like every page, and
// public/pages/dub-check.css.

import { escapeHtml, pageHead, pageHeader, scriptJson, siteFooter } from './page-shell.js'
import { languageInEnglish } from '../helpers.js'

export const DUB_CHECK_PATH = '/dub-check'
const KINDS = { movie: 'film', tv: 'series' }
export const answerPath = (type, tmdbId) => `${DUB_CHECK_PATH}/${KINDS[type]}/${tmdbId}`
// { mediaType, tmdbId } of a title's address, or null
export function titleOfPath(kind, id) {
  const mediaType = Object.keys(KINDS).find((type) => KINDS[type] === kind)
  return mediaType && /^[1-9]\d{0,8}$/.test(id) ? { mediaType, tmdbId: Number(id) } : null
}

// The lists of dubs by language (dubLists): "Korean dramas and series" at /dub-check/korean-series.
// A few have the name people look for them by.
const LIST_NAMES = { 'movie:en': 'Hollywood and other English films', 'tv:ja': 'Anime and other Japanese series', 'tv:ko': 'Korean dramas and series' }
const SHORT_NAMES = { 'tv:ja': 'Anime, Japanese' }
const kindsOf = (type) => (type === 'tv' ? 'series' : 'films')
const listName = ({ type, language }) => LIST_NAMES[`${type}:${language}`] ?? `${languageInEnglish(language)} ${kindsOf(type)}`
const listSlug = ({ type, language }) => `${languageInEnglish(language).toLowerCase().replace(/[^a-z]+/g, '-')}-${kindsOf(type)}`
export const listPath = (list, page = 1) => `${DUB_CHECK_PATH}/${listSlug(list)}${page > 1 ? `?page=${page}` : ''}`
// The lists that have a page: those of a language with a name
export const namedLists = (lists) => lists.filter((list) => languageInEnglish(list.language))
export const listOfPath = (lists, slug) => namedLists(lists).find((list) => listSlug(list) === slug) ?? null

// Each answer (src/language/tamil-answer.js): in full on a title's page, in a word under a poster,
// in a shared link's title, and how sure it is (its look: yes, maybe or open)
const VERDICTS = {
  tamil: { full: (kind) => `Yes, it is a Tamil ${kind}.`, short: (kind) => `Tamil ${kind}`, shared: 'Yes', look: 'yes' },
  yes: { full: () => 'Yes, it is dubbed into Tamil.', short: () => 'Dubbed', shared: 'Yes, dubbed', look: 'yes' },
  likely: { full: () => 'Probably, but nothing confirms it.', short: () => 'Probably', shared: 'Probably', look: 'maybe' },
  remade: { full: () => 'It was remade in Tamil.', short: () => 'Remade', shared: 'It was remade', look: 'open' },
  no: { full: () => 'No, it has no Tamil dub.', short: () => 'No dub', shared: 'No', look: 'open' },
  unknown: { full: () => 'We don&rsquo;t know of a Tamil dub.', short: () => 'Not known', shared: 'No dub that we know of', look: 'open' },
  unchecked: { full: () => 'We are still checking this one.', short: () => 'Open to check', shared: 'Look it up', look: 'open' },
}
const verdictOf = (title, answer) => {
  const verdict = VERDICTS[answer?.kind ?? 'unchecked']
  const kind = KINDS[title.type]
  return { look: verdict.look, full: verdict.full(kind), short: verdict.short(kind), shared: verdict.shared }
}
const about = (title) => {
  const language = title.language ? languageInEnglish(title.language) : ''
  const kind = KINDS[title.type]
  return [language ? `${language} ${kind}` : kind[0].toUpperCase() + kind.slice(1), title.year].filter(Boolean).join(', ')
}

// Also on the home page. Its look: .ask in public/configure/page.css
export const searchForm = (query = '') => `<form class="ask" action="${DUB_CHECK_PATH}" method="get" role="search">
<label class="visually-hidden" for="ask-q">The name of a film or series</label>
<input class="field" type="search" id="ask-q" name="q" value="${escapeHtml(query)}" placeholder="A film or series" required maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
<button type="submit" class="btn primary">Look it up</button>
</form>`

// Posters the first screen shows are fetched at once, the rest as the page scrolls to them
const FIRST_POSTERS = 6
const pill = (verdict) => `<span class="verdict-pill ${verdict.look}">${verdict.short}</span>`
const tile = (title, index, { above = '', below = '' }) => `<li>
<a href="${answerPath(title.type, title.tmdb_id)}">
<span class="tile-poster"><img src="https://image.tmdb.org/t/p/w342${escapeHtml(title.poster)}" alt="" width="342" height="513"${index < FIRST_POSTERS ? '' : ' loading="lazy"'}></span>
${above}
<span class="tile-name">${escapeHtml(title.name)}</span>
<span class="tile-about">${escapeHtml(about(title))}</span>${below}
</a>
</li>`
const tiles = (list, more) => `<ul class="title-tiles">
${list.map((title, i) => tile(title, i, more(title))).join('\n')}
</ul>`

// The dubs new on streaming, each leading to its answer; '' for none
const lately = (recent, most) => (recent.length ? `<section class="wrap found" aria-labelledby="recent-title">
<h2 id="recent-title">Dubbed into Tamil, new on streaming</h2>
${tiles(recent.slice(0, most), (one) => (one.audio ? { below: `<span class="tile-where">${escapeHtml(`Tamil audio on ${one.audio}`)}</span>` } : {}))}
</section>
` : '')

// Other dubs like the one a page is about, each leading to its answer; '' for none. list: the list
// they are from, or null
const more = (title, alike, list) => (alike.length ? `<section class="wrap found" aria-labelledby="more-title">
<h2 id="more-title">More ${title.language ? escapeHtml(languageInEnglish(title.language)) : ''} ${kindsOf(title.type)} dubbed into Tamil</h2>
${tiles(alike, () => ({}))}
${list ? `<p class="see-all"><a class="text-link" href="${listPath(list)}">See all ${list.count.toLocaleString('en-IN')}</a></p>\n` : ''}</section>
` : '')

// The way to every list, films and series apart; '' for none. current: the one being shown
const byLanguage = (lists, current = null) => {
  const named = namedLists(lists)
  const column = (type, heading) => {
    const own = named.filter((list) => list.type === type)
    return own.length ? `<div>
<h3>${heading}</h3>
<ul>
${own.map((list) => `<li><a href="${listPath(list)}"${list === current ? ' aria-current="page"' : ''}>${escapeHtml(SHORT_NAMES[`${list.type}:${list.language}`] ?? languageInEnglish(list.language))} <span class="list-count">${list.count.toLocaleString('en-IN')}</span></a></li>`).join('\n')}
</ul>
</div>
` : ''
  }
  return named.length ? `<section class="wrap languages" aria-labelledby="languages-title">
<h2 id="languages-title">Tamil dubs by language</h2>
<div class="language-lists">
${column('movie', 'Films')}${column('tv', 'Series')}</div>
</section>
` : ''
}

// The lists people look for by name, for the home page, with the way to all of them; '' when this
// server has none of these. Its look: .ask-lists in public/configure/page.css
const KNOWN_LISTS = { 'movie:en': 'Hollywood films', 'tv:ko': 'Korean dramas', 'tv:ja': 'Anime', 'movie:te': 'Telugu films', 'movie:ml': 'Malayalam films', 'movie:hi': 'Hindi films' }
export const knownLists = (lists) => {
  const links = Object.entries(KNOWN_LISTS).flatMap(([key, name]) => {
    const list = lists.find(({ type, language }) => `${type}:${language}` === key)
    return list ? [`<li><a href="${listPath(list)}">${name}</a></li>`] : []
  })
  return links.length ? `<div class="ask-lists">
<h3 id="ask-lists-title">Dubbed into Tamil</h3>
<ul aria-labelledby="ask-lists-title">
${links.join('\n')}
<li><a href="${DUB_CHECK_PATH}#languages-title">Every language</a></li>
</ul>
</div>
` : ''
}

const setupBand = `<section class="band ask-add" aria-labelledby="ask-add-title">
<div class="wrap">
<h2 id="ask-add-title">Every Tamil dub we know, on your home screen.</h2>
<p class="lead band-lead">Seetiyo adds rows of films, series and dubs to Nuvio and Stremio, and keeps them up to date.</p>
<div class="cta">
<a class="btn primary big" href="/configure">Set up Seetiyo</a>
<a class="text-link" href="/new">New on Tamil OTT</a>
</div>
</div>
</section>`

const frame = ({ head, body, data = '', attribution, statusPage }) => `${pageHead(head)}
<body>
${data}${pageHeader('dub-check')}

<main id="main" class="dub-check">
${body}
</main>

${siteFooter({ attribution, statusPage })}
</body>
</html>`
const styles = (assets) => [assets.css, assets.ownCss]

const MEANINGS = `<section class="wrap meanings" aria-labelledby="meanings-title">
<h2 id="meanings-title">What the answers mean</h2>
<dl>
<div><dt><span class="verdict-pill yes">Yes</span></dt><dd>Something states it: the audio languages of a streaming service in India, a censor certificate, a public list of dubs, Wikipedia or TMDB. The page says which.</dd></div>
<div><dt><span class="verdict-pill maybe">Probably</span></dt><dd>Nothing states it. It has signs of a dub, or is the kind of title that is usually dubbed. The page says which.</dd></div>
<div><dt><span class="verdict-pill open">We don&rsquo;t know</span></dt><dd>No source we have names a dub. There may still be one: some are only shown on TV.</dd></div>
</dl>
</section>`

// The page to ask on. search: null, or { query, titles, complete, close } (searchTitles); recent: the
// dubs new on streaming (newOnStreaming) that something states, shown before anything is asked
export function renderSearchPage({ search, recent = [], lists = [], attribution, statusPage = null, baseUrl, indexable = false, assets }) {
  const title = 'Dub check: is it in Tamil? Look up any film or series'
  const description = 'Type a film or series and see if it has a Tamil dub: what confirms it, which streaming service in India has the Tamil audio, and an honest “we don’t know” when nothing does.'
  let body
  if (search) {
    const { query, titles, complete, close } = search
    const heading = !titles.length ? `Nothing found for &ldquo;${escapeHtml(query)}&rdquo;.` : close ? 'Did you mean one of these?' : 'Which one is it?'
    const near = close && titles.length ? `<p class="ask-note">Nothing is called &ldquo;${escapeHtml(query)}&rdquo; here. This is the closest we have.</p>\n` : ''
    const partly = complete ? '' : `<p class="ask-note">We looked only in our own library just now, so a film may be missing. Try again in a minute.</p>\n`
    body = `<div class="wrap ask-top asked">
<h1>Dub check</h1>
${searchForm(query)}
</div>
<section class="wrap found" aria-labelledby="found-title">
<h2 id="found-title">${heading}</h2>
${titles.length ? '' : '<p class="ask-note">Check the spelling, or type only a part of the name.</p>\n'}${near}${partly}${titles.length ? tiles(titles, (one) => ({ above: pill(verdictOf(one, one.answer)) })) : ''}
</section>
${titles.length ? '' : MEANINGS}`
  } else {
    body = `<div class="ask-open">
<div class="wrap ask-top">
<h1>Dub check</h1>
<p class="lead">Is it in Tamil? Type any film or series, from any country. You get the answer, what it rests on, and where to watch it.</p>
${searchForm()}
</div>
</div>
${lately(recent, 12)}${byLanguage(lists)}${MEANINGS}
${setupBand}`
  }
  return frame({ head: { title: `${search ? `${search.query}: is it in Tamil?` : title} - Seetiyo`, styles: styles(assets), description, share: { baseUrl, path: DUB_CHECK_PATH, title }, indexable, pictures: true }, body, attribution, statusPage })
}

// One page of a list. titles: dubsOfList()'s; lists: every list, this one among them
export function renderListPage({ list, page, pages, titles, lists, attribution, statusPage = null, baseUrl, indexable = false, assets }) {
  const name = `${listName(list)} dubbed into Tamil`
  const path = listPath(list, page)
  const title = `${name}${page > 1 ? `, page ${page}` : ''}`
  const description = `${list.count.toLocaleString('en-IN')} Tamil dubbed ${listName(list)}, the best known first: ${titles.slice(0, 3).map((one) => one.name).join(', ')} and more. Each with what confirms its dub and where it streams.`
  const step = (to, words, rel) => (to >= 1 && to <= pages ? `<a class="btn" href="${listPath(list, to)}" rel="${rel}">${words}</a>` : '')
  const body = `<div class="wrap ask-top list-top">
<p><a class="text-link" href="${DUB_CHECK_PATH}">Dub check</a></p>
<h1>${escapeHtml(name)}</h1>
<p class="lead">${list.count.toLocaleString('en-IN')} titles whose Tamil dub a source confirms, the best known first. Open one to see which source, and where it streams.</p>
</div>
<section class="wrap found list-found" aria-label="${escapeHtml(title)}">
${tiles(titles, () => ({}))}
${pages > 1 ? `<nav class="list-pages" aria-label="Pages of this list">${step(page - 1, 'Previous', 'prev')}<span>Page ${page} of ${pages}</span>${step(page + 1, 'Next', 'next')}</nav>\n` : ''}</section>
${byLanguage(lists, list)}${setupBand}`
  return frame({
    data: indexable ? `<script type="application/ld+json">${scriptJson({ '@context': 'https://schema.org', ...breadcrumbs(baseUrl, [[listName(list), listPath(list)]]) })}</script>\n` : '',
    head: { title: `${title} - Seetiyo`, indexable, styles: styles(assets), description, share: { baseUrl, path, title }, pictures: true },
    body, attribution, statusPage,
  })
}

// What someone who knows better can say: the opposite of the answer; both of a guess
const SAY = { dub: 'It has a Tamil dub', 'no-dub': 'It has no Tamil dub' }
const SAYS_OF = { yes: ['no-dub'], likely: ['dub', 'no-dub'], tamil: [] }
const SAID = {
  thanks: 'Thank you. A person looks at every one of these before the answer changes.',
  later: 'That was a lot from your connection in one hour. Please try again later.',
}

function tellUs(title, answer, said) {
  const says = SAYS_OF[answer.kind] ?? ['dub']
  if (Object.hasOwn(SAID, said ?? '')) return `<p class="told" id="told" role="status">${SAID[said]}</p>`
  if (says.length === 0) return ''
  return `<form class="tell" id="told" action="${answerPath(title.type, title.tmdb_id)}/report" method="post">
<p id="tell-title">${says.length > 1 ? 'Do you know?' : 'Is this wrong?'} Tell us, and we check it. We keep only the title and your answer.</p>
<div class="tell-ways">${says.map((one) => `<button type="submit" class="btn" name="says" value="${one}">${SAY[one]}</button>`).join('')}</div>
</form>`
}

// Where a page under Dub check stands on this site, for search engines
const breadcrumbs = (baseUrl, below) => ({
  '@type': 'BreadcrumbList',
  itemListElement: [['Seetiyo', '/'], ['Dub check', DUB_CHECK_PATH], ...below].map(([name, at], i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${baseUrl}${at}` })),
})

// What a search engine reads of a title's page: where it stands on this site, and which film or
// series it is about. The answer itself is only on the page, for people.
const pageData = ({ title, list, baseUrl, path }) => `<script type="application/ld+json">${scriptJson({
  '@context': 'https://schema.org',
  '@graph': [
    breadcrumbs(baseUrl, [...(list ? [[listName(list), listPath(list)]] : []), [title.name, path]]),
    { '@type': title.type === 'tv' ? 'TVSeries' : 'Movie', name: title.name, url: `${baseUrl}${path}`, image: `https://image.tmdb.org/t/p/w500${title.poster}`, datePublished: title.released },
  ],
})}</script>\n`

// One title's page. lists: dubLists()'s, for the one it is in; found: titleAnswer()'s; recent: dubs to show under it, or none; said: 'thanks'
// or 'later' after its form was sent; indexable: search engines may list it (mayBeListed)
export function renderAnswerPage({ found, recent = [], lists = [], said = null, country, attribution, statusPage = null, baseUrl, indexable = false, assets }) {
  const { title, answer, streaming, alike = [] } = found
  const list = namedLists(lists).find((one) => one.type === title.type && one.language === title.language) ?? null
  const verdict = verdictOf(title, answer)
  const path = answerPath(title.type, title.tmdb_id)
  const question = `Is ${title.name} in Tamil?`
  const reasons = answer.reasons.filter((reason) => reason !== 'Made in Tamil.')
  const share = `https://wa.me/?text=${encodeURIComponent(`${question} ${verdict.shared}. ${baseUrl}${path}`)}`
  const original = title.original_name && title.original_name !== title.name ? `<span class="answer-original" lang="${escapeHtml(title.language || 'und')}">${escapeHtml(title.original_name)}</span>` : ''
  const again = answer.kind === 'unchecked' ? `<p><a class="text-link" href="${path}">Load the answer again</a></p>\n` : ''
  const remake = answer.remake?.tmdb_id ? `<p><a class="text-link" href="${answerPath('movie', answer.remake.tmdb_id)}">See the Tamil film${answer.remake.title ? `, ${escapeHtml(answer.remake.title)}` : ''}</a></p>\n` : ''
  const body = `<div class="wrap ask-again">
${searchForm()}
</div>
<article class="wrap answer">
${title.poster ? `<div class="answer-poster"><img src="https://image.tmdb.org/t/p/w500${escapeHtml(title.poster)}" alt="Poster of ${escapeHtml(title.name)}" width="500" height="750"></div>\n` : ''}<div class="answer-words">
<h1>Is <b>${escapeHtml(title.name)}</b> in Tamil?</h1>
<p class="answer-about">${escapeHtml(about(title))}${original ? ` ${original}` : ''}</p>
<p class="answer-verdict ${verdict.look}">${verdict.full}</p>
${reasons.length ? `<ul class="answer-why">
${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('\n')}
</ul>
` : ''}${again}${remake}${title.unreleased ? '<p class="answer-where">It is not out yet.</p>\n' : ''}${streaming ? `<p class="answer-where">${escapeHtml(streaming)}</p>\n` : ''}${title.overview ? `<p class="answer-story">${escapeHtml(title.overview)}</p>\n` : ''}<div class="answer-ways">
<a class="btn primary" href="https://www.themoviedb.org/${title.type}/${title.tmdb_id}/watch?locale=${country}" rel="noreferrer">Where to watch</a>
<a class="btn" href="${escapeHtml(share)}" rel="noreferrer">Send on WhatsApp</a>
</div>
${tellUs(title, answer, said)}
</div>
</article>
${more(title, alike, list)}${lately(recent, 6)}${setupBand}`
  const shared = `${question} ${verdict.shared}`
  // a dub's page says it in the words people search with
  const dubbed = answer.kind === 'yes'
  const name = `${title.name}${title.year ? ` (${title.year})` : ''}`
  const description = [...(dubbed ? [`Yes. ${title.name} (${about(title)}) is dubbed into Tamil.`] : []), ...answer.reasons, streaming].filter(Boolean).join(' ')
  return frame({ data: indexable ? pageData({ title, list, baseUrl, path }) : '', head: { title: `${dubbed ? `Is ${name} Tamil dubbed? Yes` : question} - Seetiyo`, indexable, styles: styles(assets), description, share: { baseUrl, path, title: shared, poster: title.poster && { url: `https://image.tmdb.org/t/p/w500${title.poster}`, alt: `Poster of ${title.name}` } }, pictures: true }, body, attribution, statusPage })
}

// A title we don't store, and TMDB could not be asked for it
export function renderLaterPage({ attribution, statusPage = null, assets }) {
  return frame({
    head: { title: 'Dub check - Seetiyo', styles: styles(assets) },
    body: `<div class="wrap ask-top asked">
<h1>We could not look this one up just now.</h1>
<p class="lead">Wait a minute, then load this page again, or look up another.</p>
${searchForm()}
</div>`,
    attribution, statusPage,
  })
}
