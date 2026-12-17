# Bibliothèques

La page Bibliothèques a un onglet par bibliothèque, plus l’onglet **Arrivées** (voir
[Concepts et interface web](1-web-ui.md#arrivées)). Une bibliothèque est organisée sur place : son dossier est
l’endroit où vivent les œuvres, donc Kinoshelf le scanne, renomme ce qui ne suit pas vos options et écrit les
NFO et les images manquants.

## Scan

**Mettre à jour la source** relit tout le dossier : il trouve les vidéos, analyse leurs noms, identifie chaque
œuvre sur TMDB (une recherche par release, saisons en cache) et prévoit ce qui changerait. Rien n’est écrit. Une
barre indique la phase (découverte, lecture, identification, plan), le décompte et le fichier en cours de
lecture ; au-delà d’une minute sans nouvelle, la page indique « toujours en cours ». Un seul scan à la fois par
bibliothèque (un second est refusé), et il ne déplace aucun fichier : un renommage est une étape distincte,
avec aperçu.

**Annuler le scan** (à côté du bouton, et dans le [panneau d’activité](1-web-ui.md#panneau-dactivité)) arrête un
scan en attente ou en cours. Rien n’est enregistré, donc la bibliothèque garde ce que son dernier scan a vu ;
l’Historique liste la tâche comme **Interrompu** et propose **Renvoyer**.

**Les samples sont écartés.** Un fichier nommé `sample` et tout ce qui se trouve dans un dossier `Sample` sont
ignorés, de même qu’une vidéo bien plus petite que les autres de son dossier (moins de 5 % de la plus grande et
moins de 256 MiB : une bande-annonce ou un sample au nom ordinaire). Chaque vidéo écartée pour sa taille est
signalée, rien ne disparaît en silence : la page de la bibliothèque dit combien le dernier scan en a laissé de
côté et renvoie vers la page de la tâche dans l’Historique, qui les liste avec leur taille ; les
[journaux](3-system.md#journaux) (composant `scan`) ainsi que `kinoshelf scan` et `process` le disent aussi. Un
dossier contenant une seule vidéo n’est jamais jugé, pas plus que les fichiers posés directement à la racine d’un
dossier d’arrivée.

Ce que le scan a vu est conservé comme un **instantané** : les listes le lisent, jamais le disque ni TMDB, donc
elles sont instantanées. Il est corrigé après chaque transfert, annulation ou association manuelle, et remplacé
en bloc par le scan suivant. Une bibliothèque organisée sur place est scannée une fois à sa création (et au
démarrage de Kinoshelf, si personne ne l’a jamais scannée) ; ensuite un scan vient d’un clic, de la surveillance
des dossiers ou de `kinoshelf submit`.

En arrière-plan, dès qu’aucune tâche ne tourne, `ffprobe` lit chaque fichier (taille d’image, codec, HDR, audio,
sous-titres) pour remplir les détails. Un fichier n’est relu que si sa taille ou sa date a changé.

Un fichier que `ffprobe` ne peut pas lire (un téléchargement abîmé ou incomplet) n’est pas retenté non plus. Sa
version affiche un badge **Illisible** avec les mots mêmes de `ffprobe`, le journal reçoit une ligne avec le
chemin et la raison, et la page Système compte ces fichiers comme un avertissement. Remplacez le fichier et il
sera relu.

### Réanalyser un dossier

Depuis la fiche d’un film, d’une série ou d’une saison, **Réanalyser** relit un seul dossier (celui d’un film,
d’une série ou d’une saison) au lieu de toute la bibliothèque. Il partage le verrou d’un scan complet.

### Corriger l’œuvre d’un dossier

Quand Kinoshelf a choisi la mauvaise œuvre, **Changer l’association** (sur la fiche d’un film et d’une série)
permet de chercher sur TMDB et de choisir la bonne. C’est un scan de ce dossier qui retient votre choix pour
chaque fichier. Rien ne bouge : les lignes reviennent **À organiser**, nommées d’après la nouvelle œuvre, et le
« Organiser » habituel (aperçu, lot, annulation) fait le reste. Les NFO et images que Kinoshelf avait écrits pour
l’ancienne œuvre sont remplacés (les anciens sont gardés dans `replaced/`, et l’annulation les remet), sauf si
quelqu’un les a modifiés.

## La liste

Une bibliothèque de films liste des films ; une bibliothèque de séries se lit comme un **arbre** : série, saison,
épisode.

![Une bibliothèque de séries en arbre, avec versions, NFO et images, et épisodes manquants](../images/fr/libraries-series.png#gh-dark-mode-only)
![Une bibliothèque de séries en arbre, avec versions, NFO et images, et épisodes manquants](../images/fr/libraries-series-light.png#gh-light-mode-only)

- **La recherche** lit le titre et le nom du fichier, jamais les dossiers.
- **Les filtres**, dans un panneau (une feuille sur téléphone) et sous forme de pastilles sous la recherche :
  - **À valider** : fichiers que Kinoshelf n’a pas pu placer avec confiance ;
  - **À organiser** : fichiers qui ne suivent pas le profil ;
  - **Non reconnus** : rien n’a été trouvé pour eux ;
  - **Incomplet** : une vidéo déjà en place dont les NFO ou les images manquent (**Compléter…** les écrit) ;
  - **NFO manquant** et **Images manquantes** (affiche, fanart, logo, et la vignette d’un épisode) ;
  - **Plusieurs versions**, qui se combine avec n’importe lequel des précédents ;
  - dans une bibliothèque de séries : **Épisodes manquants**, **Fichiers de série manquants** (le NFO et les
    images propres à la série, l’affiche d’une saison) et **Versions incomplètes**.

  Chaque état affiche son compte, et seuls ceux au-dessus de zéro sont des pastilles. Une bibliothèque de séries
  compte des séries (une bibliothèque de films compte des fichiers) ; `À valider` et `Non reconnus` ne listent
  que le nœud « À valider ».

- **Le tri** se fait en cliquant sur l’en-tête d’une colonne : les films par titre et année, les séries par
  titre, année et épisodes manquants.
- Les filtres, le tri, les séries et saisons ouvertes sont dans l’adresse, donc un lien les conserve. Changer de
  bibliothèque les réinitialise.
- **Tout replier**, au-dessus de l’arbre dès qu’une série ou une saison est ouverte, les referme toutes. La série
  dont un épisode est affiché reste ouverte.
- **Organiser…**, **Compléter…** et **Ajouter la version au nom…** agissent sur les lignes cochées (des films
  dans une liste, des séries dans l’arbre) : une simulation liste ce qui serait déplacé et ce qui serait écrit,
  puis vous confirmez. **Organiser** renomme et déplace les fichiers à organiser, **Compléter** écrit les NFO et
  images manquants, et **Ajouter la version au nom** ajoute la taille d’image à un fichier déjà dans son
  dossier.
  L’aperçu est calculé à son ouverture, d’après les fichiers tels qu’ils sont sur le disque à ce moment-là (un
  sous-titre ajouté depuis le dernier scan est listé, un fichier déplacé par un autre outil est écarté) : il peut
  donc prendre un moment sur une longue sélection, la boîte de dialogue indique combien de fichiers sont lus,
  et le même travail est refait quand vous confirmez. Une œuvre que TMDB ne peut pas fournir pour l’instant est
  écartée, les autres continuent.
  Un bouton reste grisé quand rien dans la sélection ne peut l’utiliser. Survolez un bouton, ou
  placez-y le focus au clavier, pour lire ce qu’il fait ; Échap ferme l’infobulle. Sur téléphone ou tablette, un
  petit **?** se trouve au coin des boutons principaux : touchez-le pour lire l’infobulle, touchez-le encore ou
  touchez ailleurs pour la fermer (un appui long sur le bouton fonctionne aussi).
  Quand un filtre liste plus que ce que la page a chargé, **Sélectionner les N, même ceux qui ne sont pas
  affichés** prend tous ceux du filtre.
- Les longues listes se chargent d’elles-mêmes quand vous arrivez en bas ; une bibliothèque de séries liste une
  release à valider sur une seule ligne, cinquante à la fois.
- **Sur un petit écran**, la fiche d’un film, d’une série, d’un épisode ou d’une collection s’ouvre comme une
  feuille par-dessus la liste, avec une barre **Fermer la fiche**, partout où elle n’a pas la place à côté de la
  liste : elle n’est jamais dessous, et la liste derrière ne défile pas. Les versions défilent à part à
  l’intérieur. Sous 640 px, les tableaux perdent aussi leurs colonnes de coches (NFO, images) et, dans l’arbre
  d’une série, l’année et les saisons : la fiche de l’œuvre dit la même chose. Là, le titre d’une série ouvre
  ses saisons, et un bouton rond d’information ouvre sa fiche.

### Ce que montre l’arbre d’une série

À chaque niveau (série, saison, épisode), les NFO et images que le profil écrit (`tvshow.nfo`, affiche, fanart,
logo, l’affiche d’une saison, la vignette d’un épisode) sous forme de coches, et les **épisodes manquants** : un
épisode diffusé qu’aucun fichier ne contient. Un épisode sans date ou à venir n’est jamais manquant ; les
épisodes spéciaux (saison 0) sont listés quand ils sont présents et jamais comptés. Le compte est fait à
l’ouverture d’une série (saison en cache de TMDB), et en arrière-plan sinon ; d’ici là il n’y a pas de badge, et
un échec de TMDB laisse la liste fonctionner.

Un fichier que TMDB ne liste pas est affiché comme **en trop**. Un fichier contenant deux épisodes (`s01e04-e05`)
n’est qu’une ligne.

## La fiche d’un élément

Un film, une série et un épisode partagent une même mise en page : bandeau (la vignette d’un épisode), identité,
une ligne de faits (durée ou comptes, genres), le lien TMDB, le synopsis, les faits (les notes d’un film ou
d’une série, le chemin, les coches de métadonnées) et **Versions**. Les **notes** se lisent
`IMDb 8,0 · TMDB 7,8` : survolez une valeur pour voir combien de votes la fondent. Celle d’IMDb n’est là que si
[ce réglage](5-output-options.md#notes-imdb) est activé et si son fichier connaît l’œuvre. Un film a aussi ses
détails `ffprobe` par fichier ; un épisode n’a pas d’action propre, il est analysé et associé avec sa série.

## Plusieurs versions d’un film ou d’un épisode

Un 1080p et un 2160p du même film cohabitent dans son dossier, comme Plex et Jellyfin l’attendent :
`Nightbitch (2024) {tmdb-728949} - 2160p.mkv`. Un fichier qui **arrive** est nommé avec son étiquette quand son
nom donne une taille d’image. L’étiquette est la taille ; si deux fichiers d’une même œuvre la partagent, la
source puis le groupe de release s’y ajoutent, et les fichiers que rien ne distingue forment un conflit
`duplicate-destination` (jamais numérotés). Un fichier déjà dans son dossier n’est jamais renommé sauf demande
de votre part, depuis la fiche du film ou de l’épisode, ou sur une sélection de films ou de séries (**Ajouter la
version au nom** : choisissez une taille, ou « Automatique »).

Les listes montrent un film ou un épisode **une seule fois**, quel que soit son nombre de fichiers :

- un film à plusieurs versions a un chevron qui déplie une ligne par version (taille d’image, HDR, codec,
  audio, langues, sous-titres, taille du fichier), et sa fiche peut **comparer les versions**, y compris les
  fichiers de sous-titres posés à côté de chacune (les pistes à l’intérieur de la vidéo sont listées à part) ;
- son état est le pire de ses versions ;
- dans une bibliothèque de séries, la colonne **Versions** donne la couverture de chaque version,
  `2160p 7/8` : les épisodes que cette version contient sur les épisodes distincts contenus par toutes. Une
  saison a ses propres badges, et la fiche d’une série dessine la matrice des versions face aux épisodes. Un
  épisode manquant reste dans **Épisodes manquants** : il n’abaisse aucune version. Un fichier dont le nom ne
  donne pas de taille ne compte comme une version que s’il partage un épisode avec un autre fichier ;
- un manque n’appelle pas toujours une action. Une saison où **aucun épisode n’a deux fichiers** est sortie
  par morceaux (1080p d’abord, puis 4K), pas tenue en versions, donc elle n’est jamais comptée dans **Versions
  incomplètes**. Quand une saison est tenue en plusieurs versions et que l’une manque d’épisodes que les autres
  ont, sans meilleure release existante, **Accepter en l’état** (sur la saison, dans la matrice de la fiche de
  la série) l’empêche de compter comme incomplète ; **Compter à nouveau** l’annule. Le choix est par saison,
  jamais par série, et il tombe de lui-même quand un épisode de la saison arrive, part ou change d’image. Les
  badges disent toujours la vérité (`4/8`) : seule la ligne de la série ne doit plus rien pour une saison
  acceptée ;
- l’affiche, le fanart et le logo sont partagés. Un film a un seul `movie.nfo` ; chaque version d’un épisode a
  son propre `<file>.nfo` (aucun lecteur n’en lit un partagé) et sa propre copie de la vignette de l’épisode
  (`<file>-thumb.jpg`), puisqu’un lecteur prend celle de la version en cours de lecture.
  La fiche d’un épisode montre pourtant **un** seul état de NFO et **une** seule vignette pour l’épisode :
  **Compléter…**, depuis la liste, écrit les absents pour chaque version et ne touche jamais à un NFO existant.

## Remplacer un fichier par un meilleur

Par défaut, un meilleur fichier qui arrive est ajouté à côté de celui de la bibliothèque, une fois que vous l’avez
validé. Une bibliothèque de films ou de séries peut le **remplacer** à la place : dans les **Réglages**, sur la
bibliothèque, **Remplacement des fichiers**, cochez **Remplacer un fichier quand un meilleur arrive** et ordonnez les
critères. Le premier qui départage les deux fichiers décide.

| Critère                  | Ce qui l’emporte                                                             |
| ------------------------ | ---------------------------------------------------------------------------- |
| **Meilleure définition** | la plus grande taille d’image                                                |
| **Meilleur HDR**         | Dolby Vision, puis HDR10+, HDR10, HLG, puis sans HDR (SDR)                   |
| **Codec vidéo**          | celui que vous choisissez (AV1, HEVC ou H.264) l’emporte sur tous les autres |
| **Taille du fichier**    | le plus gros ou le plus petit, à votre choix                                 |

Un fichier n’est remplacé que si **la bibliothèque contient exactement un fichier** du film, ou exactement des mêmes
épisodes, et que celui qui arrive est meilleur. Il est alors **prêt à transférer** dans les
[Arrivées](1-web-ui.md#arrivées), qui disent quel fichier il remplace ; si les transferts automatiques sont activés, il
est remplacé sans rien demander. Dans tous les autres cas, le fichier vous attend et rien n’est remplacé : un fichier
moins bon, une égalité, un critère décisif illisible sur l’un des deux fichiers, une œuvre déjà gardée en
**plusieurs versions**, ou un fichier qui contient plus ou moins d’épisodes.

**Placez Meilleure définition en premier**, sauf intention contraire : avec un autre critère devant, un fichier 1080p
peut remplacer un fichier 4K. Les réglages vous en avertissent.

**Conserver la vidéo remplacée** (coché par défaut) la déplace, sans la copier, dans le dossier caché
`.kinoshelf-replaced` de la bibliothèque, qui contient les fichiers marqueurs indiquant à Plex, Jellyfin et Kodi de
l’ignorer. Elle continue d’occuper de la place jusqu’à ce que **Vider replaced/** la supprime (voir
[Système](3-system.md#maintenance)) ; d’ici là, l’annulation du lot la remet en place.

La case décochée, la vidéo remplacée est **supprimée définitivement**. Contrairement à tout le reste de ce que fait
Kinoshelf, elle est irrécupérable, par une annulation ou autrement.

Dans les deux cas, ses sous-titres, son NFO et sa vignette sont mis de côté dans `<config>/replaced/`.

## Métadonnées et illustrations

Avec `metadata: nfo`, Kinoshelf écrit, à côté des vidéos (voir [Options de sortie](5-output-options.md)) :
`movie.nfo`, `tvshow.nfo`, un `<file>.nfo` par épisode, `poster.jpg`, `fanart.jpg`, `clearlogo.png`, l’affiche
d’une saison et la vignette d’un épisode. Ils sont aussi écrits pour une bibliothèque **déjà organisée** : ceux
qui manquent forment l’état « Incomplet ». Les fichiers existants ne sont jamais écrasés, donc un changement
d’options les laisse.

Une image dont TMDB ne dispose pas est affichée comme **non disponible sur TMDB** (un simple tiret), pas comme
manquante, et ne rend pas une œuvre « incomplète ».

Le NFO contient l’essentiel plus les mots-clés TMDB (`<tag>`, en anglais), la classification par âge
(`<mpaa>`, avec le pays suivant la langue des métadonnées : `FR:16`, `PG-13`), l’identifiant TheTVDB de la
série, la note d’IMDb quand [ce réglage](5-output-options.md#notes-imdb) est activé et, pour un film, sa
collection (`<set>`).

### Changer une image

Depuis la fiche d’un film ou d’une série : **Changer l’affiche**, **Changer le fond** ou **Changer le logo**
remplace l’affiche, l’arrière-plan (fanart) ou le logo par l’une des images que propose TMDB (dans toutes les
langues, triées et filtrées par langue) ou par une adresse de votre choix. Depuis la fiche d’un épisode,
**Changer l’image** modifie sa vignette, et écrit la même image pour chaque version de l’épisode.

- JPEG et PNG uniquement, dans le format que le profil écrit (une affiche est en JPEG, un logo en PNG) ; WebP
  est refusé. Une image de plus de 20 Mo est refusée aussi, y compris une déjà présente dans le dossier.
- Une adresse est téléchargée par le serveur (http ou https, trois redirections, 15 s, 20 Mo) et prévisualisée
  avant d’être enregistrée. Les adresses de votre réseau local sont refusées, sauf si **Autoriser les adresses
  d’image du réseau local** est coché dans les réglages (`allowLocalImageUrls`).
- Chaque image est téléchargée avant qu’aucune ne soit écrite : un échec ne change rien.
- L’image remplacée est conservée dans `<config>/replaced/`, et le changement est un lot de l’Historique que
  vous pouvez annuler.

## Collections

Dans une bibliothèque de films qui écrit des NFO, une **collection** (une saga) existe pour un lecteur grâce au
`<set>` du NFO. La bibliothèque a un choix **Films | Collections** à côté de son nom.

![L’écran Collections d’une bibliothèque de films](../images/fr/collections.png#gh-dark-mode-only)
![L’écran Collections d’une bibliothèque de films](../images/fr/collections-light.png#gh-light-mode-only)

- La collection d’un film vient de TMDB sans appel supplémentaire. Vous pouvez **définir la collection** à la
  main : une autre collection TMDB, un nom personnalisé, ou aucune. Votre choix est gardé à part et un scan ne
  le remplace jamais.
- La modifier réécrit le NFO du film (chaque version), la seule exception à « jamais écrasé » : uniquement si
  Kinoshelf l’a écrit et que personne n’y a touché depuis ; sinon il est laissé et la réponse le dit. L’ancien
  NFO va dans `replaced/` et le lot peut être annulé. Lire chaque film chez TMDB et réécrire son NFO prend du
  temps : la tâche tourne donc en arrière-plan, avec une barre dans le panneau d’activité, et attend tant
  qu’une annulation, un nettoyage ou une passe de notes IMDb réécrit des fichiers.
- L’écran **Collections** liste chaque collection avec ses films (y compris les parties que la bibliothèque
  n’a pas, « 2/3 », triées par année), et permet de **renommer** une collection personnelle sur tous ses films,
  et de choisir son **affiche** et son **fond** (depuis TMDB, depuis l’un de ses films, ou depuis une adresse).
  Tant qu’aucune n’est choisie, l’affiche et le fond de TMDB sont estompés et marqués comme aperçu.
  **Choisir les images TMDB** garde ces aperçus comme choix de toute collection qui n’en a pas (rien n’est
  envoyé avant que vous n’utilisiez **Envoyer les images en attente**).
- Une image de collection est conservée par Kinoshelf (dans `<config>/collection-images/`), jamais dans le
  dossier d’un film. **Envoyer à Plex** ou **Envoyer à Jellyfin** pousse les images choisies vers Plex et Jellyfin (retrouvées par nom de
  collection). L’état de chacune est `default`, `pending`, `sent`, `missing` (le serveur n’a pas encore cette
  collection : aucun des deux n’en crée pour un film seul) ou `error`. Une image `missing` est retentée après
  chaque scan de la bibliothèque, jamais sur un minuteur : Kinoshelf est censé être ce qui modifie la bibliothèque. Kodi est hors sujet.
