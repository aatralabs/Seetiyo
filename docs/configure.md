# Configure page and personal install links

Each user sets up the addon at `/configure` and gets their own install link. Every server also has a help page for the people using it, `/help`: installing in Nuvio and Stremio, collections, the edit code, a child's profile, what to do when something is not right, and a part on running your own server. It shows one topic at a time (`/help#nuvio` opens that one), and its search box finds an answer in any of them. The link stays the same for good: the settings are saved on the server, and a change reaches the apps without installing again. Anyone who would rather the server kept nothing can keep the settings in the link instead (see [Two kinds of link](#two-kinds-of-link)).

## For users

Every server's home page, `/`, says what Seetiyo is, shows two of its rows live, and leads to **Set up Seetiyo** (`/configure`) or **Change an existing setup** (`/configure#change`).

The setup page is one page. **Who is watching?** comes first, then two ways to set up, as tabs: **Quick setup** and **Build your own**. A new setup opens at **Quick setup** with the **Recommended** starting point picked, so **Create my install link** is all that is left to press. A link's settings open in **Quick setup** when they are a starting point with nothing else changed, else in **Build your own**.

**Who is watching?** sets an age limit, for both ways; with Everyone it has the **Hide adult titles** switch instead. The **Kids** starting point sets a limit too (7 to 12), and a line there says so, with the way back (**Back to Everyone**). That limit goes when another starting point is picked, and what was chosen before it comes back. A limit you chose by hand stays.

**Quick setup** is a starting point (the [presets](#presets), each a card with what it has and how many rows), **More options**, and a card with what the link will hold and where your settings will be. **More options** is closed at first and holds two switches, **Hide films still only in cinemas** ([below](#films-still-only-in-cinemas)) and **Keep my settings only in the link**; what is on is said beside it. **Create my install link** stays in sight at the foot of the window. A starting point picked over rows of your own replaces them; **Undo** beside it brings them back, until the next change to the rows.

**Build your own** goes a step at a time, with Back and Next. Each step's tab says what it holds. The steps are Rows, Discover & filters, Keys and Create; on a server that needs your key, Keys comes first.

- **Rows**: **Your rows**, from the starting point you picked, to drag into order, rename with the pencil or take off with the cross (on a phone or a tablet, the pencil has **Move to top** and **Move to bottom** too). You can take them all off, or go back to the starting point. Each of these has **Undo** until the next change.
  Beside them is **Add a row**: a star, director, music director, streaming service, festival, genre or decade, or an MDBList list. Type a name or a word, or press a kind (Streaming, Genres, Decades, Festivals, Birthdays) to see all of it. Seetiyo's own rows that are off are at its foot, as **More rows to add**. An added row goes to the end, where Nuvio puts a row it has not seen before; **Put it first** moves it to the top, which the apps follow on a first install.
- **Discover & filters**: the Discover lists in two groups, **By title** (genre, streaming service, dubs by streaming service, year, festival) and **By person** (birthday stars, actor, director, music director). A list that a collection in use opens says so, and warns when it is off. Then **Filters**, for the home rows, the Discover lists and search: hide titles not released yet, hide films still only in cinemas (the same switch as in Quick setup), a minimum TMDB rating (which hides titles too new to be rated as well), and released in or after a year. Beside them is the Search switch. **Back to the defaults** puts all of these back, with Undo.
- **Keys**: your TMDB and MDBList keys, and whether this server needs them. A pasted key is checked with its service at once, as **Test** does. Enter in a key's box checks a typed one, and goes on once it works.
- **Create**: every choice in a line, each with Change; Collections with Choose, which opens [their page](#collections-nuvio) with the setup kept; then the **Keep my settings only in the link** switch, with where your settings will be.

**Your home screen** shows the rows as the apps will, with their posters, only to look at. On a screen 1600 pixels wide or more it is beside the setup. On a narrower computer **See it** opens it as a panel from the right, and on a phone or a tablet the button with the eye opens it as a sheet.

**On a phone or a tablet** one bar at the foot of the window holds **Back**, the eye with how many rows there are, and **Next**, or at the end **Create my install link**.

**Nothing is lost on the way.** A setup not made into a link yet is kept on the device as it changes (in the browser's storage, without the keys): after a reload or a closed tab it comes back where it was left, with **Start afresh** beside the title. Changes to a link's settings that are not saved yet show a small card with **Discard** and **Save changes** (**Make my new link** for a link holding its settings).

Collections for Nuvio have a page of their own, **Collections** (see [Collections](#collections-nuvio)).

1. Open `https://<server>/configure` on a phone or computer.
2. Optionally, under **Build your own** → **Keys**, paste your TMDB key. Get it at themoviedb.org → Settings → API. Either credential works: the **API Key** (32 letters and numbers) or the long **API Read Access Token** (starts with `eyJ`). Press **Test** to check it.
   Optionally paste your free **MDBList key** (mdblist.com → Preferences → API). It lets you add lists as rows. For ratings (IMDb, Rotten Tomatoes, Metacritic, Letterboxd and more), turn on Nuvio's own **MDBList Ratings** setting with the same key; Nuvio finds them through the IMDb id Seetiyo sends. Seetiyo itself sends no ratings.
3. Pick a starting point, then take rows off or add them back, reorder them and rename them. With an MDBList key you can also add MDBList lists as rows: type words ("tamil", "kids animation") to search public lists, most popular first, and press Add on one; or paste a list link (`https://mdblist.com/lists/<user>/<list>`). Up to 10 lists. Each search uses one request from the key's daily MDBList allowance.
   You can also add a row for a person, a streaming service, birthday stars, a festival, a genre or a decade (no key needed). Type a name or a word under "Add a row" (an actor, a director, a service, a genre, a festival, a decade or a year in it), and press Add on the right one. A name may be in Tamil letters or in another spelling ("Ilayaraja"), as in the apps' search. Up to 30 such rows. See [Browsing the library](#browsing-the-library).
4. Set preferences (under **Who is watching?** at the top, and **Discover lists** and **Filters** at the **Discover & filters** step of **Build your own**): hide unreleased titles (on by default, in rows and in search; the Upcoming row still shows them, and an unreleased title's page starts with "Yet to release" and its date or stage), hide films still only in cinemas (off by default, see [below](#films-still-only-in-cinemas)), hide adult titles (erotic films and web series, on by default), an age limit for [a child's profile](#a-childs-profile) (off by default), minimum rating (TMDB's), released after a year, search rows, and which lists go on Discover (below). They apply to every row, MDBList lists included. A list title that is not in the Seetiyo database has no rating and no exact date here, so the minimum rating and "Hide films still only in cinemas" leave it in. With "Hide adult titles" on, such a title is first checked on TMDB (with the install's own TMDB key when it has one) and left out if it is adult, or if TMDB can't be reached; answers are remembered for a week.
5. Press **Create my install link**. Press **Install in Nuvio** or **Install in Stremio** (on an https:// server), or **Copy link** and paste it: in Nuvio, Settings → Content & Discovery → Addons, into **Addon URL**, then **Install Addon**; in Stremio, the search box on the Addons screen. On a TV, the Addons screen's **Manage from phone** shows a QR code: scan it with the phone and paste the link under **Add addon by URL**, or choose **Install addon** and type it. Once it is installed, **Check it works** under the link says how many of its rows have titles and whether your TMDB key still works (the same check as **Check my link** on `/status`). The page also shows your **edit code**, five everyday words (like `mango-tiger-crisp-ocean-plank`): keep it in your notes. Capitals, spaces or dashes don't matter when you type it. You need it to change the settings from another phone or computer; the device that made the link remembers it.
6. Optional, for Nuvio: on the **Collections** page, turn on the collections you want (rows of tiles for streaming services, festivals and birthdays, stars, genres and decades) and import them. See [Collections](#collections-nuvio).

**To change your settings later**, on any phone or computer:

- Open `/configure`, choose **Change an existing setup**, and type your **edit code**: the server finds your link, and the page opens on **Your settings**: the setup page with your settings in it. Or paste your **link** there, then give the code. A whole code or link opens as soon as it is pasted (the code box, and the one on Collections, too); one typed, or pasted in part, waits for Enter or Open, as a wrong code counts against the link's tries.
- Or press **Configure** on the addon in Nuvio, or open the link with `configure` in place of `manifest.json`, and give the code.

The device that made the link, or that was given the code once, remembers it. Change anything, then press **Save changes** on the bar at the bottom; **Discard** puts the settings back as they were saved. There is no new link and nothing to reinstall:

- Nuvio on a phone, tablet or computer gets the change the next time the app starts. Coming back to an app that was still open is not a start: close it fully (on a phone, swipe it away from your recent apps), or press refresh beside Seetiyo in its Addons settings.
- Nuvio on a TV gets it at its next start, or within 6 hours.
- Stremio does not fetch an add-on again by itself: install the same link again.

The order of the rows is the exception: Nuvio keeps its own (see [Two kinds of link](#two-kinds-of-link)).

New collection tiles reach Nuvio only when you import the collections again (see [Collections](#collections-nuvio)).

**Lost the edit code?** On the page opened from your link, press "Make a new link from these settings": your rows, preferences and collections come along, you add your keys again, and you install the new link. Anyone with the old link can still use it until it is deleted, so if the link itself got out, make a new one and ask the server's owner to remove the old.

**Keeping the code.** **Copy** copies it. On a phone or a tablet, **Save** beside it opens the device's own share menu, to put it in your notes or a chat: only the code, never the link. What it saves, the words "Seetiyo edit code:" included, can be pasted whole where a code is asked for.

**Your own edit code.** Under **More** below the code, "Choose my own code" sets one you can remember: 8 to 40 characters, capital letters and extra spaces ignored. A code you choose works **only together with your link**: on another device, paste the link, then give the code. Only the code the server makes, which nobody can guess, finds your link on its own; a chosen code might be guessed, and a guessed code must never open someone's settings. "Use a code from the server instead" goes back to one that works alone. Either way the old code stops working at once.

**Delete this link**, under **More** below the edit code, removes your settings and keys from the server; the link stops working in every app it is installed in.

### Two kinds of link

| | Saved on the server (the default) | Kept only in the link |
|---|---|---|
| The link | `<server>/s1.<id>/manifest.json`, short, never changes | `<server>/u1.<token>/manifest.json`, long, the settings themselves |
| After a change | Save: the apps get it, no reinstall | Make a new link and install it again |
| What the server keeps | Your settings and keys, encrypted with the server's secret; the edit code only as a hash | No copy of your settings |
| Changing it takes | The edit code | The link |
| Your link (`/link`) | Shows it again on the device that made or opened it, and on any other once given the edit code | Not kept on any device: keep your own copy |

To keep everything in the link, turn on **Keep my settings only in the link** before you press **Create my install link**: it is under **More options** in Quick setup, and at the **Create** step of Build your own. The link's page then says your settings are only in the link; to change them, choose **Change an existing setup** and paste the link, change anything and press **Make my new link**. A page opened from such a link keeps to that kind; turn the switch off there and press Create to move to a saved link (install the new link once).

Nuvio keeps an order of its own for rows and collections, and puts a row it has not seen before at the bottom. So the configure page's order is the order of a first install; after that, drag rows in Nuvio (on a phone or computer: Settings → Layout → Home Layout; on a TV: Addons → Reorder home catalogs), and drag a newly added row up from the bottom. Newer Nuvio versions (Nuvio Desktop from 0.1.42, on phones from 1.1.0-beta.5) have a **Follow addons order** switch there: with it on, the rows follow the configure page's order whenever you change it, and collections stay where they are. On a phone whose Nuvio has no such switch (1.0.1), **Reset to Default** in Home Layout takes the configure page's order once, after Nuvio was closed fully and opened again; it also brings back rows hidden or renamed in Nuvio, turns "Show catalog type" on again, and puts collections below the rows. A row's id never changes, whatever the other rows, so Nuvio always knows it again.

**After installing, set up Nuvio** on each profile that uses Seetiyo (Nuvio keeps these per profile): MDBList Ratings with your key, TMDB Enrichment on with its Details module off, and Show catalog type off. See [Recommended Nuvio settings](../README.md#recommended-nuvio-settings).

**Is it working?** Open `https://<server>/status` (also linked at the foot of the setup page). It says whether Seetiyo is working on that server, when the rows were last updated and will be next (in the visitor's own time), and how big the library is. **Tested from this device** tries what the apps need from the visitor's own phone or computer: a row, a details page, a search, and the pictures, which come straight from TMDB. So it tells a problem of the server from one of their internet (some providers, Jio among them, block TMDB: titles then open slowly in Nuvio, until the device's DNS is set to 1.1.1.1). For a TV, open the page on a phone on the same Wi-Fi. **What's wrong?** under it opens the answer in Help for the most common problems. **Check my link** says whether your link works there, at a press for the one this device last made or opened, or pasted: how many of its rows have titles and, if it has your own TMDB key, whether TMDB still takes it. The link is not kept, and the page shows nothing about anyone else.

**Treat your link like a password.** Anyone with it can use the addon with your keys. A saved link does not hold the keys, and only the edit code shows or changes them; a link that keeps the settings holds them encrypted, and its configure page shows them. Share it only with people you trust, such as family.

## Browsing the library

The home rows show the newest and best-known titles. The whole library (every Tamil film and series TMDB lists with a poster) can be browsed in two ways. Short films (under an hour) stay out of the rows, lists and collections unless at least ten people voted for them on TMDB, as The Elephant Whisperers; a search by name finds them. A film whose running time TMDB does not have is not taken for short. The daily serials of TV channels (Sun TV, STAR Vijay, Zee Tamil, Sony VIZHA) stay out too, and a search by name finds them; series made for a streaming service stay in, however many episodes they have (Heart Beat). What decides is the channel TMDB names for the series: comedies, miniseries and channel series from before 2000 (Marmadesam) are not taken for serials.

**On the app's Discover screen.** Seetiyo adds up to thirteen lists there, each with one drop-down:

| List | The drop-down offers |
|---|---|
| Tamil Movies by Genre, Tamil Series by Genre | Every genre that has titles |
| Tamil Movies on OTT, Tamil Series on OTT | "All services", then each streaming service with five titles or more |
| Tamil Dubbed Movies on OTT, Tamil Dubbed Series on OTT (only if you tick them) | "All services", then each streaming service with five Tamil dubs or more |
| Tamil Movies by Year, Tamil Series by Year | Each year back to 1980, then the older decades (1970s, 1960s …) |
| Tamil Festival Releases | Pongal, Tamil New Year and Diwali |
| Tamil Birthday Stars | "This week", "This month", then this month's stars by name and day ("Rajinikanth (12 Dec)") |
| Tamil Movies by Actor | The 150 best-known actors |
| Tamil Movies by Director | The 100 best-known directors |
| Tamil Movies by Music Director | The 60 best-known music directors |

In Nuvio: Search → Discover, choose Movies or Series, then the list, then a value. These lists are never on Home.

**Choose the lists.** The configure page has a tick for each, under "Discover lists": by genre, by streaming service, dubs by streaming service, by year, festival releases, birthday stars, by actor, by director, by music director. A tick stands for the movies list and the series list together. All are ticked except the Tamil dubs, which the "Tamil on OTT" collection already has in its tiles; tick them to have them on Discover too. A link that keeps the default ticks also gets the lists added later. A list you untick is gone from that link's Discover, and the link can't open it.

Nuvio's [collections](#collections-nuvio) are made from these lists, so a collection needs its lists ticked: "Tamil on OTT" needs "By streaming service", "Festivals & Birthdays" needs both festival releases and birthday stars, and so on. On the configure page, a collection whose lists are unticked says which ones it needs, with a button that ticks them, and adding a tile whose list is unticked ticks it.

**As a home row.** On the configure page, add a row for one actor, director or music director (anyone in the library, not only the best known), for a streaming service, for everything new on OTT, for the birthday stars of this week or this month, for a festival's releases, for a genre, or for a decade. A person's or a service's row holds films and series together; a series a person created counts as directing it. Rename the row like any other. In Stremio, which has no collections, this is how a service or a star gets onto the home screen.

Every list and row is ordered **best known first** (by the number of TMDB votes), so the films everyone has seen come before this week's releases; the Latest and Popular rows are where the new ones are. The lists and rows by streaming service, by festival and by birthday are the exceptions: see [Streaming services](#streaming-services) and [Festivals and birthdays](#festivals-and-birthdays). Your preferences apply: hidden unreleased and adult titles, minimum rating, and "released in or after" (except when you pick a year yourself on Discover). Only Tamil originals are listed, not dubs, apart from the two dubbed lists you can tick (the tiles of the "Tamil on OTT" collection have the Tamil dubs as well; see [Streaming services](#streaming-services)).

The people lists appear once the server's sync has stored who worked on each title, and the birthday list once it has looked up their birthdays; a new server shows the genre and year lists first.

### Festivals and birthdays

**Festival releases.** Tamil cinema keeps its big films for Pongal, Tamil New Year and Deepavali. TMDB has no such tag, so a film counts as a festival release when its release date falls in the days that festival's films open:

| Festival | Released |
|---|---|
| Pongal | 9 to 15 January |
| Tamil New Year | 9 to 14 April |
| Diwali | The four days up to Deepavali, and Deepavali itself and the day after |

Deepavali moves with the moon: the server has its date, as Tamil Nadu keeps it, for every year from 1940 to 2040. The windows were read off the library's own release dates (on 14 January ten times the films of an ordinary day come out). They start a day early because TMDB keeps a film's first release anywhere, and a big film's shows abroad often start the evening before it opens in India. The list has the latest festival first, and each year's films best known first. Films only: series don't open for festivals. A film whose date on TMDB is off by a few days is missed.

**Birthday stars.** "This week" (Monday to Sunday) and "This month" hold the films of the stars born then: today's star first, then the best known. "This month" starts with this week's stars. The stars are the 60 best-known actors, 40 directors and 25 music directors: about two a week, and a week with nobody has no "This week". Each star brings the 10 films that stand for them best: a lead role counts in full and a small part little, so a blockbuster in which they had a small part does not come first. Each film's description starts with whose birthday it is ("🎂 Rajinikanth's birthday, 12 Dec."). A film two of them made together is listed once. Pick a star's name on the drop-down for all their films. "Today" is India's. The birthdays come from TMDB: the server's sync looks each one up and asks again after 150 days (TMDB's data may be kept six months at most). Someone TMDB has no birthday for is never listed.

### Streaming services

A title is on a streaming service when TMDB (whose streaming data is JustWatch's) lists it on a subscription or free service in the server's country: India, unless the server sets `STREAMING_COUNTRY`. Rent-or-buy shops don't count. A service's plans are one service ("Amazon Prime Video with Ads" is Amazon Prime Video), and so are the channels that sell it inside another app.

The lists by streaming service ("Tamil Movies on OTT", "Tamil Series on OTT"), the rows made from them and the tiles of the "Tamil on OTT" collection have the **newest first**. For a film or series of this year or last, that is the day it reached streaming: the day the server first saw it on a service (recent releases are checked every day), or TMDB's digital release date when the server never saw it arrive, or the release date when there is neither. Older titles follow by release date, so an old film that turns up on a service doesn't push this month's arrivals down. "All services" is therefore what is new on OTT. On a new server, where nothing has been seen arriving yet, the order rests on TMDB's dates and sharpens over the following weeks.

**The page `/new`**, "New on Tamil OTT", shows what reached the services in the last 30 days to anyone, with or without the addon: Tamil films and series first, then those dubbed into Tamil, each with its poster, its day and its services, and a link to where to watch it (for a dub, to its page of `/dub-check`). It follows the order above, and is made again when the rows are. As it is public it is stricter than the lists: no adult titles, and only dubs that something states (a list, a service, another source, Wikipedia, TMDB or you), never one on the estimate alone. For a dub, "Tamil audio on Netflix" is said only where the server knows it (see [Audio on streaming services](dub-detection.md#audio-on-streaming-services)); otherwise the services are named as they are.

**The page `/dub-check`**, "Dub check", says of any film or series whether it is in Tamil, to anyone. Type a name and pick the title; its page has an address of its own to send on. Among titles of that name, Tamil films come first, then known dubs and famous titles. When nothing is called what was typed, it looks again without the words around the name ("avengers endgame tamil dubbed", "dune 2021"), then offers the closest names in the library. **Yes** means that something states the dub, and the page says what: Tamil audio on a streaming service, a list, another source, Wikipedia, a Tamil release on TMDB, or you. **Probably** means that only the estimate says so, or that TMDB has a Tamil description of it or Tamil among its languages, which is a sign and no proof. Otherwise it says that no source names a dub, which is no proof that there is none; it says **no** only where you corrected it by hand. Under the search, "Tamil dubs by language" leads to a list for every language with ten dubs or more that something states, films and series apart, the best known first (`/dub-check/korean-series`). A title that is not in the library is fetched from TMDB and checked when someone opens it, within the limits for details pages (with `REQUIRE_USER_KEYS=true`, the page knows the library alone). Visitors can say that an answer is wrong: the server keeps the title, what was said and how often, nothing about who said it, and you find it on the owner page under Titles.

To have what is new on OTT on your home screen, add the row "New on OTT: Tamil Movies & Series" from the configure page's list of streaming rows, or import the "Tamil on OTT" collection.

**Tamil dubs on OTT.** The tiles of the "Tamil on OTT" collection also have the films and series dubbed into Tamil that stream on the service, in tabs of their own ("Tamil Movies on OTT · Netflix (dubbed)"), newest first like the others. The lists by streaming service on Discover keep to Tamil titles; the dubs have lists of their own there, "Tamil Dubbed Movies on OTT" and "Tamil Dubbed Series on OTT", for anyone who ticks them on the configure page. A title is a Tamil dub when the server's dub detection finds one, as for the dubbed home rows; the streaming data only says where the title streams, and is never taken as a sign of a dub. So the list says a title has a Tamil dub and streams on Netflix, not that Netflix's copy has the Tamil audio: the big services in India usually carry it, but not always.

A title's details page says where it streams, below the story: "Streaming on Netflix, Sun NXT and Amazon MX Player. (India; source: JustWatch)", subscription services first. Services are named the way they name themselves (TMDB's "Sun Nxt" is Sun NXT), a service's plans count as one, and a channel sold inside another app is only named when it is the only way in ("Sony LIV (Amazon channel)"). It says where the title can be watched, not in which languages, and not which services are free: JustWatch lists nearly everything on JioHotstar as free with ads, which that service's free plan doesn't bear out.

### Films still only in cinemas

**Hide films still only in cinemas** (a switch under **More options** in **Quick setup** and under **Filters** in **Build your own**, off by default) keeps new films that can't be watched at home yet out of the home rows, the Discover lists and list rows. Search still finds them. A film shows as soon as one of these is true:

- it is on a subscription or free streaming service in any country,
- its digital release date has come in any country, by TMDB: a film first shown online has that date from its first day,
- 60 days have passed since its release. The better known Tamil films are online after about 30 days, and those in other Indian languages after about 50. After 60 days, being on no service no longer means "in cinemas": about half of the older Tamil films are on none.

Any country counts, so a film shown may not be on a service in yours yet; its details page says where it streams there. Series are never hidden by the setting, and the Upcoming row still shows what is coming. Films it hides are looked up again at every update, so one that comes online shows within about half a day of TMDB having it. The streaming data is JustWatch's, through TMDB, and both miss some releases: such a film stays hidden until its 60 days are over.

## Collections (Nuvio)

A collection is a row of tiles on Nuvio's home screen. Each tile is a folder that opens one of the Discover lists above: a streaming service's logo opens that service's Tamil films and series, a star's photo opens their films, and so on. Seetiyo has seven ready-made collections, all off until you turn them on (not everyone uses collections), and you can change their tiles or make your own:

| Collection | Its tiles |
|---|---|
| Tamil on OTT | "New on OTT" (every service together), then up to 12 services with 20 titles or more, Tamil dubs counted: the best known first, then by number of titles. Each tile has a tab for the Tamil movies, the Tamil series, the Tamil-dubbed movies and the Tamil-dubbed series, those the service has. A service with only dubs (Crunchyroll) gets a tile too. A service that is only a paid channel inside another app gets no tile; it is still a choice on Discover |
| Tamil Festivals & Birthdays | "Birthday Stars" (this month's, this week's first; it changes by itself), then Pongal, Tamil New Year and Diwali, each with 20 films or more |
| Tamil Stars, Tamil Directors, Tamil Music Directors | The 24, 18 and 12 best known who have a photo |
| Tamil by Genre | Each film genre with 20 films or more, with the series of that genre alongside |
| Tamil by Decade | Each decade with 20 films or more, this decade first |

**Choose and change them** on the **Collections** page (`/collections`, in the header next to Set up):

- Switch each collection on or off, pin it to the top of Home (**Pin to top**, there once it is on; "Tamil on OTT" comes pinned) and drag it into order (or use the arrow keys on its handle).
- Press a collection's name (or its pencil) to see its tiles: rename it, add tiles, take them out or drag them into order. On a ready-made collection, **Back to the ready-made tiles** undoes your changes to its tiles.
- Press **New collection** to make one of your own. You can have up to 10, each with up to 40 tiles, and 200 tiles you chose yourself in all your collections together.
- One search box, above the tiles, adds one. Type a word, and it offers the library's tiles first (streaming services and "New on OTT", genres, decades, festivals, birthday stars), then anyone in the library: any actor, director or music director, not only the best known, by a name in Tamil letters or another spelling too. A person's tile opens their films. Two people with the same name are told apart by their TMDB number: "Name (12345)".
- Tiles keep their own shape: a photo for a person, a logo for a service, a film's picture for a genre, a decade or a festival. A person TMDB has no photo of gets an emoji. A collection of one kind looks tidiest.
- A ready-made collection you have not changed follows the library: when you import it again, a new service or star joins it. Once you change its tiles, they stay as you set them.
- A tile opens a Discover list, so a tile whose list you untick is left out of the file. The collection says so, with a button to tick the list again.

On a wide screen (1100px and up) the page fits in one window: your collections on the left with **Already set up?** under them, and on the right how to import them, or the tiles of the collection you pressed until you press **Done**. A long list scrolls inside its own box. On a narrower screen the tiles open under their collection. On a phone or a tablet (under 960 pixels), once a collection is on, a bar of one line at the foot of the window says how many are on and holds **Copy my collections**; pressed there, the page goes to what to do next in Nuvio. With changes to a saved setup not saved yet, their card is in that bar instead.

While you are making a new setup (**Choose** on its Create step brings you here), the page says the collections go into it, with **Back to your setup** (in that bar on a phone, in place of Copy); they are saved with it when you create its link.

With a saved link, open your setup on the Collections page, under **Already set up?** (your edit code, or your link; a device that made or opened the link offers it by itself): your collections are kept with your other settings, to change from any device. The page of a saved link is `<server>/s1.<id>/collections`. Without a setup, only the device remembers them. A setup that keeps its settings only in its link holds them there: a new link keeps a change.

Importing is a step of its own, done once; how to do it shows once a collection is on. Press **Copy my collections**, which copies them as text, and paste it into Nuvio:

- **On a phone, tablet or computer:** Settings → Content & Discovery → Collections → Import, and paste. This import **replaces every collection already in the app**.
- **On a TV:** copy them on your phone. The TV's Addons screen has **Manage from phone**, with a QR code that opens a page on the phone: there, Collections → Import, paste, press Import, then **Save Changes**. Importing again later updates these collections and leaves the ones you made in Nuvio alone.

Nuvio reads the collections only when you import them, so after a change, import again.

**The same file at an address.** Nuvio's manage-from-phone page can also import from a URL, and the server gives the file at one, though the Collections page does not show it. `<server>/collections.json` holds nothing private: only which tiles go where, so it works for everyone on the server, whatever their install link. A saved link's collections, as last saved, are at `<server>/collections/<id>.json`, an id of their own that does not give the install link away. Kept to the ready-made collections, it reads `?only=streaming,stars` when you switch some off and `?pin=stars` or `?pin=none` when you change the pins. Anything more (an order of your own, names, tiles, your own collections, unticked Discover lists) goes into `?c=`, the settings packed and compressed. The server checks the code and answers a damaged one with an error, never with a half-made file.

What to know:

- What is inside a tile is always current, and follows your install link's preferences (hidden adult titles, minimum rating and the rest). The tiles themselves are the ones in the file you imported: import again to pick up a new service or star.
- Two tiles change their picture by themselves. **Birthday Stars** shows a film of the first birthday star of its list (today's, else this week's, the best known first), and **New on OTT** the best known of the Tamil films that reached streaming last. Never an adult film or one not out yet, as every profile sees the same tiles. These two pictures come from your Seetiyo server, which fetches them from TMDB, so the phone or TV must reach the server at the address the collections came from, as it does for the addon. The apps keep a picture for an hour, then check for a new one.
- A tile finds its list through the addon, so Seetiyo must be installed, with the collection's Discover lists ticked (see [Browsing the library](#browsing-the-library)). Without them, a tile opens onto nothing.
- A tile that holds several lists (a streaming service, a genre, a decade) opens with a tab for each, on the first: the movies, the series and, for a service, the Tamil dubs. There is no "All" tab, which would deal the lists' titles out by turns (half of a service's films would be dubs); it can be turned on for a collection in Nuvio's collection editor. Nuvio names the tabs itself, from the list's name and the choice ("Tamil Movies on OTT · Netflix", "Tamil Movies on OTT · Netflix (dubbed)"); an addon cannot name them. With Nuvio's "Show catalog type" on, it adds the type again ("… - Movies"); turn it off (see [Recommended Nuvio settings](../README.md#recommended-nuvio-settings)). The other tiles open one list, without tabs.
- Nuvio keeps collections separately for each profile. It adds a new collection below your rows unless it is pinned; you can move, unpin, rename or delete one in Nuvio at any time, and add tiles of your own.
- Stremio has no collections. There the same lists are on Discover, and a service or person can be a home row (above).

## A child's profile

An install link can carry an **age limit**. Make one link for the child and install it in the child's Nuvio profile; the rest of the family keeps its own link. Under a link just made, **Make one for a child** starts a new setup from the Kids preset (7 to 12; choose Under 7 for a younger child), keeping the keys typed in; the first link stays as it is.

| Age limit | Shows titles certified |
|---|---|
| Under 7 | U, and no horror |
| 7 to 12 (the Kids preset) | U and U/A 7+, and no horror |
| 13 to 15 | up to U/A 13+, and the older plain UA |
| 16 and 17 | everything except A |

What the limit does:

- **Rows, genre and person rows, the Discover lists, what is inside a collection's tiles, search and MDBList rows** show only titles within the limit. A title of an MDBList list that is not in the Seetiyo database is left out: its certificate is not known.
- **A title with no certificate is hidden.** For a child, unknown is not the same as suitable. About a third of the library has no certificate on TMDB, most of it older and little-known films, and nearly all Tamil series: very few series carry a certificate, so a child's profile is mostly films.
- **A title's page does not open** when the title is over the limit or has no certificate, also when the app reaches it from somewhere else (its own recommendations, another addon's search).
- **Adult titles are hidden** as well, so the **Hide adult titles** switch shows only with **Everyone**.
- **Horror is hidden under the two youngest limits**, whatever its certificate. India's censor board has certified horror films U (Chandramukhi, Kanchana 2); a U says a film needed no cuts, not that a small child should watch it. From 13 up, horror follows its certificate like everything else. The Horror choice on Discover and the Horror tile of the genre collection are then empty for that link.

How a title's age is worked out: from its Indian certificate and its US rating together, and the stricter of the two counts. India's alone is not enough, because TMDB lists many foreign films and series as U in India that are not (crime series, R-rated films). The US ratings stand as: G, TV-Y and TV-G with U; PG and TV-Y7 with U/A 7+; PG-13 and TV-PG with U/A 13+; TV-14 with U/A 16+; R, NC-17 and TV-MA with A. The plain UA of before 2024 had no age and covers mild and violent films alike, so it stands with U/A 13+ and a child's profile leaves it out.

Rows get shorter under a limit: a built-in row keeps its best 100 titles and shows the ones within the limit (Latest Tamil Movies shows about ten). Rows about a genre, a person or a streaming service, and every Discover list, read the whole library, so they stay full; that is why the Kids preset has two genre rows. Add more of them under **Add a row**.

What it cannot do:

- A certificate is the censor board's judgement, not this server's. Plenty of action films are certified U in India (Baasha, Kabali), and they show. Horror is the one genre the youngest limits leave out by themselves.
- It covers this addon only. Another catalog addon in the child's profile shows what it likes, and so do Nuvio's own TMDB features (More Like This, Collections, its own search). For a child's profile, install only the child's link as the catalog, and turn TMDB Enrichment's More Like This and Collections off there.
- The link is the setting. A child who switches to the parent's profile, or installs another addon, is past the limit. On Nuvio for TV, set a **Profile PIN lock** on the grown-ups' profiles so the child stays in their own.

The link's description in the app's add-on list says its limit ("age limit: 7 to 12, U and U/A 7+"), so you can tell which profile has which link.

## Presets

| Preset | Rows |
|---|---|
| Recommended | The 17 default rows (same as the plain `/manifest.json`), in this order: Tamil (latest movies, latest series, trending, popular, top rated); Tamil dubbed (latest Indian, latest global, popular); genres (action, comedy, romance: Tamil titles with Indian dubs in every third place) and classics; animation (Tamil, Tamil dubbed); English (movies, series, animation) |
| Tamil only | 7 Tamil rows; no dubbed or English rows (the genre rows include Indian dubs, so they are left out) |
| Family | Animation, comedy and family rows first; adult titles hidden |
| Kids | For a child of 7 to 12: an age limit of U and U/A 7+, and nine rows that stay full under it (the three animation rows, Tamil Family Movies, Tamil Comedy Movies, latest, popular, top rated, classics). See [A child's profile](#a-childs-profile) |
| Everything | All 19 rows: the 17 default rows plus Tamil Reality Shows and Upcoming Tamil Movies & Series |

The built-in rows are a settled set. What is added from now on comes as Discover lists and collections, which reach every install link without making a new one.

**Search** finds any film or series, in any language. Capitals, accents, spaces and punctuation don't matter: "bahubali" finds "Bāhubali", "kgf" finds "K.G.F" and "spiderman" finds "Spider-Man". A person's name finds their films and series too, whether they act in them, direct them or write the music: "rajinikanth", "mani ratnam", "anirudh". The name may be in Tamil letters (விஜய்), in another spelling ("surya", "ilayaraja") or one they are known by ("simbu", "mgr"). A title said in full comes first; then, for the whole name of a well-known person, their titles and those that start with the words, most popular first; for a part of a name their titles come after the ones that start with it. Names are compared by sound (`src/catalog/name-sound.js`), and the names no rule reaches are in `src/catalog/star-names.js`. Search looks in the Seetiyo database first (Tamil originals, Tamil dubs, then English titles). As spaces don't count, a short name is also in many longer ones ("them" in "The Matrix"): when none of the first five results has just the name searched for, the well-known titles that have it come before them (at most three, with 100 votes or more on TMDB), unless the words are a person's name. When that finds fewer than a page of matches, TMDB's matches are listed after its own results (with the install's own TMDB key when it has one): Tamil-language titles first, then the rest, up to 60 per search. Only titles with a poster are added; opening one stores it, and a foreign title is then checked for a Tamil dub in the background. The install's preferences apply to them: TMDB gives the release date and rating, so those are exact. TMDB leaves titles it flags as adult out of search, and with "Hide adult titles" on, titles whose description gives them away are left out too. Answers are cached for 30 minutes; if TMDB fails, search shows the database results only.

**Tamil Reality Shows** (Bigg Boss, Super Singer, Neeya Naana) is an optional row: it is never in a plain manifest, so add it on the configure page if you want it. Reality, talk and news shows appear only in that row and when you search for them by name, not in the other rows (nor in the search rows browsed without a search, which Nuvio shows on its series page). A show counts as one by its TMDB genres or its TMDB show type (Reality, Talk Show, News); a show TMDB marks as Scripted by mistake stays in the series rows until TMDB is corrected.

## For people running a server

| Setting | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | request origin | Origin used in install links, e.g. `https://seetiyo.example.com`. Set it when the server sits behind a proxy or tunnel. Without it, links use the address the page was opened with; opened at `localhost`, they use the computer's address on the home network (`src/network-address.js`), so phones and TVs can open them. Inside Docker that address is not known: open the page by it, or set it here. |
| `REQUIRE_USER_KEYS` | `false` | `true` on a public instance. Every user must paste their own TMDB key. The plain `/manifest.json` then asks for configuration, and plain requests never look up new titles on TMDB. |
| `STATUS_PAGE_URL` | none | An outside status page that watches this server, e.g. `https://<you>.github.io/seetiyo-status/`. When set, the addon's description in the apps, the setup page and `/status` point to it (see [An outside status page](#an-outside-status-page)). |
| `STREMIO_ADDONS_SIGNATURE` | none | If you list your server on stremio-addons.net: the `signature` its "Claim addon" page gives you. The plain `/manifest.json` then carries it as `stremioAddonsConfig`, which proves the server is yours. Personal links never carry it. |
| `SEARCH_INDEXING` | off | `on` lets search engines list this server's home page, setup page, collections page, help page, `/new`, `/dub-check`, its lists by language and the page of each film and series that something states is dubbed into Tamil (never one on the estimate alone), names them in `/sitemap.xml`, and gives their address from `PUBLIC_URL` as the canonical one. Pages opened from an install link (and everything else under one, by an `X-Robots-Tag` header), `/status` and `/owner` always ask not to be listed. `/robots.txt` lets every page be fetched, so search engines see that. Off, nothing is listed: right for a family's own server. It is not a lock: an install link stays private because only its owner has it. |
| `INDEXNOW` | on | With `SEARCH_INDEXING=on` and an `https` `PUBLIC_URL`, the server tells Bing, Yandex and the other search engines behind [IndexNow](https://www.indexnow.org) which of those pages changed: the page of a dub that came or went, a list by language that grew or shrank, and `/new` and `/dub-check` when they show other titles. It checks every hour and speaks twice a day at most, two hours after the updates. One of them is told, and tells the others. The first time it names the main pages and the lists, and leaves the dubs already known to the sitemap. Only the addresses of public pages are sent, with a key the server makes itself and shows at `/<key>.txt`. Google does not take part and reads the sitemap. The day of each change is also the page's date (`lastmod`) in `/sitemap.xml`; a page the server has not seen change has none. `off` sends nothing, and the sitemap then has no dates. |
| `OWNER_CODE` | none | Opens the owner page, `/owner` (at least 12 characters; see [Server status](#server-status)). Without it the page is off. |
| `CONFIG_SECRET` | generated | Encrypts the settings: saved links' in the database and those kept in links. If it isn't set, a random secret is created once and kept in the database (`app_settings`), so a self-hosted server needs no setup. Changing or losing the secret breaks every configured link: the apps then say "This install link no longer works. Open Configure to set the addon up again." Keep it out of database backups you share: with it, the saved keys can be read. |

**Which key is used for what:**
- **The server's `TMDB_API_KEY`** runs the background sync that fills the shared rows. Rows are computed once for everyone.
- **A user's key** is used for requests made through their link that reach TMDB, such as the details page of a title that isn't in the database yet. Those requests are rate-limited per key.
- **MDBList has no server key.** Each user's own MDBList key loads their list rows; Seetiyo uses it for nothing else.

**List rows:** items come from MDBList in the list's order, cached for 30 minutes. A row shows 100 titles at a time and reads at most the first 3,000 entries of its list. Titles already in the database show Seetiyo's data (logo, IMDb id); others show MDBList's, and their details page loads from TMDB when opened. If MDBList rejects the key or the daily limit is reached, the row is empty until it works again.

**Saved links** are rows of the `saved_links` table:
- `id`: the link's 16 random bytes (`/s1.<id>/manifest.json`); `collections_id`: the collections link's own 12 random bytes (`/collections/<collections_id>.json`).
- `settings`: compressed and encrypted with AES-256-GCM and `CONFIG_SECRET`, the same way as a link that keeps its settings, so the table alone shows no keys.
- `edit_hash`: the edit code, kept so that the server cannot show it again and a copy of the database alone cannot be checked against guesses. `m1$…` is a code the server made (five words picked at random from the 1,206 in `public/configure/words.js`, about 51 bits), kept as an HMAC keyed by `CONFIG_SECRET`. The words come from the EFF Short Wordlist 1 (CC BY 3.0 US), with words unsuitable for a family app left out; guessing is held back by the rate limits, and a copy of the database alone cannot be checked against guesses. `o2$…` is one the person chose. The setup page first stretches it into a proof (PBKDF2-SHA256, 600,000 rounds, salted with the link) and sends that in place of the code, and the server keeps an HMAC of the proof. Checking a code takes the server well under a millisecond. A browser without WebCrypto (a plain `http://` address other than localhost) sends the code itself, and the server works out the proof, two at a time at most.
- `code_key`: for a code the server made, an HMAC of it keyed by `CONFIG_SECRET`, so the code alone finds its link (`POST /api/config/saved/find`). Null for a chosen code, which works only with the link.
- `used_on`: the last day an app used the link, written at most once a day. **Delete unused links** on the owner page removes the links no app has asked for in six months, and those none ever has that are over a month old; a link whose settings were changed in that time counts as used. Their owners make a new link.
- Wrong edit codes: ten an hour per link, then the link takes none for the rest of the hour. Every try is counted before the code is checked and given back when it was right, so guesses sent all at once are held to ten as well. Codes given alone that find no link: twenty an hour from one address. New saved links: twenty an hour from one address.
- A saved link's settings are read once a minute at most, and a save or delete takes effect at once. Its manifest is sent with `Cache-Control: no-cache`, so the apps ask for it whole each time.

**How a link is built:**
- A saved link is `/s1.<id>/manifest.json`. A link that keeps its settings is `/<token>/manifest.json`, where the token is `u1.` followed by the settings, compressed and encrypted with AES-256-GCM.
- Links are never logged: error logs show `/s1.<redacted>` and `/u1.<redacted>`.
- A link that can't be read gets an empty manifest that asks for reconfiguration, never an error.
- Row ids never change: a row is `ta_latest` whatever the other rows, and so are the Discover lists (`ta_browse_…`), so a collection saved in the app keeps working and Nuvio keeps each row where you put it (it puts an id it has not seen before at the bottom).
- The plain `/manifest.json`, `/catalog/...` and `/meta/...` routes serve the default rows, for an install without a link of its own.

### Server status

**`/status`**, for everyone using the server: whether it works, the library (Tamil films, series, dubs and streaming services, counted as the rows count them), how many of the 17 home rows have titles, when the rows were last updated and when they will be next, and **Check my link**. Its figures are read once a minute at most. It names no link and no setting.
- The state is **Working**; **Working, with a problem** (a step of the last update failed: it is tried again within the hour), **not up to date** (no update for more than two sync intervals) or **Getting ready** (no update yet); or **Not working** (the database does not answer).
- `GET /api/status` gives the same as JSON, with status 503 when the database does not answer: a free uptime monitor can watch it. (`/health` answers the same for containers.)
- **Check my link**: `POST /api/status/link` with `{ "link": "<install link>" }`, thirty an hour from one address. A link made on another server is not checked here: the answer points to that server's status page.

**`/owner`**, for you: set `OWNER_CODE` in `.env` (at least 12 characters), restart, and open `/owner` with that code. The device can remember it. Across the top it says whether everything is in order, or what to look at (a setup check, a failed step, updates more than two intervals late, a row with no titles), each a link to its topic, with the last and the next update. Under it is a topic at a time, each with an address of its own (`/owner#updates`):
- **Setup**: whether the server's TMDB key works (asked of TMDB at most every 10 minutes), whether rows update by themselves, whether links use HTTPS, `PUBLIC_URL`, a proxy in front without `TRUST_PROXY` (or `TRUST_PROXY` without a proxy), `WIKIMEDIA_CONTACT`, where the link secret comes from, `REQUIRE_USER_KEYS`, and the database's size.
- **Updates**: each background job (rows and library, Tamil dubs and remakes, older titles) with every step's last run, its full error and how its runs of the last 30 days went, how often it runs and when next. **Update now** runs the sync at once, after the job at work if there is one; the sync is then due again a full interval later. It is off with `SCHEDULER=off`: run `npm run worker` then.
- **Titles**: every title in the library, found by name or IMDb id, kind, language and year. Open one to see everything stored about it, why it is a Tamil dub or not, and its remakes. You can correct it there: say that it is a dub or is not, take out a wrong remake, fetch it from TMDB again, or hide it from every row, list and search. Updates keep your corrections, and **Undo** takes one back. **Reports from visitors** lists what people said is wrong on the page `/dub-check`, until you correct the title or dismiss the report.
- **What changed**: the Tamil dubs that came and went and the new Tamil titles, a day at a time, each with its reason.
- **How it is used**, **Library** and **Rows**: requests, searches and the most opened rows over 30 days; what the library holds and how dub detection is going; and how many titles each row has.
- **Saved links**: how many, used this week and this month, never used, and **Delete unused links** (it says how many first, and asks).
- **This server**: its version, how long it has run, and what takes room in the database.
- Wrong owner codes: ten an hour from one address, after which none is tried for the rest of the hour. The page shows no one's settings, links or keys.

**The generated link secret.** Without `CONFIG_SECRET`, the secret every link depends on lives in the database, so a database backup keeps your links working. To keep it in `.env` instead, read it once (`psql "$DATABASE_URL" -c "SELECT value FROM app_settings WHERE key = 'config_secret'"`, or with Docker `docker compose exec seetiyo-postgres psql -U postgres seetiyo -c "…"`), put it in `CONFIG_SECRET=`, and restart. Links keep working: it is the same secret.

### Backups

Everything the server stores comes back by itself from TMDB and Wikipedia, except the saved links, the link secret and the corrections you made on the owner page. Lose the first two and every saved link stops working, and their owners have to set Seetiyo up again. A disk can fail, and a free database plan may keep no backups, so make one now and then:

```bash
npm run db:backup                                   # writes backups/seetiyo-<date>.json, never over another
npm run db:restore -- backups/seetiyo-<date>.json   # puts the links, corrections and settings back, then restart
```

For another database, give its env file: `node --env-file=.env.other scripts/backup.mjs`. With Docker alone (no Node on the computer), the database container can do it: `docker compose exec seetiyo-postgres pg_dump -U postgres --data-only -t saved_links -t corrections -t app_settings seetiyo > seetiyo-backup.sql`. To put it back into a new database the server has set up, first remove the secret that server made for itself (`docker compose exec seetiyo-postgres psql -U postgres seetiyo -c 'DELETE FROM app_settings'`), then `docker compose exec -T seetiyo-postgres psql -U postgres seetiyo < seetiyo-backup.sql`, and restart the server. The file holds the links' settings sealed with the link secret and the edit codes only as hashes, but without `CONFIG_SECRET` the secret is in the file too: keep it as safely as a password. With `CONFIG_SECRET` set, keep a copy of it in a password manager as well: a backup is no use without it. `backups/` is never committed.

### An outside status page

`/status` runs on the server it reports on: when the whole server stops (it crashed, its host is down or asleep), nothing answers, `/status` included. On a home server that is plain enough. A server other people use should also be watched from somewhere else, so they can see it is down and you hear about it.

A free way, all on GitHub: [Upptime](https://github.com/upptime/upptime). Make a repository from its template and follow its setup guide, listing your server's `/api/status` address in its settings file (`https://<your server>/api/status`; it answers 503 when the database is down, so that counts as down too). GitHub Actions then checks the server every 5 minutes (GitHub sometimes runs a check a few minutes late), opens an issue when it goes down, and publishes a status page with the uptime history.

A server can answer and still stop updating, when its TMDB key stops working for example, and only `/status` shows it. List the same address a second time to hear about that too. `/api/status` says `"reason":null` when all is well, `"failed"` when a step of the last update failed (the rows still update), and `"late"` or `"never"` when updates stopped or never ran:

```yaml
sites:
  - name: Seetiyo
    url: https://<your server>/api/status
  - name: Seetiyo updates
    url: https://<your server>/api/status
    __dangerous__body_down_if_regex_missing: '"reason":(null|"failed")'
```

Then set `STATUS_PAGE_URL` to that page and restart. The addon's description in Nuvio and Stremio ends with "Status: <the page>", and the setup page and `/status` point to it, so people know where to look before they need it. An address that does not start with `https://` or `http://` is ignored, with a warning in the log and on the owner page.
