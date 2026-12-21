# Contributing

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

**Never paste an install link** (anything with `/u1.` or `/s1.` in it) or an edit code in an issue,
a pull request or a screenshot. A link works like a password: anyone with it can use Seetiyo with
its owner's keys. A security problem goes to the repository's **Security** tab instead
([SECURITY.md](SECURITY.md)).

## Running it

You need Node 22.19 or newer and Docker (for PostgreSQL).

```bash
npm ci
docker compose up -d          # the database alone, on localhost:5432
cp .env.example .env          # set TMDB_API_KEY
npm run dev                   # http://localhost:3000/configure
```

## Before a pull request

```bash
npm run lint
npm test                      # builds and empties its own database, seetiyo_test
```

Every change comes with tests: the suite runs against a real PostgreSQL, and a pull request is
checked by the Test workflow the same way.

- **The database:** change `src/db/schema.js`, then `npm run db:generate -- --name <what_it_does>`,
  and commit the SQL it writes in `drizzle/`. Every table keeps row-level security
  (`.enableRLS()`; a test checks). Removing a column the running code uses takes two releases:
  first code that no longer uses it, then the migration that drops it.
- **Settings:** a new one goes in `.env.example`, with what it does and its default.
- **Words people read** (pages, row names, descriptions) are plain English, and short.

## What Seetiyo will not do

- **No streams, torrents or links to them.** Seetiyo lists titles; it never plays them or says
  where to get them other than the streaming services that have them. Its server never contacts a
  piracy site and never scrapes a streaming service. Tamil dubs are found from TMDB data,
  Wikipedia and one public list on GitHub; [docs/dub-detection.md](docs/dub-detection.md) says
  where that list comes from.
- **No paid services.** Anyone can run it at no cost, on free data (TMDB's free API is for
  non-commercial use: [docs/provider-register.md](docs/provider-register.md)).
- **The home rows and ids stay.** Apps remember rows by the addon's id and each row's id, so
  renaming one reorders or loses it on everyone's home screen. New content comes as Discover
  lists and Nuvio collections, not new default rows.

## Licence

By contributing you agree that your work is published under the [MIT licence](LICENSE).
