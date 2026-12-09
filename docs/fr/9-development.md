# Développement

## Mise en place

Avec Nix : `nix develop` (ou direnv). Sinon : Node.js 26 et pnpm.

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test
```

## Lancer depuis les sources

Compilez une fois, puis appelez les points d’entrée compilés :

```sh
pnpm build
node packages/cli/dist/main.js scan <folder>
node packages/server/dist/main.js
```

`make dev-server` compile et démarre le serveur. Pour travailler sur l’interface, démarrez le serveur
(`make dev-server`) et `make dev-web`, qui lui redirige l’API.

## Tests

- `pnpm test` inclut le corpus d’identification.
- `pnpm test:e2e` teste l’interface web dans un vrai navigateur avec Playwright, contre le vrai serveur et un
  faux TMDB. Le shell Nix fournit les navigateurs ; ailleurs, lancez une fois
  `pnpm --filter @kinoshelf/e2e exec playwright install chromium`.

## Makefile

`make help` liste les cibles, `make check` lance toute la suite d’avant fusion.

## Binaire autonome

`make sea` compile `packages/sea/dist/kinoshelf` et son `ffprobe` (`scripts/build-ffprobe.sh`, une version
statique de celui de FFmpeg, qui exige un compilateur : le shell Nix `ffprobe` en apporte un). `make sea-run`
le démarre sur une configuration jetable, `make test-sea` lance la suite e2e contre lui, et
`make sea-archive VERSION=…` et `make smoke-sea VERSION=…` fabriquent l’archive de la version et la démarrent
dans des conteneurs Debian et Ubuntu vierges. Le workflow de publication fait de même par plateforme sur un tag.
L’image Docker est construite à partir du même bundle (`make docker-build`).

## Publier une version

Mettez à jour `CHANGELOG.md` (la section de la version est le texte de la publication GitHub), définissez la même
version dans chaque `package.json`, commitez en `chore: release X.Y.Z`, puis posez le tag `vX.Y.Z` et poussez-le. Les
workflows construisent les binaires et l’image Docker et publient la version. Essayez d’abord un tag
`vX.Y.Z-rc.1` après les avoir modifiés : un tag avec un tiret est une préversion et laisse `latest` tranquille.

## Paquets

| Paquet           | Rôle                                                                     |
| ---------------- | ------------------------------------------------------------------------ |
| `core`           | lecture, identification, planification, exécution, journal, NFO, profils |
| `providers/tmdb` | le fournisseur de métadonnées TMDB                                       |
| `cli`            | la commande `kinoshelf`                                                  |
| `server`         | l’API REST et l’hôte de l’interface web                                  |
| `web`            | l’interface web Svelte                                                   |
| `i18n`           | les catalogues français et anglais                                       |
| `corpus`         | de vrais noms de releases rejoués hors ligne contre l’identification     |
| `e2e`            | les tests Playwright                                                     |
| `sea`            | le binaire autonome (exécutable unique Node)                             |

## Essayer Plex, Jellyfin et Kodi en local

`dev/players` est un petit flake à part qui fait tourner les lecteurs : Jellyfin et Plex dans Docker, Kodi
depuis Nix (`make players-up`, `make players-down` ; ou
`nix run ./dev/players -- up|down|logs|status [jellyfin|plex|kodi]`, sans lecteur nommé, tous les trois). Leur
état vit dans `.work/players` et leur dossier de médias est `.work/media` (`movies/`, `series/`), monté en
lecture seule sur `/media` pour ceux de Docker. Faites pointer deux bibliothèques de Kinoshelf vers
`.work/media/movies` et `.work/media/series`, puis ajoutez `/media/movies` et `/media/series` comme
bibliothèques dans Jellyfin et Plex.

- `make players-seed` remplit `.work/media/arrivals` avec des clips de deux secondes nommés comme de vraies
  releases (des films, deux qualités de l’un, un titre bilingue, des séries, une en deux qualités, quelques-unes
  que l’identification ne sait pas départager, une que personne ne sait identifier). Ajoutez ce dossier comme
  dossier de téléchargements pointant vers les deux bibliothèques ; il partage leur système de fichiers, donc
  un lien dur fonctionne. Le relancer n’ajoute que ce qui manque.
- `make seed-duplicates` construit `.work/seed-duplicates` (deux bibliothèques contenant déjà quelques œuvres,
  un dossier de téléchargements avec un fichier par cas de « Déjà en bibliothèque » : un lien dur, une copie,
  une autre version, un nouveau film, une release de série complète et une partielle) et un `config.yaml` pour
  démarrer le serveur dessus. Il affiche les étapes ; des octets bruts, pas besoin de ffmpeg. TMDB doit être
  joignable (`TMDB_API_KEY`).
- Jellyfin : <http://localhost:8096>. Plex : <http://localhost:32400/web> (réseau de l’hôte ; définissez
  `PLEX_CLAIM` depuis <https://plex.tv/claim> pour réclamer le serveur au premier démarrage).
- Kodi : <http://localhost:6080/vnc.html?autoconnect=true&resize=scale>. Il n’a pas d’image Docker maintenue,
  il tourne donc depuis nixpkgs (21.3) sur un écran virtuel que noVNC affiche dans le navigateur ; son JSON-RPC
  est sur <http://localhost:8080/jsonrpc> (`kodi` / `kodi`), pour les scripts. Ses deux sources sont
  `.work/media/movies` (un film par dossier) et `.work/media/series`, toutes deux lues à partir du NFO
  seulement, et il les analyse à chaque démarrage (`nix run ./dev/players -- up kodi` de nouveau, ou « Update
  library » dans Kodi, après que Kinoshelf a déplacé des fichiers). Ses journaux : `… -- logs kodi`. Cette
  configuration n’est écrite qu’une fois : supprimez `.work/players/kodi` pour repartir de zéro. L’écran fait
  1920x1080 ; définissez `KODI_RESOLUTION=2560x1440` (après un `down`) pour une autre taille.
- Kodi 22 (version candidate) : `make players-kodi22-up` / `players-kodi22-down`. nixpkgs n’a que Kodi 21, donc
  Kodi 22 est compilé depuis les sources (`dev/players/kodi22.nix`) : une première compilation prend 30 minutes
  ou plus, puis elle est mise en cache. Il tourne seul (il prend le même affichage et les mêmes ports que Kodi
  21, arrêtez donc d’abord celui-là) et garde son propre état dans `.work/players/kodi22`, sa base de données
  n’étant pas celle de Kodi 21.
- Pour les notifications, le « Chemin dans Kinoshelf » est `.work/media/…` tel que le serveur le voit, et
  celui du lecteur est `/media/…`.

## Documentation

`README.md` et `docs/` sont du Markdown simple avec des liens relatifs, si bien que GitHub les affiche tels
quels. Ils sont aussi compilés en site statique avec [VitePress](https://vitepress.dev) (`docs/.vitepress/`, la
navigation et le thème ; `docs/index.md`, la page d’accueil) :

```sh
make docs-dev       # live reload on http://localhost:5173
make docs-build     # the site, in docs/.vitepress/dist (a broken link or anchor fails the build)
make docs-preview   # build, then serve it as published on http://localhost:4173
```

Le workflow `Docs` le publie sur GitHub Pages quand un tag de version finale (`vX.Y.Z`) est poussé : le site
décrit donc la version publiée, tandis que `docs/` sur `main` suit le code (Settings › Pages › Source doit
valoir « GitHub Actions » ; il est servi depuis `/kinoshelf/`, défini par `DOCS_BASE`). Il peut aussi être
lancé à la main, depuis la branche sur laquelle on le lance.

Règles qui permettent aux deux rendus de fonctionner :

- Les pages sont numérotées dans l’ordre de lecture sur le disque (`0-installation` à `9-development`) ; le
  site supprime les numéros (`/installation`) grâce à `rewrites` dans la configuration, qui contient aussi la
  barre latérale : une nouvelle page y est ajoutée, ainsi qu’au tableau du README.
- Pas de front matter (sauf la page d’accueil), un seul H1 par page, des liens relatifs vers les fichiers `.md`.
- Un titre ne commence pas par un chiffre : VitePress préfixe son ancre d’un tiret bas, GitHub non.
- Une capture d’écran existe en deux thèmes, `name.png` (sombre) et `name-light.png`, intégrés par paire avec
  les fragments `#gh-dark-mode-only` et `#gh-light-mode-only`, que GitHub et le site respectent tous deux :

  ```md
  ![Alt](images/name.png#gh-dark-mode-only)
  ![Alt](images/name-light.png#gh-light-mode-only)
  ```

### Traductions

La documentation existe en anglais (la source, dans `docs/`) et en français (`docs/fr/`, servie sous `/fr/`,
avec un menu de langue sur chaque page). Une page française porte le même nom de fichier que l’anglaise et a la
même structure : les mêmes titres dans le même ordre, les mêmes tableaux, blocs de code et images. Elle est
écrite à la main, jamais générée, et suit ces règles :

- Le code, les commandes, les options, les clés de configuration, les variables d’environnement et les URL
  restent tels quels ; les noms des boutons, onglets et menus sont les noms français de l’interface
  (`packages/i18n/src/fr.ts`), jamais une traduction du libellé anglais.
- La tonalité est celle de l’interface : _vous_, jamais _tu_, et l’apostrophe typographique (`’`).
- Les liens pointent vers la page française (`0-installation.md` reste `0-installation.md` dans `docs/fr/`), et
  une `#ancre` est celle du titre français.
- Une capture d’écran est la française, `images/fr/name.png` (les captures sont prises une fois par langue).

`docs/fr/.translation.json` consigne, page par page, le texte anglais qui a été traduit. Après avoir modifié une
page anglaise, `make docs-i18n` liste les pages françaises à mettre à jour ; `git diff <commit>..HEAD -- docs/<page>`
montre ce qui a changé, pour ne retraduire que cette partie. Une fois la page anglaise commitée et sa page
française à jour, `node scripts/docs-i18n.mjs record <page>.md` la consigne. Une page française périmée ne bloque
jamais une compilation : le workflow `Docs` se contente de le signaler.

Tenez les pages en phase avec le code : une fonctionnalité, un réglage, une variable d’environnement, une
commande ou une route visibles par l’utilisateur sont documentés dans la même modification, et les catalogues
français et anglais reçoivent les mêmes clés.

## Conventions

Voir [AGENTS.md](https://github.com/DjLeChuck/kinoshelf/blob/main/AGENTS.md). En bref : tout en anglais, Conventional
Commits, chaque texte visible par l’utilisateur dans les catalogues `fr` et `en`, et rien ne touche au disque sans
plan validé.
