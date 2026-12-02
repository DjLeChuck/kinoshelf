# Installation

Docker est la méthode recommandée pour faire tourner Kinoshelf. L’image contient le serveur,
l’interface web et la ligne de commande. Sans Docker, un [binaire autonome](#binaire-autonome) fait la
même chose sous Linux et macOS, sans Node à installer.

## Docker Compose

```sh
cp compose.example.yaml compose.yaml   # adjust the paths, PUID/PGID and the keys
docker compose up -d
```

Ouvrez ensuite `http://<your-server>:8484`. Au premier lancement, la page d’accueil demande votre clé TMDB
et crée la clé d’API (voir [Première clé](#première-clé)). Pour créer la clé depuis un shell :

```sh
docker compose exec kinoshelf kinoshelf-server api-key create
```

```yaml
services:
  kinoshelf:
    image: ghcr.io/djlechuck/kinoshelf:latest
    restart: unless-stopped
    ports:
      - '8484:8484' # '127.0.0.1:8484:8484' for this machine only
    environment:
      PUID: 1000
      PGID: 1000
      # TMDB_API_KEY: <your TMDB key>
      # KINOSHELF_API_KEY: <at least 32 random characters>
      # KINOSHELF_LOCALE: fr # the container has no LANG: English unless you say so here or in Settings
    volumes:
      - ./config:/config
      - /srv/media:/media # downloads and library on the same file system
    stop_grace_period: 5m
```

**Qui peut y accéder.** `'8484:8484'` ouvre le port sur toutes les interfaces de la machine : n’importe quel
appareil de votre réseau peut joindre Kinoshelf, en HTTP simple, derrière la clé d’API. C’est ce qu’il
faut pour l’ouvrir depuis un autre ordinateur. `'127.0.0.1:8484:8484'` le limite à la machine elle-même :
choisissez-le quand un reverse proxy de cette machine ajoute le TLS (définissez alors aussi
`KINOSHELF_TRUST_PROXY` et `KINOSHELF_PUBLIC_URL`, voir [Configuration](6-configuration.md)), ou quand vous
n’utilisez Kinoshelf que depuis un terminal de cette machine. Ne redirigez pas le port vers internet tel quel.

Les images sont publiées sur GHCR pour `linux/amd64` et `linux/arm64`. Le conteneur garde sa base de
données et `config.yaml` dans `/config`, écoute sur `8484`, et son `HEALTHCHECK` appelle `/health`. À
l’intérieur, `kinoshelf` (la CLI) et `kinoshelf-server` sont dans le PATH.

## Utilisateur et permissions

Donnez à `PUID` et `PGID` le propriétaire de vos dossiers de médias (`id <user>` ; 1000 par défaut). Kinoshelf
tourne sous cet utilisateur : ce qu’il déplace, copie ou lie vous appartient. Il donne `/config` à cet
utilisateur au démarrage et ne touche jamais aux permissions des dossiers de médias, que cet utilisateur doit
pouvoir lire et écrire.

Gardez cet utilisateur sans privilèges, et ne montez que les dossiers dont Kinoshelf a besoin. Quiconque
détient la clé d’API peut parcourir, depuis le sélecteur de dossier des Réglages, tous les dossiers que cet
utilisateur peut lire (les noms seulement, jamais le contenu des fichiers), et en faire analyser n’importe
lequel : ce qui n’est pas monté dans le conteneur reste invisible.

- **TrueNAS** : utilisez l’utilisateur `apps` (568). Kinoshelf déplace, lie et écrit des fichiers : cet
  utilisateur doit donc avoir un accès en écriture aux datasets qui contiennent vos bibliothèques et vos
  dossiers de téléchargements. Faites-en le propriétaire, ou accordez-le dans l’ACL du dataset. Sans cela, une
  analyse fonctionne (en lecture seule) puis les renommages échouent avec `EACCES`. Pour utiliser le mode
  lien dur, placez les dossiers de téléchargements et les bibliothèques dans le **même dataset** : deux
  datasets sont deux systèmes de fichiers, et un lien dur ne peut pas les traverser (voir ci-dessous).
  La copie et le déplacement fonctionnent d’un dataset à l’autre. Pour `/config`, un volume géré par TrueNAS
  n’a besoin de rien ; avec un chemin de l’hôte, le `chown` du démarrage peut échouer (un avertissement dans
  le journal) : appliquez alors l’ACL à ce chemin.
- **`user:` à la place** : démarrez le conteneur avec `user: "1026:100"` (Compose) ou `--user`. `PUID` et
  `PGID` sont alors ignorés, et `/config` doit déjà appartenir à cet utilisateur.
- Ne montez pas `/config` en lecture seule.

## Liens durs

Un lien dur ne fonctionne qu’à l’intérieur d’un même système de fichiers. Montez les téléchargements et la
bibliothèque sous un parent commun (`/srv/media:/media`), pas comme deux volumes distincts. Quand un lien est
impossible, Kinoshelf échoue avec une erreur explicite : il ne copie jamais à la place.

## Arrêt

Une copie peut durer des minutes et un arrêt l’attend, alors que Docker tue le conteneur au bout de 10 s par
défaut. Définissez `stop_grace_period` (l’exemple utilise 5 minutes). Une tâche interrompue reprend au
prochain démarrage.

## Binaire autonome

Chaque version propose une archive par plateforme sur la
[page des versions](https://github.com/DjLeChuck/kinoshelf/releases) : `linux-x64`, `linux-arm64` et
`macos-arm64`, avec un fichier `SHA256SUMS`.

```
kinoshelf-<version>-linux-x64/
├── kinoshelf     # the server, the command line and the web UI, in one file
├── ffprobe       # a small build of FFmpeg's, read by Kinoshelf next to its own file
└── LICENSES/
```

```sh
sha256sum -c --ignore-missing SHA256SUMS      # shasum -a 256 -c on macOS
tar -xJf kinoshelf-<version>-linux-x64.tar.xz
cd kinoshelf-<version>-linux-x64
./kinoshelf serve                             # then open http://localhost:8484
```

`kinoshelf serve` démarre le serveur ; `kinoshelf scan`, `process`, `undo` et `submit` sont la
[ligne de commande](7-cli.md), et `kinoshelf api-key create` et `kinoshelf notify test` sont les commandes du
serveur. Les réglages, les variables d’environnement et la première clé fonctionnent comme avec Docker (voir
[Configuration](6-configuration.md) et [Première clé](#première-clé)) ; le dossier de configuration est
`~/.config/kinoshelf`, sauf si `KINOSHELF_CONFIG_DIR` dit autre chose. Placez les deux fichiers où vous voulez
(par exemple `/usr/local/lib/kinoshelf/`, et un lien vers `kinoshelf` dans `/usr/local/bin`), mais gardez-les
ensemble : sans `ffprobe` à côté de lui, le binaire se rabat sur celui du `PATH` (ou `KINOSHELF_FFPROBE`), et
sans aucun, Kinoshelf fonctionne quand même mais ne lit ni codec ni taille d’image.

**Prérequis (Linux)** : glibc 2.28 ou plus récente (Debian 10, Ubuntu 18.10, RHEL 8 et suivantes),
`libstdc++` et **`libatomic`**, qu’une installation minimale peut ne pas avoir (`apt install libatomic1`,
`dnf install libatomic`, `apk add libatomic`). Alpine et les autres systèmes musl n’ont pas d’archive :
utilisez l’image Docker.

**macOS** : le binaire n’est pas notarisé, donc Gatekeeper bloque le premier lancement d’un fichier
téléchargé. Autorisez-le une fois avec `xattr -d com.apple.quarantine kinoshelf ffprobe`.

### En tant que service (systemd)

Kinoshelf tourne sous un seul utilisateur, qui doit pouvoir lire et écrire les dossiers de médias (voir
[Liens durs](#liens-durs) : téléchargements et bibliothèques sur un même système de fichiers). Créer
un utilisateur dédié est le plus propre, mais n’importe quel utilisateur existant qui possède les médias
convient aussi : indiquez-le dans `User=` et sautez le `useradd`.

```sh
sudo useradd --system --home-dir /var/lib/kinoshelf --create-home --shell /usr/sbin/nologin kinoshelf
sudo install -d /usr/local/lib/kinoshelf
sudo install kinoshelf ffprobe /usr/local/lib/kinoshelf/
sudo ln -s /usr/local/lib/kinoshelf/kinoshelf /usr/local/bin/kinoshelf
```

`/etc/systemd/system/kinoshelf.service` :

```ini
[Unit]
Description=Kinoshelf
After=network-online.target
Wants=network-online.target

[Service]
User=kinoshelf
Group=kinoshelf
Environment=KINOSHELF_CONFIG_DIR=/var/lib/kinoshelf
# Environment=KINOSHELF_HOST=127.0.0.1
# Environment=KINOSHELF_PORT=8484
# EnvironmentFile=/etc/kinoshelf.env     # TMDB_API_KEY=..., KINOSHELF_API_KEY=...
ExecStart=/usr/local/bin/kinoshelf serve
Restart=on-failure
# A copy can last minutes and a stop waits for it (see Stopping); the task is resumed at the next start.
TimeoutStopSec=5min

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now kinoshelf
journalctl -u kinoshelf -f                # the logs
```

Ouvrez `http://<your-server>:8484`. **Les permissions sont ce qui pose le plus souvent problème** : avec
l’utilisateur `kinoshelf`, une analyse fonctionne (elle ne fait que lire) puis les renommages échouent avec
`EACCES` tant que cet utilisateur ne possède pas les dossiers de médias ou n’appartient pas à leur groupe
(`usermod -aG <group> kinoshelf`, et le groupe doit avoir un accès en écriture). Les commandes qui utilisent la
même base de données s’exécutent sous le même utilisateur :

```sh
sudo -u kinoshelf env KINOSHELF_CONFIG_DIR=/var/lib/kinoshelf kinoshelf api-key create
```

Pour mettre à jour, remplacez les deux fichiers par ceux de la nouvelle archive et lancez
`systemctl restart kinoshelf` : la base de données migre toute seule au démarrage.

## Première clé

Tout appel sous `/api` exige la clé d’API. Au premier lancement, sans clé, la page de connexion peut la créer
pour vous (affichée une seule fois), mais seulement quand le serveur est joint par un nom local :

- une adresse IP ou `localhost` ;
- un nom sans point, ou se terminant par `.local`, `.lan`, `.home.arpa` ou `.internal` ;
- tout nom listé dans `KINOSHELF_ALLOWED_HOSTS` (séparés par des virgules).

Sinon, une page d’internet pourrait faire pointer un nom à elle vers votre serveur et prendre la clé en
premier. Vous pouvez aussi définir vous-même `KINOSHELF_API_KEY` (32 caractères au minimum).

Une adresse qui donne dix clés erronées en dix minutes est refusée avec un 429 jusqu’à la fin de ces dix
minutes.

## Mise à jour

Docker : `docker compose pull && docker compose up -d`. La base de données migre toute seule au démarrage, et
seulement vers l’avant : gardez une sauvegarde (Système › Maintenance › Sauvegarder la base du journal) avant un
grand saut.

## Où se trouvent les données

Tout ce que Kinoshelf écrit se trouve dans le dossier de configuration (`/config` sous Docker) :
`config.yaml`, la base SQLite (journal, instantané des bibliothèques, cache TMDB), les affiches, les fichiers
mis de côté, les sauvegardes et les journaux. Voir [Système](3-system.md#où-vont-les-fichiers). Vos dossiers
de médias ne sont touchés que par les transferts que vous validez.

## Derrière un reverse proxy

L’exemple publie du HTTP simple à tout le réseau. Pour joindre Kinoshelf de l’extérieur, placez devant lui un
reverse proxy qui ajoute le TLS, et définissez `KINOSHELF_TRUST_PROXY` avec l’adresse du proxy (ou une plage,
ou `true`). Sans cela, chaque requête semble venir du proxy, et le serveur ne voit ni le nom d’hôte du
navigateur ni le HTTPS. Si vous vous connectez par un fournisseur d’identité, `KINOSHELF_PUBLIC_URL` peut aussi
donner directement l’adresse (voir [Connexion unique](10-single-sign-on.md#adresse-et-reverse-proxy)).

Deux choses à savoir sur ce réglage :

- **Les clés erronées sont comptées par adresse.** Dix clés erronées en dix minutes bloquent une adresse
  jusqu’à la fin de la fenêtre, même avec une bonne clé (un client IPv6 est compté par son /64). Derrière un
  proxy non déclaré, cette adresse est celle du proxy : dix clés erronées venues de n’importe qui
  bloqueraient aussi le propriétaire. Quand une requête porte `X-Forwarded-For` alors que le réglage est
  vide, Kinoshelf le signale une fois dans le journal (Système › Journaux, `auth`).
- **N’utilisez `true` que si le proxy est l’unique voie d’accès.** Il croit `X-Forwarded-For` de n’importe
  qui : une instance joignable aussi directement laisse un client choisir l’adresse sous laquelle il est
  compté, et la limite ne veut plus rien dire. Sinon, nommez l’adresse ou la plage du proxy.
