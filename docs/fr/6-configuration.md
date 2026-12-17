# Configuration

Tout peut se régler depuis les Réglages de l’interface web. Ils sont enregistrés dans `config.yaml`,
dans le répertoire de configuration (`/config` sous Docker), à côté de la base `kinoshelf.sqlite`.
Modifier le fichier à la main fonctionne aussi.

## Variables d’environnement

| Variable                        | Rôle                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `TMDB_API_KEY`                  | votre propre clé TMDB (ou `apiKey.tmdb` dans `config.yaml`)                                             |
| `KINOSHELF_API_KEY`             | la clé d’API du serveur, 32 caractères au moins (sinon `api-key create`)                                |
| `KINOSHELF_ALLOWED_HOSTS`       | d’autres noms d’hôte par lesquels la première clé peut être créée (séparés par des virgules)            |
| `KINOSHELF_TRUST_PROXY`         | adresses ou plages de proxys dont les `X-Forwarded-*` sont crus, ou `true`                              |
| `KINOSHELF_PUBLIC_URL`          | l’adresse à laquelle le navigateur joint Kinoshelf, `https://hôte[:port]` (authentification unique)     |
| `KINOSHELF_OIDC_ISSUER`         | authentification unique : tout le bloc `oidc` vient alors de `KINOSHELF_OIDC_*`                         |
| `KINOSHELF_OIDC_CLIENT_ID`      | authentification unique : l’identifiant client                                                          |
| `KINOSHELF_OIDC_CLIENT_SECRET`  | authentification unique : le secret client                                                              |
| `KINOSHELF_OIDC_SCOPES`         | authentification unique : les portées, séparées par des espaces ou des virgules                         |
| `KINOSHELF_OIDC_USERNAME_CLAIM` | authentification unique : la revendication qui vous désigne (par défaut `preferred_username`)           |
| `KINOSHELF_OIDC_BUTTON_LABEL`   | authentification unique : le texte du bouton                                                            |
| `KINOSHELF_LOCALE`              | langue par défaut de l’outil, `fr` ou `en` (sinon `LANG`)                                               |
| `KINOSHELF_METADATA_LANGUAGE`   | langue par défaut demandée à TMDB, par ex. `fr` ou `en-US` (sinon celle de l’outil)                     |
| `KINOSHELF_HOST`                | adresse d’écoute (par défaut `0.0.0.0`)                                                                 |
| `KINOSHELF_PORT`                | port (par défaut `8484`)                                                                                |
| `KINOSHELF_CONFIG_DIR`          | répertoire de configuration, contient `config.yaml` et `kinoshelf.sqlite`                               |
| `KINOSHELF_WEB_DIR`             | interface web compilée à servir (trouvée seule dans l’image Docker)                                     |
| `KINOSHELF_LOG_LEVEL`           | niveau de journal au démarrage : `debug`, `info` (par défaut), `warn`, `error`                          |
| `KINOSHELF_URL`                 | CLI uniquement : le serveur auquel parle `kinoshelf submit` (par défaut `http://localhost:8484`)        |
| `KINOSHELF_FFPROBE`             | `ffprobe` à lancer (par défaut : celui à côté du binaire `kinoshelf`, sinon le `PATH`)                  |
| `KINOSHELF_TMDB_URL`            | base de l’API TMDB, pour un proxy ou des tests (par défaut `https://api.themoviedb.org`)                |
| `KINOSHELF_TMDB_IMAGES_URL`     | base des images TMDB (par défaut `https://image.tmdb.org/t/p`)                                          |
| `PUID`, `PGID`                  | Docker uniquement : l’utilisateur sous lequel tourne Kinoshelf (voir [Installation](0-installation.md)) |

`TMDB_API_KEY` et `KINOSHELF_API_KEY` l’emportent sur ce que les Réglages pourraient enregistrer : les
Réglages affichent alors le champ désactivé, disent d’où vient la valeur, et l’API refuse la
modification. Une valeur enregistrée et jamais utilisée serait pire qu’un refus.

`KINOSHELF_OIDC_ISSUER` prend tout le bloc `oidc` dans l’environnement, celui du fichier compris (voir
[Authentification unique](10-single-sign-on.md)) ; il est en lecture seule dans les Réglages et l’API
répond 409 (`settings.oidc-from-env`).

`KINOSHELF_LOCALE` et `KINOSHELF_METADATA_LANGUAGE` ne sont que des **valeurs par défaut**, utilisées
tant que `locale` / `metadataLanguage` n’est pas définie (puis `LANG`, puis `en-US`) ; les Réglages
présélectionnent ce qui est utilisé.

## `config.yaml`

```yaml
apiKey:
  tmdb: ...
  plex: ... # Plex token typed by hand, optional: Settings can sign in with Plex instead
  jellyfin: ...

oidc: # sign in through an identity provider, see Single sign-on
  issuer: https://id.example.com
  clientId: kinoshelf
  clientSecret: ...
  # scopes: [openid, profile, email]
  # usernameClaim: preferred_username
  # buttonLabel: Pocket ID

locale: fr # language of the tool itself: fr or en
metadataLanguage: fr # language of the titles fetched from TMDB, e.g. fr or en-US
naming: no-id # no-id (default) or with-id, see Output options
metadata: nfo # nfo (default) or none, see Output options
mode: hardlink # copy, hardlink or move (default: move in place, copy to another folder)
threshold: 85 # minimum score for an automatic match, 0 to 100 (default 85)
retentionDays: 30 # days after which a settled job is forgotten, 0 keeps all
detectPictureSize: true # read a video's size with ffprobe when its name says none (default)
allowLocalImageUrls: false # let a custom image address point at the local network (default off)
imdbRatings: false # download IMDb's ratings file and write the rating in the NFO (default off)
backupKeep: 3 # database backups kept by the Maintenance tab
replacedRetentionDays: 30 # days before "Empty replaced/" deletes a file set aside, 0 = all

libraries:
  - { id: films, name: Films, type: movie, source: /media/Movies }
  - id: series
    name: Series
    type: series
    source: /media/TV
    replace: # optional: replace a video when a better one arrives
      criteria: [{ by: resolution }, { by: codec, prefer: hevc }]
      keep: true
  - id: downloads
    name: Downloads
    source: /downloads/complete
    into: { movie: films, series: series }
    watch: true

watch:
  settleSeconds: 30
  pollSeconds: 0
  apply: false

notify:
  plex:
    url: 'http://plex:32400'
    section: 2 # optional: force one Plex library
    paths: [{ from: /media, to: /data }] # optional: the paths as Plex sees them
  jellyfin: { url: 'http://jellyfin:8096' }
  webhooks:
    - { url: 'https://ntfy.sh/my-topic', format: ntfy, on: [transferred, failed, needs-review] }
    - { url: 'https://example.org/hook', headers: { Authorization: 'Bearer …' } }
```

### Options globales

| Clé                     | Valeurs                      | Par défaut                                | Rôle                                                                                                 |
| ----------------------- | ---------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `locale`                | `fr`, `en`                   | `KINOSHELF_LOCALE`, `LANG`, sinon `en-US` | langue de l’outil et des notifications                                                               |
| `metadataLanguage`      | un code TMDB (`fr`, `en-US`) | celle de l’outil                          | langue des titres, résumés et logos demandés à TMDB                                                  |
| `naming`                | `no-id`, `with-id`           | `no-id`                                   | la balise `{tmdb-<id>}` dans les noms ([Options de sortie](5-output-options.md))                     |
| `metadata`              | `nfo`, `none`                | `nfo`                                     | NFO et illustrations à côté des vidéos                                                               |
| `mode`                  | `copy`, `hardlink`, `move`   | automatique                               | comment un fichier arrive à destination (le `mode` propre à un dossier de téléchargements l’emporte) |
| `threshold`             | 0 à 100                      | 85                                        | score minimal pour une correspondance automatique                                                    |
| `detectPictureSize`     | `true`, `false`              | `true`                                    | lire une taille avec `ffprobe` quand le nom n’en donne pas et qu’une autre version est là            |
| `allowLocalImageUrls`   | `true`, `false`              | `false`                                   | laisser une adresse d’image de votre choix pointer vers le réseau local                              |
| `imdbRatings`           | `true`, `false`              | `false`                                   | télécharger le fichier des notes d’IMDb et écrire sa note dans le NFO                                |
| `retentionDays`         | nombre entier                | 30                                        | jours avant qu’une tâche réglée soit oubliée (0 garde tout) ; le journal n’est jamais purgé          |
| `backupKeep`            | au moins 1                   | 3                                         | sauvegardes de la base conservées                                                                    |
| `replacedRetentionDays` | nombre entier                | 30                                        | jours avant que « Vider replaced/ » supprime un fichier mis de côté (0 = tout)                       |

Toute clé peut être omise. Le fichier est validé avant d’être écrit (par les Réglages ou à la main), et
une clé inconnue est une erreur. Les commentaires et l’ordre survivent à une modification depuis les
Réglages.

Priorité pour la ligne de commande : les options, puis `config.yaml`, puis les valeurs par défaut. Une
tâche porte les réglages avec lesquels elle a été mise en file, affichés dans l’Historique.

### Bibliothèques

Chaque entrée de `libraries` est soit une bibliothèque, soit un dossier de téléchargements (voir
[Concepts](1-web-ui.md#deux-sortes-de-dossiers)).

| Clé         | Bibliothèque (`type`)                    | Dossier de téléchargements (`into`)               |
| ----------- | ---------------------------------------- | ------------------------------------------------- |
| `id`        | obligatoire                              | obligatoire                                       |
| `name`      | obligatoire                              | obligatoire                                       |
| `source`    | le dossier organisé sur place            | le dossier où arrivent les fichiers               |
| `type`      | `movie` ou `series`                      | —                                                 |
| `into`      | —                                        | `{ movie?: <id>, series?: <id> }`, un au moins    |
| `naming`    | remplace le nommage global               | — (prend celui de sa destination)                 |
| `metadata`  | remplace les métadonnées globales        | — (prend celles de sa destination)                |
| `names`     | ses propres noms de dossiers et fichiers | — (prend ceux de sa destination)                  |
| `mode`      | — (organisée sur place : `move`)         | `copy` (par défaut), `hardlink` ou `move`         |
| `threshold` | remplace le seuil global                 | remplace le seuil global                          |
| `watch`     | —                                        | `true` pour soumettre ce qui arrive dans `source` |
| `replace`   | remplacer une vidéo par une meilleure    | —                                                 |

Règles que le fichier impose : les ids sont des lettres minuscules, des chiffres et des tirets, et sont
générés à partir du nom ; deux dossiers ne peuvent ni partager une source ni se contenir l’un l’autre
(`library.source-overlaps`) ; une source ne peut pas être `/`, `/proc`, `/sys`, `/dev`, `/etc` ni
`/boot`, ni contenir le dossier de configuration de Kinoshelf ni se trouver dedans
(`library.source-in-config`). Les dossiers sont comparés là où le disque les lit, `..` et liens
résolus : un lien vers un dossier qu’une autre bibliothèque lit compte donc comme le même ; `into` doit
désigner des bibliothèques existantes du bon type. Le profil d’une bibliothèque est son propre
`naming`/`metadata`, sinon les globaux, sinon les valeurs par défaut. `names` contient les masques d’un
type, tous ou aucun : `movieFolder` et `movieFile` pour une bibliothèque de films, `seriesFolder`,
`seasonFolder` et `episodeFile` pour une bibliothèque de séries (voir
[Masques personnalisés](5-output-options.md#masques-personnalisés)) ; un masque inutilisable rend le
fichier invalide.

### Surveillance

Voir [Faire entrer les téléchargements](4-getting-downloads-in.md#surveiller-un-dossier).

### Notifications

Après un transfert, Plex ou Jellyfin est invité à actualiser uniquement les bibliothèques concernées, et
chaque webhook est informé de ce qui s’est passé.

- **Formats de webhook** : `generic` (le JSON propre à Kinoshelf : événement, titre, message et
  détails, pour un script, n8n ou Home Assistant), `gotify` (`https://gotify.example/message?token=…`),
  `ntfy` (`https://ntfy.sh/<topic>`, ou votre propre serveur) et `discord` (l’URL du webhook créé dans
  les Intégrations du salon).
- **Événements** (`on`) : `transferred`, `failed`, `needs-review` (par défaut : `transferred` et
  `failed`).
- **En-têtes** : un webhook peut envoyer des `headers` supplémentaires. Les adresses et les en-têtes sont
  des secrets : les Réglages ne les réaffichent jamais, et les journaux les effacent.
- **Où un webhook peut pointer** : n’importe où. Contrairement aux adresses d’images
  (`allowLocalImageUrls`), l’adresse d’un webhook n’est pas confrontée au réseau local, volontairement :
  ntfy, Gotify, Home Assistant ou n8n tournent le plus souvent sur votre propre réseau, souvent sur la
  même machine. Kinoshelf envoie un `POST` (son corps est fixé par le format, jamais lu depuis
  l’adresse) et ne suit pas les redirections : l’adresse que vous saisissez est donc la seule qu’il
  contacte. Seul le détenteur de la clé d’API ou d’une session ouverte peut ajouter ou modifier un
  webhook ; traitez cet accès comme un shell sur le serveur : qui l’a peut faire envoyer à Kinoshelf une
  requête vers toute adresse qu’il peut joindre (l’hôte lui-même, d’autres machines du réseau, l’adresse
  de métadonnées d’un fournisseur cloud), et ne lire que le statut qui revient dans la liste des envois.
  Gardez la clé d’API privée, et sur un réseau partagé restreignez qui peut joindre Kinoshelf (voir
  [Authentification unique](10-single-sign-on.md) et les notes sur le proxy inverse).
- **Bibliothèque Plex** : `section` impose une bibliothèque Plex ; omise, Kinoshelf trouve la bonne à
  partir du dossier où le fichier est allé.
- **Autres chemins** : si le serveur multimédia voit les dossiers sous d’autres chemins, faites la
  correspondance avec `paths: [{ from, to }]` sur `plex` ou `jellyfin`.
- **Connexion à Plex** : dans les Réglages, « Se connecter avec Plex » ouvre plex.tv pour approuver
  Kinoshelf, puis liste les serveurs de votre compte pour en choisir un. Rien à copier : l’accès dure
  une semaine et se renouvelle seul, même si le serveur a été arrêté plus longtemps. Il est conservé
  dans la base de données, pas dans `config.yaml`, et un jeton saisi dans `apiKey.plex` l’emporte sur
  lui. La connexion remplace un jeton saisi ; déconnectez-vous pour en saisir un de nouveau. L’appareil
  reste dans les appareils autorisés de votre compte Plex, où vous pouvez le révoquer.

- **Jellyfin** a besoin de son adresse et d’un jeton (`apiKey.jellyfin`).
- Les images de collection choisies dans une bibliothèque de films sont envoyées à Plex et Jellyfin par
  la même connexion (voir [Bibliothèques](2-libraries.md#collections)).

Vérifiez la configuration sans démarrer le serveur :

```sh
kinoshelf-server notify test                              # reaches every webhook, Plex and Jellyfin
kinoshelf-server notify refresh /media/Movies/Dune --kind movie --dry-run
```

`replace` (désactivé s’il est absent) prend `criteria`, une liste ordonnée d’au moins un critère parmi
`{ by: resolution }`, `{ by: hdr }`, `{ by: codec, prefer: av1 | hevc | h264 }` et
`{ by: size, prefer: larger | smaller }`, et `keep` (`true` par défaut ; `false` **supprime définitivement la vidéo
remplacée**). Voir [Remplacer un fichier](2-libraries.md#remplacer-un-fichier-par-un-meilleur).

`notify refresh <path>` demande à Plex et Jellyfin d’examiner un dossier tel que Kinoshelf le voit
(`--dry-run` montre ce qui serait demandé). Les Réglages ont un bouton **Envoyer une notification de
test** qui fait la même chose que `notify test`.

### Conservation et stockage

`retentionDays`, `backupKeep` et `replacedRetentionDays` figurent dans le tableau ci-dessus ; les
dossiers sous `/config` et ce que chacun contient sont dans
[Système](3-system.md#où-vont-les-fichiers).
