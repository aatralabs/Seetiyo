// The help page (src/api/help-page.js) and the header every page shares (src/api/page-shell.js)
import { describe, it, expect, afterEach } from 'vitest'
import app, { clearManifestCache } from '../src/api/index.js'

const page = async (path) => {
  const res = await app.request(path, { headers: { accept: 'text/html' } })
  return { res, html: await res.text() }
}
// the pages the header marks as this one: in its row of links, its phone Menu and Set up
const current = (html) => [...new Set([...html.matchAll(/<a(?: class="top-quick")? href="([^"]+)" aria-current="page">/g)].map((match) => match[1]))]

afterEach(() => {
  delete process.env.REQUIRE_USER_KEYS
  delete process.env.PUBLIC_URL
  delete process.env.STATUS_PAGE_URL
  delete process.env.OWNER_CODE
  clearManifestCache()
})

describe('/help', () => {
  it('is a page with the setup page\u2019s rules, and a list that opens each topic', async () => {
    const { res, html } = await page('/help')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(res.headers.get('cache-control')).toBe('private, no-cache')
    // the header's script, which every page has, and the page's own: search, and the topic open
    expect(html.match(/<script[^>]*>/g)).toEqual(['pages/header', 'help/help'].map((name) => expect.stringMatching(new RegExp(`^<script src="/${name}\\.js\\?v=[A-Za-z0-9_-]{10}" defer>$`))))
    expect(html).not.toMatch(/style="|\son[a-z]+="/)
    expect(html).toMatch(/<link rel="stylesheet" href="\/pages\/pages\.css\?v=[A-Za-z0-9_-]+">/)
    // the first is the one a computer opens
    const ids = ['start', 'trouble', 'nuvio', 'stremio', 'collections', 'change', 'child', 'privacy', 'server']
    expect([...html.matchAll(/<section class="card topic" id="([^"]+)"/g)].map((match) => match[1])).toEqual(ids)
    expect([...html.match(/<nav class="topics"[\s\S]*?<\/nav>/)[0].matchAll(/<a href="#([^"]+)">/g)].map((match) => match[1])).toEqual(ids)
    // every link within the page leads to a topic or to the list
    for (const [, id] of html.matchAll(/ href="#([^"]+)"/g)) expect(['main', 'topics', ...ids], id).toContain(id)
    expect(html).not.toMatch(/\bfree\b/i)
    expect(html).toContain('This product uses TMDB and the TMDB APIs')
  })

  it('says what this server needs', async () => {
    let { html } = await page('/help')
    expect(html).toContain('Optional: add a TMDB key of your own')
    expect(html).toContain('The app cannot open my link')
    // an http:// server: Stremio only on the computer itself
    expect(html).toContain('so here Stremio works only on the computer that runs the server')

    process.env.REQUIRE_USER_KEYS = 'true'
    process.env.PUBLIC_URL = 'https://tamil.example.org'
    ;({ html } = await page('/help'))
    expect(html).not.toContain('The app cannot open my link')
    expect(html).toContain('this server asks everyone for their own')
    expect(html).not.toContain('so here Stremio works only')
  })

  it('links the code on GitHub for anyone who wants to run their own', async () => {
    const { html } = await page('/help')
    expect(html).toContain('the README in <a href="https://github.com/aatralabs/seetiyo" rel="noreferrer">its repository on GitHub</a> has the steps')
  })

  it('points to the outside status page when the server names one', async () => {
    let { html } = await page('/help')
    expect(html).toContain('tell the person who runs it')
    process.env.STATUS_PAGE_URL = 'https://someone.github.io/seetiyo-status/'
    ;({ html } = await page('/help'))
    expect(html).toContain('its <a href="https://someone.github.io/seetiyo-status/" rel="noreferrer">outside status page</a> says whether it is down')
  })
})

describe('the other sources', () => {
  it('are credited in the footer, each with its link, as their terms ask', async () => {
    const { html } = await page('/help')
    expect(html).toContain('<a href="https://anilumi.in/hindi-dub" rel="noreferrer">AniLumi (anilumi.in)</a>')
    expect(html).toContain('is provided by <a href="https://www.movieofthenight.com/about/api" rel="noreferrer">Streaming Availability API by Movie of the Night</a>')
  })
})

describe('TMDB\u2019s logo and notice, as its terms require', () => {
  it('are in every page\u2019s footer, the logo served from here unmodified', async () => {
    const notice = 'This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.'
    for (const path of ['/configure', '/help', '/status']) {
      const { html } = await page(path)
      expect(html, path).toContain('<img class="tmdb-logo" src="/brand/tmdb.svg" alt="TMDB"')
      expect(html, path).toContain(notice)
    }
    const logo = await app.request('/brand/tmdb.svg')
    expect(logo.status).toBe(200)
    expect(logo.headers.get('content-type')).toContain('image/svg+xml')
    // TMDB's file as published (its gradient wordmark), with nothing that runs
    const svg = await logo.text()
    expect(svg).toContain('viewBox="0 0 273.42 35.52"')
    expect(svg).not.toMatch(/<script|\son[a-z]+=/i)
  })
})

describe('the header every page shares', () => {
  it('links home, what is new on OTT, whether a title is in Tamil, the setup page, collections, your link, help and status, marking the page it is on', async () => {
    process.env.OWNER_CODE = 'a-long-owner-code-for-tests'
    for (const [path, mark] of [['/', ['/']], ['/new', ['/new']], ['/in-tamil', ['/in-tamil']], ['/configure', ['/configure']], ['/collections', ['/collections']], ['/link', ['/link']], ['/help', ['/help']], ['/status', ['/status']], ['/owner', []]]) {
      const { html } = await page(path)
      expect(html, path).toContain('<nav class="top-nav" aria-label="Seetiyo pages"><a href="/"')
      expect(html, path).toMatch(/<a href="\/help"( aria-current="page")?>Help<\/a>/)
      // on a phone: Set up, and a Menu with every page, which opens without a script
      expect(html, path).toMatch(/<a class="top-quick" href="\/configure"( aria-current="page")?>Set up<\/a>\n<details class="top-menu">\n<summary>Menu<\/summary>\n<nav class="top-menu-list" aria-label="Seetiyo pages"><a href="\/"/)
      expect(current(html), path).toEqual(mark)
    }
    // the setup page, help and /status share a foot that leads to each, and the root says where help is
    for (const path of ['/', '/new', '/in-tamil', '/configure', '/help', '/status']) {
      const { html } = await page(path)
      expect(html, path).toContain('<nav class="foot-links" aria-label="More from Seetiyo">')
      expect(html, path).toContain('<a href="/">Home</a>\n<a href="/new">New on OTT</a>\n<a href="/in-tamil">Is it in Tamil?</a>\n<a href="/configure">Set up</a>\n<a href="/collections">Collections</a>\n<a href="/link">Your link</a>\n<a href="/help">Help</a>\n<a href="/status">Server status</a>')
      expect(html, path).toContain('This product uses TMDB and the TMDB APIs')
    }
    expect((await page('/status')).html).toContain('<a href="/owner">Open the owner page</a>')
    expect((await (await app.request('/', { headers: { accept: 'application/json' } })).json()).help).toBe('/help')
  })
})
