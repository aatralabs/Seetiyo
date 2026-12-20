// Loads .env (if present) for standalone scripts and requires DATABASE_URL.
// Variables already set in the environment take precedence over .env.
// A script started with its own env file (node --env-file=.env.other ...) never falls back
// to .env: without DATABASE_URL in that file it stops, instead of quietly changing the
// database in .env.
// Import this before anything that reads process.env.DATABASE_URL.
import { existsSync } from 'node:fs'

const ownEnvFile = process.execArgv.some((arg) => arg.startsWith('--env-file'))
const envFile = new URL('../../.env', import.meta.url)
if (!ownEnvFile && existsSync(envFile)) process.loadEnvFile(envFile)

if (!process.env.DATABASE_URL) {
  console.error(ownEnvFile
    ? 'DATABASE_URL is not set in the env file given with --env-file'
    : 'DATABASE_URL is not set (export it, or add it to .env)')
  process.exit(1)
}

export const DATABASE_URL = process.env.DATABASE_URL
