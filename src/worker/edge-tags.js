// The tags each answer kept in the cache in front of the Worker carries (its Cache-Tag header,
// src/api/index.js), so that src/worker/edge-cache.js clears only what changed. Cloudflare strips
// the header before the answer reaches the apps.
export const EDGE_TAGS = {
  manifest: 'manifest',
  rows: 'rows',
  details: 'details',
  collections: 'collections',
  // answers that go by the date in India (the birthday rows)
  indiaDate: 'india-date',
}
