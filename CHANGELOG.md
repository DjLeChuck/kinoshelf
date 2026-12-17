# Changelog

All notable changes to Kinoshelf are written here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/). Each version's section is the text of its GitHub release.

## [Unreleased]

## [1.3.0] - 2026-12-17

### Added

- **Replace a file when a better one arrives** (#17), off by default and set per library: an ordered list of criteria
  (resolution, HDR, video codec, file size), the first that tells the two files apart deciding. A better arrival is
  shown as ready and says which file it replaces; a worse one, a tie, or a work held in several versions is left for
  you to review. The replaced video is moved to a hidden `.kinoshelf-replaced` folder of the library, without being
  copied, and undoing the batch brings it back until the Maintenance tab empties it. A library may instead delete the
  replaced video for good: it then cannot be recovered. Also `replace` in `config.yaml` and `/api/libraries`.
- **Accept as is** in the warning that TMDB does not know the season and episode of some files of a series (a numbering
  of its own, or a season TMDB lacks). The choice is kept for the series, and a season TMDB lacks entirely is accepted
  whole: the next scans match those episodes instead of sending them back to review.
- **Set aside the metadata files** of a library that no longer writes any (#25): in the Maintenance tab, a library whose
  metadata is `none` offers to take aside the NFO and images Kinoshelf wrote and nobody edited since. A report comes
  first, a file you changed or that another tool wrote stays where it is, and the batch is in the History, where it can
  be undone. The same is available as `metadata` in `POST /api/maintenance/tidy`.
- **Write the NFO again** from what TMDB says today (#24), so what was added to the NFO since they were written (a
  rating, tags, the age rating, a change of language) reaches the files already there. From the page of a movie or a
  show, or per library in the Maintenance tab, where a check shows how many NFO would be rewritten and how many are left
  as they are. Only an NFO Kinoshelf wrote and nobody edited since (by hand, or by Jellyfin or Kodi) is replaced; the
  old one is kept and the batch is in the History, where it can be undone. Also `POST /api/libraries/{id}/nfo-regenerate`.

### Changed

- `kinoshelf scan`, `process` and `undo` without `--apply` now work when the config folder cannot be written (a read-only
  mount) instead of failing on the database (#20): `scan` and `process` keep their TMDB answers in memory and say so,
  `undo` reads the journal as it is. With a writable folder nothing changes.
- Changing the collection of movies, or renaming a collection of your own, now runs in the background with a bar in the
  activity panel, instead of holding the page until every movie has been read and its NFO written. It waits while an
  undo, a tidy-up or a run of IMDb ratings is rewriting files.
- The preview of **Organize**, **Complete** and **Add the version to the name** is now worked out when you open it, from
  the files as they are on the disk, instead of replaying what the last scan planned: a subtitle added since, or a file
  another tool moved, no longer makes it wrong. It runs in the background with a progress line, plans four works at a
  time, leaves out a file that is gone or a work TMDB cannot give right now, and the same is done again when you confirm.
- A collection missing from Plex or Jellyfin is no longer looked for every 15 minutes: it is looked for again after a scan
  of the library, and when you ask.

### Fixed

- A scan of a big library no longer makes the pages unresponsive: TMDB answers are written to the cache in batches instead
  of one disk sync each.
- Linking another identity provider account from the settings now ends the sessions the previous one had opened.
- The history no longer reads every analysis ever made to list a page.
- Undoing a batch is refused while a tidy-up or a change of NFO is running, and a tidy-up is refused while an undo, a
  scan or a transfer is running; an NFO moved away while it is rewritten counts as missing instead of failing the run.
- Adding IMDb ratings to the NFO of a large library no longer reads the whole library again for each movie, and an
  NFO over 1 MiB is left alone instead of being read whole. A file of ratings with a line that never ends is refused.
- Choosing TMDB's images for every collection no longer rebuilds the whole collections list for each image.
- Collection images that nothing refers to any more (a rename that replaced another collection's, a choice that failed
  halfway) are removed, daily, once an hour old.
- Two programs (the CLI and the server) starting together on a database to migrate no longer try to apply the same
  migration twice.
- A webhook message or a Jellyfin collection image that times out is no longer sent a second time: the service may have
  received it, which showed a notification twice or made Jellyfin answer with an error. An image upload now waits 60 s.
- The collection of a movie can be applied again when its NFO still names a former one.

## [1.2.3] - 2026-12-11

### Added

- A button collapses every open show of a series library at once.

### Fixed

- The page of a show, a movie or an episode no longer waits for the disk. What lies on it (images, NFO, subtitles,
  ffprobe's details) is read apart and appears when ready, so the page opens at once even when the disk is busy or
  asleep, and a show's images no longer hold up the other requests of the server.
- Paging, searching, filtering or sorting a series list no longer reads every open show again, one request each.
- Collections: only the images a server can take are sent. A collection is looked for once per server instead of once
  per image, a collection the library holds fewer than two movies of is skipped (neither Plex nor Jellyfin creates it
  from the NFO), and the button that sends pending images sends only the collections due now.
- The image dialog of a collection no longer goes blank when the same image is listed twice.
- Signing in through an identity provider: the link made from the settings was saved but never shown ("Not linked
  yet", no sign-in button) when the issuer was spelled differently from the one the provider announces, for
  instance when the address of its discovery document (`…/.well-known/openid-configuration`) was typed. The
  issuer is now read as the provider's base address, and the link keeps the configured one.
- Coming back from the identity provider, the settings page scrolls to the message telling whether the link
  worked, instead of stopping above it.

## [1.2.2] - 2026-12-09

### Fixed

- The links between the pages of the documentation site led to a 404 (`/configuration` was linked as
  `/6-configuration`), and so did the French links to an accented heading. A check of the built pages now fails the
  build on any broken link or anchor.
- The interface no longer slows down while a library is scanned (the first scan of an onboarding in particular).
  Pages read the server again only for what they show: the page of a library ignores another library's scan,
  the panel of running tasks is sent by the server instead of being read twice a second, a view never has two
  reads of the same list in flight, and validating a release no longer announces every file.
- The server no longer holds every request while it works through a big library: matching files whose TMDB answers
  are all cached, storing the collections of the films found and writing the scan's result were each one block of
  up to 1.6 s on a library of 4 000 files, and are now cut into slices (the longest stall measured fell from
  1.6 s to under 0.1 s).

- The server no longer stops answering at the end of a transfer, an undo or the validation of a release. The library's
  rows were written one commit at a time (several per film: the video, its NFO, each image), and the server waits
  for the disk at every commit; on a NAS this froze the page ("server unreachable") with the progress stuck on
  the last file. They are now worked out first and written in lots, letting requests through between two
  (1 450 writes that held the server for 12 s on a library of 3 000 films now take 40 ms).
- The end of a transfer, an undo and a validation say what they are doing: "Updating the library…" with its own count,
  and for a validation "Reading the files…" then "Saving…", in the activity panel, the library page, the job and the
  button of the arrival.

### Changed

- The log tells, under `scan`, how long a scan held the server up phase by phase (at the `debug` level, as a
  warning past 200 ms), so a slow scan can be told from a slow page.
- `GET /api/events` now documents what an event carries: the library, arrival folder, job or file it is about
  (nothing: everything), the `activity` state sent whole, and its limits.

## [1.2.1] - 2026-12-07

### Fixed

- A film whose name reads as an episode (`Jeanne Dielman, 23, quai du Commerce, 1080 Bruxelles (1976)`, where the
  numbers of the title and the folder repeating the name made guessit see S10E23E80) is read as a film again,
  and a file the numbers alone make doubtful is left unknown rather than taken for an episode.
- In Arrivals, the library menu follows the candidate you choose, not the name's reading: a film read as an
  episode can be validated into a movie library instead of being stuck on the series one.
- A film TMDB gives no release date (`release_date: ""`) is named with the year of its file instead of being
  held back as "the target name cannot be built", and a title TMDB leaves empty falls back to the original one.
  When a name still cannot be built, the panel now says why.
- A title written with a ligature (`Le cœur qui bat`, `Œuvres`) is no longer told apart from the same title
  without it (`Le coeur qui bat`) when matching a file, and Arrivals no longer explains why a score is "not 100 %"
  when it is 100 %.
- A scan that ends while the probe queue is waiting no longer makes it read, and log as a failure, a file the
  library has just dropped (a 0-byte file taken for a sample, a file that went away).
- **Analyse everything again** in Arrivals sets aside the waiting files that are no longer on the disk (handled by
  hand, or by another tool) instead of listing them as "to process" for ever.

## [1.2.0] - 2026-12-02

### Added

- You can sign in to the web UI through an OpenID Connect provider (Pocket ID, Tinyauth, Authelia, Authentik…)
  instead of typing the API key. **Settings › Single sign-on (OIDC)** takes the provider's address, client ID
  and secret, shows the redirect URI to register, tests the configuration and links your account; the sign-in
  page then offers a button. Only the identity you linked can open a session, the API key keeps working
  everywhere, and replacing it signs every session out. The block can come from `KINOSHELF_OIDC_*`
  (read-only in the Settings), and `KINOSHELF_PUBLIC_URL` gives the address behind a proxy. The ID token's
  signature is checked against the provider's keys. See the new [Single sign-on](docs/10-single-sign-on.md)
  guide, including a recipe per provider (#22).
- On a touch screen, the buttons that carry a tooltip show a small “?” beside them: a tap opens the help, a second
  tap or a tap elsewhere closes it. A long press still works, and nothing changes with a mouse or a keyboard. The
  dense places (table rows, chips) keep the long press only (#29).
- The History is easier to navigate when it holds many lines: each batch says what it did (“3 NFO · 2 images”)
  and carries a type (transfer, metadata written, NFO rewritten, images replaced, tidy-up) that the **Type**
  menu filters on (its **Analysis** entry replaces the “Show every analysis” box and lists the analyses that moved
  nothing), next to **Status** and a **From** / **To** period. The lines are grouped by day under headers
  that fold, and the filters live in the address, so a link opens the page already filtered. `GET /api/history`
  takes `type`, `status`, `since` and `until`, and gives each line its `type` and `content` (#30).
- The System › Logs page can reach lines older than the first page: it shows 25 lines (50 or 100 from the **Lines per
  page** menu), **Show older lines** adds the next page under the list (following pauses, filters stay), and the status says "25 of 1,240 matching lines"
  while the list is cut. `GET /api/logs` takes a `before` cursor and answers `total` and `older` (#34).
- With several arrival folders, Arrivals lets you list one folder at a time (`?source=<id>`): the badges
  and "Set aside all" follow the folder chosen. With a single folder nothing changes on screen (#28).
- A video far smaller than the others in its folder (under 5 % of the largest and under 256 MiB: a sample or a
  trailer with an ordinary name) is left out of a scan, an analysis and the CLI, and each one is told: a line in
  the System logs (`scan`), a notice from `kinoshelf scan` and `process`, a list on the job's page in the
  History, and a note on the library page after a scan. Loose files of an arrival folder are never compared
  with each other (#19).
- Arrivals tells when a file is already in its destination library, under another name: the same file (a
  hard link) or one of the same size is listed under a new **Already in the library** state, never ready and
  never taken by "Transfer all". The same work in a file of another size waits in "To validate" with the
  file it would sit beside, and validating it adds a second version. A series release moves there only when
  every episode is. "Process anyway" sends such a file back to review (#32).
- Arrivals compared again with a library whenever it changes (a scan ends, a transfer, an undo): analysing the
  downloads folder before scanning the libraries no longer leaves the duplicates "Ready". No search on TMDB (#32).
- A library organized in place is scanned when it is made, and at start if it never was, and the analysis of
  an arrival folder (or a transfer a watched folder starts by itself) waits for such a scan, so the files
  already in a library are set aside from the first analysis, whatever made the libraries (#32).
- **Detect the files already in the libraries**, at the top of Arrivals, scans each library again and sets
  aside the waiting files it holds (#32).
- Arrivals ignores in bulk: **Ignore all the files already in the library** in one click, and tick boxes to
  ignore or transfer several releases together (`POST /api/entries/ignore`) (#32).
- The documentation exists in French: every page of the site has a French edition under `/fr/`, with its own
  screenshots, and a language menu on each page. English stays the source, and the `Docs` workflow says which
  French pages are outdated (`make docs-i18n`) without ever blocking the build.

### Changed

- The installation page and the Docker Compose example say who can reach Kinoshelf with `'8484:8484'` or
  `'127.0.0.1:8484:8484'`, and that the folder picker shows every folder the container's user can read.
- The Configuration page now says where a webhook may point (anywhere, the local network included, on purpose) and
  what that means for who holds the API key.

### Fixed

- An image already in place that is larger than 20 MB is refused instead of being loaded whole when you use a movie's image for a collection or view it, and a collection's id from Plex is written as one path segment.
- Two undos can no longer run at the same time (the second is refused until the first ends): on batches that touched the same file they could trip over each other and report a file as skipped.
- TMDB images are downloaded without following a redirection, like TMDB's answers and the images shown in the web UI.
- An image is recognised by its whole PNG signature or its JPEG marker, not by its first two bytes, when you choose a collection image from TMDB or from a movie.
- A show's files (`tvshow.nfo`, posters…) are no longer reported missing when the disk fails to answer (an I/O error, a share that went away): only a file that is not there counts as missing, and the previous result is kept until the next successful look.
- A subtitle or NFO that is a symbolic link is no longer taken along with its video: a release is untrusted, and a
  link pointing at another file would have been copied into the library or moved in as a link. Such a file is left
  where it is, and the copy, move and hardlink steps refuse a source that is a link.
- On a phone, the **back to top** button no longer sits under the activity pill.
- Choosing TMDB's images no longer replaces an image the owner chose while it runs.
- A collection with a long name (200 characters) can be renamed and given images again (the router answered 414).
- A failure when an undo ends can no longer end the server.
- Adding IMDb's rating to one movie's NFO waits for a running scan, transfer, undo or tidy-up, like the task over every library.
- A connection cut while the IMDb ratings download no longer ends the server or leaves the task stuck; the download and the unpacked file are bounded, and no redirection is followed.
- Undoing a batch whose transfer is still being written is refused (409), instead of marking the files written afterwards as undone without reverting them.
- Linking your account to an identity another account already holds no longer removes the link you had: the
  change is made as a whole or not at all.
- Single sign-on over plain `http` now needs a private or loopback IP address (or a name, or a host you listed in
  `KINOSHELF_ALLOWED_HOSTS`): a public IP address in `http` is refused, since the sign-in would cross the internet in
  clear. Use HTTPS for a provider on the internet.
- `kinoshelf-server notify` wipes the secrets of your settings (API keys, webhook addresses and headers) from what it
  prints, as the server's log does: a failure's text can carry an address or a token.
- A custom image address can no longer reach the local network through an IPv6 form that embeds an IPv4 address
  (NAT64, 6to4, Teredo, site-local): only global IPv6 addresses are accepted, and a 6to4 one is judged by the IPv4
  address it carries.
- A folder path with a NUL byte, or longer than 4096 characters, and a library search over 200 characters are
  refused as a bad request instead of failing with a server error.
- One log line can no longer fill the log with a huge value (long fields are cut at 2000 characters), and the
  “wrong API key” lines are limited to 20 a minute, the rest being counted in the next one, so a flood of refused
  requests does not push everything else out of the log.
- Dependencies with known denial-of-service advisories are updated (`fast-xml-parser`, which reads Plex's answers,
  and `@fastify/static` with its `glob`/`minimatch`), and so are the development tools' (the docs site's `vite`,
  `minimatch`, `cross-spawn`): `pnpm audit` reports nothing.
- TMDB answers and posters are read as they arrive and cut off past a limit (5 MB for an answer, 2 MB for an
  image), and a redirection from TMDB is refused instead of followed (the v3 key travels in the address): a
  misbehaving proxy or a compromised host can no longer fill the server's memory or lead it elsewhere. The answers of
  Plex, Jellyfin and webhooks are cut off at 20 MB the same way.
- A list can no longer be asked for a page a billion lines deep: `offset` is capped (100 000, and 10 000 for the
  History, which reads every line it skips), so one request cannot make the server read the whole journal.
- Starting a single sign-on can no longer be used to flood the server: one address keeps at most 5 attempts in
  flight, so it cannot push out yours, and an identity provider that does not answer is not asked again for 5 seconds.
- The sign-in page no longer tells a stranger why a single sign-on attempt failed (not set up, account not linked,
  provider unreachable and its error text): the answer is the same for all of them and the cause is in the log.
- Behind a proxy that ends TLS and `KINOSHELF_PUBLIC_URL` set (no `KINOSHELF_TRUST_PROXY`), the session cookie from the
  API-key sign-in was not `Secure` while the OIDC cookies were. Every cookie now follows the same rule.
- A file of an organized library that you validate by hand (choosing its work in "To validate") was taken
  for a duplicate of itself and set aside as already in the library: it stayed under "To organize" but a
  rename answered "This selection has nothing left to do". A library file is never its own duplicate now.
- The wrong-key limit counts an IPv6 client by its /64, so rotating addresses no longer dodges it, and the log
  warns once when a request carries `X-Forwarded-For` while `KINOSHELF_TRUST_PROXY` is not set (every client
  then counts as the proxy). The installation guide explains both.
- The database (and its `-wal`/`-shm` files), the backups and the logs are now readable by their owner only,
  and a config folder Kinoshelf creates is `0700`. They hold the Plex sign-in key and the path of every
  file, and used to follow the umask (often readable by the group and others). Files from an earlier version
  are closed at the next start.
- `/index.html` is served with the same content security policy, `X-Frame-Options` and referrer policy as `/`:
  it could be framed and ran without a policy.
- A library's folder is now judged where the disk reads it: `..` and links are resolved before checking that
  two libraries do not share or nest their folders, so a link can no longer get round the rule. `/etc` and
  `/boot` join the system folders refused, and so does Kinoshelf's own config folder (`replaced/` and the
  backups would have been scanned as media). A source is saved without `..` or a trailing slash.
- Tidying a library no longer removes an empty folder that has no twin: it may be the mount point of a share that is
  not mounted, which looks exactly like one. An empty folder now goes only beside a folder holding a video with the
  same name, as the others do.
- Starting a single sign-on no longer builds the redirect address from a `Host` header anyone could send: without
  `KINOSHELF_PUBLIC_URL` or a declared proxy, only a local name or IP address (or one in
  `KINOSHELF_ALLOWED_HOSTS`) is accepted, and the sign-in page says to set `KINOSHELF_PUBLIC_URL` otherwise.

## [1.1.1] - 2026-11-21

### Fixed

- Signed in with Plex, Kinoshelf now sends the media server the token plex.tv lists for it instead of the
  sign-in's own token, which a server refused (`HTTP 401`) when reached through an address that requires
  authentication (a public address, a remote server, a network not allowed without auth): refreshes after a
  transfer, the notification test, collection images and the Health card (#31).

## [1.1.0] - 2026-11-20

### Added

- A library organized in place can now write its folder and file names its own way, from its form in the
  settings ("Custom masks" among the namings, or `names` in `config.yaml`): `{title}`, `{year}`, `{tmdb}`,
  `{imdb}`, `{season:02}`, `{episode:02}`, and what the video says: `{screenSize}`, `{source}`, `{releaseGroup}`, plus the
  codecs and dynamic range read from the file (`{videoCodec}`, `{audioCodec}`, `{audioChannels}` as `5.1`, `{audioLanguages}` as `FR+EN`, `{hdr}`). Any of them can also
  name a folder, which gives one folder per version. A `[group]` is left out,
  with the space before it, when a value in it is missing (`[imdbid-{imdb}]`). The names of a type go together (a
  movie's folder and file; a series' folder, season folder and episode file) and are kept as written: nothing
  is added to them, so two files they do not tell apart wait in Arrivals as a conflict. They are checked when
  saved (unique per work, inside the library) with a preview, and a warning when a movie file does not start
  with its folder's name (Jellyfin's rule). `{screenSize}` falls back on the picture's size read with ffprobe when the file name gives none (unless "Read the picture size with ffprobe" is off). The NFO and image names stay the ones every player reads. A name that
  uses the codecs needs the file read with ffprobe: a file it cannot read is held back with the reason. The
  parser now reads `[tmdbtvid-…]` and `[tmdbmovieid-…]` tags back (#12).

- A scan, or any analysis, can now be cancelled while it is queued or running, from the library page
  ("Cancel the scan") and from the activity panel. Nothing is stored: the library keeps the rows its last scan
  left, and the History lists the job as cancelled, not failed, where "Send again" is offered (#8).

- The NFO can now carry IMDb's rating beside TMDB's (`<rating name="imdb">`, with its vote count). It is opt-in
  (Settings › Processing, `imdbRatings` in `config.yaml`) and nothing is downloaded until it is ticked: Kinoshelf
  then fetches IMDb's public ratings file, offered for personal, non-commercial use, at most once a day, and
  shows the download in the activity panel. Only the NFO written afterwards carry it. The Maintenance tab shows
  what was downloaded (whether the setting is on or not) and can forget it. The sheet of a movie or a show now lists
  its ratings (IMDb's when available, TMDB's), the number of votes in a tip. An NFO written before the setting
  was on gets the rating on request: one work from its sheet, or every library from the Maintenance tab. Only an
  NFO Kinoshelf wrote and nobody edited is rewritten (the old one is set aside, the History undoes the batch) (#13).

- Movies and series libraries are now optional: someone who keeps only movies, or only series, no longer
  has to create a library they will not use. The welcome and the settings accept one folder, an arrival
  folder can send to one kind only, and a file of a kind nobody keeps waits in Arrivals with the reason
  (and a link to the settings) instead of going to another library or failing at transfer time (#6).

- The main buttons of a library (Organize, Complete, Add the version to the name, Scan again, Change the
  match) and of Arrivals (Validate, Transfer, Ignore, Analyse everything again) now explain themselves in a
  tooltip that opens on hover or keyboard focus, closes on Escape, and opens on a long press on a phone,
  instead of the browser's slow native one (#27). The other hints (the counts of missing episodes, the
  metadata marks, the subtitle languages, a webhook's attempts, the time of a log line) use it too.

- "Add the version to the name…" is now a bulk action: tick movies in a library's list, or shows in its tree,
  and name every one of their files with its picture size, with a preview first, as the page of one movie or
  episode already did. Any movie or show can be ticked for it, not only those to rename or refresh (#15).

- The naming choice in the Settings, the library form and the welcome now says that a file whose name gives a
  picture size is named with it (`Movie (2024) - 1080p.mkv`), and points to the "Read the picture size with
  ffprobe" setting (#7).

- An IMDb id in a name (`{imdb-tt0083658}`, `[imdbid-tt0083658]`) is now used: TMDB says which work it
  designates, that work joins the candidates (so a title the search misses is still weighed) and gets the
  same bonus as a TMDB id, only when its title, season and year agree.

- The subtitles of a release's `Subs` folder now follow the video, named `<video>.<language>.<ext>`
  (`2_French.srt` becomes `….fr.srt`, with `.forced` and `.sdh` kept). A file whose language the name does
  not give stays where it is. `.smi` and `.mks` files travel too.

- The sheet of a movie or an episode now lists the **subtitle files** beside each version (`Français (forcés)`,
  `English (malentendants)`), apart from the tracks inside the video. The preview of a rename says which
  subtitles of a `Subs` folder stay behind and why (no language in the name, language already taken), and
  so does `kinoshelf scan` and `process` (with `leftBehind` in `--json`).

- **Tidy up the subtitles of a `Subs` folder** in a library organized in place (`kinoshelf tidy --subtitles`, and a
  box in System › Maintenance): they go next to their video as `<video>.<language>.<ext>`, as for an arrival.
  A video already named as the profile wants never went through those rules. Undoable.

- The panel of an arrival now says **why the best match is not a full score**: title, year, type, country,
  installment, a close runner-up, or an id or installment that contradicts the year.

- A **back to top** button on long pages.

### Changed

- On a phone (640 px and below) the library tables drop their tick columns (NFO, poster, fanart, logo,
  thumbnail), and a series tree its year and seasons columns: the sheet of the work says the same, and the
  table fits the screen without scrolling sideways (#14). Where the page of a work or of a collection has no
  room beside the list, it opens as a sheet over it, never under it, and the versions scroll on their own.
  On a narrow screen the header folds the theme, the language and the sign-out into a menu.

- "Add the version to the name…" now only renames: it no longer writes the NFO and images that are missing
  (that is what the refresh is for), and a `.nfo` beside the video travels with it.
- "Rename…" is now "Organize…" and "Refresh…" is "Complete…": the first also writes what the profile expects
  beside the video, the second only what is missing. The movie page's separate "Write the missing files…"
  button, which did the same as the refresh, is gone.

- A library whose folder contains another's (or lies inside it) is now refused with a clear error
  (`library.source-overlaps`), the case being a downloads folder that held the whole media folder
  (`/media` beside `/media/movies`), which made every library file an arrival (#10, #11).

- The Settings, the welcome and the folder forms now tell **final files** from **downloads**: "Library" only names
  a folder that holds your final files, and the folders where downloads land are "Downloads folders". The
  Settings section is called "Folders", and a notice in the welcome and in each form says what the folder
  must hold (#10).

- The folder a move leaves behind is now removed when its sub-folders hold only what Kinoshelf made or
  nothing (an emptied `Subs`).

- A video `ffprobe` cannot read is now said so: one log line with its path and `ffprobe`'s reason (no
  stack), an Unreadable badge on its version, and a warning on the System page.

- The welcome now opens on **Arrivals** when its setup created a downloads folder, since that is where what the
  folder picks up waits, instead of an empty Libraries page.

- The activity panel folds the scans of one watched folder into a single line: a folder queues one scan per
  release, so a hundred arrivals no longer make a hundred lines. A failed scan stays apart, with its cause.

### Fixed

- Arrivals no longer slow down with the size of a release: the episodes TMDB has no number for were
  read once per file, so a release of thousands of files cost thousands of reads of the whole release (#10).

- A capitalized word opening an episode title (`Au nom de la mère`) is no longer read as a country (`AU`),
  which penalized the right series for not being Australian.

- A scan of an arrival folder in the activity panel now links to Arrivals instead of a library page it does
  not have; a job of no library, or of one deleted since, links to the History.

- A link to a section of the Settings (`/settings#processing`) keeps the section it names, instead of the
  last one.

- The image dialog keeps a fixed height while its tabs load.

- **Transfer** in the panel of an arrival no longer turns into **Validate** when the list is read again while the
  panel is open.

- The page no longer scrolls behind a dialog or a sheet while one is open.

## [1.0.0] - 2026-11-16

First stable release.

### Added

- **Identification and renaming** of movies and series already on disk: parsing with guessit, matching
  against TMDB (a score and a threshold decide, anything uncertain waits for review), a plan you can
  preview, then execution. Nothing touches the disk without a validated plan, and a destination file is
  never overwritten.
- **Undo**: every batch is journaled and can be undone from the History or with `kinoshelf undo`.
- **Two layout axes** for any player: `naming` (`with-id` or `no-id`) and `metadata` (`none` or `nfo`),
  global or per library. One layout reads the same under Plex, Jellyfin and Kodi.
- **NFO and artwork** (poster, fanart, clear logo, season posters, episode thumbnails), also for a
  library that is already organized, with a dialog to change any image.
- **Several versions** of a movie or an episode, told apart by picture size, source or release group,
  listed once with their coverage.
- **Collections** (sagas) written to the NFO, with a Collections screen and poster and background sent
  to Plex and Jellyfin.
- **Series validated as a release**, not file by file, with the missing episodes of each show.
- **Libraries** organized in place, and arrival folders that send what lands in them to a movie and a
  series library, with a watcher for folders that only hold finished downloads and
  `kinoshelf submit` for a download client's on-completion hook.
- **Web UI** in French and English: welcome page, Libraries, Arrivals, History, Settings and System
  (health, logs, TMDB usage, maintenance, diagnostic archive), with an activity panel for background
  tasks.
- **Maintenance**: tidy-up of empty folders and metadata named after the video, database backup and
  compaction, emptying of `replaced/`.
- **Notifications**: webhooks, and library refreshes on Plex (signed in with a Plex account) and
  Jellyfin.
- **REST API** with an OpenAPI document, protected by an API key.
- **Command line**: `scan`, `process`, `undo`, `tidy` and `submit`, with `--json` output.
- **Distribution**: a multi-architecture Docker image (`ghcr.io/djlechuck/kinoshelf`) and standalone
  binaries for Linux (x64, arm64) and macOS (arm64), with ffprobe included and a `SHA256SUMS` file.
- **Documentation** site built from `docs/`.

[Unreleased]: https://github.com/DjLeChuck/kinoshelf/compare/v1.2.3...HEAD
[1.3.0]: https://github.com/DjLeChuck/kinoshelf/compare/v1.2.3...v1.3.0
[1.2.3]: https://github.com/DjLeChuck/kinoshelf/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/DjLeChuck/kinoshelf/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/DjLeChuck/kinoshelf/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/DjLeChuck/kinoshelf/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/DjLeChuck/kinoshelf/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/DjLeChuck/kinoshelf/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/DjLeChuck/kinoshelf/releases/tag/v1.0.0
