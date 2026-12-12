# Options de sortie

Deux options décident comment les fichiers sont nommés et quels fichiers de métadonnées sont écrits à
côté. Elles se règlent globalement (`naming` et `metadata` dans `config.yaml`, ou les Réglages) ou par
bibliothèque (CLI : `--naming` et `--metadata`). Une bibliothèque peut aussi écrire elle-même ses noms
de dossiers et de fichiers : voir [Masques personnalisés](#masques-personnalisés).

| Option     | Valeur    | Effet                                                                                                                            |
| ---------- | --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `naming`   | `with-id` | L’id TMDB figure dans les noms des films et séries, sous la forme `{tmdb-<id>}`                                                  |
|            | `no-id`   | Pas d’id : des noms plus propres, mais le lecteur se fie alors au seul titre et à l’année (par défaut)                           |
| `metadata` | `none`    | Aucun fichier de métadonnées : le lecteur va chercher les siennes                                                                |
|            | `nfo`     | NFO au format Kodi et illustrations : `poster.jpg`, `fanart.jpg`, `clearlogo.png`, ceux des saisons et des épisodes (par défaut) |

- Passer une bibliothèque de `nfo` à `none` arrête l’écriture et laisse ce qui a été écrit : l’onglet Maintenance
  peut mettre ces NFO et images de côté (voir [Maintenance](3-system.md#maintenance)).
- Avec `no-id`, deux œuvres de même titre et de même année sont ambiguës pour le lecteur. Avec `nfo`,
  le NFO dit déjà de quelle œuvre il s’agit (`<uniqueid type="tmdb">`) : l’id dans le nom est donc
  facultatif.
- `nfo` écrit aussi la vignette de chaque épisode, `<file>-thumb.jpg` à côté de la vidéo (l’image fixe
  de TMDB), une par version de l’épisode. L’agent NFO de Plex, Jellyfin et Kodi lisent tous ce nom.
- `nfo` écrit `movie.nfo`, `tvshow.nfo` et un `<file>.nfo` par épisode. Pas de NFO de saison : Plex
  l’ignore. Le NFO d’une série porte aussi l’id TheTVDB (`<uniqueid type="tvdb">`) quand TMDB le
  connaît.
- Quelle combinaison choisir :

| Vous voulez                                            | `naming`  | `metadata` |
| ------------------------------------------------------ | --------- | ---------- |
| Plex avec ses agents par défaut                        | `with-id` | `none`     |
| Plex avec ses agents par défaut, des noms plus propres | `no-id`   | `none`     |
| L’agent « Plex NFO » de Plex (PMS 1.43.1+) ou Jellyfin | `with-id` | `nfo`      |
| Idem, des noms plus propres (le NFO porte l’id)        | `no-id`   | `nfo`      |

Avec `nfo`, l’id dans le nom est un filet de sécurité, au cas où un lecteur ignorerait le NFO ou ne
l’aurait pas encore lu. La documentation de Jellyfin le recommande, mais ni Jellyfin ni l’agent NFO de
Plex n’en ont besoin : tous deux identifient l’œuvre à partir du seul NFO.

## Noms

- **Les caractères interdits** sont retirés (règles de Windows, quel que soit le système), sauf un
  deux-points qui ouvre un sous-titre, écrit `-` : `Avatar : La Voie de l’eau` devient
  `Avatar - La Voie de l’eau`. Aucun réglage ne le modifie. Une bibliothèque organisée avant cela voit
  ses titres à deux-points comme à renommer.
- Un film vit dans `Titre (Année)` (avec ` {tmdb-<id>}` quand `naming` vaut `with-id`), une série dans
  `Série (Année)`, avec des dossiers `Season 01` et des épisodes nommés `Série (2022) - s01e01`.
- **La taille d’image est ajoutée quel que soit `naming`** : un fichier dont le nom en donne une arrive
  sous la forme `Dune (2021) - 1080p.mkv` (ou `Dune (2021) {tmdb-438631} - 1080p.mkv` avec `with-id`),
  de sorte que plusieurs versions d’une œuvre puissent cohabiter (voir
  [les règles plus bas](#règles-valables-pour-toutes-les-combinaisons)). Les exemples du choix de
  nommage dans les Réglages montrent ce cas.

## Masques personnalisés

Une bibliothèque organisée sur place peut nommer ses dossiers et ses fichiers vidéo à sa façon, au
lieu d’utiliser l’un des deux nommages : choisissez **Masques personnalisés** parmi les nommages de son
formulaire dans les Réglages (ou définissez `names` pour la bibliothèque dans `config.yaml`, voir
[Configuration](6-configuration.md#bibliothèques)). Un dossier de téléchargements n’en a pas : il
prend les masques de la bibliothèque où va chaque fichier. Les noms des NFO et des images n’en font pas
partie : ils restent ceux que lisent tous les lecteurs.

Un masque est un modèle avec des variables entre accolades, comme `{title} ({year}) [imdbid-{imdb}]`.
Les noms d’un **type vont ensemble** : une bibliothèque de films définit le dossier et le fichier du
film, une bibliothèque de séries le dossier de la série, le dossier de saison et le fichier d’épisode.
Un type que vous ne personnalisez pas garde son nommage.

| Variable           | Représente                                                                         | Toujours présente |
| ------------------ | ---------------------------------------------------------------------------------- | ----------------- |
| `{title}`          | le titre                                                                           | oui               |
| `{year}`           | l’année                                                                            | oui               |
| `{tmdb}`           | l’id TMDB                                                                          | oui               |
| `{imdb}`           | l’id IMDb (`tt…`), quand TMDB le connaît                                           | non               |
| `{season}`         | le numéro de saison (`{season:02}` complète avec un zéro), séries uniquement       | oui               |
| `{episode}`        | le numéro d’épisode (`{episode:02}`), séries uniquement                            | oui               |
| `{episodeTitle}`   | le titre de l’épisode, séries uniquement                                           | non               |
| `{screenSize}`     | la taille d’image (`2160p`) : celle du nom du fichier, sinon celle que lit ffprobe | non               |
| `{source}`         | la source (`Blu-ray`, `Web`), telle que le nom du fichier la donne                 | non               |
| `{releaseGroup}`   | le groupe de release, tel que le nom du fichier le donne                           | non               |
| `{videoCodec}`     | le codec vidéo lu dans le fichier (`HEVC`, `H264`, `AV1`)                          | non               |
| `{audioCodec}`     | le codec audio lu dans le fichier (`EAC3`, `AC3`, `DTS`)                           | non               |
| `{audioChannels}`  | la disposition de la première piste audio lue dans le fichier (`5.1`, `2.0`)       | non               |
| `{audioLanguages}` | les langues audio lues dans le fichier, deux lettres jointes par `+` (`FR+EN`)     | non               |
| `{hdr}`            | `Dolby Vision`, `HDR10+`, `HDR10` ou `HLG` ; rien pour une vidéo SDR               | non               |

Chaque nom d’un type accepte toutes les variables du type, celui d’un dossier compris :
`Dune (2021) - {screenSize}` comme dossier de film donne un dossier par version. Un film n’a ni saison
ni épisode. Les codecs, la disposition et les langues audio, et `{hdr}` sont lus dans la vidéo avec
`ffprobe` : la sonde qu’une bibliothèque détient déjà sert tant que le fichier n’a pas changé, sinon le
fichier est lu, et un fichier que `ffprobe` ne sait pas lire est retenu avec la raison (il serait mal
nommé plutôt que court). `{screenSize}` fait exception : elle n’est lue que lorsque le nom du fichier
ne donne aucune taille, et elle est omise quand « Lire la taille d’image avec ffprobe » est désactivé
ou que le fichier est illisible.

**Ce qui peut manquer est omis.** Une variable sans valeur (la deuxième colonne dit lesquelles) est
écrite comme rien, avec l’espace ou le séparateur qui la précède. Un groupe entre crochets n’est écrit
que si tout ce qu’il contient a une valeur, avec l’espace qui le précède :
`{title} ({year}) [imdbid-{imdb}] [{hdr}]` donne `Dune (2021) [imdbid-tt1160419] [HDR10]`, et
`Dune (2021)` quand rien d’autre n’est connu. Le texte hors des crochets reste toujours : mettez donc
une étiquette dans le groupe avec sa valeur : `[HDR: {hdr}]`. `{title}`, `{year}`, `{tmdb}`,
`{season}` et `{episode}` sont obligatoires. Une œuvre à laquelle TMDB ne donne aucune année (un film pas encore
sorti) prend l’année du nom de son fichier, et un titre que TMDB laisse vide devient son titre original ; une œuvre
sans année nulle part ne peut pas être nommée par un masque qui utilise `{year}` et vous attend dans Arrivées. Écrivez `\{`, `\}`,
`\[` et `\]` pour une accolade ou un crochet littéral, et en YAML placez entre apostrophes simples un
masque qui contient une barre oblique inverse.

**Un nom personnalisé est conservé tel qu’écrit.** Kinoshelf n’y ajoute rien, pas même l’étiquette de
qualité qu’il ajoute aux noms standard : deux fichiers que vos masques ne distinguent pas attendent
dans Arrivées comme un conflit. Pour conserver plusieurs versions d’une œuvre, mettez la taille
d’image, la source ou le groupe dans le nom du fichier (ou dans celui du dossier, pour un dossier par
version). Une bibliothèque déjà organisée autrement voit ses fichiers comme à renommer, comme pour tout
changement de nommage.

Un masque est vérifié à l’enregistrement, avec un aperçu de ce qu’il donne pour un film et pour une
série, avec tout ce qui est connu et avec le strict minimum. Il est refusé quand il utilise une
variable inconnue, quand il sort de la bibliothèque (`..`, une `/` initiale, une `/` dans un nom de
fichier) ou quand il donnerait le même nom à deux œuvres (`{title}` est requis dans les noms d’une
œuvre, `{season}` dans le dossier de saison, `{episode}` dans le fichier d’épisode). Il avertit
seulement quand un fichier de film ne commence pas par le nom de son dossier, ce dont Jellyfin a
besoin pour regrouper les versions d’un film.

```yaml
libraries:
  - id: films
    name: Films
    source: /media/films
    type: movie
    names:
      movieFolder: '{title} ({year}) [imdbid-{imdb}] [tmdbid-{tmdb}]'
      movieFile: '{title} ({year}) {screenSize} {audioCodec} [imdbid-{imdb}] [tmdbid-{tmdb}]'
```

## Ce qu’écrit `nfo`

| Fichier                                             | Où                                        | Remarques                                                                                              |
| --------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `movie.nfo`                                         | le dossier du film                        | un par film, quelles que soient ses versions                                                           |
| `poster.jpg`, `fanart.jpg`, `clearlogo.png`         | le dossier du film ou de la série         | une œuvre sans logo sur TMDB n’en reçoit pas ; un film écrit à plat ne reçoit aucun fichier à nom fixe |
| `tvshow.nfo`                                        | le dossier de la série                    | porte l’id TheTVDB quand TMDB le connaît                                                               |
| `season01-poster.jpg`, `season-specials-poster.jpg` | le dossier de la série                    | l’agent NFO de Plex, Jellyfin et Kodi lisent ce nom                                                    |
| `<file>.nfo`                                        | à côté de chaque épisode (chaque version) | aucun lecteur ne lit un NFO d’épisode partagé                                                          |
| `<file>-thumb.jpg`                                  | à côté de chaque épisode (chaque version) | l’image fixe de TMDB, en taille originale                                                              |

Le NFO porte aussi les mots-clés de TMDB (`<tag>`, en anglais), la classification par âge (`<mpaa>` :
`FR:16`, `PG-13`, le pays suivant la langue des métadonnées, puis les États-Unis, puis le premier que
liste TMDB), la collection (`<set>`) d’un film qui en a une, et un `<uniqueid>` TMDB. Les images sont
récupérées chez TMDB en taille `standard`, et `original` pour un fanart ou un logo.

### Notes IMDb

La note de TMDB est toujours écrite. **Écrire la note IMDb dans le NFO** (Réglages › Réglages par
défaut, ou l’accueil ; `imdbRatings` dans `config.yaml`) ajoute celle d’IMDb à côté
(`<rating name="imdb">`, avec son nombre de votes), celle de TMDB restant la note par défaut. C’est
**désactivé par défaut, et rien n’est téléchargé tant que ça l’est** : une fois coché, Kinoshelf
récupère le fichier public des notes d’IMDb, qu’IMDb propose pour un usage personnel et non commercial,
au plus une fois par jour, et le garde dans sa propre base de données (jamais livré dans l’image ni
dans le binaire). Le téléchargement apparaît dans le panneau d’activité ; une œuvre que le fichier ne
connaît pas ne reçoit aucune note IMDb. Un téléchargement qui échoue ou est coupé (ou un fichier bien
plus gros que celui d’IMDb) conserve les notes de la veille, et est retenté plus tard.

Un NFO qui existe déjà n’est jamais réécrit par une actualisation : seuls ceux écrits à partir de là
portent donc la note. Pour les réécrire à partir de TMDB (note, mots-clés et classification compris), voir
[Réécrire les NFO](3-system.md#réécrire-les-nfo). Pour ajouter seulement la note aux autres :

- **depuis la page d’un film ou d’une série**, **Ajouter la note IMDb au NFO** ;
- **pour toutes les bibliothèques**, la carte **Ajouter les notes IMDb aux NFO** de l’onglet
  [Maintenance](3-system.md#maintenance).

La note est insérée dans le fichier tel quel, sans requête à TMDB, et **seulement si Kinoshelf a écrit
le NFO et que personne ne l’a modifié depuis** : un NFO venu d’un autre outil, ou changé à la main, est
laissé tel quel et compté. L’ancien fichier est mis de côté dans `<config>/replaced/` et le lot peut
être annulé depuis l’Historique. Comme la tâche sur toutes les bibliothèques, elle attend la fin d’une
analyse, d’un transfert, d’un nettoyage ou d’une annulation en cours.

Un `.nfo` déjà présent à côté d’une vidéo (celui d’un autre outil, modifié à la main) n’est jamais
supprimé ni écrasé : quand Kinoshelf écrit le sien, l’autre reste où il est, et `kinoshelf tidy` le
signale. Les sous-titres accompagnent toujours leur vidéo.

**Les sous-titres du dossier `Subs` d’une release** (`Subs`, `Sub`, `Subtitles`) sont repris eux aussi
et placés à côté de la vidéo sous la forme `<nom de la vidéo>.<langue>.<extension>`, la langue étant le
code ISO 639-1 à deux lettres lu dans le nom du fichier (`2_French.srt` devient `… .fr.srt` ; `.forced`
et `.sdh` sont conservés : `….en.forced.srt`). Les fichiers d’une saison complète vont à leur épisode,
d’après le nom de leur sous-dossier ou d’après leurs numéros de saison et d’épisode. Un fichier dont le
nom ne donne pas la langue reste où il est, de même qu’un deuxième fichier pour une langue déjà prise :
rien n’est renommé au hasard. Le portugais brésilien et le portugais européen sont tous deux `pt`, donc
seul le premier est repris. Le dossier `Subs` vidé disparaît avec le dossier de la release, et une
annulation remet les fichiers en place. L’aperçu d’un renommage liste les sous-titres qui suivent et
dit lesquels restent, et pourquoi.

## Une seule disposition pour tous les lecteurs

La disposition reste aussi proche que possible de ce que lisent les lecteurs (Plex, Jellyfin et Kodi),
de sorte qu’une bibliothèque organisée pour l’un se lit de même chez les autres, avec presque aucun
renommage quand vous changez. Elle utilise une seule balise d’id (`{tmdb-<id>}`), les fichiers NFO
(`movie.nfo`, `tvshow.nfo`, un par épisode), les noms d’images (`poster.jpg`, `fanart.jpg`,
`clearlogo.png`), l’affiche d’une saison (`season01-poster.jpg` dans le dossier de la série,
`season-specials-poster.jpg` pour les épisodes spéciaux), la vignette d’un épisode (`<file>-thumb.jpg`
à côté de la vidéo), les dossiers `Season 01` et les noms d’épisodes (`Série (2022) - s01e01`,
`s01e04-e05` pour un fichier en contenant deux).

Rien n’est propre à un lecteur : Jellyfin veut que le fichier vidéo d’un film commence par le nom de
son dossier, ce que toutes les dispositions font de toute façon.

### Kodi

Kodi lit la disposition avec `metadata: nfo`, si ses sources sont configurées pour cela :

- Réglez la source des films sur **« Les films sont dans des dossiers séparés qui portent le titre du
  film »**, avec le contenu récupéré à partir des **informations locales uniquement** (une source de
  séries n’utilise elle aussi que les informations locales). Sans le premier réglage, Kodi ignore le
  `poster.jpg` et le `movie.nfo` d’un film, et une analyse non récursive ne trouve aucun film.
- Plusieurs versions d’un même film, ou d’un même épisode, apparaissent comme des **entrées
  séparées** : Kodi 21 ne les rattache pas entre elles, et les noms n’y changent rien. Elles peuvent
  être fusionnées à la main dans Kodi (menu « Ajouter une version » / « Gérer les versions »). Kodi 22
  (essayé sur la 22.0rc2) rattache **les films seulement**, et seulement un fichier dont le NFO porte
  `<hasvideoversions>true</hasvideoversions>` ; les épisodes restent des entrées séparées. Kinoshelf
  n’écrit pas cette balise, volontairement : elle aiderait un seul lecteur, pour les films, depuis une
  version qui est encore une release candidate, et Kinoshelf ne réécrit jamais un NFO existant, donc
  les bibliothèques déjà écrites ne l’obtiendraient pas. Plex, Jellyfin et Kodi 21 ignorent la balise.
- Les affiches de saison, les fichiers `s01e04-e05` et la balise `{tmdb-<id>}` (lue comme un indice par
  le scraper TMDB de Kodi) n’exigent rien de plus.

## Règles valables pour toutes les combinaisons

- Les fichiers de métadonnées ne sont jamais écrasés : un fichier déjà présent est laissé tel quel et
  signalé.
- `undo` retire les fichiers de métadonnées qu’un lot a écrits, seulement s’ils sont inchangés (une
  affiche que vous avez remplacée ou un NFO qu’un lecteur a modifié est conservé).
- Après un **déplacement**, le dossier que la vidéo a quitté est supprimé si tout ce qu’il contient est
  un fichier créé par Kinoshelf (NFO et images non touchés). Tout autre contenu fait garder le dossier.
  Les dossiers de téléchargements ne sont jamais nettoyés.
- Changer une image ou une collection remplace des fichiers à dessein : l’ancien va dans
  `<config>/replaced/` et le lot peut être annulé (voir
  [Bibliothèques](2-libraries.md#changer-une-image)).
- Plusieurs versions d’un même film ou d’un même épisode cohabitent dans son dossier, avec la taille
  d’image comme étiquette : `Nightbitch (2024) {tmdb-728949} - 2160p.mkv`, ou
  `Foundation (2021) - s01e01 -
2160p.mkv` dans son dossier de saison. L’étiquette vient du nom du fichier. Quand le nom n’en donne
  aucune et qu’une autre version est déjà là, la taille est lue dans la vidéo avec `ffprobe` (voir
  `detectPictureSize` dans la [configuration](6-configuration.md)) ; un fichier déjà dans son dossier
  n’est jamais renommé sauf si vous le demandez, depuis sa page ou sur une sélection (« Ajouter la
  version au nom »).
