# Système

La page **Système** est l’endroit où le serveur est _observé_ ; les [Réglages](1-web-ui.md#réglages) restent
l’endroit où il se configure. Elle a cinq onglets : Santé, Journaux, TMDB, Maintenance et Diagnostic. L’onglet
est dans l’adresse (`/system`, `?tab=logs`, `?tab=tmdb`, `?tab=maintenance`, `?tab=diagnostic`).

## Santé

![L’onglet Santé](../images/fr/system-health.png#gh-dark-mode-only)
![L’onglet Santé](../images/fr/system-health-light.png#gh-light-mode-only)

Huit cartes, chacune `ok`, `warn`, `danger` ou `off` (rien de configuré : ni bon ni mauvais), avec une cause
pour chaque problème et un lien vers la section des Réglages qui le corrige :

| Carte                     | Ce qu’elle surveille                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| Serveur                   | le serveur lui-même                                                                          |
| ffprobe                   | s’il est trouvé et s’il fonctionne                                                           |
| Base de données           | lisible, sa taille, les migrations appliquées                                                |
| Espace disque             | l’espace libre sous les bibliothèques et le dossier de configuration (alerte sous 5 %)       |
| File d’attente            | tâches en attente, en cours ou en échec                                                      |
| Surveillance des dossiers | dernier et prochain passage, et les releases envoyées dans la file ces dernières 24 h        |
| Plex / Jellyfin           | joignable, connecté, les derniers rafraîchissements de bibliothèque et les dossiers en échec |
| Webhooks                  | les dernières livraisons et leurs tentatives                                                 |

L’entrée **Système** de l’en-tête porte un badge rouge quand il y a une **erreur** : une base de données
illisible, une bibliothèque ou un dossier surveillé injoignable (un partage non monté), une connexion Plex que
plex.tv a refusée. Un **avertissement** (ffprobe absent, vidéos que `ffprobe` ne peut pas lire, disque presque
plein, un webhook en échec, un rafraîchissement de serveur multimédia en échec) ne rend jamais le badge rouge.

## Journaux

Le journal du serveur, dans la page et dans `<config>/logs/kinoshelf.log` (rotation à 10 Mo, 3 fichiers
gardés, relus après un redémarrage). Le journal de Docker (`docker logs`) montre les mêmes lignes.

- Chaque ligne a un **composant** (`server`, `http`, `scan`, `transfer`, `watcher`, `tmdb`, `notify`,
  `collections`, `maintenance`) et parfois une tâche.
- Filtres : niveau, composant, texte recherché et période, tous conservés dans l’adresse, donc un lien ouvre la
  page déjà filtrée.
- La page liste les lignes les plus récentes, 25 à la fois (**Lignes par page** : 25, 50 ou 100, aussi
  conservé dans l’adresse). Quand davantage de lignes correspondent, l’état le dit (« 25 sur 1 240 lignes
  correspondantes ») et **Afficher les lignes plus anciennes** ajoute la page suivante sous la liste. Le
  serveur garde les 5000 dernières lignes en mémoire ; le téléchargement contient tout ce que les fichiers
  gardent.
- La vue suit le journal en direct. Ouvrir une ligne, ou afficher des lignes plus anciennes, la met en pause, et
  la page compte alors les lignes plus récentes.
- **Télécharger** le journal sous forme de fichier.
- **Niveau** : `info` par défaut (ou `KINOSHELF_LOG_LEVEL`). La page peut le monter à `debug` aussitôt, jusqu’au
  prochain redémarrage : c’est un moyen de trouver un problème, pas un réglage. Une ligne `debug` n’existe que
  tant que le niveau l’enregistre. À ce niveau, un scan consigne aussi, sous `scan`, combien de temps il a
  retenu le serveur, phase par phase (un avertissement au-delà de 200 ms) : cela distingue un scan lent d’une
  page lente.
- Les secrets (les clés TMDB, API, Plex et Jellyfin, les adresses et en-têtes des webhooks) sont effacés de
  chaque ligne à son écriture, donc la page, le fichier et le téléchargement sont tous propres.

## TMDB

TMDB ne communique aucun quota, donc Kinoshelf compte ses propres appels : ceux servis par le cache et ceux
envoyés (nouvelles tentatives comprises), par type d’appel et résultat, avec une latence médiane. Choisissez une
période de 24 heures, 7 jours ou 30 jours. L’onglet liste aussi les dernières erreurs depuis le démarrage (un
429, un 5xx, une panne réseau ou un refus). Les comptes sont gardés 30 jours.

## Maintenance

![L’onglet Maintenance](../images/fr/system-maintenance.png#gh-dark-mode-only)
![L’onglet Maintenance](../images/fr/system-maintenance-light.png#gh-light-mode-only)

### Nettoyer une bibliothèque

Un bloc par bibliothèque organisée sur place. **Analyser** est une simulation dont le rapport reste jusqu’à la
suivante : dossiers à sortir avec leur jumeau (un jumeau _approximatif_, trouvé par titre et année plutôt que
par nom, est marqué « À vérifier »), dossiers laissés tels quels avec la raison, images nommées d’après la
vidéo à renommer ou à mettre de côté. **Nettoyer…** demande confirmation (rien n’est supprimé, l’Historique
l’annule, et un autre outil qui gère encore le dossier réécrirait ses fichiers), puis lance la vraie tâche et
renvoie vers ses lots. Il est refusé tant qu’un scan, un transfert ou une annulation est en cours, et une
annulation est refusée tant qu’un nettoyage ou une modification de NFO est en cours : deux d’entre eux
travailleraient sur les mêmes fichiers.

- Un dossier sans vidéo ne part que s’il ne contient que des NFO, des images et des sous-titres et qu’un
  voisin contenant une vidéo porte le même nom (la casse, les accents, la ponctuation, une balise d’identifiant,
  un suffixe de qualité ne comptent pas). Chaque fichier est déplacé dans `<config>/replaced/`, jamais supprimé.
- Dans une bibliothèque de films, les métadonnées nommées d’après la vidéo (`<video>-poster.jpg`, `-fanart`,
  `-clearlogo`) sont renommées avec les noms de Kinoshelf, ou mises de côté quand ceux-ci existent.
  `<video>.nfo` n’est traité que si vous cochez **Traiter aussi les fichiers `<film>.nfo`**, à côté d’un
  `movie.nfo` et dans un dossier d’une seule vidéo.
- **Ranger aussi les sous-titres des dossiers Subs, Sub et Subtitles à côté de leur vidéo** (désactivé par
  défaut, bibliothèques de films et de séries) : une vidéo déjà nommée comme le profil le veut n’est jamais
  passée par les règles d’arrivée, donc son dossier `Subs` reste. Les fichiers sont nommés par langue
  (`<video>.fr.srt`, `.forced` et `.sdh` conservés). Un fichier sans langue dans son nom, ou un second pour une
  langue déjà prise, reste où il est, et le rapport le liste avec la raison. Annulable depuis l’Historique.
- **Mettre aussi de côté les NFO et images écrits par Kinoshelf** (désactivé par défaut, seulement pour une
  bibliothèque dont les métadonnées sont `none`) : après un passage d’une bibliothèque de `nfo` à `none`, ce que
  Kinoshelf a écrit reste, et un lecteur comme Jellyfin ou Kodi continue de lire des NFO qui ne sont plus mis à
  jour. Seuls les fichiers faits par Kinoshelf et que personne n’a modifiés depuis sont pris, dans
  `<config>/replaced/` ; un fichier que vous avez changé, un fichier disparu ou un fichier écrit par un autre
  outil reste où il est, et le rapport compte ceux modifiés depuis. Annulable depuis l’Historique. Une
  bibliothèque qui écrit encore des métadonnées est refusée.
- La tâche s’exécute en arrière-plan avec une barre, et la page la retrouve si vous partez et revenez.

Le nettoyage des dossiers et des fichiers est disponible en ligne de commande (`kinoshelf tidy`, voir [Ligne de commande](7-cli.md)) ; la mise de côté des métadonnées n’existe que dans l’onglet Maintenance.

### Réécrire les NFO

Ce qui s’ajoute au contenu d’un NFO (une note, des mots-clés, la classification, un changement de langue des
métadonnées) n’atteint que les fichiers écrits ensuite : Kinoshelf ne réécrit jamais un NFO de lui-même. Une
carte par bibliothèque qui écrit des NFO les génère de nouveau à partir de ce que TMDB dit aujourd’hui : celui
de chaque film, le `tvshow.nfo` de chaque série et le NFO de chaque épisode (un fichier qui contient plusieurs
épisodes reçoit un bloc par épisode). La page d’un film ou d’une série propose la même chose, **Réécrire le NFO**,
pour cette œuvre seule.

- **Vérifier** est une simulation : elle lit TMDB et le disque et dit combien de NFO seraient réécrits, combien
  disent déjà la même chose, combien sont laissés tels quels et combien ne sont pas encore écrits. Rien ne change.
- **Réécrire…** demande confirmation, puis s’exécute en arrière-plan avec une barre (et dans le panneau
  d’activité). **Seul un NFO écrit par Kinoshelf et que personne n’a modifié depuis est remplacé** : celui d’un
  autre outil, modifié à la main, ou réécrit par un lecteur (Jellyfin et Kodi peuvent y ajouter leurs propres
  données) est laissé tel quel et compté. L’ancien fichier est mis de côté dans `<config>/replaced/` et le lot
  peut être annulé depuis l’Historique.
- Une œuvre que TMDB ne connaît plus est comptée et ignorée ; les autres continuent.
- C’est refusé tant qu’un scan, un transfert, une annulation, un nettoyage, une exécution des notes IMDb ou
  un changement de collection est en cours, et ceux-ci l’attendent.

### Base de données et fichiers

Une grille de cartes, chacune disant ce qu’elle fait et ce qu’elle laisse tel quel, et demandant avant de
démarrer :

- **Purger les analyses masquées** : oublie aussitôt les analyses que l’Historique masque, sans attendre la
  purge quotidienne. Jamais une analyse avec un transfert, un échec, un fichier encore en attente dans les
  Arrivées ou une ligne que lit la liste d’une bibliothèque.
- **Vider les caches** : vide le cache TMDB. Le journal n’est pas touché.
- **Notes IMDb** : montre ce que la base contient du fichier de notes d’IMDb (combien, quand il a été
  téléchargé, si le réglage est activé), même avec le réglage désactivé, et **Oublier** le supprime. Tant que
  le réglage est activé, il est téléchargé de nouveau dans l’heure. Les NFO déjà écrits gardent leur note.
- **Ajouter les notes IMDb aux NFO** : insère la note d’IMDb dans les NFO de chaque bibliothèque qui en écrit
  (voir [Notes IMDb](5-output-options.md#notes-imdb)), comme tâche en arrière-plan avec une barre. Seul un NFO
  écrit par Kinoshelf et que personne n’a modifié est changé ; les anciens sont mis de côté dans `replaced/` et
  l’Historique annule tout le lot. Il faut que le réglage soit activé et le fichier téléchargé ; c’est refusé
  tant qu’un scan, un transfert, un nettoyage ou une annulation est en cours.
- **Sauvegarder la base du journal** : une copie cohérente vers `<config>/backups/kinoshelf-YYYYMMDD-HHMM.sqlite`
  (UTC), puis les plus anciennes au-delà du nombre à garder (Réglages › Conservation, 3) sont supprimées.
- **Compacter la base (VACUUM)** : `VACUUM`. Refusé tant qu’un scan ou un transfert est en cours, puisqu’il
  bloque le serveur pendant son exécution.
- **Vider replaced/** : le seul endroit où Kinoshelf **supprime définitivement**. Il supprime les fichiers mis
  de côté (dans `<config>/replaced/` et dans les
  [dossiers `.kinoshelf-replaced`](2-libraries.md#remplacer-un-fichier-par-un-meilleur) des bibliothèques) depuis plus longtemps que la durée de conservation (30 jours par défaut ; ou tous), après avoir compté
  les fichiers, les octets et les lots qui ne pourraient plus tout restaurer. Il demande une case cochée et
  est refusé tant qu’un scan, un transfert, une annulation ou un nettoyage est en cours. Ce qui s’y trouve
  encore peut toujours être restauré par une annulation ; ce qui a disparu est ignoré.

La sauvegarde et le compactage de la base ne peuvent pas s’exécuter ensemble.

## Diagnostic

Pour un rapport de bug : **Télécharger l’archive de diagnostic**, un zip contenant les versions (Kinoshelf,
Node, système, ffprobe), la configuration sans secrets (un secret est seulement indiqué comme défini), le
rapport de santé, 7 jours de compteurs TMDB et les 2000 dernières lignes de journal. Un aperçu de la
configuration est affiché d’abord. Relisez-le avant de publier : il contient vos noms de dossiers et de
fichiers. La page renvoie aussi vers le formulaire d’issue GitHub avec les versions déjà dans son corps.

## Où vont les fichiers

| Dossier                          | Ce qu’il contient                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| `<config>/config.yaml`           | les réglages (secrets compris ; lisible par son propriétaire seulement)                 |
| `<config>/kinoshelf.sqlite`      | le journal, l’instantané des bibliothèques, les tâches et le cache TMDB                 |
| `<config>/images/`               | les affiches servies au web, récupérées une fois depuis TMDB                            |
| `<config>/replaced/`             | les fichiers mis de côté par un remplacement, un nettoyage ou un changement d’image     |
| `<library>/.kinoshelf-replaced/` | les vidéos remplacées par une meilleure, quand la bibliothèque les conserve             |
| `<config>/collection-images/`    | les images choisies pour les collections (un fichier orphelin est supprimé chaque jour) |
| `<config>/backups/`              | les sauvegardes de la base                                                              |
| `<config>/logs/`                 | le journal du serveur                                                                   |

La base de données (avec ses fichiers `-wal` et `-shm`), les sauvegardes et les journaux ne sont lisibles que
par leur propriétaire (`0600`), et un dossier de configuration créé par Kinoshelf est en `0700` : ils
contiennent la clé de connexion Plex et le chemin de chaque fichier. Les fichiers laissés par une version
antérieure sont restreints au prochain démarrage. Un partage qui ne gère pas de tels droits (SMB, FAT) est
laissé tel quel, et un dossier de configuration qui existe déjà garde les droits que vous lui avez donnés.
