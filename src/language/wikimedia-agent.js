// The User-Agent sent to Wikipedia and Wikidata.
//
// Wikimedia's access policy asks automated clients for "<client>/<version> (<contact>)", the
// contact being a URL or an email address of whoever runs the client. It matters: a client
// that identifies itself is allowed about 200 requests a minute, one that doesn't about 10
// (mediawiki.org/wiki/Wikimedia_APIs/Rate_limits, read 2026-12-07). Each server is run by
// someone else, so the contact is the server owner's: WIKIMEDIA_CONTACT in .env.
import { VERSION } from '../version.js'

const CLIENT = `Seetiyo/${VERSION}`
const MAX_CONTACT = 200

export function wikimediaContact(value = process.env.WIKIMEDIA_CONTACT) {
  // header-safe: printable ASCII only, and no brackets that would end the comment early
  const contact = String(value || '').replace(/[^\x20-\x7E]/g, '').replace(/[()]/g, '').trim().slice(0, MAX_CONTACT)
  return contact || null
}

// The pause between two reads of a background job. A job that names a contact may go faster:
// these pauses keep it well under either allowance (a remake check makes a few requests).
export function wikimediaPauseMs({ withContact, withoutContact }) {
  return wikimediaContact() ? withContact : withoutContact
}

export function wikimediaUserAgent() {
  const contact = wikimediaContact()
  return contact ? `${CLIENT} (${contact})` : `${CLIENT} (self-hosted Tamil catalog addon; no contact set)`
}
