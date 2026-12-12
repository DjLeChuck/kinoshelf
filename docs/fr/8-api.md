# API REST

`kinoshelf-server` est une API REST au-dessus du même cœur que la CLI : un script exécuté après un
téléchargement fait un seul appel HTTP au lieu de lancer un outil. L’API sert les propres clients de Kinoshelf
(l’interface web et `kinoshelf submit`) ; elle est documentée en OpenAPI à `/api/openapi.json`.

## Authentification

- `GET /health` est public.
- Tout ce qui se trouve sous `/api`, document OpenAPI compris, exige la clé d’API :
  `Authorization: Bearer <key>`.
- Une adresse qui donne dix clés erronées en dix minutes est refusée avec un 429 jusqu’à la fin de ces dix
  minutes.

Voir [Installation](0-installation.md#première-clé) pour créer la clé.

## Tâches

Une tâche analyse un fichier ou un dossier : lecture, identification, planification.

```sh
curl -X POST localhost:8484/api/jobs -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"path": "/media/downloads/Dune.2021.1080p.mkv", "apply": true}'
```

- **Sans `apply`**, rien n’est écrit : les fichiers attendent dans Arrivées, pour y être vérifiés et validés.
- **Avec `apply`**, les fichiers identifiés avec confiance sont transférés en un lot, et les autres attendent
  parmi les arrivées.

Les transferts sont mis en file d’attente, survivent à un plantage et reprennent au prochain démarrage.

## Routes

L’API sert les propres clients de Kinoshelf (l’interface web, `kinoshelf submit` et les tests de bout en
bout) : une route que personne ne lit est supprimée plutôt que conservée. Le document OpenAPI
(`/api/openapi.json`, derrière la clé) est la référence pour les paramètres et les réponses ; ceci en est la
carte.

| Domaine                   | Routes                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public                    | `GET /health`, la connexion (`/api/session`), la création de la première clé (`POST /api/setup/api-key`) et les navigations du fournisseur (`GET /api/auth/oidc/start`, `/callback`)                                                                                                                                                    |
| Tâches                    | `POST /api/jobs` (analyser un chemin, `apply` pour transférer), `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel`                                                                                                                                                                                                                      |
| Arrivées                  | `GET /api/arrivals` (`?state=ready\|review\|unrecognized\|present`, `?source=<arrival folder id>`, avec `counts` par état), `GET /api/search` (candidats TMDB)                                                                                                                                                                          |
| Entrées                   | `POST /api/entries/{id}/match`, `/preview`, `/ignore`, `/process` (un fichier que la bibliothèque contient, malgré tout) ; `POST /api/entries/ignore` (`{ ids }` ou `{ state, source? }`), `/api/entries/{id}/ignore-present` (seulement les fichiers d’une release que la bibliothèque contient) ; `GET .../match` suit une validation |
| Plans                     | `POST /api/plans/{id}/execute` (avec `entries`) transfère ce que contient un plan                                                                                                                                                                                                                                                       |
| Bibliothèques             | `/api/libraries` et `/api/libraries/{id}` (CRUD), `.../scan`, `.../rescan`, `.../execute` ; `POST /api/naming/preview` vérifie les masques personnalisés                                                                                                                                                                                |
| Contenu des bibliothèques | `.../items`, `.../items/{itemId}`, `.../shows`, `.../shows/{tmdbId}`, `PUT`/`DELETE .../shows/{tmdbId}/seasons/{season}/versions/accepted` ; ce que contient le disque est lu à part d’une page : `.../items/{itemId}/files` (ffprobe, sous-titres), `.../items/{itemId}/presence` et `.../shows/{tmdbId}/presence` (images, NFO)       |
| Métadonnées               | `POST .../libraries/{id}/imdb-nfo` ajoute la note d’IMDb au NFO d’une œuvre ; `POST`/`GET .../libraries/{id}/nfo-regenerate` (`{ dryRun?, tmdbIds? }`, 202, une tâche) réécrit les NFO à partir de TMDB                                                                                                                                 |
| Images                    | `.../items/{itemId}/images`, `.../shows/{tmdbId}/images` et celles d’un épisode, avec `.../preview`                                                                                                                                                                                                                                     |
| Collections               | `.../collection`, `.../collections`, `.../collections/{key}/images`, `/rename`, `/send`                                                                                                                                                                                                                                                 |
| Historique                | `GET /api/history` (filtres `type`, `status`, `since`, `until`), `GET /api/batches/{id}`, `POST /api/batches/{id}/undo` (202, une tâche)                                                                                                                                                                                                |
| Surveillance              | `GET /api/watch`, `POST /api/watch/scan`                                                                                                                                                                                                                                                                                                |
| Réglages                  | `/api/settings`, `/api/settings/api-key`, `/api/settings/tmdb/test`, `/api/onboarding`, `POST /api/auth/oidc/test`, `DELETE /api/auth/oidc/identity`                                                                                                                                                                                    |
| Notifications             | `POST /api/notifications/test`, `/api/plex/auth` (connexion), `/api/plex/servers`                                                                                                                                                                                                                                                       |
| Système                   | `/api/health`, `/api/health/report`, `/api/logs` (+ `/download`, `/level`), `/api/tmdb/usage`, `/api/tmdb/cache`, `/api/maintenance/*`, `/api/diagnostic` (+ `/archive`), `/api/activity`                                                                                                                                               |
| Divers                    | `/api/fs` (sélecteur de chemin), `/api/images/{size}/{file}`, `/api/events` (évènements envoyés par le serveur)                                                                                                                                                                                                                         |

## À savoir

- **Rien de ce qui peut durer ne s’exécute dans une requête.** Une analyse, une annulation, une validation, un
  rangement, une sauvegarde, l’envoi d’images de collection, l’aperçu et l’exécution de `.../libraries/{id}/execute` : le `POST` répond **202** et la progression se lit
  avec un `GET` (ou est annoncée sur le flux d’évènements). La simulation d’une longue tâche est une tâche
  aussi.
- **Évènements** : `GET /api/events` est un flux d’évènements envoyés par le serveur. `ready` l’ouvre, puis
  `activity` porte en entier la liste des tâches en cours (la forme de `GET /api/activity`), renvoyée quand elle
  change. Les autres sujets (`jobs`, `progress`, `arrivals`, `history`, `settings`, `logs`, `tmdb`, `health`)
  disent seulement que quelque chose a changé : un client relit la liste quand son sujet se déclenche. Leur
  `data` nomme ce dont ils parlent quand le serveur le sait (`libraryIds`, `folderIds` pour un dossier
  d’arrivée, `jobIds`, `entryIds`), pour que le client puisse ignorer le reste ; `{}` veut dire tout.
  `progress`, `activity` et `logs` arrivent au plus deux fois par seconde, et 64 flux au plus sont ouverts en
  même temps.
- **Erreurs** : elles portent un `code` stable et des paramètres (`library.scan-in-progress`,
  `batch.already-undone`, `image.format-mismatch`…), traduits par le client, pas par le serveur.
- **Une variable qui remplace un réglage** fait de sa modification un 409 (`settings.tmdb-key-from-env`,
  `settings.api-key-from-env`, `settings.oidc-from-env`).
- **Connexion unique** ([guide](10-single-sign-on.md)) : `GET /api/auth/oidc/start` et `/callback` sont des
  navigations du navigateur, elles ne répondent donc jamais en JSON : elles redirigent, et un refus revient dans
  l’adresse (`?signin-error=<code>` sur la page de connexion, `?sso-error=<code>` dans les Réglages) avec le
  code `auth.oidc-*`. Elles sont publiques ; ce qui les protège est le `state`, qui ne sert qu’une fois et
  seulement pour le navigateur qui détient le cookie `kinoshelf_oidc`. `GET /api/session` indique à la page de
  connexion s’il faut proposer le bouton.
- **Première clé** : `POST /api/setup/api-key` ne fonctionne que tant qu’aucune clé n’existe et seulement par
  un nom d’hôte local (voir [Installation](0-installation.md#première-clé)).
- **Derrière un proxy**, la limite de débit et les vérifications d’origine lisent l’adresse que le proxy
  transmet : `KINOSHELF_TRUST_PROXY` doit donc la nommer (voir
  [Installation](0-installation.md#derrière-un-reverse-proxy)).
- Le web est servi avec une politique de sécurité du contenu stricte : rien n’est chargé depuis une autre origine.
