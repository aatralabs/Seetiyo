// What search engines may list (SEARCH_INDEXING, src/api/http.js): the home page, the setup page
// and the help page on a server that allows it; never a page opened from an install link,
// /status or /owner
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import app, { clearManifestCache } from '../src/api/index.js'

const robots = (html) => html.match(/<meta name="robots" content="([^"]+)">/)?.[1]
// as a browser asks: / answers anything else with JSON
const text = async (path) => (await app.request(path, { headers: { accept: 'text/html,application/xhtml+xml' } })).text()

async function makeLink(keep) {
  const res = await app.request('/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ settings: { rows: ['ta_latest'] }, keep }),
  })
  return new URL((await res.json()).manifest_url).pathname.replace(/\/manifest\.json$/, '')
}

afterEach(() => {
  delete process.env.SEARCH_INDEXING
  delete process.env.PUBLIC_URL
  delete process.env.OWNER_CODE
  clearManifestCache()
})

describe('search engines', () => {
  it('list nothing on a server that has not allowed it, and may still fetch every page', async () => {
    for (const path of ['/', '/configure', '/help', '/status']) expect(robots(await text(path)), path).toBe('noindex, nofollow')
    expect((await app.request('/sitemap.xml')).status).toBe(404)
    const file = await app.request('/robots.txt')
    expect(file.headers.get('content-type')).toMatch(/^text\/plain/)
    expect(await file.text()).toBe('User-agent: *\nAllow: /\n')
  })

  it('with SEARCH_INDEXING=on, list the home, setup, collections and help pages, at the official address', async () => {
    process.env.SEARCH_INDEXING = 'on'
    process.env.PUBLIC_URL = 'https://seetiyo.example.org/'
    process.env.OWNER_CODE = 'a-long-owner-code-for-tests'
    const titles = new Set()
    const script = readFileSync(new URL('../public/configure/page.js', import.meta.url), 'utf8')
    for (const path of ['/', '/new', '/dub-check', '/configure', '/collections', '/help']) {
      const html = await text(path)
      expect(robots(html), path).toBe('index, follow')
      expect(html, path).toContain(`<link rel="canonical" href="https://seetiyo.example.org${path}">`)
      titles.add(html.match(/<title>([^<]+)<\/title>/)[1])
      titles.add(html.match(/<meta name="description" content="([^"]+)">/)[1])
      // the setup page's script sets the title again, and search engines read the page after it
      if (['/configure', '/collections'].includes(path)) expect(script, path).toContain(`'${html.match(/<title>([^<]+) - Seetiyo<\/title>/)[1]}'`)
      // the site's name, for search engines: on the home page alone
      const named = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)
      if (path === '/') expect(JSON.parse(named[1])).toEqual({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Seetiyo', url: 'https://seetiyo.example.org/' })
      else expect(named, path).toBeNull()
    }
    for (const said of titles) expect(said).toContain('Tamil') // people search by language
    // and by what it is: "tamil addon for stremio"
    const home = await text('/')
    expect(home).toContain('<title>Seetiyo: Tamil addon for Nuvio and Stremio</title>')
    expect(home.match(/<meta name="description" content="([^"]+)">/)[1]).toMatch(/^A Tamil addon for Nuvio and Stremio: /)
    expect(home.slice(home.indexOf('<main'))).toContain('Seetiyo is a Tamil addon for Nuvio and Stremio')
    expect(titles.size).toBe(12) // a title and a description of its own each
    // Set up and Collections are one page with two screens: each begins with its own, so that it
    // is not read as the other over again
    const firstHeading = async (path) => (await text(path)).match(/<h1[^>]*>([^<]+)<\/h1>/)[1]
    expect(await firstHeading('/configure')).toBe('Make your home screen')
    expect(await firstHeading('/collections')).toBe('Collections for Nuvio')
    // "how to install the tamil addon in nuvio"
    expect(await text('/help')).toContain('<title>How to install the Tamil addon in Nuvio and Stremio - Seetiyo</title>')
    for (const path of ['/status', '/owner']) expect(robots(await text(path)), path).toBe('noindex, nofollow')
    // the status page tests a row and the search of the plain manifest; what to try is in Help,
    // and every answer it leads to is there
    const status = await text('/status')
    const help = await text('/help')
    const ids = (await (await app.request('/manifest.json')).json()).catalogs.map((catalog) => catalog.id)
    for (const name of ['row', 'search']) expect(ids).toContain(status.match(new RegExp(`id="tests"[^>]* data-${name}="([^"]+)"`))[1])
    const answers = [...status.matchAll(/href="\/help#([\w-]+)"/g), ['', 'pictures']].map((match) => match[1])
    expect(answers.length).toBeGreaterThan(5)
    for (const id of answers) expect(help, id).toContain(` id="${id}"`)

    expect(await text('/robots.txt')).toBe('User-agent: *\nAllow: /\n\nSitemap: https://seetiyo.example.org/sitemap.xml\n')
    const sitemap = await app.request('/sitemap.xml')
    expect(sitemap.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect([...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]))
      .toEqual(['https://seetiyo.example.org/', 'https://seetiyo.example.org/new', 'https://seetiyo.example.org/dub-check', 'https://seetiyo.example.org/configure', 'https://seetiyo.example.org/collections', 'https://seetiyo.example.org/help'])
  })

  it('never list anything under an install link, of either kind, whatever is asked of it', async () => {
    process.env.SEARCH_INDEXING = 'on'
    for (const keep of ['server', 'link']) {
      const base = await makeLink(keep)
      const page = await app.request(`${base}/configure`)
      const html = await page.text()
      expect(robots(html), keep).toBe('noindex, nofollow')
      expect(html, keep).not.toContain('rel="canonical"')
      for (const path of ['/configure', '/manifest.json', '/catalog/movie/ta_latest.json']) {
        expect((await app.request(`${base}${path}`)).headers.get('x-robots-tag'), `${keep} ${path}`).toBe('noindex, nofollow')
      }
    }
    // a link that no longer works: its page is about the link too
    const gone = await app.request(`/u1.${'A'.repeat(60)}/configure`)
    expect(gone.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(robots(await gone.text())).toBe('noindex, nofollow')
    // the plain manifest is not under a link
    expect((await app.request('/manifest.json')).headers.get('x-robots-tag')).toBeNull()
  })
})
