# Automatic Tamil dub detection

The Tamil Dubbed rows fill themselves. Nobody has to maintain a list.

## Why it estimates instead of looking dubs up

No official source lists which films have a Tamil audio track:

- TMDB, IMDb and Wikidata record only a film's original language. When tested on 7 well-known Tamil dubs, Wikidata had none of them.
- JustWatch has audio data, but only through paid partner feeds.
- Streaming services publish no API.

One public list on GitHub does name titles with Tamil audio, and the detector uses it (see "The list of Tamil dubs" below). For the titles it doesn't name, the detector estimates. It looks at what TMDB does record about a film:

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

Set `DUB_DETECTION_LEVEL`:

| Level | Films: right | Films: dubs found | Series: right | Series: dubs found |
|---|---|---|---|---|
| `strict` | about 95% | about 50% | about 93% | about 57% |
| `balanced` (default) | about 97% | about 93% | about 94% | about 94% |
| `more` | about 87% | about 98% | about 94% | about 96% |
| `off` | n/a | no dubs shown | n/a | no dubs shown |

The figures come from leave-one-out tests on 76 hand-labelled films and 99 hand-labelled series (each title is scored by a model that never saw it). The labelled sets have many clear-cut cases, so expect somewhat lower accuracy in practice. Series especially: the labels contrast streaming originals with US network shows, and real candidates are less tidy. Films and series have their own score thresholds for each level.

Known gaps for series: shows from outside India and the US with few signals (Money Heist scores low), and some new streaming originals from abroad that were never dubbed.

## Rules that always apply

- A Tamil original is never shown as a dub.
- A film that was remade in Tamil is never shown as a dub. Pokiri was remade as Pokkiri, and 3 Idiots as Nanban, so neither was released dubbed. See "Tamil remakes" below.
- No title is shown as a dub before its release date.
- An adult (erotic) title is never shown as a dub. TMDB's adult flag marks only pornographic titles, so the check (src/language/adult.js) also uses the network (adult-only services such as ULLU), TMDB keywords (softcore, erotica, pink film), words in the description ("erotic", "softcore", "sensual", "steamy") or title ("Emmanuelle"), and the US NC-17 rating. Measured on 1,413 films from erotic MDBList lists, it catches about 45% (the rest have nothing on TMDB that marks them) and hid 3 of 591 normal films, all with adult content. Words common in mainstream descriptions ("sex", "sexy", "playboy") and keywords TMDB puts on mainstream shows ("seduction", "erotic thriller") are not used. Mastram is caught by its description, Charmsukh by its network, Gandii Baat by its keywords. The same check powers the configure page's "Hide adult titles" preference.
- A title the detector gets wrong is best fixed by improving the detector (its rules, signals or labelled examples), so that the fix covers similar titles too. For a single title, the person running the server can say on the owner page (Titles) that it is a dub or is not. That outranks everything else, survives every update, and can be taken back. Its details page then says "Tamil dub: confirmed by hand."

## The list of Tamil dubs

For a series from abroad, TMDB says only what kind of show it is, and that says little: the series model took nearly every recent streaming original for a dub. The film model is mostly right about the films it shows, but only a few hundred from abroad were ever checked. So the run also reads [Tamil-dubbed-Movies-and-TV-shows-database](https://github.com/Tetrax-10/Tamil-dubbed-Movies-and-TV-shows-database) by Tetrax-10 (MIT licence), about 4,200 films and series with their IMDb ids.

- **A title it names** scores at least 0.9, above every level's cut-off.
- **Added to the catalog** are all its series, and the films people know: with at least 500 TMDB votes, or 50 for a film of this year or the last. Its other films count as dubs too once someone opens them.
- **A series from abroad it does not name** is shown only with a Tamil sign of its own: a Tamil title, description or spoken language on TMDB, or a dub stated on Wikipedia.
- **Indian series, anime, cartoons and kids' shows** keep the model's estimate when it does not name them, because it hardly covers them.
- **Films** it does not name keep the model's estimate too: it lacks a good many that were dubbed.

**Where the list comes from:** its author makes it from the names of releases on isaiDub, a site that shares films without permission. Seetiyo reads only the list on GitHub, never that site. The list holds names, years and IMDb ids: no films and no links. It is not complete, and a few of its dubs may not be official.

The list does not say which titles are series, so each id is looked up on TMDB once, `DUB_LIST_LOOKUPS` a run (default 1,000). Until all of it has been looked up, it rules nothing out. The checks of its films and series come on top of those of step 2, up to the same numbers a run, so a new server takes them in over a week or so (raise `DUB_LIST_LOOKUPS`, `DUB_DETECT_MAX_CHECKS` and `DUB_DETECT_MAX_SERIES_CHECKS` for one run to have them at once). If it can't be read, or has lost more than half its titles, the last one read stays in use and the run is marked partly done. `DUB_LIST=off` turns it off, and the model's estimate decides again.

Measured on a live database on 2026-12-21: of 103 live-action series from abroad shown as dubs, the list named 41. With it, 61 went (Dark, Black Mirror, Severance), one stayed on a Tamil sign of its own, and 260 the model had missed or never checked came in. Of 125 films from abroad shown, it named 104; it brings in about 1,900 more.

## Tamil remakes

Tamil cinema remakes many Telugu, Hindi, Malayalam and Kannada hits. A remade film has every signal the model looks for, but it was almost never released dubbed. TMDB has no "remake of" link, so the detector checks in two steps. It does this only for Indian-language films that would otherwise be shown:

1. On TMDB, it looks for Tamil films released later that credit the film's director or writer for the story ("Original Story", "Story", "Novel"). That credit marks a remake, but not which film was remade.
2. On Wikipedia, it checks whether that Tamil film's intro says it is a remake of this film ("It is a remake of the 2006 Telugu film Pokiri"). Wikidata maps the TMDB id to the article.

On 14 well-known films it made no wrong matches. It found 7 of 9 known remakes; it misses a remake when the Wikipedia intro doesn't mention it or spells the title differently. Films stored before the check existed are checked in batches of `DUB_REMAKE_BACKFILL` per run (default 100). If Wikipedia can't be reached, the film is checked again on a later run. `DUB_REMAKE_CHECK=off` turns the check off. Only the yes/no result is kept (docs/provider-register.md).

## Wikipedia

Wikipedia often states a dub outright for Indian films: "It was released in Telugu along with dubbed versions in Tamil, Malayalam and Hindi", "The Tamil dubbed version was released on 15 October". Each run reads the articles of a batch of checked titles (Wikidata maps the TMDB id to the article) and looks for such a sentence (src/language/wiki-dub.js). A title whose article states a Tamil dub scores at least 0.95, above every level's cut-off, and is added to the catalog if it wasn't there. An article that says nothing changes nothing: Hollywood articles rarely mention Tamil even for films that were dubbed, so silence is no evidence. Such articles are read again after 180 days; a stated dub is kept, also when the title's TMDB data is fetched again.

On the 76 hand-labelled films it found a Tamil dub for every dubbed Indian film (21 of 21) and for 1 of 19 dubbed Hollywood films, and for none of the films labelled "not dubbed" except Manjummel Boys, whose article does say it streams dubbed in Tamil. On a live database (2026-12-07) it matched 52 of the 80 highest-scoring Indian films, and 10 of 25 randomly picked Indian films scoring 0.2 to 0.5, below every cut-off: Mahanati (released in Tamil as Nadigaiyar Thilagam), Rebel (Veerabali), Radhe Shyam, Pailwaan, Manam and others, all real Tamil dubs the model had missed. Sentences about remakes ("the Tamil version Papanasam"), the soundtrack, Tamil Nadu and the reference list don't count. A Tamil remake (above) is never shown as a dub, whatever its article says. `DUB_WIKIPEDIA=off` turns the check off. Only the yes/no result is kept.

## How sure a dub is

The owner page (`/owner`, What changed) lists each day's dubs that came and went with the reason for each: Wikipedia, the list, or the estimate with the clues that lifted it most. Under Titles you can open any title in the library to see why it is shown as a dub, or not. The changes are written down after each dub run (`dub_changes`, kept 90 days; src/language/dub-changes.js).

A title shown as a dub says how sure the detector is, in a line under its description on the details page:

- "Tamil dub: confirmed by hand." The person running the server said so on the owner page.
- "Tamil dub: confirmed by Wikipedia." The article states it.
- "Tamil dub: named in a public list of Tamil dubs." See "The list of Tamil dubs" above.
- "Tamil dub: very likely (detected automatically)." The score reaches the `strict` level.
- "Tamil dub: likely (detected automatically)." The score reaches the level in use, but not `strict`.

## Improving the model

The models are small logistic regressions; their weights are in `src/language/dub-model.json` (films) and `src/language/dub-model-tv.json` (series). To improve one:

1. Add or correct titles in `scripts/dub-eval/labels.json` (films) or `scripts/dub-eval/labels-tv.json` (series).
2. Run `npm run dubs:fetch` to get their signals from TMDB (`npm run dubs:fetch -- --tv` for series). The signals are TMDB data, so they stay on your computer (`scripts/dub-eval/signals*.json`, which git ignores): fetch them again each time you train, and delete them when you are done, since TMDB allows keeping its data for six months at most.
3. Run `npm run dubs:train` to see the accuracy, then `npm run dubs:train -- --write` to save the new weights (add `--tv` for series).

Stored detections are rescored automatically with the new model on the next run, without new TMDB requests.
