# Concepts et interface web

Le serveur sert l’interface web sur son propre port (`http://localhost:8484`), en français ou en anglais
(selon votre navigateur, modifiable dans l’en-tête), avec un thème sombre, clair ou système (le menu de
thème de l’en-tête).

La connexion se fait avec la clé d’API : le navigateur garde un cookie de session pendant 7 jours, si bien que la
clé elle-même n’est pas conservée.

L’en-tête compte quatre entrées : **Bibliothèques**, **Historique**, **Réglages** et **Système**. La page
[Bibliothèques](2-libraries.md) et la page [Système](3-system.md) ont chacune leur chapitre ; celui-ci traite
des concepts, de l’accueil, des arrivées, de l’historique, du panneau d’activité et des réglages.

Sur un écran de moins de 1080 px, le thème, la langue et **Se déconnecter** se replient dans un menu **⋯** à la fin
de l’en-tête (Échap ou un clic ailleurs le ferme) : l’en-tête reste sur une ligne, ou deux sur un téléphone.

## Comment un fichier est traité

Chaque fichier passe par les mêmes quatre étapes, et rien ne touche au disque avant que la troisième soit
validée :

1. **Analyser** : le nom du fichier (et de ses dossiers) est lu pour y trouver un titre, une année, une saison et un épisode,
   une taille d’image, une langue, un id… Un id TMDB (`{tmdb-<id>}`) ou un id IMDb (`{imdb-tt…}`,
   `[imdbid-tt…]`) dans le nom n’est qu’un indice : l’œuvre qu’il désigne rejoint les candidats, et ne compte que si
   son titre, son année et son type concordent. Quand il désigne une autre œuvre que la meilleure
   correspondance, rien n’est décidé automatiquement.
2. **Faire correspondre** : des candidats TMDB sont recherchés et notés. Un score égal ou supérieur au **seuil** (85 par
   défaut) est une correspondance avec confiance ; en dessous, ou quand deux candidats sont trop proches, une personne
   tranche.
3. **Planifier** : le nouveau nom, le NFO et les images à écrire sont calculés, et les conflits sont signalés.
   C’est ce que montre l’aperçu.
4. **Exécuter** : le plan s’exécute et est consigné dans un journal, ce qui permet d’annuler chaque lot.

Les garanties de Kinoshelf valent dans tous les écrans, la ligne de commande et l’API :

- un aperçu avant chaque écriture ;
- un fichier existant n’est **jamais écrasé** : le planificateur le signale, l’exécuteur le vérifie de nouveau juste
  avant d’écrire, et les primitives de fichiers refusent de remplacer (les seuls écrasements sont les écrasements explicites
  et journalisés, comme le changement d’une image, qui met l’ancien fichier de côté). Une bibliothèque peut être
  réglée pour [remplacer une vidéo quand une meilleure arrive](2-libraries.md#remplacer-un-fichier-par-un-meilleur), désactivé par défaut ;
- aucune copie silencieuse quand un lien dur est impossible : l’opération échoue avec une erreur explicite ;
- chaque lot peut être annulé, et un fichier modifié depuis est laissé en place (une vidéo remplacée qu’une
  bibliothèque a reçu pour consigne de ne pas conserver est la seule chose qui ne peut pas revenir).

## Deux sortes de dossiers

Kinoshelf distingue **l’endroit où les fichiers arrivent** de **l’endroit où ils doivent se trouver**.

- Une **bibliothèque** (films ou séries) est organisée sur place. Kinoshelf l’analyse, renomme ce qui ne
  suit pas le profil et écrit les métadonnées manquantes. Ses fichiers ne la quittent jamais.
- Un **dossier de téléchargements** (vos téléchargements) est une source. Chaque fichier est identifié, puis transféré
  dans une bibliothèque par copie, lien dur ou déplacement.

```yaml
libraries:
  - { id: films, name: Films, type: movie, source: /media/Movies }
  - { id: series, name: Series, type: series, source: /media/TV }
  - {
      id: downloads,
      name: Downloads,
      source: /downloads/complete,
      into: { movie: films, series: series },
    }
```

Un dossier a soit un `type` (bibliothèque), soit un `into` (dossier de téléchargements), jamais les deux. Un dossier de téléchargements
peut n’envoyer que vers un seul type : un fichier d’un type sans bibliothèque attend dans les arrivées, avec la raison et un lien vers
les réglages, et n’est jamais envoyé vers une autre bibliothèque. Les deux se définissent dans
les réglages, avec un sélecteur de chemin sur le disque du serveur. Un dossier ne peut pas en contenir un autre, ni se trouver
à l’intérieur : `/media` comme dossier de téléchargements à côté de `/media/movies` comme bibliothèque est refusé, puisque chaque
fichier de la bibliothèque serait proposé comme une arrivée. Voir
[Configuration](6-configuration.md#bibliothèques) pour toutes les clés.

## Accueil

Sur une nouvelle installation, `/` affiche une configuration en quatre étapes : la clé TMDB (la vôtre, testée dès que vous la
saisissez), Plex ou Jellyfin, vos dossiers de films et de séries (les premières bibliothèques, organisées sur place ; ne donnez
que celui que vous avez si vous n’avez que des films ou que des séries ; l’étape propose aussi les [notes IMDb](5-output-options.md#notes-imdb), désactivées sauf si vous cochez) et un dossier de téléchargements qui pointe vers eux (surveillé, ou analysé une fois). Chaque étape se coche d’elle-même dès que la
configuration le dit, et le serveur retient ce que vous avez ignoré. L’application s’ouvre ensuite sur les Bibliothèques, ou sur les
**Arrivées** quand la configuration a créé un dossier de téléchargements : c’est là qu’attend ce qu’il récupère.

Les bibliothèques créées par l’accueil sont analysées tout de suite, avant l’analyse du dossier de téléchargements. Ce que les téléchargements contiennent et qui est déjà en bibliothèque
est donc mis de côté dès son analyse, même avec « Transférer ce qui est identifié avec confiance » activé.

Si la première tâche échoue, elle n’est pas perdue : l’Historique la liste avec sa cause.

## Arrivées

L’onglet **Arrivées** de la page Bibliothèques contient les fichiers qui vous attendent. Une bibliothèque organisée sur
place n’y apparaît jamais. Les fichiers sont dans quatre états :

- **Prêts à transférer** : identifiés avec confiance (un score égal ou supérieur au seuil), mais non déplacés
  parce que l’analyse ne fait que lire. C’est ce que font un dossier surveillé ou une analyse tant que le réglage
  « Transférer ce qui est identifié avec confiance » est désactivé. **Transférer** exécute le plan tel quel, ou choisissez
  un autre candidat, une autre bibliothèque ou une autre taille et utilisez **Valider** à la place ; **Transférer tous les fichiers
  prêts** (en haut) les lance tous, même ceux que la liste n’a pas encore chargés. Dans une bibliothèque qui
  [remplace ses fichiers](2-libraries.md#remplacer-un-fichier-par-un-meilleur), un meilleur fichier est là aussi, avec le nom de celui qu’il remplace.
- **À valider** : Kinoshelf n’a pas pu placer le fichier avec confiance, ou un conflit ou un transfert échoué
  demande un examen.
- **Non reconnus** : rien n’a été trouvé.
- **Déjà en bibliothèque** : la bibliothèque de destination contient déjà ce fichier, comme le même fichier (un lien
  dur) ou comme un fichier de même taille, sous un autre nom. Il n’est jamais prêt et jamais pris par
  **Transférer tous les fichiers prêts**. **Ignorer** le met de côté ; **Traiter quand même** le renvoie dans
  _À valider_ avec son candidat. **Ignorer les fichiers déjà en bibliothèque** (en haut) met de côté
  tout l’état en un clic, y compris les fichiers que la liste n’a pas chargés. Une œuvre que la bibliothèque
  possède dans un fichier d’**une autre taille** n’est pas dans cet état : elle attend dans _À valider_, avec le fichier à côté
  duquel elle se placerait (sa ligne dit **Autre version dans Films** et nomme ce fichier), car ce peut être une
  seconde version que vous voulez (la valider l’ajoute comme telle). Une release
  de série ne passe ici que lorsque **tous** ses épisodes y sont déjà ; sinon elle reste où elle était,
  et son panneau liste les épisodes déjà en bibliothèque, avec **Ignorer les fichiers déjà présents** pour ne mettre
  de côté que ceux-là et garder les autres à transférer.

Avec **plusieurs dossiers d’arrivée**, un menu **Dossier d’arrivée** au-dessus des états liste un dossier à la fois
(**Tous les dossiers** par défaut). Le choix est conservé dans l’adresse, et les compteurs et chaque action de l’onglet
s’appliquent alors à ce seul dossier : **Transférer tous les fichiers prêts**, **Ignorer les fichiers déjà en
bibliothèque**, **Vérifier maintenant**, **Tout réanalyser** et **Détecter les fichiers déjà présents dans les bibliothèques**
(qui ne lit que les bibliothèques vers lesquelles ce dossier envoie). Avec un seul dossier, le menu n’est pas affiché.

Cochez la case d’une ou plusieurs releases (ou **Tout sélectionner** pour la page) pour les **Ignorer** ensemble, ou les
**Transférer** quand chacune est prête. Une release compte pour tous ses fichiers ; celle qu’un transfert retient encore
est laissée de côté et comptée à part.

### Brancher un dossier de téléchargements déjà existant

Un dossier de téléchargements contient souvent des fichiers déjà en bibliothèque, renommés à la main, par un autre outil ou
liés en dur par Sonarr ou Radarr. Pour éviter de les proposer de nouveau :

1. Ajoutez d’abord les bibliothèques. Une bibliothèque organisée sur place est analysée dès qu’elle est créée (et au démarrage de
   Kinoshelf, si personne ne l’a jamais analysée), et les dossiers de téléchargements attendent cette analyse : une
   analyse, ou un transfert qu’un dossier surveillé lancerait de lui-même, ne s’exécute jamais tant que l’analyse d’une bibliothèque est
   en file d’attente ou en cours. La détection lit ce que contiennent les bibliothèques, et un fichier que l’analyse n’a pas pu identifier
   (sans id TMDB) ne peut pas représenter une œuvre.
2. Ajoutez ensuite le dossier de téléchargements.
3. Dans _Déjà en bibliothèque_, ignorez-les tous en un clic, puis traitez le reste.

Les fichiers qui attendent dans les arrivées sont aussi comparés de nouveau, en arrière-plan et sans interroger TMDB, chaque fois que
l’analyse d’une bibliothèque se termine ou qu’un transfert ou une annulation modifie son contenu : les doublons sont donc mis de côté quel que soit
l’ordre (le panneau d’activité l’indique quand plus de cinq fichiers ont bougé). Un fichier ajouté à une bibliothèque à la main
n’est connu qu’après une nouvelle analyse de la bibliothèque : **Détecter les fichiers déjà présents dans les bibliothèques**, en haut
des arrivées, analyse chaque bibliothèque et fait le reste.

Autre possibilité : `kinoshelf submit` depuis le client de téléchargement, sans surveiller le dossier, ne prend en compte
que les nouveaux téléchargements.

Pour chaque fichier, vous voyez ses candidats TMDB et leur score, une recherche manuelle, et la destination qu’un
choix donnerait. Quand le meilleur candidat est sous 100 %, le panneau dit **pourquoi** : le titre, l’année ou le
type diffère, le pays ou le numéro de volet (`Part 2`) ne correspond pas, un autre candidat est presque aussi
bon, ou un id du nom pointe ailleurs. Quand TMDB ne connaît pas la saison et l’épisode de certains fichiers de la série, le panneau les liste
par saison, avec un lien vers chaque saison sur TMDB (ou dit que la saison n’y existe pas) : un
titre parfait attend tout de même une validation, car la numérotation peut différer. **Accepter tels quels**
retient ces épisodes pour la série (une saison que TMDB n’a pas est acceptée en entier, donc un épisode qui arrive plus
tard est couvert) : les prochains scans les reconnaissent au lieu de les renvoyer en validation, quel que soit le
dossier par lequel ils arrivent. Cela ne valide pas les fichiers, et une acceptation ne peut pas encore être annulée
depuis l’interface.

![L’onglet Arrivées : des fichiers prêts à transférer, avec le candidat TMDB et la destination](../images/fr/arrivals.png#gh-dark-mode-only)
![L’onglet Arrivées : des fichiers prêts à transférer, avec le candidat TMDB et la destination](../images/fr/arrivals-light.png#gh-light-mode-only)

- **Valider** envoie le fichier vers la bibliothèque que vous choisissez (par défaut celle de son type dans le `into` du
  dossier d’arrivée ; n’importe quelle bibliothèque du type de l’œuvre sinon). Le menu suit le candidat que vous
  choisissez, pas la lecture du nom : un film que le nom fait passer pour un épisode peut tout de même aller dans une
  bibliothèque de films. Le choix vaut pour ce fichier et les autres fichiers de la release qui le suivent : la prochaine
  arrivée de la même œuvre reprend le `into` du dossier. Quand un nom ne peut pas être construit, le panneau en donne la
  raison (une valeur manquante, un fichier illisible…).
  La validation s’exécute en arrière-plan (la ligne affiche « Validation… 3/20 »).
- **Ignorer** met de côté le fichier ou sa release.
- Une série est validée **en tant que release**, pas fichier par fichier : les épisodes d’un dossier votent pour le titre de la
  série, une seule recherche est faite pour tous, et les autres épisodes de la même release suivent votre
  choix. Un dossier contenant plusieurs séries est découpé en groupes, chacun validé dans son ensemble ; les
  autres groupes sont listés sous la release.
- Quand le nom du fichier ne donne aucune taille d’image et qu’une autre version de l’œuvre gêne, indiquez la
  taille à la main pendant la validation (ou laissez Kinoshelf la lire avec `ffprobe`, voir
  [Réglages par défaut](#réglages-par-défaut)).
- **Vérifier maintenant**, en haut de l’onglet, analyse les dossiers surveillés sans attendre que les fichiers se stabilisent
  (désactivé quand aucun dossier n’est surveillé).
- **Tout réanalyser** repart de zéro : chaque fichier des dossiers de téléchargements est analysé de nouveau, sauf
  ceux qui attendent déjà ici. Il met aussi de côté, en arrière-plan, les fichiers en attente qui ne sont plus sur le
  disque (déplacés ou supprimés à la main, ou par un autre outil) ; un fichier qui est revenu est retrouvé. Rien n’est
  touché quand le dossier d’arrivée lui-même est inaccessible (un partage non monté). Utile après avoir vidé une
  bibliothèque.

La façon dont un téléchargement arrive ici est expliquée dans [Faire entrer les téléchargements](4-getting-downloads-in.md).

## Historique

Une seule liste pour ce que Kinoshelf a fait :

- un **lot** est une ligne (un transfert, un renommage, un rafraîchissement, un changement d’image, un nettoyage…), avec ses
  fichiers, ce qui a été écrit à côté (NFO, images) et ce qui a été mis de côté (un NFO réécrit, par
  exemple pour ajouter une note, s’affiche « NFO remplacé », et annuler le lot remet l’ancien fichier) ;
- une **tâche** n’est une ligne que tant qu’elle n’a pas de lot : en attente, en cours, échouée ou interrompue, avec sa cause, les
  réglages avec lesquels elle s’est exécutée et **Renvoyer**. Une tâche qui a produit un lot est repliée dedans.
- Les analyses terminées qui n’ont rien déplacé sont masquées tant que vous ne choisissez pas le type **Analyse**. Elles
  restent dans la base jusqu’à la purge quotidienne (voir [Conservation](#conservation)), mais le journal n’est jamais
  purgé : tout lot reste annulable.

Les lignes sont groupées par jour, sous un en-tête repliable. Chaque lot dit ce qu’il a fait (« 3 NFO · 2 images »)
et porte un type : **Transfert**, **Métadonnées écrites** (des fichiers qui manquaient), **NFO réécrits**,
**Images remplacées** ou **Nettoyage**. Restreignez la liste avec le menu **Type** (son entrée **Analyse** liste
les tâches au lieu des lots), le menu **Statut** (terminé, annulé, échec) et les jours **Du** / **Au**.
**Effacer les filtres** remet tout en place. Les filtres sont dans l’adresse, donc un lien ouvre la
page déjà filtrée.

**Annuler ce lot** montre ce qui serait restauré (une vérification d’abord), puis demande confirmation, et s’exécute en
arrière-plan avec une barre de progression que vous pouvez quitter et retrouver. Un fichier déplacé ou remplacé depuis le
lot est laissé en place, une copie ou un lien dur dont l’original a disparu est conservé (c’est le seul qui reste),
les fichiers de métadonnées que le lot a écrits sont supprimés, et les dossiers qu’il a créés sont élagués. Un lot dont le
transfert est encore en cours d’écriture ne peut pas encore être annulé : attendez la fin. Une seule annulation à la fois : tant qu’une s’exécute, l’annulation d’un autre lot est refusée.

La ligne sélectionnée est dans l’adresse (`/history/<id>`), vous pouvez donc la partager par un lien.

![L’Historique : un lot avec ce qu’il a écrit et son bouton Annuler](../images/fr/history.png#gh-dark-mode-only)
![L’Historique : un lot avec ce qu’il a écrit et son bouton Annuler](../images/fr/history-light.png#gh-light-mode-only)

## Panneau d’activité

En bas à droite de chaque page, une pastille indique combien de tâches s’exécutent en arrière-plan. Elle se déplie en une
ligne par tâche : titre, phase, barre de progression, fichier en cours et un lien vers l’endroit où la suivre ; une analyse en cours a un bouton **Annuler**. Elle liste
les analyses, les transferts, les annulations, les validations d’arrivées, l’aperçu d’Organiser, de Compléter et d’Ajouter la version, les nettoyages, la sauvegarde et le compactage de la base de données, le vidage de
`replaced/`, l’envoi des images de collections, le téléchargement des notes d’IMDb et leur ajout aux NFO. Une tâche terminée reste quelques secondes (dix minutes en cas
d’échec) et peut être fermée à la main. Un dossier surveillé met en file une analyse par release, si bien que les analyses d’un même dossier qui se sont bien passées se replient en une
seule ligne (celle en cours, sinon la dernière) qui les compte ; une analyse échouée reste à part, avec sa propre cause.

## Réglages

Tout est enregistré dans `config.yaml` et s’applique aussitôt, sans redémarrage. Les secrets ne sont jamais réaffichés :
un champ dit qu’une valeur est définie et la laisse intacte quand il est vide. Une valeur imposée par une
variable d’environnement (`TMDB_API_KEY`, `KINOSHELF_API_KEY`) est désactivée avec une explication, et
l’API refuse de la modifier.

![Les Réglages : bibliothèques et dossiers de téléchargements](../images/fr/settings.png#gh-dark-mode-only)
![Les Réglages : bibliothèques et dossiers de téléchargements](../images/fr/settings-light.png#gh-light-mode-only)

### TMDB et langues

- **Nouvelle clé TMDB** : la vôtre, obtenue sur [themoviedb.org](https://www.themoviedb.org/settings/api), avec un bouton
  de test. Aucune n’est jamais intégrée à Kinoshelf.
- **Langue** : la langue des notifications et de l’outil.
- **Langue des titres TMDB** (avancé) : un code comme `fr` ou `en-US` ; vide, elle suit la langue.

### Dossiers

Les bibliothèques (vos fichiers définitifs) et les dossiers de téléchargements (les fichiers à ranger), ajoutés avec un sélecteur de chemin côté serveur (un navigateur ne peut pas voir le
disque du serveur, et dans Docker seuls les dossiers montés existent). Une bibliothèque définit ses propres noms (les deux nommages, ou **Masques personnalisés** : voir
[Options de sortie](5-output-options.md#masques-personnalisés)), ses options de métadonnées, son seuil et s’il
[remplace ses fichiers](2-libraries.md#remplacer-un-fichier-par-un-meilleur) ; un dossier de téléchargements définit son mode (copie, lien dur, déplacement), ses bibliothèques
de destination et s’il est surveillé. Les ids sont générés à partir du nom et ne changent jamais ; deux
bibliothèques ne peuvent pas partager une source, ni se contenir l’une l’autre. Une bibliothèque vers laquelle pointe un dossier de téléchargements ne peut pas être supprimée.

### Surveillance des dossiers

Combien de temps une release doit rester inchangée avant d’être soumise, un intervalle de parcours pour les partages réseau
et s’il faut transférer ce qui est identifié avec confiance. Voir
[Faire entrer les téléchargements](4-getting-downloads-in.md#surveiller-un-dossier).

### Réglages par défaut

Utilisés par les bibliothèques qui n’ont pas les leurs, et pour un dossier extérieur à toute bibliothèque (un chemin que vous soumettez,
ou `scan` et `process` en ligne de commande) :

- **Noms** et **Fichiers de métadonnées** : voir [Options de sortie](5-output-options.md) (les exemples sous Noms
  montrent un fichier qui arrive avec sa taille d’image, ajoutée quel que soit le choix) ;
- **Mode de fichier** : automatique (déplacement quand la destination est le dossier source, copie sinon), copie,
  lien dur ou déplacement ;
- **Seuil automatique** (0 à 100) : une correspondance sous ce score attend dans les arrivées ;
- **Lire la taille d’image avec ffprobe** (activé par défaut) : quand un nom ne dit aucune taille et qu’une autre
  version gêne, la taille est lue dans le fichier pour que les deux puissent coexister ;
- **Autoriser les adresses d’image du réseau local** (désactivé par défaut) : voir
  [Changer une image](2-libraries.md#changer-une-image) ;
- **Écrire la note IMDb dans le NFO** (désactivé par défaut, et rien n’est téléchargé tant qu’il l’est) : voir
  [Notes IMDb](5-output-options.md#notes-imdb).

### Conservation

Ce que l’onglet Maintenance de la page Système conserve : combien de sauvegardes de la base (3 par défaut) et combien de
jours avant que les fichiers mis de côté soient vidés (30 par défaut, 0 pour tout). Cela ne change rien tant que
l’action n’est pas lancée. Les tâches terminées sont oubliées après `retentionDays` (30 ; 0 garde tout, voir
[Configuration](6-configuration.md)).

### Plex, Jellyfin et webhooks

- **Plex** : connectez-vous avec votre compte Plex (aucun jeton à copier, l’accès se renouvelle seul) et choisissez un
  serveur, ou collez un jeton et une adresse. Un numéro de bibliothèque facultatif impose une bibliothèque Plex.
- **Jellyfin** : adresse et jeton.
- Les deux ont une **correspondance des chemins** pour le cas où le serveur multimédia voit les dossiers sous d’autres chemins.
- **Webhooks** : générique, Gotify, ntfy ou Discord, chacun prévenu des fichiers transférés, des échecs et/ou
  des fichiers à valider. Une adresse reste secrète une fois enregistrée. **Envoyer une notification de test** vérifie chaque
  cible.

Détails dans [Configuration](6-configuration.md#notifications).

### Clé d’API

La clé utilisée pour se connecter et par les scripts. **Remplacer la clé d’API** si elle a fuité ou a été perdue : les scripts qui utilisent
l’ancienne cessent aussitôt de fonctionner, le navigateur reste connecté.

## Bon à savoir

- Les écrans se mettent à jour d’eux-mêmes quand une tâche se termine ou qu’un fichier est validé ailleurs.
- Les affiches passent par le serveur, qui récupère chacune sur TMDB une seule fois et la garde dans
  `/config/images` : votre navigateur ne contacte jamais TMDB.
- Les filtres, le tri et les arborescences ouvertes sont dans l’adresse, si bien qu’un lien ou un rechargement les conserve.
