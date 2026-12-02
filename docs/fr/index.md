---
layout: home
hero:
  name: Kinoshelf
  text: Vos fichiers vidéo, identifiés et organisés
  tagline: Identifie les films et séries déjà présents sur votre disque, les renomme pour Plex ou Jellyfin et écrit leurs métadonnées. Il ne télécharge jamais rien.
  actions:
    - theme: brand
      text: Démarrer
      link: /fr/installation
    - theme: alt
      text: Concepts et interface web
      link: /fr/web-ui
    - theme: alt
      text: GitHub
      link: https://github.com/DjLeChuck/kinoshelf
features:
  - title: Sûr par conception
    details: Un aperçu avant chaque écriture, aucun fichier jamais écrasé, aucune copie silencieuse quand un lien dur échoue, et chaque lot peut être annulé.
  - title: Plex, Jellyfin et Kodi
    details: Une organisation lue de la même façon par les trois, avec des NFO au format Kodi et des images (affiche, fond, logo, vignettes) si vous les souhaitez.
  - title: Bibliothèques et arrivées
    details: Des bibliothèques organisées sur place, des dossiers de téléchargements dont les fichiers sont identifiés puis transférés, plusieurs versions d’un film ou d’un épisode côte à côte.
  - title: Images et collections
    details: Changez une affiche, un fond ou un logo depuis TMDB ou une adresse de votre choix, et définissez les collections que Plex et Jellyfin affichent.
  - title: Faire entrer les téléchargements
    details: Depuis le crochet de fin de téléchargement de votre client, ou en surveillant un dossier qui ne contient que des téléchargements terminés.
  - title: Fonctionne partout
    details: Une image Docker multi-architecture ou un binaire autonome sans Node à installer, une interface web en français et en anglais, une API REST et une ligne de commande.
---

<div class="home-shot">

![La page Bibliothèques : une bibliothèque de films avec ses filtres et la page d’un film](../images/fr/libraries.png#gh-dark-mode-only)
![La page Bibliothèques : une bibliothèque de films avec ses filtres et la page d’un film](../images/fr/libraries-light.png#gh-light-mode-only)

</div>

## Démarrage rapide

```sh
curl -O https://raw.githubusercontent.com/DjLeChuck/kinoshelf/main/compose.example.yaml
mv compose.example.yaml compose.yaml   # adjust the paths and PUID/PGID
docker compose up -d
```

Ouvrez `http://<your-server>:8484` : la page d’accueil demande votre clé TMDB (la vôtre, obtenue sur
[themoviedb.org](https://www.themoviedb.org/settings/api)), crée la clé d’API et vous guide dans la création de votre
première bibliothèque. Sans Docker, voir [Installation](0-installation.md#binaire-autonome).
