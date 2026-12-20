// For GitHub Actions (.github/workflows/update.yml), whose logs are public: has GitHub write ***
// in place of the parts of DATABASE_URL. GitHub hides the whole secret by itself, but a database
// error names only its host or its user.
import { pathToFileURL } from 'node:url'

// The parts an error may name. "postgres" alone says nothing, and hiding a word that common
// would blank out half the log.
export function databaseParts(connectionString) {
  let url
  try {
    url = new URL(connectionString)
  } catch {
    return []
  }
  const decoded = (text) => {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }
  const user = decoded(url.username)
  return [...new Set([url.hostname, url.password, decoded(url.password), user, user.split('.').at(-1)])]
    .filter((part) => part && !['postgres', 'localhost', 'seetiyo'].includes(part))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const part of databaseParts(process.env.DATABASE_URL)) console.log(`::add-mask::${part.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`)
}
