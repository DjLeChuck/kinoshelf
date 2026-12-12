# Ligne de commande

`kinoshelf` est le même cœur que le serveur, sans le serveur. Il est livré dans l’image Docker :

```sh
docker compose exec kinoshelf kinoshelf …
```

et dans le [binaire autonome](0-installation.md#binaire-autonome), qui est le même fichier `kinoshelf` que
le serveur (`kinoshelf serve`). Pour le compiler depuis les sources, voir [Développement](9-development.md).

## Commandes

```sh
export TMDB_API_KEY=...   # your own key, from themoviedb.org

kinoshelf scan ~/Downloads --dest-movies /media/Movies --dest-series /media/TV
kinoshelf process ~/Downloads --dest-movies /media/Movies --dest-series /media/TV           # dry run
kinoshelf process ~/Downloads --dest-movies /media/Movies --dest-series /media/TV --apply
kinoshelf undo --apply    # revert the last batch
kinoshelf submit <path>   # hand a path to a running server (see Getting downloads in)
kinoshelf tidy            # report what clutters the libraries (read-only)
kinoshelf cleanup --apply # remove the temporary files an interrupted copy left
```

| Commande  | Ce qu’elle fait                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| `scan`    | lit et identifie les fichiers d’un dossier ou un fichier, n’écrit rien                                         |
| `process` | planifie les transferts (et les NFO et images) ; n’écrit qu’avec `--apply`                                     |
| `undo`    | annule le dernier lot, ou celui que vous nommez (`undo <batch>`) ; n’écrit qu’avec `--apply`                   |
| `submit`  | envoie un chemin au serveur, `--apply` pour transférer aussi les fichiers identifiés avec confiance            |
| `tidy`    | signale les dossiers sans vidéo et les métadonnées nommées d’après une vidéo (lecture seule par défaut)        |
| `cleanup` | liste, puis supprime avec `--apply`, les fichiers temporaires qu’une copie interrompue a laissés à destination |

### Options de `scan`, `process` et `undo`

| Option                          | Signification                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `--library <id>`                | reprend la destination et les réglages d’une bibliothèque de `config.yaml`             |
| `--dest <dir>`                  | un seul dossier de destination pour les films et les séries                            |
| `--dest-movies <dir>`           | dossier de destination des films                                                       |
| `--dest-series <dir>`           | dossier de destination des séries                                                      |
| `--naming <no-id\|with-id>`     | l’étiquette `{tmdb-<id>}` dans les noms, voir [Options de sortie](5-output-options.md) |
| `--metadata <nfo\|none>`        | NFO et images à côté des vidéos                                                        |
| `--mode <copy\|hardlink\|move>` | la façon dont les fichiers arrivent à destination                                      |
| `--threshold <score>`           | score minimal (0 à 100) pour un traitement automatique                                 |
| `--metadata-language <code>`    | langue des titres récupérés sur TMDB (`fr`, `en-US`)                                   |
| `--apply`                       | écrire réellement (`process`, `undo`, `tidy`, `cleanup`)                               |
| `--json`                        | sortie exploitable par un script : codes et paramètres, jamais de texte traduit        |
| `--lang <fr\|en>`               | langue de l’outil                                                                      |
| `--config-dir <dir>`            | dossier contenant `config.yaml` et la base de données                                  |

`scan`, `process` et `undo` sans `--apply` fonctionnent sur un dossier de configuration qui ne peut pas être écrit
(un montage en lecture seule). `scan` et `process` gardent alors leurs réponses TMDB en mémoire et le disent sur la
sortie d’erreur (ils ne savent pas ce que les exécutions précédentes ont écrit) ; `undo` lit le journal tel qu’il est,
et ne trouve rien à annuler s’il n’y a pas encore de base. Avec `--apply`, le dossier doit pouvoir être écrit.

Les options l’emportent sur `config.yaml`, qui l’emporte sur les valeurs par défaut. Films et séries peuvent aller
dans des bibliothèques distinctes, comme Plex le recommande (`--dest-movies`, `--dest-series`).

### `submit`

`kinoshelf submit <path> [--apply] [--url <address>] [--json]` met un fichier ou un dossier en file d’attente
sur un serveur en marche, pour le script « à la fin du téléchargement » d’un client. Il lit `KINOSHELF_API_KEY`
et `KINOSHELF_URL` (par défaut `http://localhost:8484`) dans l’environnement, si bien que la clé ne figure jamais
dans une ligne de commande. Voir [Récupérer les téléchargements](4-getting-downloads-in.md).

### `tidy`

`kinoshelf tidy [--library <id>] [--json]` est un rapport en lecture seule sur les bibliothèques organisées sur
place (jamais un dossier de téléchargements) : les dossiers sans vidéo à la profondeur d’une œuvre, avec leur
contenu, et, dans une bibliothèque de films, les métadonnées qu’un autre outil a nommées d’après la vidéo
(`<video>.nfo`, `-poster`, `-fanart`, `-clearlogo`).

- `--folders` sort les dossiers sans vidéo (simulation sans `--apply`) : seulement quand ils ne contiennent que
  des NFO, des images et des sous-titres et qu’un dossier voisin contenant une vidéo porte le même nom. Les
  fichiers vont dans `<config>/replaced/`, rien n’est supprimé, et `kinoshelf undo` les remet en place.
- `--files` renomme les métadonnées nommées d’après la vidéo avec les noms de Kinoshelf, ou les met de côté
  quand ceux-ci existent ; annulable. `--with-nfo` ajoute les fichiers `<video>.nfo` qui se trouvent à côté
  d’un `movie.nfo`.
- `--subtitles` range les sous-titres d’un dossier `Subs`, `Sub`, `Subtitles` ou `Subtitle` à côté de la vidéo
  à laquelle ils appartiennent, dans les bibliothèques de films et de séries, sous la forme
  `<video>.<language>.<ext>` (`.forced` et `.sdh` conservés) : ce que reçoivent les arrivées, pour une vidéo
  déjà nommée comme le profil le veut. Un fichier dont le nom n’indique aucune langue, ou un second pour une
  langue déjà prise, reste où il est, et le rapport le dit. Simulation sans `--apply` ; annulable
  (`kinoshelf undo`), rien n’est écrasé.

Le web propose le même outil dans [Système › Maintenance](3-system.md#maintenance).

### `cleanup`

`kinoshelf cleanup [folders…] [--older-than <hours>] [--apply] [--json]` supprime les fichiers temporaires
qu’une copie interrompue a laissés dans les destinations (par défaut : les bibliothèques typées de
`config.yaml`). Seulement les fichiers inchangés depuis au moins 24 heures par défaut (`--older-than`, 1 au
minimum) : un fichier plus récent est peut-être encore en cours de copie.

## Garanties

- Rien n’est écrit sans `--apply`.
- Un fichier existant n’est jamais écrasé.
- Un lien dur qui échoue est signalé au lieu de copier en silence.
- Chaque exécution avec `--apply` est un lot que vous pouvez `undo`.

## Codes de sortie

`0` succès, `1` une exécution ou une opération a échoué, `2` mauvaise utilisation.

## Réglages et langue

Les réglages peuvent vivre dans `~/.config/kinoshelf/config.yaml` (même format que celui du serveur, voir
[Configuration](6-configuration.md)). L’outil parle français ou anglais : `--lang fr|en`, ou votre
paramètre régional.

## Commandes du serveur

```sh
kinoshelf-server                  # start the server
kinoshelf-server api-key create   # print a new API key once (replaces the previous one)
kinoshelf-server notify test      # check the Plex, Jellyfin and webhook setup
kinoshelf-server notify refresh <path> [--kind movie|series] [--dry-run]
                                  # ask Plex and Jellyfin to look at a folder
```

Le binaire autonome n’a pas de `kinoshelf-server` : les équivalents sont `kinoshelf serve`,
`kinoshelf api-key create` et `kinoshelf notify …` (l’image Docker répond aux deux noms).
