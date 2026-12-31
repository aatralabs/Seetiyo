<h1 align="center">Seetiyo</h1>

<p align="center"><em>Named after the seeti, the whistle that goes up in a theatre when the hero walks in.</em></p>

<p align="center">
  <a href="https://seetiyo.aatralabs.workers.dev/"><img src="public/brand/share.jpg" alt="Seetiyo: cinema, right on your home screen. New releases, dubs and your favourite stars, as rows in Nuvio and Stremio." width="840"></a>
</p>

<p align="center">
  <a href="https://seetiyo.aatralabs.workers.dev/configure"><strong>Set it up</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#self-hosting-with-docker">Run your own</a> ·
  <a href="https://seetiyo.aatralabs.workers.dev/help">Help</a> ·
  <a href="https://seetiyo.aatralabs.workers.dev/status">Is it working?</a>
</p>

A Tamil-first catalog addon for [Nuvio](https://nuvio.tv/) and Stremio. It gives you home-screen rows for Tamil movies and series (latest, trending, popular, top rated, genres, classics, animation), Tamil-dubbed films and English favourites, plus search. Search finds any film or series, in any language: after Seetiyo's own results (Tamil titles first), it adds what TMDB knows. A foreign title opened for the first time is checked for a Tamil dub right away.

The whole Tamil library can be browsed too. On the app's Discover screen, pick Tamil movies or series by genre, by year or by streaming service, the films of an actor, a director or a music director, the Pongal, Tamil New Year and Diwali releases, or the films of this week's birthday stars. On the configure page you can put any of those on your home screen as a row of its own: Rajinikanth, Ilaiyaraaja, Tamil on Netflix, Tamil Horror Movies, Tamil Movies of the 1990s.

The lists by streaming service (Netflix, Prime Video, JioHotstar, ZEE5, Sony LIV, Sun NXT, aha and the rest) have the newest arrival first, so "All services" is what is new on OTT. The page [New on Tamil OTT](https://seetiyo.aatralabs.workers.dev/new) shows the last 30 days to anyone, and every server has its own at `/new`. [Dub check](https://seetiyo.aatralabs.workers.dev/dub-check) looks up any film or series and says whether it has a Tamil dub, and how it knows. It also lists the dubs by language: [Hollywood films](https://seetiyo.aatralabs.workers.dev/dub-check/english-films), [Korean dramas](https://seetiyo.aatralabs.workers.dev/dub-check/korean-series), [anime](https://seetiyo.aatralabs.workers.dev/dub-check/japanese-series) and others. A title's details page says where it streams: "Streaming on Netflix and Sun NXT. (India; source: JustWatch)". India by default; a server elsewhere sets `STREAMING_COUNTRY`.

In Nuvio the same lists come as **collections**: rows of tiles on the home screen, one tile for each streaming service, festival, star, director, music director, genre or decade, and one for the birthday stars. Turn them on, change their tiles or make your own on the Collections page (all are off until you turn them on); then copy them there and paste them into Nuvio once. See [Collections](docs/configure.md#collections-nuvio).

It's a **catalog addon**: it lists and describes titles. It doesn't provide video streams.

**Coming next:** Telugu, Malayalam, Kannada and Hindi. Links made today keep working, with their rows as they are.

> This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. Streaming availability data: JustWatch.

**Try it now:** open [seetiyo.aatralabs.workers.dev/configure](https://seetiyo.aatralabs.workers.dev/configure), make your link, and install it in Nuvio or Stremio. You need no account. Or [run your own](#self-hosting-with-docker).

## Install

1. Open the setup page on your phone or computer: [the public server's](https://seetiyo.aatralabs.workers.dev/configure), or `/configure` on your own server (`http://<server>:3000/configure`).
2. Say who is watching: everyone, or a child of an age you pick. With everyone, adult titles are hidden unless you turn that off.
   For a child, the **Kids** starting point does it for you: that link shows only titles certified U or U/A 7+, and no horror. Install it in the child's Nuvio profile. See [A child's profile](docs/configure.md#a-childs-profile).
3. The page opens at **Quick setup** with the **Recommended** starting point picked: keep it or pick another, and go on to step 5. Or choose **Build your own** and go step by step: rows, Discover lists and filters, keys. **Your home screen** shows your rows with their posters as your app will: beside the setup on a wide screen, behind **See it** on others.
4. In **Build your own**:
   - **Rows**: take rows off, add them back, rename them and drag them into order. Add a row for an actor, director, music director, streaming service, festival, genre or decade if you like.
   - **Discover & filters**: the lists on the app's Discover screen, unreleased titles, films still only in cinemas, a minimum rating, a first year, and search.
   - **Keys**, if you have them: your free TMDB key from themoviedb.org → Settings → API (the **API Key** or the **API Read Access Token**, either works). The setup page says whether the server needs one. On the public server it's optional, but recommended: your searches and details pages then use your own key, and keep working even if the server's key has trouble. A free MDBList key lets you search MDBList lists and add any of them as a row. For ratings, turn on Nuvio's own MDBList Ratings setting.
5. Press **Create my install link**, then **Install in Nuvio** or **Install in Stremio**. Or copy the link: in Nuvio, go to Settings → Content & Discovery → Addons, paste it into **Addon URL** and press **Install Addon** (on a TV, use the Addons screen's **Manage from phone**); in Stremio, paste it into the search box on the Addons screen. Keep the **edit code** the page shows, five everyday words: with it you change your settings later, and the apps get the change without a new link.
6. Optional, in Nuvio: on the **Collections** page, turn on and import collections, rows of tiles for streaming services, festivals and birthdays, stars, genres and decades. See [Collections](docs/configure.md#collections-nuvio).

Every server has a help page at `/help`, and a status page at `/status` that says whether Seetiyo is working there.

Your settings are saved on the server for your link alone, your keys encrypted; or, if you prefer, kept only in the link, and the server keeps nothing about you. Treat the link like a password. More detail: [docs/configure.md](docs/configure.md).

## Recommended Nuvio settings

Nuvio keeps these settings **separately for each profile**, so set them on every profile that uses Seetiyo (a parent's profile too).

- **Ratings:** turn on Nuvio's **MDBList Ratings** with your own free MDBList key. Nuvio then shows IMDb, Rotten Tomatoes, Letterboxd and other ratings on Seetiyo titles. Optional: **Show on hero** puts them on the big banner at the top of home.
- **TMDB Enrichment** (Settings → Services → TMDB Enrichment): turn it on. A key is optional. It adds Production, Collection and More Like This, which only Nuvio can show.
  - Turn its **Details** module **off**: Seetiyo's own details then show, with the Indian age certificate (U, UA, A) and "India" / "Tamil" instead of "IN" / "TA".
  - If long series open slowly, turn **Episodes** and **Season posters** off: with them on, Nuvio asks TMDB about every season before it shows the page. Seetiyo sends the episodes already; only their running times and the season pictures go.
  - If every title opens slowly, your internet provider may block TMDB (Jio does), and Nuvio then waits 5 seconds or more for each one. Set the device's DNS to 1.1.1.1 (on Android: Private DNS, `one.one.one.one`).
  - Optional: turn **Artwork** off to keep Seetiyo's title logos, which prefer the Tamil logo for Tamil films.
- **Sections** (Settings → Look → Detail Page): leave Cast, Trailers and Details visible.
- **Show catalog type:** turn it **off**. Seetiyo's rows and lists say whether they hold movies or series in their names ("Latest Tamil Movies", and inside a collection's tile "Tamil Movies on OTT · Netflix" and "Tamil Series on OTT · Netflix"), so with it on the type shows twice ("Latest Tamil Movies - Movies").
- **Row order:** Nuvio keeps its own order of rows and collections, and puts a row it has not seen before at the bottom. On a first install the rows come in the configure page's order, and collections imported afterwards go below them (a pinned one on top). To change the order later, drag the rows in Nuvio (on a phone or computer: Settings → Layout → Home Layout; on a TV: Addons → Reorder home catalogs). Newer Nuvio versions (Nuvio Desktop from 0.1.42, on phones from 1.1.0-beta.5) have a **Follow addons order** switch there, first under "Catalogs & Collections": turn it on, and the rows follow the configure page's order whenever you change it, while collections stay where they are. Without the switch (Nuvio 1.0.1 on phones), **Reset to Default** in Home Layout takes that order once; it also undoes rows hidden or renamed in Nuvio.

Without TMDB Enrichment the details page still has cast with photos, trailers, runtime, certificate, country and language from Seetiyo.

A film's details page also says what it remakes and what it was remade as ("Remake of Pokiri (2006, Telugu).", "Remade as Dhruva (2016, Telugu) and One (2017, Bengali)."), from Wikipedia and Wikidata. Films are looked up a batch a day after the dub run, Tamil films first, so a new install fills these in over a week or two.

## Self-hosting with Docker

You need Docker and a free TMDB API key.

```bash
git clone https://github.com/aatralabs/seetiyo.git && cd seetiyo
cp .env.example .env          # then set TMDB_API_KEY and WIKIMEDIA_CONTACT in .env
docker compose --profile app up -d --build
```

Open `http://<this computer's IP>:3000/configure`.

The server sets up its database and starts its first sync a minute later. The first rows (latest, popular, top rated) appear after about two minutes and most rows within ten; the Tamil-dubbed rows fill when the first dub detection run finishes, right after that sync. The rows are in place after about half an hour. The complete Tamil back catalogue (every film and series TMDB lists with a poster, about 4,800, for search and browsing) follows in batches of 1,000, newest years first, and is complete within about an hour. The log says what it is doing (`docker compose logs -f seetiyo-addon`). After that, the built-in scheduler keeps everything fresh: new titles at 00:00 and 12:00 UTC, Tamil dub detection at 00:00 UTC. Nothing else needs running.

- **Set `WIKIMEDIA_CONTACT`** to a web or email address of yours. Wikipedia and Wikidata allow a client that says who runs it about 200 requests a minute, and one that doesn't about 10, so without it the confirmed dubs and the remakes fill in very slowly.
- **Set `OWNER_CODE`** to a code of your own (12 characters or more) and open `/owner` with it: it checks your setup, shows each background job and its errors, and can start an update. `/status` is for everyone using your server: is it working, and does my link work here.
- **Phones and TVs on your network** use the computer's local IP. Run with Node, links made at `localhost` carry it by themselves; with Docker, open the setup page by that address, or set `PUBLIC_URL` to it. For access from outside, put the server behind a tunnel or reverse proxy and set `PUBLIC_URL`.
- **Running it for other people?** See the checklist below.
- **Back up the saved links** now and then (`npm run db:backup`): they are the one thing the server cannot fetch again. See [Backups](docs/configure.md#backups).
- **All settings** are listed with explanations in [.env.example](.env.example).

**If your internet provider blocks TMDB** (Jio does), the server cannot fill its rows: set the DNS of the computer, or of the router, to 1.1.1.1 before the first start.

### Running it for other people

- Decide whether people need a TMDB key of their own. By default they don't: the rows and most details pages come from the database, and the server's key fetches the rest (search beyond the database, a title nobody has opened yet). That is easiest for families. With `REQUIRE_USER_KEYS=true` each person brings their own free key and those requests go out under it, which suits a server with many users. Either way the server's own `TMDB_API_KEY` runs the background sync that fills the rows.
- Set `PUBLIC_URL` to the address people will use, and `TRUST_PROXY` to the number of proxies in front of the server (`true` for one). Without it every request seems to come from the proxy, and one busy user uses up everyone's rate limit.
- TMDB's free API is for non-commercial use. Read [docs/provider-register.md](docs/provider-register.md) before charging for anything.
- Run one server process. Most rate limits and the short-lived caches live in its memory; those guarding edit codes, new links and the owner page are kept in the database. A second process on the same database is safe (sync jobs take a database lock, so only one runs at a time) but each process counts the others separately.
- Watch the server from outside, so people can see when it is down: a free [Upptime](https://github.com/upptime/upptime) status page on GitHub works, and `STATUS_PAGE_URL` makes the addon point to it. See [An outside status page](docs/configure.md#an-outside-status-page).
- Titles people open are stored. Those nothing uses are removed again after `PRUNE_UNUSED_DAYS` (14), so the database stays small.
- TMDB's terms allow keeping its data for six months. Every day the server fetches again what is 150 days old and deletes what is still older than 175 days; the owner page shows the oldest. See [Six months](docs/provider-register.md).

## How Tamil dubs are found

No official source lists which films or series have Tamil audio, so Seetiyo goes by evidence first: a public list of titles with Tamil audio, with a key for it the audio languages on streaming services in India, other sources that state a dub (AniLumi's list of anime dubs, the certificates of India's film censor board, DubDB, the streaming services' own pages), Wikipedia articles that state a Tamil dub ("released along with dubbed versions in Tamil…"), and a Tamil release, spoken language or description on TMDB. Only when none of them says so does an estimate from TMDB data decide, and then only when it is at least 90% sure (`DUB_DETECTION_LEVEL` makes that stricter or looser). Details pages say what each dub rests on ("Tamil dub: named in a public list of Tamil dubs", "stated by AniLumi", "Tamil audio on JioHotstar in India", "confirmed by Wikipedia", "a Tamil release on TMDB", or "estimated, 92% likely, not confirmed"). Details: [docs/dub-detection.md](docs/dub-detection.md).

## Development

Requires Node 22.19 or newer, and Docker for PostgreSQL. To send a change, read [CONTRIBUTING.md](CONTRIBUTING.md).

On start the server waits for the database (it says plainly if it can't reach it, for example when Docker isn't running), applies any new migrations, then serves. `npm run db:migrate` does the migration step alone.

```bash
npm install
docker compose up -d          # database only
cp .env.example .env          # set TMDB_API_KEY
npm run dev                   # API with the scheduler, on :3000
```

| Command | What it does |
|---|---|
| `npm test` | Test suite, against an isolated `seetiyo_test` database |
| `npm run lint` | ESLint |
| `npm run worker <task>` | Run one sync task by hand (`all`, `library`, `dubs`, `catalogs`, …) |
| `npm run db:status` | Database health: counts, gaps, rows per catalog, last runs |
| `npm run db:backup` / `db:restore` | Back up the saved links and the link secret, or put them back ([Backups](docs/configure.md#backups)) |
| `npm run db:generate` | New migration after editing `src/db/schema.js` |
| `npm run db:check` | Check the migrations agree with each other |
| `npm run dubs:fetch` / `dubs:train` | Refit the dub model (see docs/dub-detection.md) |

**Code map:**
- `src/api`: HTTP routes and the pages. `public/`: the pages' styles and scripts, the logo and icons.
- `src/catalog`: row definitions and ranking.
- `src/tmdb`: TMDB client and sync.
- `src/language`: Tamil language rules and automatic dub detection.
- `src/mdblist`: MDBList list rows.
- `src/worker`: sync tasks and the scheduler.
- `src/config`: install-link settings.
- `src/db`: database schema, connection, migrations and health checks. Declare a new table with `.enableRLS()`: a test checks that every table has row-level security.
- `src/server.js`: where a Node server starts. `src/cloudflare.js` starts the same app on Cloudflare Workers; Docker or Node is the way to run your own.
- `drizzle/`: SQL migrations. `0000_seetiyo.sql` builds the whole database; later changes come as new migrations (`npm run db:generate`).

## Security

Found a security problem? Please report it privately, not in a public issue: see [SECURITY.md](SECURITY.md).

## Licence

MIT: see [LICENSE](LICENSE). The film and series posters in the picture above belong to their owners. Data comes from TMDB, Wikipedia, Wikidata and MDBList under their own terms (the TMDB and JustWatch credits are in the addon's description and on the configure page; see [docs/provider-register.md](docs/provider-register.md)). The films certified in Tamil ([src/language/censor-dubs.json](src/language/censor-dubs.json)) are made from [censor-board-cuts](https://github.com/diagram-chasing/censor-board-cuts) and are under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). The words of edit codes are the EFF Short Wordlist 1 by the Electronic Frontier Foundation, under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/), with some words left out ([public/configure/words.js](public/configure/words.js)).
