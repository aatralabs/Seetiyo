// The page of what is new on OTT (/new), the page "Dub check" (/dub-check), the server status
// page (/status), the help page (/help) and the owner page (/owner), with what they ask of the
// server (/api/status, /api/owner/…)
// @ts-nocheck

import { Hono } from 'hono'
import { SAVED_PREFIX, decryptConfig } from '../config/user-config.js'
import { readSavedLink, savedLinkCounts, deleteUnusedSavedLinks } from '../config/saved-links.js'
import {
  publicStatus, clearStatusCache, ownerStatus, ownerCodeState, ownerCodeMatches, linkFromText, tmdbKeyCheck, statusPageUrl,
  settingHow, JOBS, OWNER_CODE_MIN,
} from './status.js'
import { renderStatusPage, renderOwnerPage } from './status-page.js'
import { renderHelpPage } from './help-page.js'
import { renderHomePage } from './home-page.js'
import { renderNewPage } from './new-page.js'
import { renderSearchPage, renderAnswerPage, renderLaterPage, renderListPage, DUB_CHECK_PATH, answerPath, listOfPath, listPath, namedLists, titleOfPath } from './dub-check-page.js'
import { dubLists, dubsOfList, listedDubs, LIST_PAGE, mayBeListed, REPORTS, saveDubReport, searchTitles, titleAnswer } from '../catalog/dub-check.js'
import { mayAskTmdb, takeTmdbLookup } from './tmdb-lookups.js'
import { searchFold } from '../catalog/engine.js'
import { searchText } from '../helpers.js'
import { newOnStreaming } from '../catalog/browse.js'
import { errorMessage } from '../db/health.js'
import { streamingCountry } from '../catalog/streaming.js'
import { currentScheduler } from '../worker/scheduler.js'
import { jobRunning } from '../worker/job-lock.js'
import { githubUpdates, startGithubUpdate } from '../worker/github-updates.js'
import { getConfigSecret } from '../config/secret.js'
import { rateLimit, rateLimitingDisabled, clientIp, tooManyRequests } from './rate-limit.js'
import { ON_CLOUDFLARE } from '../runtime.js'
import {
  rateLimiters, DATA_ATTRIBUTION, requireUserKeys, searchIndexing, publicBaseUrl, linkBaseUrl, versionedAsset, pageHeaders, readJsonObject, jsonBodyLimit,
} from './http.js'
import { buildUserManifest } from './manifest.js'
import { changeDays, INDEXED_PAGES, isIndexNowKey } from './search-engines.js'
import { ownerStats } from './stats.js'
import { ownerChanges } from './changes.js'
import { correctTitle, ownerCorrections, ownerReports, ownerTitle, ownerTitles } from './owner-titles.js'

const routes = new Hono()
export default routes

// ============ Server status (src/api/status.js, docs/configure.md) ============
// /status for everyone using the server; /owner for the person running it, opened with
// OWNER_CODE. The same rules as the setup page.
const statusAssets = () => ({ css: versionedAsset('/configure/page.css'), pagesCss: versionedAsset('/pages/pages.css'), js: versionedAsset('/status/status.js') })

routes.get('/status', async (c) => {
  pageHeaders(c, { shared: true })
  return c.html(renderStatusPage({ status: await publicStatus(), attribution: DATA_ATTRIBUTION, assets: statusAssets(), statusPage: statusPageUrl() }))
})

// The figures of /status, read again once a minute while it is open. 503 when the database
// does not answer, so a free uptime monitor can watch it.
routes.get('/api/status', async (c) => {
  const status = await publicStatus()
  return c.json(status, status.state === 'down' ? 503 : 200)
})

// "Check my link": { link } (an install link as pasted) -> { ok, warn, message, details,
// configure_url | status_url }. Tells the person whether their link works here and, for a
// link with their own TMDB key, whether TMDB still takes it. Shows no settings.
const statusBodyLimit = jsonBodyLimit(16 * 1024)
routes.post('/api/status/link', rateLimit(rateLimiters.linkCheck, 'Too many checks from here. Try again later.'), statusBodyLimit, async (c) => {
  const body = await readJsonObject(c)
  const found = linkFromText(body?.link)
  if (!found) return c.json({ error: 'Paste your install link: it ends in /manifest.json.' }, 400)
  const base = publicBaseUrl(c)
  const setUp = `${base}/configure`
  const here = [base, await linkBaseUrl(c)].map((address) => new URL(address).host).concat(c.req.header('host') ?? [])
  const elsewhere = found.host && !here.includes(found.host)
  const otherServer = () => c.json({ ok: false, message: `This link is for another server: ${found.host}.`, details: ['Check it on that server\u2019s status page.'], status_url: `${found.origin}/status` })
  if (!found.link) {
    if (elsewhere) return otherServer()
    if (requireUserKeys()) return c.json({ ok: false, message: 'This is the plain link, and this server asks everyone for a TMDB key of their own.', details: ['Make your link on the setup page.'], configure_url: setUp })
    return c.json({ ok: true, message: 'This is the plain link: it works, with the recommended rows.', details: ['Make a link of your own on the setup page to choose your rows.'], configure_url: setUp })
  }
  const saved = found.link.startsWith(SAVED_PREFIX)
  const config = saved ? (await readSavedLink(found.link.slice(SAVED_PREFIX.length), { latest: true }))?.config ?? null : decryptConfig(found.link, await getConfigSecret())
  if (!config) {
    if (elsewhere) return otherServer()
    const why = saved ? 'It was deleted, or made on another server.' : 'The server\u2019s secret has changed since it was made.'
    return c.json({ ok: false, message: saved ? 'This link is not on this server.' : 'This link no longer works on this server.', details: [why, 'Set Seetiyo up again and install the new link.'], configure_url: setUp })
  }
  const shown = (await buildUserManifest(config)).catalogs.filter((entry) => entry.showInHome).length
  const total = config.rows.length
  const details = [total === 0 ? 'It has no rows on Home.' : shown >= total ? (total === 1 ? 'Its row has titles.' : `All ${total} of its rows have titles.`) : `${shown} of its ${total} rows have titles now; the others show once they fill.`]
  const key = config.keys.tmdb ? await tmdbKeyCheck(config.keys.tmdb) : null
  if (key === 'ok') details.push('Your TMDB key works.')
  else if (key === 'refused') details.push('TMDB no longer accepts your TMDB key: open Configure and change it.')
  else if (key) details.push('TMDB could not be reached to check your key. Try again in a moment.')
  details.push(saved ? 'Its settings are saved on this server.' : 'It keeps its settings in the link itself.')
  return c.json({ ok: true, warn: key === 'refused', message: 'Your link works on this server.', details, configure_url: `${base}/${found.link}/configure` })
})

// The help page (src/api/help-page.js), by the same rules as the setup page
routes.get('/help', (c) => {
  pageHeaders(c, { shared: true })
  const assets = statusAssets()
  return c.html(renderHelpPage({ baseUrl: publicBaseUrl(c), requireKey: requireUserKeys(), statusPage: statusPageUrl(), attribution: DATA_ATTRIBUTION, assets: { css: assets.css, pagesCss: assets.pagesCss, js: versionedAsset('/help/help.js') }, indexable: searchIndexing() }))
})

// What is new on OTT (src/api/new-page.js), by the same rules
routes.get('/new', async (c) => {
  pageHeaders(c, { shared: true })
  return c.html(renderNewPage({
    found: await newOnStreaming('ta'),
    country: streamingCountry(),
    attribution: DATA_ATTRIBUTION,
    statusPage: statusPageUrl(),
    baseUrl: publicBaseUrl(c),
    indexable: searchIndexing(),
    assets: { css: versionedAsset('/configure/page.css'), newCss: versionedAsset('/pages/new.css') },
  }))
})

// "Dub check" (src/api/dub-check-page.js): the question and its search (/dub-check?q=…), and a
// page for each title (/dub-check/film/<TMDB id>, /dub-check/series/<TMDB id>). For people: the answers
// are given as pages only, never as data (docs/provider-register.md, Streaming Availability API)
const dubCheckPage = (c, more) => {
  pageHeaders(c, { shared: true })
  return {
    ...more,
    country: streamingCountry(),
    attribution: DATA_ATTRIBUTION,
    statusPage: statusPageUrl(),
    baseUrl: publicBaseUrl(c),
    assets: { css: versionedAsset('/configure/page.css'), ownCss: versionedAsset('/pages/dub-check.css') },
  }
}
// Its address until it was called Dub check: links sent on before still work
routes.all('/in-tamil/*', (c) => {
  const { pathname, search } = new URL(c.req.url)
  return c.redirect(`${DUB_CHECK_PATH}${pathname.slice('/in-tamil'.length)}${search}`, 308)
})
// The dubs new on streaming that something states: what to look at next
const dubsLately = async () => (await newOnStreaming('ta')).dubbed.filter((title) => title.stated)
const mayAskFor = (c, kind) => mayAskTmdb(null) && !takeTmdbLookup(c, null, kind)

routes.get(DUB_CHECK_PATH, async (c) => {
  const query = searchText(c.req.query('q')).slice(0, 100)
  const search = searchFold(query) ? { query, ...await searchTitles(query, { askTmdb: mayAskFor(c, 'searchFallback') }) } : null
  const [recent, lists] = search ? [[], []] : await Promise.all([dubsLately(), dubLists()])
  return c.html(renderSearchPage(dubCheckPage(c, { search, recent, lists, indexable: !search && searchIndexing() })))
})

// A list of dubs by language, sixty titles to a page: /dub-check/korean-series?page=2
routes.get(`${DUB_CHECK_PATH}/:list`, async (c) => {
  const lists = await dubLists()
  const list = listOfPath(lists, c.req.param('list'))
  const page = Number(c.req.query('page') ?? 1)
  const pages = list && Math.ceil(list.count / LIST_PAGE)
  if (!list || !Number.isInteger(page) || page < 1 || page > pages) return c.notFound()
  const titles = await dubsOfList(list, page)
  return c.html(renderListPage(dubCheckPage(c, { list, page, pages, titles, lists, indexable: searchIndexing() })))
})

routes.get(`${DUB_CHECK_PATH}/:kind/:id`, async (c) => {
  const title = titleOfPath(c.req.param('kind'), c.req.param('id'))
  if (!title) return c.notFound()
  const found = await titleAnswer(title.mediaType, title.tmdbId, { mayAsk: () => mayAskFor(c, 'metaFill') })
  if (found?.problem && !requireUserKeys() && mayAskTmdb(null)) return c.html(renderLaterPage(dubCheckPage(c, {})), 503)
  if (!found || found.problem) return c.notFound()
  // an answer that is no yes is not the end of the page
  const recent = ['unknown', 'no'].includes(found.answer.kind) ? await dubsLately() : []
  return c.html(renderAnswerPage(dubCheckPage(c, { found, recent, lists: found.alike.length ? await dubLists() : [], said: c.req.query('said'), indexable: searchIndexing() && mayBeListed(found) })))
})

// "Is this wrong?": a plain form on a title's page, { says }. Only from this server's own pages: a
// browser says where a form was sent from (Sec-Fetch-Site)
routes.post(`${DUB_CHECK_PATH}/:kind/:id/report`, jsonBodyLimit(1024), async (c) => {
  if ((c.req.header('sec-fetch-site') ?? 'same-origin') !== 'same-origin') return c.json({ error: 'Send this from the page itself.' }, 403)
  const title = titleOfPath(c.req.param('kind'), c.req.param('id'))
  if (!title) return c.notFound()
  const { says } = await c.req.parseBody()
  if (!REPORTS.includes(says)) return c.json({ error: 'Say whether it has a Tamil dub or not.' }, 400)
  const back = (said) => c.redirect(`${answerPath(title.mediaType, title.tmdbId)}?said=${said}#told`, 303)
  if (!rateLimitingDisabled() && !(await rateLimiters.dubReport.take(`dubReport:${clientIp(c)}`)).allowed) return back('later')
  return await saveDubReport(title.mediaType, title.tmdbId, says) ? back('thanks') : c.notFound()
})

// The home page (src/api/home-page.js), for a browser at / (src/api/index.js answers / with
// JSON for anything else): the same rules as the setup page. It never waits long for the
// database: without an answer it leaves out the lists of dubs.
const LISTS_WAIT_MS = 1500
async function listsSoon() {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${LISTS_WAIT_MS} ms`)), LISTS_WAIT_MS) })
  try {
    return await Promise.race([dubLists(), late])
  } catch (error) {
    console.warn(`[home] without the lists of dubs: ${errorMessage(error)}`)
    return []
  } finally {
    clearTimeout(timer)
  }
}
export async function homePage(c) {
  pageHeaders(c, { shared: true })
  return c.html(renderHomePage({
    lists: await listsSoon(),
    attribution: DATA_ATTRIBUTION,
    statusPage: statusPageUrl(),
    baseUrl: publicBaseUrl(c),
    indexable: searchIndexing(),
    assets: { css: versionedAsset('/configure/page.css'), js: versionedAsset('/home/home.js') },
  }))
}

// ============ Search engines (SEARCH_INDEXING, src/api/http.js) ============
// Every page may be fetched, so a search engine sees each page's own "noindex"; the sitemap
// names only the pages that may be listed, at this server's own address, and only on a
// server that lets them be: INDEXED_PAGES, the lists of dubs by language, and the pages of
// the dubs something states (listedDubs); while the database is out of reach, INDEXED_PAGES. A
// page this server saw change has the day of it. What changed is also sent to them
// (src/api/search-engines.js).
const escapeXml = (text) => String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch])

routes.get('/robots.txt', (c) => {
  c.header('Cache-Control', 'public, max-age=3600')
  return c.text(`User-agent: *\nAllow: /\n${searchIndexing() ? `\nSitemap: ${publicBaseUrl(c)}/sitemap.xml\n` : ''}`)
})

routes.get('/sitemap.xml', async (c) => {
  if (!searchIndexing()) return c.notFound()
  const base = publicBaseUrl(c)
  const [dubs, lists, days] = await Promise.all([listedDubs(), dubLists(), changeDays()]).catch((error) => {
    console.warn(`[sitemap] without the dubs: ${errorMessage(error)}`)
    return [null, [], {}]
  })
  const paths = [...INDEXED_PAGES, ...namedLists(lists).map((list) => listPath(list)), ...['movie', 'tv'].flatMap((type) => (dubs?.[type] ?? []).map((id) => answerPath(type, id)))]
  c.header('Cache-Control', dubs ? 'public, max-age=3600' : 'no-store')
  c.header('Content-Type', 'application/xml; charset=utf-8')
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => `<url><loc>${escapeXml(base + path)}</loc>${days[path] ? `<lastmod>${days[path]}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`)
})

// The key by which the search engines told of a change know this server
routes.get('/:file{[0-9a-f]{32}\\.txt}', async (c) => {
  const name = c.req.param('file').slice(0, -'.txt'.length)
  return await isIndexNowKey(name) ? c.text(name) : c.notFound()
})

routes.get('/owner', (c) => {
  pageHeaders(c)
  return c.html(renderOwnerPage({ state: ownerCodeState(), attribution: DATA_ATTRIBUTION, assets: statusAssets(), statusPage: statusPageUrl() }))
})

// The owner code, from the owner page: { body } or { failure }. Wrong codes: ten an hour from
// one address, after which none is tried until the hour is up. Each try is counted before the
// code is checked, and given back when it was right.
async function asOwner(c) {
  const state = ownerCodeState()
  if (state !== 'on') {
    return { failure: c.json({ error: state === 'off' ? `The owner page is off: ${settingHow('OWNER_CODE')}.` : `OWNER_CODE is too short: use at least ${OWNER_CODE_MIN} characters, then restart.` }, 403) }
  }
  const limit = `ownerCode:${clientIp(c)}`
  const { allowed, retryAfterSec } = await rateLimiters.ownerCode.take(limit)
  if (!allowed) return { failure: tooManyRequests(c, retryAfterSec, `Too many wrong codes. Try again in ${Math.ceil(retryAfterSec / 60)} minutes.`) }
  const body = await readJsonObject(c)
  if (!ownerCodeMatches(body?.code)) return { failure: c.json({ error: 'That is not the owner code.' }, 403) }
  await rateLimiters.ownerCode.giveBack(limit)
  return { body }
}

const ownerBodyLimit = jsonBodyLimit(4 * 1024)
routes.use('/api/owner/*', rateLimit(rateLimiters.configure), ownerBodyLimit)

// { code } -> ownerStatus()
routes.post('/api/owner/status', async (c) => {
  const { failure } = await asOwner(c)
  if (failure) return failure
  return c.json(await ownerStatus({ baseUrl: await linkBaseUrl(c), headers: c.req.header() }))
})

// { code } -> ownerStats(): the statistics (src/api/stats.js)
routes.post('/api/owner/stats', async (c) => {
  const { failure } = await asOwner(c)
  if (failure) return failure
  return c.json(await ownerStats())
})

// { code, day?, kind?, offset? } -> ownerChanges(): what came and went that day, and why
routes.post('/api/owner/changes', async (c) => {
  const { failure, body } = await asOwner(c)
  if (failure) return failure
  return c.json(await ownerChanges(body))
})

// { code, q?, type?, kind?, language?, year?, sort?, offset? } -> ownerTitles(): the library;
// { code, id } -> ownerTitle(): everything stored about one title
routes.post('/api/owner/titles', async (c) => {
  const { failure, body } = await asOwner(c)
  if (failure) return failure
  if (body.id === undefined) return c.json(await ownerTitles(body))
  const title = await ownerTitle(body.id)
  return title ? c.json(title) : c.json({ error: 'That title is not in the library.' }, 404)
})

// { code } -> { corrections }: every one the owner made; with action, correctTitle(): makes one or
// takes it back
routes.post('/api/owner/corrections', async (c) => {
  const { failure, body } = await asOwner(c)
  if (failure) return failure
  if (body.action === undefined) return c.json({ corrections: await ownerCorrections() })
  const result = await correctTitle(body)
  if (!result.error) console.log(`[owner] correction: ${String(body.action)} ${String(body.id ?? body.correction).slice(0, 60)}`)
  return c.json(result, result.error ? 409 : 200)
})

// { code } -> { reports }: ownerReports(), what visitors said is wrong; with dismiss, a title's id,
// its reports are dropped first
routes.post('/api/owner/reports', async (c) => {
  const { failure, body } = await asOwner(c)
  if (failure) return failure
  return c.json({ reports: await ownerReports(body) })
})

// { code } -> { message }: the sync job runs now (after the job at work, if any), and is then
// due again a full interval later
const SYNC_REFUSED = {
  off: 'Updates are off on this server (SCHEDULER=off, or no TMDB key). Run npm run worker instead.',
  running: 'An update is running now.',
  queued: 'An update is already waiting its turn: it starts when the job at work ends.',
  cloudflare: 'Updates run on GitHub, and Cloudflare starts them: set UPDATES_REPO and UPDATES_TOKEN. Until then, start one on GitHub: Actions, Update, Run workflow.',
}
routes.post('/api/owner/sync', async (c) => {
  const { failure } = await asOwner(c)
  if (failure) return failure
  if (ON_CLOUDFLARE) return startUpdateOnGithub(c)
  const scheduler = currentScheduler()
  const atWork = scheduler?.status().running
  const otherProcess = !atWork && await jobRunning()
  const result = scheduler ? scheduler.runNow('sync') : { started: false, reason: 'off' }
  if (!result.started) return c.json({ error: SYNC_REFUSED[result.reason] }, 409)
  clearStatusCache()
  const label = JOBS.find((job) => job.job === atWork)?.label.toLowerCase()
  return c.json({
    message: atWork ? `The update starts when the job at work (${label}) ends.`
      : otherProcess ? 'Another process is running a job: the update starts after it (the server looks again every 10 minutes).'
        : 'The update has started. It takes a while; the rows fill as it goes.',
  })
})

// On Cloudflare the jobs run on GitHub (src/worker/github-updates.js): Update now starts the
// workflow there. GitHub takes a minute or so to begin it, and runs it after any update at work.
async function startUpdateOnGithub(c) {
  if (!githubUpdates().token) return c.json({ error: SYNC_REFUSED.cloudflare }, 409)
  const atWork = await jobRunning()
  const result = await startGithubUpdate('sync')
  if (!result.started) return c.json({ error: result.message }, 502)
  clearStatusCache()
  return c.json({
    message: atWork ? 'The update starts on GitHub when the one at work ends.'
      : 'The update is starting on GitHub. It begins within a minute or two and takes a while; the rows fill as it goes.',
  })
}

// { code } -> { unused } (how many would go); { code, confirm: true } -> { deleted }
routes.post('/api/owner/cleanup', async (c) => {
  const { body, failure } = await asOwner(c)
  if (failure) return failure
  if (body.confirm !== true) return c.json({ unused: (await savedLinkCounts()).unused })
  const deleted = await deleteUnusedSavedLinks()
  console.log(`[owner] deleted ${deleted} unused saved link${deleted === 1 ? '' : 's'}`)
  return c.json({ deleted })
})
