# Outside services Seetiyo uses

This page lists every outside service the server talks to: what is asked for, what is kept, and what the service's terms require. Read it before you run a server for other people.

The terms below are what was understood on the date shown. Terms change: check the service's own pages before relying on them, above all before any use that earns money.

**Last reviewed:** 2026-12-24

## Summary

| Service | Used for | Key | Can be turned off |
|---|---|---|---|
| TMDB | Everything about a title: names, dates, genres, artwork, seasons, cast, search, and the clues for dub detection | The server's `TMDB_API_KEY`, or each user's own key from the configure page | No (the addon needs it) |
| Wikipedia (English) | Whether a title's article states a Tamil dub; whether a film is a remake, and of what | None | `DUB_WIKIPEDIA=off`, `DUB_REMAKE_CHECK=off`, `REMAKE_LINKS=off` |
| Tetrax-10's list of Tamil dubs (GitHub) | Which titles from abroad have Tamil audio | None | `DUB_LIST=off` |
| AniLumi's list of anime dubs (GitHub) | Which anime have an official Tamil dub | None | `DUB_LIST=off` |
| Streaming Availability API (Movie of the Night) | Which titles have Tamil audio on a streaming service in India | The server's `STREAMING_AVAILABILITY_KEY` | Off without a key |
| Wikidata | Finding the Wikipedia article for a TMDB id; films linked as "based on"; the IMDb id of films TMDB has none for | None | With the Wikipedia settings above; the ids: `WIKIDATA_IMDB_IDS=off` |
| MDBList | Lists a user adds as home rows | Each user's own key, from the configure page. The server has none. | Used only by users who add a key |
| IndexNow (Bing, Yandex and others) | Telling search engines which public pages changed, on a server they may list | A key the server makes itself | Off without `SEARCH_INDEXING=on`; `INDEXNOW=off` |

The server contacts nothing else about titles. There is no streaming source, and no torrent or OTT site is contacted. One source is a list its author makes from the release names of a piracy site; the server reads only the list (see "The list of Tamil dubs").

The addon's logo, icons and background are files on the server itself (`public/`, see [brand.md](brand.md)), so the apps load them from your server, not from another site.

## TMDB (The Movie Database)

| | |
|---|---|
| Requests | Scheduled sync and dub detection (`src/worker/`); a title opened for the first time; search for titles the database doesn't have; the adult check for MDBList titles |
| Kept | In `titles`: ids, names, overview, dates, genres, popularity, votes, the age worked out from its Indian and US certificates (0, 7, 13, 16 or 18; an install link's age limit reads it; the certificates themselves are not kept), a film's running time, poster, backdrop and logo paths. In `people` and `title_people`: the main cast, directors, creators and music composers of stored titles (name, photo path), and the birthday of the best known of them (under 200 people, for the birthday lists). In `title_streaming` and `streaming_providers`: which subscription and free services carry a title in each country, the day the server first saw it on one, and its first digital release date. In `title_translations`: its Tamil name and description where TMDB has them. In `dub_detections`: the clues the dub model reads. In `title_details`: what a details page shows beyond the title's row (cast and crew, runtime, trailers, a series' episodes), with the time it was fetched. A film out for 90 days and a series that has ended keep it until the 150-day refresh; others for a few hours to eight days, then it is fetched again. After each dub run, titles whose details are missing or out of date are fetched ahead (`DETAILS_FILL_PER_RUN`, 1,500 titles a run), so opening a page seldom waits for TMDB: those never filled first, then failed tries, then refreshes, then running series' episodes, the most popular first in each; a title TMDB says it no longer has is left alone for 30 days, and one TMDB gave only part of, or whose details could not be stored, is tried again the next run (`details_fills` keeps only these times and outcomes); five TMDB failures in a row end the run, and so do five tries in a row whose database writes failed (the run is then reported partly done and the rest wait for the next). The dub checks, the six-month refresh and the birthday lookups stop the same way after five failures in a row. Not in the repository: the dub models are trained on signals fetched from TMDB for the hand-labelled titles (`npm run dubs:fetch`), which stay on the trainer's computer and are fetched again for each training; only the labels and the fitted weights are published. |
| Six months | The terms allow keeping TMDB's data for six months at most. Every day, after the dub run, the server fetches again each stored title fetched more than 150 days ago (with its cast, services and translations), and scores again the dub checks, looks up again the birthdays and checks again the remakes made that long ago. Whatever is still older than 175 days is deleted: a title TMDB no longer has, a refresh that kept failing, a person no stored title names, and details pages' extras once out of date (`src/tmdb/storage-limit.js`, `src/worker/retention.js`). The owner page shows the age of the oldest TMDB data kept and warns when it is past 175 days. |
| Shown | Yes: text and image addresses. Images load in the app straight from `image.tmdb.org`. The one exception is the pictures of two collection tiles that change by themselves (Birthday Stars, New on OTT; `/covers/…`): the server fetches the backdrop it chose from `image.tmdb.org` and passes it on, keeping the last few in memory and nothing on disk. |
| Terms | Free API access is for **non-commercial** use, with attribution. A service whose main purpose is earning money needs a commercial agreement with TMDB. |
| Attribution | "This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB." (the terms' own wording), with TMDB's logo, as the terms require. The notice is in the addon's description; the logo and the notice are in the footer of every page. The logo is TMDB's approved short logo, unmodified, in `public/brand/tmdb.svg`, and smaller than Seetiyo's own. TMDB's streaming-service data comes from JustWatch, and TMDB requires JustWatch to be credited wherever that data is shown. It is shown in two places: the lists by streaming service (on Discover, as a home row, and behind the tiles of a Nuvio collection, which carry the services' logos as TMDB supplies them), and the "Streaming on …" line of a details page. The credit ("Streaming availability data: JustWatch.") is in the addon's description and on the configure page beside TMDB's, and the details line ends with "source: JustWatch". The data says where a title can be watched; it is never used as evidence of a Tamil dub. |
| Limits | No daily quota; TMDB answers too many requests with 429, and the client waits and retries. A server with many users can set `REQUIRE_USER_KEYS=true`, so that each user's requests go out under their own key (README, "Running it for other people"). |

## Wikipedia (English) and Wikidata

| | |
|---|---|
| Requests | Wikipedia's REST API (`page/html`, `page/summary`) and the Wikidata Query Service. Wikidata turns a TMDB id (P4947 for films, P4983 for series) into an article name and gives films linked by "based on" (P144). At each update it is also asked for the IMDb ids (P345) of the stored films TMDB has none for, a few hundred films to a request (`src/tmdb/imdb-ids.js`). |
| Read for | Two facts, besides those ids. Does the article state a Tamil dub (`src/language/wiki-dub.js`)? Is the film a remake, or was it remade, and as which film (`src/language/remake-check.js`, `src/language/remake-links.js`)? |
| Kept | No article text. `dub_detections.signals` holds the yes/no result and the date read. `remake_links` holds pairs of TMDB ids with each film's title, year and language. An IMDb id from Wikidata is in `titles.imdb_id`, with `wikidata` in `titles.imdb_source`. |
| Shown | "Tamil dub: confirmed by Wikipedia" and "Remake of …" / "Remade as …" lines on details pages |
| Terms | Wikipedia text is CC BY-SA 4.0; none of it is stored or shown. Wikidata's data is CC0. |
| Etiquette | Wikimedia asks automated clients to say who runs them. Set `WIKIMEDIA_CONTACT` in `.env` to a web address or email address of yours: it is sent to Wikimedia only, in the User-Agent (`src/language/wikimedia-agent.js`). A client that names itself is allowed about 200 requests a minute; one that doesn't, about 10. |
| Pace | The daily run reads about 100 articles, a few seconds apart. Reads for people opening titles go one at a time, and stop for 10 minutes after Wikipedia answers "slow down" (429). A daily run stops after three "slow down" answers in a row, and the remake lookups also after five failed checks in a row (Wikimedia out of reach), in the remake job and in the dub run alike; the rest wait for the next run. |

## The list of Tamil dubs

| | |
|---|---|
| Source | [Tamil-dubbed-Movies-and-TV-shows-database](https://github.com/Tetrax-10/Tamil-dubbed-Movies-and-TV-shows-database) by Tetrax-10, one JSON file read from GitHub (`raw.githubusercontent.com`) |
| Requests | The whole file (about 300 KB) once a dub run. No key, and nothing about your server or its users is sent. |
| Read for | Which titles have Tamil audio (`src/language/dub-list.js`). Each is looked up on TMDB once, to find its id and whether it is a film or a series. |
| Where it comes from | Its author makes it from the names of releases on isaiDub, a site that shares films without permission. Seetiyo never contacts that site. The list holds names, years and IMDb ids: no films and no links. |
| Kept | The IMDb ids, each with its TMDB id (one row in `app_settings`), and a yes/no in `dub_detections.signals` |
| Shown | "Tamil dub: named in a public list of Tamil dubs" on details pages, and a credit in the footer of every page |
| Terms | MIT licence, copyright Tetrax-10 |

## AniLumi

| | |
|---|---|
| Source | [indian-anime-dubs](https://github.com/lariyaharsh88/indian-anime-dubs) by AniLumi, one JSON file read from GitHub (`raw.githubusercontent.com`) |
| Requests | The whole file once a dub run. No key, and nothing about your server or its users is sent. |
| Read for | Which anime have an official Tamil dub (`src/language/stated-dubs.js`). Each is searched on TMDB until it is found. |
| Kept | AniLumi's name for each anime with its TMDB id (one row in `app_settings`), and the source's name in `dub_detections.signals` |
| Shown | "Tamil dub: stated by AniLumi" on details pages, and a credit with a link in the footer of every page |
| Terms | CC BY 4.0: credit "AniLumi (anilumi.in)" with a link to https://anilumi.in/hindi-dub |

## Titles checked by hand

| | |
|---|---|
| Source | `src/language/checked-dubs.json`: TMDB ids, each with who states the dub (or that there is none) and a link to the page. Most come from [DubDB](https://dubdb.fandom.com). |
| Requests | None: the file is part of Seetiyo, and none of these pages is read by it. |
| Shown | "Tamil dub: stated by DubDB" (or whoever states it) on details pages, and a credit to DubDB in the footer of every page |
| Terms | Only the fact that a dub exists is kept, with its link. DubDB's and Wikipedia's text is CC BY-SA; none of it is stored or shown. |

## Censor certificates (censor-board-cuts)

| | |
|---|---|
| Source | `src/language/censor-dubs.json`: TMDB ids of Indian films with the number of their Tamil certificate. Made with `scripts/censor-dubs.mjs` from the certificates of India's Central Board of Film Certification that [censor-board-cuts](https://github.com/diagram-chasing/censor-board-cuts) (CBFC Watch) collects. |
| Requests | None: the file is part of Seetiyo. The script reads a copy of the certificates you download yourself. |
| Shown | "Tamil dub: stated by India’s film censor board" on details pages, and a credit with a link in the footer of every page |
| Terms | [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/): credit the source, and share a database made from it under the same licence. So `censor-dubs.json` is under the ODbL, not under Seetiyo's MIT licence. |

## Streaming Availability API (Movie of the Night)

| | |
|---|---|
| Requests | `GET /shows/search/filters`, the Indian films and series on the services by language, `STREAMING_AUDIO_PAGES` pages a dub run (10); and `GET /shows/{type}/{TMDB id}?country=in` for up to `STREAMING_AUDIO_PER_RUN` titles (20), each again after 90 days. Nothing about your server's users is sent. |
| Read for | Which Indian films and series, and which titles that rest on the estimate alone, have Tamil audio on a streaming service in India (`src/language/streaming-audio.js`) |
| Kept | In `dub_detections.signals`: the name of the service with Tamil audio, or that it streams without it, and the date. In `app_settings`: how far the pages were read. Nothing else of the answers. |
| Shown | "Tamil dub: Tamil audio on JioHotstar in India" on details pages, "Tamil audio on JioHotstar" on the page of new releases (`/new`), and "Tamil audio on JioHotstar in India." on a title's page of "Dub check" (`/dub-check`). Pages for people only: the answers are never given as data |
| Terms | [Terms](https://developers.movieofthenight.com/terms-and-conditions) as of 2026-12-07: use in applications and storing are allowed, commercial use too. **Not allowed:** training or improving models with the data, and publishing or passing it on as data. The key must stay private. |
| Attribution | "Streaming availability information … is provided by Streaming Availability API by Movie of the Night", with a link to https://www.movieofthenight.com/about/api: in the footer of every page |
| Limits | 1,000 requests a month on the smallest plan. A used-up month ends the step for that run, and the update is reported partly done. |

## MDBList

| | |
|---|---|
| Requests | The entries of a list a user added on the configure page, with that user's key (`src/mdblist/`) |
| Kept | Nothing in the database. List pages are held in memory for 30 minutes, apart for each key, so a private list is never served to someone else. |
| Shown | The list as a home row. A title already in the database is shown with our own data; any other with the name and poster MDBList gives. |
| Ratings | The server sends none. Nuvio shows MDBList ratings itself, from the IMDb id. |
| Terms | The free tier allows about 1,000 requests a day for each key. Because every user brings their own key, one user's use never spends another's allowance. |

## IndexNow

| | |
|---|---|
| Requests | `POST https://api.indexnow.org/indexnow`, twice a day at most, and only from a server with `SEARCH_INDEXING=on` and an `https` `PUBLIC_URL` (`src/api/search-engines.js`). One message is passed on to every search engine that takes part. When that address is too busy (429), the same message goes to `https://searchadvisor.naver.com/indexnow`, then to `https://indexnow.yep.com/indexnow`. |
| Sent | The server's address, its key, and the addresses of the public pages that changed. Nothing about its users, and none of their links. |
| Kept | In `app_settings`: the key, and what the search engines were last told (the TMDB ids of the dubs with a page, a short mark for each other page, and the day each page last changed) |
| Terms | [The protocol](https://www.indexnow.org/documentation) as of 2026-12-31: only pages just added, changed or removed, at most 10,000 in a message, and no repeats without a change |

## Not used

Looked at earlier and left out. Each would need its terms checked first.

| Service | Why not |
|---|---|
| IMDb | No scraping, and its free datasets may not be republished. IMDb ids (from TMDB) are stored as identifiers only. |
| TheTVDB, Fanart.tv | Permission to use the API is separate from permission to show the images. |
| Digit | Its terms forbid automated reading, and it mixes audio languages with subtitles. |
| TVmaze | Data is CC BY-SA (share-alike); its language field says nothing about Tamil dubs. |
| Watchmode, JustWatch | "Where to watch" data: non-commercial plans or partner contracts. Being available somewhere is not evidence of Tamil audio. |
