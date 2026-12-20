// How long data from TMDB may be kept. TMDB's terms of use allow six months at most
// ("not cache any TMDB content for more than six months"), so nothing that came from TMDB is
// kept longer than DELETE_AFTER_DAYS, with five days to spare:
//
// - titles are fetched again after REFRESH_AFTER_DAYS (src/worker/retention.js), and so are
//   their cast, streaming services and translations, which come with them;
// - dub checks are made again after REFRESH_AFTER_DAYS (src/language/dub-detector.js);
// - birthdays are looked up again after REFRESH_AFTER_DAYS (src/catalog/birthday-sync.js);
// - remakes are checked again after REFRESH_AFTER_DAYS (src/language/remake-job.js);
// - whatever is still older than DELETE_AFTER_DAYS (a title TMDB no longer has, a refresh that
//   kept failing, a person no stored title names) is deleted (src/worker/retention.js).
//
// The rows are rebuilt from these tables at every update. A details page's stored extras and
// episode list stay fresh REFRESH_AFTER_DAYS at most (src/tmdb/details-store.js) and are
// deleted once out of date.

export const REFRESH_AFTER_DAYS = 150
export const DELETE_AFTER_DAYS = 175
