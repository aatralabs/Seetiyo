// Secret that encrypts install-link settings (src/config/user-config.js).
// CONFIG_SECRET (at least 32 characters) is used when set. Otherwise a random secret is
// generated once and kept in app_settings, so a self-hosted server works with no setup
// and its install links survive restarts. Changing or losing the secret invalidates
// every configured install link: users then see "please reconfigure".

import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { appSettings } from '../db/schema.js'

const SETTING_KEY = 'config_secret'
let cached = null

export async function getConfigSecret() {
  const fromEnv = process.env.CONFIG_SECRET
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('CONFIG_SECRET must be at least 32 characters')
    return fromEnv
  }
  if (cached) return cached
  // Insert-if-missing, then read: concurrent first requests all end up with the same row
  await db.insert(appSettings).values({ key: SETTING_KEY, value: randomBytes(32).toString('base64url') }).onConflictDoNothing()
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, SETTING_KEY)).limit(1)
  cached = row.value
  return cached
}
