// The documentation site (VitePress). The pages are plain Markdown that GitHub renders too; this file
// only adds the navigation. `DOCS_BASE` is the path the site is served under: `/kinoshelf/` on GitHub
// Pages (set by the workflow), `/` for `make docs-dev` and `make docs-build`.
import { defineConfig } from 'vitepress';

const REPOSITORY = 'https://github.com/DjLeChuck/kinoshelf';

// Pages are numbered in reading order on disk; the site's addresses do without the numbers.
const PAGES = {
  '0-installation.md': 'installation.md',
  '1-web-ui.md': 'web-ui.md',
  '2-libraries.md': 'libraries.md',
  '3-system.md': 'system.md',
  '4-getting-downloads-in.md': 'getting-downloads-in.md',
  '5-output-options.md': 'output-options.md',
  '6-configuration.md': 'configuration.md',
  '7-cli.md': 'cli.md',
  '8-api.md': 'api.md',
  '9-development.md': 'development.md',
  '10-single-sign-on.md': 'single-sign-on.md',
};

// The English pages are the source and live at the root of `docs/`; the French edition mirrors them under
// `docs/fr/` (same file names) and is served under `/fr/`. A page is translated from the English one: see
// "Translations" in `docs/9-development.md`.
const rewrites = Object.fromEntries([
  ...Object.entries(PAGES),
  ...Object.entries(PAGES).map(([from, to]) => [`fr/${from}`, `fr/${to}`]),
]);

/**
 * `rewrites` renames the pages but not the links between them: `[Configuration](6-configuration.md)` comes
 * out as `./6-configuration`, an address that does not exist (a 404 on the site, while GitHub, which reads
 * the file names, is right). The links are renamed here, so the sources keep the names GitHub needs.
 */
const renameLinks = (md) => {
  md.core.ruler.push('rename-page-links', (state) => {
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== 'link_open') continue;
        const href = token.attrGet('href');
        const match = href?.match(
          /^((?![a-z][a-z0-9+.-]*:|\/)(?:[^#?]*\/)?)([^/#?]+\.md)([#?].*)?$/i,
        );
        const renamed = match && PAGES[match[2]];
        if (renamed) token.attrSet('href', `${match[1]}${renamed}${match[3] ?? ''}`);
      }
    }
  });
};

/**
 * The id of a heading as GitHub makes it, accents kept (`#première-clé`): VitePress folds them to ASCII by
 * default, so the French pages' own links, written for GitHub, pointed at ids that do not exist.
 */
const slugify = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replace(/ /g, '-');

/** The sidebar of one language: `prefix` is `''` for English and `/fr` for French, `t` its titles. */
const sidebarOf = (prefix, t) => [
  {
    text: t.start,
    items: [
      { text: t.installation, link: `${prefix}/installation` },
      { text: t.webUi, link: `${prefix}/web-ui` },
    ],
  },
  {
    text: t.using,
    items: [
      { text: t.libraries, link: `${prefix}/libraries` },
      { text: t.system, link: `${prefix}/system` },
      { text: t.downloads, link: `${prefix}/getting-downloads-in` },
      { text: t.sso, link: `${prefix}/single-sign-on` },
    ],
  },
  {
    text: t.reference,
    items: [
      { text: t.output, link: `${prefix}/output-options` },
      { text: t.configuration, link: `${prefix}/configuration` },
      { text: t.cli, link: `${prefix}/cli` },
      { text: t.api, link: `${prefix}/api` },
    ],
  },
  { text: t.contributing, items: [{ text: t.development, link: `${prefix}/development` }] },
];

export default defineConfig({
  title: 'Kinoshelf',
  description:
    'Identify the video files already on your disk, rename them for Plex or Jellyfin and write their metadata.',
  lang: 'en-US',
  base: process.env.DOCS_BASE ?? '/',
  cleanUrls: true,
  lastUpdated: true,
  rewrites,
  markdown: { anchor: { slugify }, config: renameLinks },
  // `README.md` is the note GitHub shows when browsing the folder, not a page of the site.
  srcExclude: ['README.md'],
  // A broken link fails the build, which is the point of building it in CI. Only the addresses of
  // the local test servers in the development guide are not checked.
  ignoreDeadLinks: [/^https?:\/\/localhost/],
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }]],
  themeConfig: {
    logo: { light: '/logo-light.svg', dark: '/logo-dark.svg', alt: 'Kinoshelf' },
    siteTitle: false,
    search: {
      provider: 'local',
      options: {
        locales: {
          fr: {
            translations: {
              button: { buttonText: 'Rechercher', buttonAriaLabel: 'Rechercher' },
              modal: {
                displayDetails: 'Afficher le détail',
                resetButtonTitle: 'Effacer la recherche',
                backButtonTitle: 'Fermer la recherche',
                noResultsText: 'Aucun résultat pour',
                footer: {
                  selectText: 'sélectionner',
                  selectKeyAriaLabel: 'entrée',
                  navigateText: 'naviguer',
                  navigateUpKeyAriaLabel: 'flèche haut',
                  navigateDownKeyAriaLabel: 'flèche bas',
                  closeText: 'fermer',
                  closeKeyAriaLabel: 'échap',
                },
              },
            },
          },
        },
      },
    },
    nav: [
      { text: 'Get started', link: '/installation' },
      { text: 'Reference', link: '/configuration' },
    ],
    sidebar: sidebarOf('', {
      start: 'Get started',
      installation: 'Installation',
      webUi: 'Concepts and web UI',
      using: 'Using Kinoshelf',
      libraries: 'Libraries',
      system: 'System',
      downloads: 'Getting downloads in',
      sso: 'Single sign-on (OIDC)',
      reference: 'Reference',
      output: 'Output options',
      configuration: 'Configuration',
      cli: 'Command line',
      api: 'REST API',
      contributing: 'Contributing',
      development: 'Development',
    }),
    socialLinks: [{ icon: 'github', link: REPOSITORY }],
    editLink: { pattern: `${REPOSITORY}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
    footer: {
      message: 'Released under the MIT license. Not endorsed or certified by TMDB.',
    },
  },
  locales: {
    root: { label: 'English', lang: 'en-US' },
    fr: {
      label: 'Français',
      lang: 'fr-FR',
      link: '/fr/',
      description:
        'Identifie les fichiers vidéo déjà présents sur votre disque, les renomme pour Plex ou Jellyfin et écrit leurs métadonnées.',
      themeConfig: {
        nav: [
          { text: 'Démarrer', link: '/fr/installation' },
          { text: 'Référence', link: '/fr/configuration' },
        ],
        sidebar: sidebarOf('/fr', {
          start: 'Démarrer',
          installation: 'Installation',
          webUi: 'Concepts et interface web',
          using: 'Utiliser Kinoshelf',
          libraries: 'Bibliothèques',
          system: 'Système',
          downloads: 'Faire entrer les téléchargements',
          sso: 'Authentification unique (OIDC)',
          reference: 'Référence',
          output: 'Options de sortie',
          configuration: 'Configuration',
          cli: 'Ligne de commande',
          api: 'API REST',
          contributing: 'Contribuer',
          development: 'Développement',
        }),
        editLink: {
          pattern: `${REPOSITORY}/edit/main/docs/:path`,
          text: 'Modifier cette page sur GitHub',
        },
        footer: {
          message: 'Publié sous licence MIT. Ni approuvé ni certifié par TMDB.',
        },
        outline: { label: 'Sur cette page' },
        docFooter: { prev: 'Page précédente', next: 'Page suivante' },
        lastUpdated: { text: 'Dernière mise à jour' },
        returnToTopLabel: 'Retour en haut',
        sidebarMenuLabel: 'Menu',
        darkModeSwitchLabel: 'Apparence',
        lightModeSwitchTitle: 'Passer au thème clair',
        darkModeSwitchTitle: 'Passer au thème sombre',
        langMenuLabel: 'Changer de langue',
        skipToContentLabel: 'Aller au contenu',
      },
    },
  },
});
