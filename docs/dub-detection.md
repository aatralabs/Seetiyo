# Automatic Tamil dub detection

The Tamil Dubbed rows fill themselves. Nobody has to maintain a list.

## Why it estimates instead of looking dubs up

No official source lists which films have a Tamil audio track:

- TMDB, IMDb and Wikidata record only a film's original language. When tested on 7 well-known Tamil dubs, Wikidata had none of them.
- JustWatch has audio data, but only through paid partner feeds.
- Streaming services publish no API.

So the detector goes by evidence first and estimates last. A title counts as a Tamil dub on the first of these that says so:

1. **The owner's correction** on the owner page (see "Rules that always apply").
2. **The public list of Tamil dubs** (see "The list of Tamil dubs" below).
3. **Tamil audio on a streaming service in India** (see "Audio on streaming services"; only with a key for it).
4. **A named source** that states the dub: AniLumi's list of official anime dubs, a certificate of India's film censor board, or one of the titles checked one by one (see "Named sources").
5. **Its Wikipedia article** stating a Tamil dub (see "Wikipedia").
6. **A Tamil sign of its own on TMDB:** a Tamil release, Tamil among a series' spoken languages, or a Tamil description.
7. **The estimate**, only when nothing above says so and the estimate alone reaches the level in use: 0.9 by default (see "Choosing how strict it is").

One exception: cartoons, anime and kids' shows, and Indian series. No source covers all of them: the list names few, their Wikipedia articles rarely say, and the named sources know the anime and a part of the rest. Asking 0.9 of the estimate there would drop the shows Tamil families watch most, so for them the estimate keeps the model's own levels (0.55 for series and 0.65 for films by default). Their details page still says "estimated, not confirmed", and the person running the server can correct any of them on the owner page.

A Tamil title on TMDB is not enough on its own: people translate the titles of films that were never dubbed (Barbie, Breaking Bad and The Office have Tamil titles on TMDB). It stays one of the estimate's clues.

Why this order (measured 2026-12-22): on the live library, for titles from abroad that the list covers well, the list named 84 of the 85 with a Tamil description on TMDB, but only 76% of those the estimate put at 0.8 or more. On Indian films, which the list hardly covers, every one with a Tamil release on TMDB (11 of 11) was confirmed by Wikipedia or the list. On the hand-labelled titles (below), these rules were right about every title they showed (10 of 10 films and 13 of 13 series at the default level); the list and Wikipedia find most of the rest.

The estimate looks at what TMDB does record about a film:

- how big the release was (votes, box office, number of countries);
- how widely it was localised (number of translations, other Indian-language releases in India);
- whether anyone recorded a Tamil title, translation, alternative title or release for it;
- its genre (action, fantasy and animation are dubbed often; small dramas rarely).

Series get their own model. TMDB has no release dates or box office for TV, and almost no Tamil translations (even Doraemon has none), so the series model looks at:

- who made the show: originals from Netflix, Prime Video, Disney+ and JioHotstar, the Indian streaming services, and kids' channels like Cartoon Network and Pogo are the shows usually dubbed into Tamil;
- its genre (action, sci-fi, animation and kids' shows are dubbed often; sitcoms and dramas from US and UK TV channels rarely);
- whether it is Indian, anime, or from after 2019, when Indian streaming services started dubbing widely;
- an Indian age rating, and Tamil in its spoken languages or titles.

Reality, talk and news shows are never treated as dubs: they get Tamil editions of their own (Bigg Boss Tamil), not dubs.

Indian TV daily soaps are not treated as dubs either (Anupamaa, Kyunki Saas Bhi Kabhi Bahu Thi). A series counts as a daily soap when TMDB tags it Soap, or when it has 100 or more episodes and only drama, family, romance or comedy genres. Streaming series have tens of episodes, and kids', fantasy and action serials (Shaktimaan, Shaka Laka Boom Boom, C.I.D.) are not affected. One known casualty: the 2013 Mahabharat, which was dubbed but looks like a soap to this rule.

## How it runs

The server's built-in scheduler runs detection once a day, at 00:00 UTC (`DUB_INTERVAL_HOURS` runs it every so many hours instead). Each run:

1. Finds candidates on TMDB:
   - films: popular and recent Telugu, Kannada, Malayalam and Hindi films, and foreign films released in Indian cinemas or with big box office;
   - series: Indian-language series, Netflix, Prime Video, Disney+ and Disney+ Hotstar originals, well-known anime and kids' shows. A series needs at least 10 TMDB votes first, because there is too little data on a show nobody has rated yet. It is picked up on a later run once it has votes.
2. Scores up to `DUB_DETECT_MAX_CHECKS` films (default 250) and `DUB_DETECT_MAX_SERIES_CHECKS` series (default 150; 0 turns series off) that it hasn't checked in the last `DUB_RECHECK_DAYS` days. Each score is saved in `dub_detections`.
3. Scores again the titles checked more than 150 days ago that no search brought back, oldest first. TMDB's terms allow keeping its data for six months, so a score still older than 175 days is deleted (see "Six months" in docs/provider-register.md).
4. Adds likely dubs to the catalog and regenerates the rows.
5. Reads the English Wikipedia articles of up to `DUB_WIKIPEDIA_PER_RUN` checked titles (default 100), Indian titles first. See "Wikipedia" below.

When five checks in a row fail (TMDB out of reach, or the database refusing writes), the run stops checking and the rest wait for the next run; so does finding candidates after five TMDB lists in a row fail, and the remake checks it makes (for new films and for stored ones never checked) after five failed checks in a row. A run in which no check succeeded, or that could read no TMDB list and checked nothing, counts as failed; one in which some lists, checks or remake checks failed, or a list was read only in part (a later page failed), counts as partly done, saying how many.

New releases are picked up automatically, and scores are refreshed as TMDB data improves. A foreign title that someone opens for the first time (found through search, an MDBList list, or the app's recommendations and cast pages) is scored right away instead of waiting for a run to discover it, and an Indian title's Wikipedia article is read at the same time. The details page waits less than half a second for the answer; a slower check finishes in the background, and the dub line shows the next time (`DUB_ON_OPEN=off` turns all of this off). These Wikipedia reads go one at a time, 1.5 seconds apart (`WIKIPEDIA_OPEN_GAP_MS`), however many people open new titles at once; when more than three are waiting, or for 10 minutes after Wikipedia answers "slow down", the read is skipped and left to the daily run. You can also run it by hand with `npm run worker dubs`.

## Choosing how strict it is

Set `DUB_DETECTION_LEVEL`. It decides only how sure the estimate alone must be: a title with evidence (the list, Wikipedia, a Tamil sign on TMDB, or the owner) is shown at every level.

| Level | The estimate alone must reach | For cartoons, anime, kids' shows and Indian series |
|---|---|---|
| `strict` | 0.95 | the model's strict level (0.8 films, 0.7 series) |
| `balanced` (default) | 0.9 | the model's balanced level (0.65 films, 0.55 series) |
| `more` | 0.8 | the model's more level (0.5) |
| `off` | no dubs shown | no dubs shown |

In scores: the list gives 0.98, Wikipedia 0.97 and a Tamil sign on TMDB 0.96, all above every level. The same cut-off applies to films and series.

The models also have levels of their own (0.5 to 0.8 in `src/language/dub-model.json` and `dub-model-tv.json`). Those decide which titles are worth checking further (their Wikipedia article, their remakes) and kept in the library, not what is shown. On the hand-labelled titles the estimate is right about 97% of the time for films and 94% for series at the models' own default level, in leave-one-out tests. The labelled sets have many clear-cut cases, so expect lower accuracy in practice; that is why the estimate alone needs 0.9.

Known gaps for series: shows from outside India and the US with few signals (Money Heist scores low; the list names it), and some new streaming originals from abroad that were never dubbed.

## Rules that always apply

- A Tamil original is never shown as a dub.
- A film that was remade in Tamil is never shown as a dub. Pokiri was remade as Pokkiri, and 3 Idiots as Nanban, so neither was released dubbed. See "Tamil remakes" below.
- No title is shown as a dub before its release date.
- An adult (erotic) title is never shown as a dub. TMDB's adult flag marks only pornographic titles, so the check (src/language/adult.js) also uses the network (adult-only services such as ULLU), TMDB keywords (softcore, erotica, pink film), words in the description ("erotic", "softcore", "sensual", "steamy") or title ("Emmanuelle"), and the US NC-17 rating. Measured on 1,413 films from erotic MDBList lists, it catches about 45% (the rest have nothing on TMDB that marks them) and hid 3 of 591 normal films, all with adult content. Words common in mainstream descriptions ("sex", "sexy", "playboy") and keywords TMDB puts on mainstream shows ("seduction", "erotic thriller") are not used. Mastram is caught by its description, Charmsukh by its network, Gandii Baat by its keywords. The same check powers the configure page's "Hide adult titles" preference.
- A title the detector gets wrong is best fixed by improving the detector (its rules, signals or labelled examples), so that the fix covers similar titles too. For a single title, the person running the server can say on the owner page (Titles) that it is a dub or is not. That outranks everything else, survives every update, and can be taken back. Its details page then says "Tamil dub: confirmed by hand."

## The list of Tamil dubs

For a series from abroad, TMDB says only what kind of show it is, and that says little: the series model took nearly every recent streaming original for a dub. The film model is mostly right about the films it shows, but only a few hundred from abroad were ever checked. So the run also reads [Tamil-dubbed-Movies-and-TV-shows-database](https://github.com/Tetrax-10/Tamil-dubbed-Movies-and-TV-shows-database) by Tetrax-10 (MIT licence), about 4,200 films and series with their IMDb ids.

- **A title it names** scores at least 0.98, above every level's cut-off.
- **Added to the catalog** are all its series, and the films people know: with at least 500 TMDB votes, or 50 for a film of this year or the last. Its other films count as dubs too once someone opens them.
- **A series from abroad it does not name** is shown only with a Tamil sign of its own: a Tamil title, description or spoken language on TMDB, or a dub stated on Wikipedia.
- **Indian series, anime, cartoons and kids' shows** keep the model's estimate when it does not name them, because it hardly covers them.
- **Films** it does not name keep the model's estimate too: it lacks a good many that were dubbed.

**Where the list comes from:** its author makes it from the names of releases on isaiDub, a site that shares films without permission. Seetiyo reads only the list on GitHub, never that site. The list holds names, years and IMDb ids: no films and no links. It is not complete, and a few of its dubs may not be official.

The list does not say which titles are series, so each id is looked up on TMDB once, `DUB_LIST_LOOKUPS` a run (default 1,000). Until all of it has been looked up, it rules nothing out. The checks of its films and series come on top of those of step 2, up to the same numbers a run, so a new server takes them in over a week or so (raise `DUB_LIST_LOOKUPS`, `DUB_DETECT_MAX_CHECKS` and `DUB_DETECT_MAX_SERIES_CHECKS` for one run to have them at once). If it can't be read, or has lost more than half its titles, the last one read stays in use and the run is marked partly done. `DUB_LIST=off` turns it off, and the model's estimate decides again.

Measured on a live database on 2026-12-21: of 103 live-action series from abroad shown as dubs, the list named 41. With it, 61 went (Dark, Black Mirror, Severance), one stayed on a Tamil sign of its own, and 260 the model had missed or never checked came in. Of 125 films from abroad shown, it named 104; it brings in about 1,900 more.

## Named sources

The list above hardly covers anime, cartoons and Indian films and series. For those there are three more sources (`src/language/stated-dubs.js`). A title they state scores at least 0.975, and its details page names who says so ("Tamil dub: stated by AniLumi").

- **AniLumi's list of official anime dubs** ([indian-anime-dubs](https://github.com/lariyaharsh88/indian-anime-dubs), CC BY 4.0, credit [AniLumi (anilumi.in)](https://anilumi.in/hindi-dub)), about 105 anime with the platform that has each Tamil dub. It is read at every dub run. It gives names, not TMDB ids, so each anime is searched on TMDB until it is found. Only a certain match counts: exactly the same name, and the only such anime or by far the better known. A row whose dub is only of another series than the one it is named after is left out.
- **Titles checked one by one** (`src/language/checked-dubs.json`), each with who states the dub and a link to it: the streaming services' own pages and announcements, [DubDB](https://dubdb.fandom.com) (a wiki of dubs), Wikipedia's list of what Chutti TV, a channel in Tamil only, has shown, Tamil Wikipedia's articles on dubbed films, and a few more. The file is changed by hand only, so an edit on a wiki never reaches anyone's home screen by itself.
- **Censor certificates** (`src/language/censor-dubs.json`): the Telugu, Malayalam, Kannada and Hindi films that India's film censor board certified in Tamil too, about 350, each with the number of its Tamil certificate. The board certifies each language version of a film on its own, for cinemas, television and discs, so this also finds dubs that no streaming service has.

The certificates come from [censor-board-cuts](https://github.com/diagram-chasing/censor-board-cuts) (Open Database License), nearly complete up to June 2025 and with some later ones. They have names, not ids, and film names repeat, so `scripts/censor-dubs.mjs` takes only a sure match (`scripts/lib/censor-match.mjs`): the same name and length as the film, a certificate of the same length in the film's own language from the year it came out, and no Tamil film of that name. Without a certificate in its own language, the length must agree within three minutes and no other Indian film may have the name. The script is run by hand; the server reads only the small file it makes. That file is under the Open Database License, not under Seetiyo's own licence.

The checked file can also say that a title has **no** Tamil audio (`"dub": false`). That is used only for a streaming service's own shows, when its page in India lists the audio languages and Tamil is not one of them (BoJack Horseman, Castlevania). It outweighs the estimate, never evidence.

A title no source names keeps its estimate: being absent from them proves nothing. To add a title, add a line with a link that states the dub. `DUB_LIST=off` turns these off together with the public list.

## Audio on streaming services

The [Streaming Availability API](https://www.movieofthenight.com/about/api) by Movie of the Night lists the audio languages of a title on each streaming service, by country and TMDB id. With a key of your own in `STREAMING_AVAILABILITY_KEY` ([get one](https://developers.movieofthenight.com)), each dub run asks it in two ways (`src/language/streaming-audio.js`). Without a key nothing is asked.

- **Looking for dubs:** it reads the Telugu, Malayalam, Hindi and Kannada films and series on the services, 20 to a page, `STREAMING_AUDIO_PAGES` pages a run (10). The first four are the films popular this month in each language, where new dubs show up. The rest go on through all of them, best known first, from where the last run stopped: two pages of films to each page of series, up to 1,200 films and 400 series of a language before it starts again. A title with Tamil audio is checked and added like one the public list names; daily soaps and unscripted shows stay out all the same.
- **Checking the estimate:** it asks about titles that only the estimate calls a dub, one by one: `STREAMING_AUDIO_PER_RUN` of them (20), those never asked about first, and each again after 90 days.

Together that is about 930 requests a month; the smallest plan allows 1,000.

What the answers mean:

- **Tamil audio found** is evidence. The title scores at least 0.975, and its details page says where: "Tamil dub: Tamil audio on JioHotstar in India." It stays a dub if it leaves the service later.
- **None found** proves little. Measured on 2026-12-22 with titles known to have a Tamil dub: of 97 that stream in India, 28 have no Tamil audio there, mostly cartoons and films dubbed for TV or cinemas. So those, and Indian series, keep their estimate.
- **Anime series are the exception.** Their Tamil dubs are made for the streaming services, and the API had the Tamil audio of all 25 dubbed anime tried. One that streams in India without it, and that no other source names, is not shown as a dub.

The API's terms forbid training models with its data: never use these signals, or labels made from them, for the dub models. They forbid passing the data on too, so its answers don't belong in `checked-dubs.json`.

## Tamil remakes

Tamil cinema remakes many Telugu, Hindi, Malayalam and Kannada hits. A remade film has every signal the model looks for, but it was almost never released dubbed. TMDB has no "remake of" link, so the detector checks in two steps. It does this only for Indian-language films that would otherwise be shown:

1. On TMDB, it looks for Tamil films released later that credit the film's director or writer for the story ("Original Story", "Story", "Novel"). That credit marks a remake, but not which film was remade.
2. On Wikipedia, it checks whether that Tamil film's intro says it is a remake of this film ("It is a remake of the 2006 Telugu film Pokiri"). Wikidata maps the TMDB id to the article.

On 14 well-known films it made no wrong matches. It found 7 of 9 known remakes; it misses a remake when the Wikipedia intro doesn't mention it or spells the title differently. Films stored before the check existed are checked in batches of `DUB_REMAKE_BACKFILL` per run (default 100). If Wikipedia can't be reached, the film is checked again on a later run. `DUB_REMAKE_CHECK=off` turns the check off. Only the yes/no result is kept (docs/provider-register.md).

## Wikipedia

Wikipedia often states a dub outright for Indian films: "It was released in Telugu along with dubbed versions in Tamil, Malayalam and Hindi", "The Tamil dubbed version was released on 15 October". Each run reads the articles of a batch of checked titles (Wikidata maps the TMDB id to the article) and looks for such a sentence (src/language/wiki-dub.js). A title whose article states a Tamil dub scores at least 0.97, above every level's cut-off, and is added to the catalog if it wasn't there. An article that says nothing changes nothing: Hollywood articles rarely mention Tamil even for films that were dubbed, so silence is no evidence. Such articles are read again after 180 days; a stated dub is kept, also when the title's TMDB data is fetched again.

On the 76 hand-labelled films it found a Tamil dub for every dubbed Indian film (21 of 21) and for 1 of 19 dubbed Hollywood films, and for none of the films labelled "not dubbed" except Manjummel Boys, whose article does say it streams dubbed in Tamil. On a live database (2026-12-07) it matched 52 of the 80 highest-scoring Indian films, and 10 of 25 randomly picked Indian films scoring 0.2 to 0.5, below every cut-off: Mahanati (released in Tamil as Nadigaiyar Thilagam), Rebel (Veerabali), Radhe Shyam, Pailwaan, Manam and others, all real Tamil dubs the model had missed. Sentences about remakes ("the Tamil version Papanasam"), the soundtrack, Tamil Nadu and the reference list don't count. A Tamil remake (above) is never shown as a dub, whatever its article says. `DUB_WIKIPEDIA=off` turns the check off. Only the yes/no result is kept.

## How sure a dub is

The owner page (`/owner`, What changed) lists each day's dubs that came and went with the reason for each: Wikipedia, the list, or the estimate with the clues that lifted it most. Under Titles you can open any title in the library to see why it is shown as a dub, or not. The changes are written down after each dub run (`dub_changes`, kept 90 days; src/language/dub-changes.js).

A title shown as a dub says what it rests on, the strongest evidence first, in a line under its description on the details page:

- "Tamil dub: confirmed by hand." The person running the server said so on the owner page.
- "Tamil dub: named in a public list of Tamil dubs." See "The list of Tamil dubs" above.
- "Tamil dub: Tamil audio on JioHotstar in India." See "Audio on streaming services" above.
- "Tamil dub: stated by India’s film censor board." (or AniLumi, DubDB, Netflix and others) See "Named sources" above.
- "Tamil dub: confirmed by Wikipedia." The article states it.
- "Tamil dub: a Tamil release on TMDB." Or "Tamil among its languages on TMDB", or "a Tamil description on TMDB".
- "Tamil dub: estimated, 92% likely, not confirmed." Nothing above says so; the estimate alone reaches the level in use.

## Improving the model

The models are small logistic regressions; their weights are in `src/language/dub-model.json` (films) and `src/language/dub-model-tv.json` (series). To improve one:

1. Add or correct titles in `scripts/dub-eval/labels.json` (films) or `scripts/dub-eval/labels-tv.json` (series).
2. Run `npm run dubs:fetch` to get their signals from TMDB (`npm run dubs:fetch -- --tv` for series). The signals are TMDB data, so they stay on your computer (`scripts/dub-eval/signals*.json`, which git ignores): fetch them again each time you train, and delete them when you are done, since TMDB allows keeping its data for six months at most.
3. Run `npm run dubs:train` to see the accuracy, then `npm run dubs:train -- --write` to save the new weights (add `--tv` for series).

Stored detections are rescored automatically with the new model on the next run, without new TMDB requests.
