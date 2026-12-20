// On Cloudflare the server never works out a chosen code's proof (600,000 rounds of PBKDF2 are
// far beyond a request's 10 ms of computing): a chosen code given as text is turned away, not
// counted as a guess, and the proof the setup page sends is checked as everywhere
// (src/config/saved-links.js SERVER_WORKS_PROOFS)
import { describe, it, expect, vi } from 'vitest'

vi.mock('../src/runtime.js', async (original) => ({ ...(await original()), ON_CLOUDFLARE: true }))
vi.mock('../src/db/index.js', () => ({ db: {}, pool: {}, latestOnly: null }))
process.env.CONFIG_SECRET = 'a-test-secret-that-is-long-enough-for-proofs'

const { checkEditCode, SERVER_WORKS_PROOFS } = await import('../src/config/saved-links.js')

describe('chosen codes on Cloudflare', () => {
  it('turns away a chosen code given as text, and checks a proof', async () => {
    expect(SERVER_WORKS_PROOFS).toBe(false)
    const link = 'AAAAAAAAAAAAAAAAAAAAAA'
    expect(await checkEditCode(link, { code: 'vijay fans 2026' }, 'o2$something')).toBe('needs-proof')
    expect(await checkEditCode(link, { proof: 'A'.repeat(43) }, 'o2$something')).toBe('wrong')
  })
})
