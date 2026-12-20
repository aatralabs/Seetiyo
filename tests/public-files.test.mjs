// The brand files in public/ and the manifest's pictures: served by this server, cached a
// day, nothing outside public/ reachable
import { readFileSync } from 'node:fs'
import { describe, it, expect, afterEach } from 'vitest'
import app from '../src/api/index.js'
import { readPublicFiles } from '../src/api/public-files.js'

const PUBLIC_FILES = readPublicFiles()

describe('Public files', () => {
  it('serves the logo as a PNG, cached for a day with an ETag', async () => {
    const res = await app.request('/brand/logo.png')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400')
    const signature = new Uint8Array(await res.arrayBuffer()).subarray(1, 4)
    expect(String.fromCharCode(...signature)).toBe('PNG')
    expect(res.headers.get('etag')).toMatch(/^"[\w-]+"$/)
  })

  it('answers 304 when the app already has the same file', async () => {
    const etag = (await app.request('/brand/logo.png')).headers.get('etag')
    const res = await app.request('/brand/logo.png', { headers: { 'if-none-match': etag } })
    expect(res.status).toBe(304)
  })

  it('serves the favicon and the touch icon at the addresses browsers look for', async () => {
    expect((await app.request('/favicon.ico')).headers.get('content-type')).toBe('image/x-icon')
    expect((await app.request('/favicon.svg')).headers.get('content-type')).toBe('image/svg+xml')
    expect((await app.request('/apple-touch-icon.png')).status).toBe(200)
  })

  it('gives SVGs a policy that lets them run and load nothing', async () => {
    const res = await app.request('/brand/lockup-dark.svg')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'")
  })

  it('serves only files inside public/', async () => {
    for (const path of ['/brand/../package.json', '/brand/%2e%2e/package.json', '/brand/', '/brand/missing.png', '/.env']) {
      expect((await app.request(path)).status, path).toBe(404)
    }
    expect([...PUBLIC_FILES.keys()].every((path) => path.startsWith('/') && !path.includes('..'))).toBe(true)
  })
})

describe('public/_headers, what Cloudflare sends with the files', () => {
  it('says the same as this server', async () => {
    const rules = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')
    const [css, svg] = [await app.request('/configure/page.css'), await app.request('/favicon.svg')]
    expect(rules).toContain(`/*\n  Cache-Control: ${css.headers.get('cache-control')}\n  X-Content-Type-Options: ${css.headers.get('x-content-type-options')}`)
    expect(rules).toContain(`/*.svg\n  Content-Security-Policy: ${svg.headers.get('content-security-policy')}`)
    expect((await app.request('/_headers')).status).toBe(404)
  })
})

describe('Manifest pictures', () => {
  const savedPublicUrl = process.env.PUBLIC_URL
  afterEach(() => {
    if (savedPublicUrl === undefined) delete process.env.PUBLIC_URL
    else process.env.PUBLIC_URL = savedPublicUrl
  })

  it('points the logo and background at this server, never at another site', async () => {
    delete process.env.PUBLIC_URL
    const manifest = await (await app.request('http://addon.example:3000/manifest.json')).json()
    expect(manifest.logo).toBe('http://addon.example:3000/brand/logo.png')
    expect(manifest.background).toBe('http://addon.example:3000/brand/background.png')
  })

  it('uses PUBLIC_URL when it is set, for an install link too', async () => {
    process.env.PUBLIC_URL = 'https://seetiyo.example/'
    const manifest = await (await app.request(`/u1.${'x'.repeat(30)}/manifest.json`)).json()
    expect(manifest.logo).toBe('https://seetiyo.example/brand/logo.png')
    expect(manifest.background).toBe('https://seetiyo.example/brand/background.png')
    expect(manifest.behaviorHints.configurationRequired).toBe(true)
  })
})
