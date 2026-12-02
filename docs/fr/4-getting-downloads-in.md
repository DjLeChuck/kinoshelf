# Faire entrer les téléchargements

Kinoshelf ne devine jamais qu’un téléchargement est terminé en sondant un dossier : un fichier qui a
cessé de grossir peut être un téléchargement fini ou un torrent mort, et le disque ne sait pas
trancher. Il y a donc quatre façons de procéder, de la plus précise à la moins précise.

## Laisser le client dire qu’il a fini

Lancez `kinoshelf submit <path>` depuis le crochet « à la fin du téléchargement » du client. Il lit
`KINOSHELF_API_KEY` et `KINOSHELF_URL` (par défaut `http://localhost:8484`) dans l’environnement : le
secret ne figure donc jamais sur une ligne de commande. Ajoutez `--apply` pour transférer aussi ce qui
est identifié avec confiance ; le reste attend dans [Arrivées](1-web-ui.md#arrivées).

| Client       | Où                                                     | Commande                                                                                               |
| ------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| qBittorrent  | Options › Downloads › Run external program on finished | `kinoshelf submit "%F"`                                                                                |
| Transmission | `script-torrent-done-filename` (un script)             | `kinoshelf submit "$TR_TORRENT_DIR/$TR_TORRENT_NAME"`                                                  |
| Deluge       | greffon Execute, événement _Torrent Complete_          | `kinoshelf submit "$3/$2"` (chemin d’enregistrement, nom du torrent)                                   |
| SABnzbd      | script de post-traitement                              | `kinoshelf submit "$1"` (dossier final)                                                                |
| rTorrent     | `.rtorrent.rc`                                         | `method.set_key = event.download.finished,kinoshelf,"execute.throw.bg=kinoshelf,submit,$d.base_path="` |

### Client dans un autre conteneur

Le client n’a alors aucune commande `kinoshelf`. Faites le même appel en HTTP :

```sh
curl -fsS -X POST http://kinoshelf:8484/api/jobs \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"path": "/downloads/Dune.2021.mkv"}'
```

Dans les deux cas, **le chemin est lu par Kinoshelf** : montez les téléchargements au même chemin dans
les deux conteneurs.

## Surveiller un dossier

Cela ne marche que si votre client écrit les téléchargements inachevés **hors** du dossier surveillé,
ce qu’il ne fait pas par défaut :

- **qBittorrent** : activez « Keep incomplete torrents in » et indiquez un dossier différent de « Save
  files to location ».
- **Transmission** : définissez un dossier des téléchargements incomplets différent du dossier de
  téléchargement.

Un téléchargement ne passe alors au dossier final qu’une fois terminé, et ce dossier final est celui à
surveiller. Sans cela, un torrent bloqué et un torrent terminé se ressemblent.

```yaml
libraries:
  - id: downloads
    name: Downloads
    source: /downloads/complete
    into: { movie: films, series: series }
    watch: true # also settable from the Libraries page
watch:
  settleSeconds: 30 # a release is submitted once none of its files changed for this long
  pollSeconds: 0 # 0 listens for changes (no disk reads); 120 scans every 2 minutes
  apply: false # true also transfers what is matched with confidence
```

Comment cela se comporte :

- Les notifications de changement du noyau ne font que réveiller une analyse, qui décide ensuite si une
  release est complète : tous ses fichiers stables, aucun encore nommé `.!qB`, `.part` et consorts.
- Une release n’est soumise qu’une fois ; un fichier remplacé est soumis de nouveau.
- Ce qui est déjà dans le dossier au démarrage de la surveillance est soumis aussi.
- **Les partages réseau** (NFS, SMB) n’annoncent aucun changement : donnez-leur un `pollSeconds`.
- Préférez le mode `hardlink` ou `copy` : `move` retire le fichier de sous son torrent.

## Analyser une bibliothèque ou un chemin

Une analyse de la source d’une bibliothèque (**Mettre à jour la source**) ou d’un chemin envoyé avec
`POST /api/jobs` ou `kinoshelf process` passe par la même file, et les fichiers identifiés avec
confiance attendent dans Arrivées, sauf si vous demandez qu’ils soient transférés (`apply`, ou
« Transférer ce qui est identifié avec confiance » pour un dossier surveillé).

## Demander à la main

**Vérifier maintenant**, en haut de l’onglet Arrivées, analyse les dossiers surveillés sans attendre
que les fichiers se stabilisent (un suffixe d’inachèvement tel que `.part` reste ignoré). L’équivalent
côté API est `POST /api/watch/scan` (`GET /api/watch` dit ce qui est surveillé).

## Brancher un dossier qui existe déjà

Si le dossier que vous branchez contient déjà des fichiers présents dans votre bibliothèque (renommés à
la main ou par un autre outil, ou liés en lien dur par Sonarr ou Radarr), procédez dans cet ordre :

1. **Analysez d’abord les bibliothèques.** Kinoshelf compare chaque arrivée à ce que contient sa
   bibliothèque de destination, tel que la dernière analyse l’a vu (même id TMDB, et pour un épisode
   mêmes saison et épisode) : un fichier qui a le même inode (un lien dur) ou la même taille est
   _Déjà en bibliothèque_. Un fichier de bibliothèque que l’analyse n’a pas su identifier n’a pas d’id
   TMDB et ne peut pas être comparé.
2. **Ajoutez le dossier de téléchargements.**
3. Dans Arrivées, ouvrez **Déjà en bibliothèque** et **ignorez-les tous** d’un clic, puis traitez le
   reste.

Analyser les bibliothèques après l’analyse du dossier fonctionne aussi : ce qui attend dans Arrivées
est comparé de nouveau à la fin de l’analyse. Un transfert déjà lancé (`watch.apply`) ne peut toutefois
pas attendre.

La même œuvre dans un fichier d’une autre taille n’est pas mise de côté : elle attend dans _À valider_,
car ce peut être une autre version. Autre possibilité, `kinoshelf submit` depuis le client, sans
surveiller le dossier, ne fait entrer que les nouveaux téléchargements.

## Et ensuite

Chaque release trouvée devient une tâche dans la file : les analyses et les transferts s’exécutent un à
la fois chacun, et ensemble seulement s’ils ne touchent aucun dossier commun. Une tâche survit à un
plantage et reprend au démarrage suivant. Le résultat apparaît dans [Arrivées](1-web-ui.md#arrivées)
et, une fois les fichiers déplacés, dans l’[Historique](1-web-ui.md#historique) comme un lot que vous
pouvez annuler. Après un transfert, Plex et Jellyfin sont invités à actualiser et les webhooks sont
informés (voir [Configuration](6-configuration.md#notifications)).

Non réalisé : lire l’achèvement depuis l’API du client de téléchargement (qBittorrent, Transmission).
Surveiller un dossier de téléchargement brut reste exclu à dessein.
