// The stack the tests run against: the real `kinoshelf-server` and the built web UI (or the
// standalone binary, see the end), with a fake TMDB standing in for the network. Playwright
// starts this file and waits for /health.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';

const {
  E2E_DIR: dir,
  E2E_TMDB_PORT: tmdbPort,
  E2E_PLEX_PORT: plexPort,
  E2E_OIDC_PORT: oidcPort,
  E2E_OIDC_CLIENT_ID: oidcClientId,
  E2E_OIDC_CLIENT_SECRET: oidcClientSecret,
} = process.env;
if (!dir || !tmdbPort || !plexPort || !oidcPort || !oidcClientId || !oidcClientSecret) {
  throw new Error('The E2E_* variables are set by playwright.config.ts');
}

// A fresh disk every run: the tests count on what is (not) in the library.
rmSync(dir, { recursive: true, force: true });
for (const folder of ['config', 'incoming', 'library/films', 'library/series']) {
  mkdirSync(join(dir, folder), { recursive: true });
}
// The specs write files that are no videos, and the CI job has no ffprobe while a developer's
// machine has one: both must read the same, so `KINOSHELF_FFPROBE` is this stand-in, which says
// its version and refuses every file as ffprobe does a damaged one.
const fakeFfprobe = join(dir, 'ffprobe');
writeFileSync(
  fakeFfprobe,
  [
    '#!/bin/sh',
    'for arg in "$@"; do',
    '  if [ "$arg" = "-version" ]; then echo "ffprobe version e2e"; exit 0; fi',
    'done',
    'echo "Invalid data found when processing input" >&2',
    'exit 1',
    '',
  ].join('\n'),
);
chmodSync(fakeFfprobe, 0o755);
// One library of each kind: the first of its type is where a job with no library goes.
writeFileSync(
  join(dir, 'config', 'config.yaml'),
  [
    // The specs read names with the id and no metadata files; the defaults are no-id and nfo.
    'naming: with-id',
    'metadata: none',
    'libraries:',
    '  - id: films',
    '    name: Films',
    '    type: movie',
    `    source: ${join(dir, 'library', 'films')}`,
    '  - id: series',
    '    name: Series',
    '    type: series',
    `    source: ${join(dir, 'library', 'series')}`,
    '',
  ].join('\n'),
);

const film = (id, title, year, poster) => ({
  id,
  title,
  original_title: title,
  release_date: `${year}-01-01`,
  overview: '',
  poster_path: poster,
  popularity: 10,
});
const catalog = [
  film(438631, 'Dune', 2021, '/dune2021.jpg'),
  film(841, 'Dune', 1984, '/dune1984.jpg'),
  film(348, 'Alien', 1979, '/alien.jpg'),
];

// One show: two seasons, the second not finished, so a library can lack an aired episode and
// still owe nothing for the ones to come. Aired dates are in the past, the unaired one far ahead.
const SHOW_ID = 95396;
const show = {
  id: SHOW_ID,
  name: 'Severance',
  original_name: 'Severance',
  first_air_date: '2022-02-18',
  overview: 'Work and life, split.',
  poster_path: '/severance.jpg',
  popularity: 10,
};
const SEASONS = {
  1: [
    ['Good News About Hell', '2022-02-18'],
    ['Half Loop', '2022-02-18'],
    ['In Perpetuity', '2022-02-25'],
  ],
  2: [
    ['Hello, Ms. Cobel', '2025-01-17'],
    ['Goodbye, Mrs. Selvig', '2999-01-24'],
  ],
};

// A 1x1 PNG, so a poster really renders.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

// A 1x1 JPEG: a `.jpg` the fake serves is one for real, since an image is written only in the
// format of the file the profile names.
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

// What TMDB offers for a work's `/images`: two posters, a background (no text), two logos.
const image = (file_path, iso_639_1, width, height, votes) => ({
  file_path,
  iso_639_1,
  width,
  height,
  vote_average: 5.5,
  vote_count: votes,
});
const IMAGES = {
  posters: [
    image('/posteren.jpg', 'en', 2000, 3000, 22),
    image('/posterfr.jpg', 'fr', 2000, 3000, 14),
  ],
  backdrops: [image('/backdropa.jpg', null, 3840, 2160, 9)],
  logos: [image('/logoen.png', 'en', 1200, 460, 6), image('/logofr.png', 'fr', 800, 310, 3)],
};

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const json = (body) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  if (url.pathname.startsWith('/t/p/')) {
    const jpeg = url.pathname.endsWith('.jpg');
    response
      .writeHead(200, { 'content-type': jpeg ? 'image/jpeg' : 'image/png' })
      .end(jpeg ? JPEG : PNG);
  } else if (/^\/3\/(movie|tv)\/\d+\/images$/.test(url.pathname)) {
    json(IMAGES);
  } else if (/^\/3\/tv\/\d+\/season\/\d+\/episode\/\d+\/images$/.test(url.pathname)) {
    // An episode's stills: no text on them.
    json({
      stills: [
        image('/stilla.jpg', null, 1920, 1080, 8),
        image('/stillb.jpg', null, 1920, 1080, 3),
      ],
    });
  } else if (url.pathname === '/3/search/movie') {
    const word = (url.searchParams.get('query') ?? '').toLowerCase().split(' ')[0];
    const results = word ? catalog.filter((c) => c.title.toLowerCase().startsWith(word)) : [];
    // A scan is too quick to be cancelled by hand: this title keeps it running for a few seconds.
    // `budgetscan` is for the request-budget spec: many files, each answered in 1.5 s, so a scan
    // runs for about a minute (four searches at once) while the pages are visited.
    const delay = word === 'slowscan' ? 4000 : word === 'budgetscan' ? 1500 : 0;
    setTimeout(() => json({ results }), delay);
  } else if (/^\/3\/movie\/\d+$/.test(url.pathname)) {
    // The details an NFO is built from: the film itself, with no cast and no genres.
    const found = catalog.find((c) => `/3/movie/${c.id}` === url.pathname);
    if (found) {
      json({
        ...found,
        backdrop_path: '/backdrop.jpg',
        genres: [],
        credits: { cast: [], crew: [] },
        external_ids: {},
        // Dune belongs to a saga of which the library can hold only the first film.
        ...(found.id === 438631 && {
          belongs_to_collection: { id: 726871, name: 'Dune - Saga' },
        }),
      });
    } else {
      response.writeHead(404).end();
    }
  } else if (url.pathname === '/3/collection/726871/images') {
    // A collection owns posters and backgrounds only.
    json({
      posters: [
        image('/colposteren.jpg', 'en', 2000, 3000, 12),
        image('/colposterfr.jpg', 'fr', 2000, 3000, 8),
      ],
      backdrops: [image('/colbackdrop.jpg', null, 3840, 2160, 5)],
    });
  } else if (url.pathname === '/3/collection/726871') {
    json({
      id: 726871,
      name: 'Dune - Saga',
      overview: 'Spice.',
      parts: [
        { id: 438631, title: 'Dune', release_date: '2021-09-15' },
        { id: 693134, title: 'Dune : Part Two', release_date: '2024-02-27' },
      ],
    });
  } else if (url.pathname === '/3/search/tv') {
    const word = (url.searchParams.get('query') ?? '').toLowerCase().split(' ')[0];
    json({ results: word && 'severance'.startsWith(word) ? [show] : [] });
  } else if (url.pathname === `/3/tv/${SHOW_ID}`) {
    json({
      ...show,
      backdrop_path: '/backdrop.jpg',
      status: 'Returning Series',
      genres: [{ id: 18, name: 'Drama' }],
      credits: { cast: [], crew: [] },
      external_ids: {},
      seasons: Object.keys(SEASONS).map((number) => ({
        season_number: Number(number),
        name: `Season ${number}`,
        poster_path: null,
      })),
    });
  } else if (new RegExp(`^/3/tv/${SHOW_ID}/season/\\d+$`).test(url.pathname)) {
    const number = Number(url.pathname.split('/').pop());
    const episodes = SEASONS[number];
    if (episodes) {
      json({
        season_number: number,
        episodes: episodes.map(([name, air_date], index) => ({
          season_number: number,
          episode_number: index + 1,
          name,
          air_date,
        })),
      });
    } else {
      response.writeHead(404).end();
    }
  } else if (/\/alternative_titles$/.test(url.pathname)) {
    json({ titles: [], results: [] });
  } else {
    response.writeHead(404).end();
  }
}).listen(Number(tmdbPort), '127.0.0.1');

// A fake plex.tv, enough for the sign-in: opening its approval page (what the user does in the
// tab Kinoshelf opens) claims the PIN. Signatures are checked by the server's own tests, which
// hold a fake that verifies them; this one only proves the page walks the whole way.
let claimed = false;
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const plexToken = () =>
  `${part({ alg: 'EdDSA' })}.${part({ exp: Math.floor(Date.now() / 1000) + 7 * 86400 })}.sig`;
createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://plex.test');
  const json = (body) =>
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (url.pathname === '/auth') {
    claimed = true;
    response.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Kinoshelf approved</h1>');
  } else if (request.method === 'POST' && url.pathname === '/api/v2/pins') {
    claimed = false;
    json({ id: 111, code: 'e2e-pin' });
  } else if (url.pathname === '/api/v2/pins/111') {
    json({ authToken: claimed ? plexToken() : null });
  } else if (url.pathname === '/api/v2/auth/nonce') {
    json({ nonce: 'e2e-nonce' });
  } else if (request.method === 'POST' && url.pathname === '/api/v2/auth/token') {
    json({ auth_token: plexToken() });
  } else if (url.pathname === '/api/v2/resources') {
    json([
      {
        name: 'Living room',
        provides: 'server',
        owned: true,
        connections: [
          { uri: 'https://relay.plex.example:8443', local: false, relay: true },
          {
            uri: 'https://192-168-1-10.0123456789abcdef0123456789abcdef.plex.direct:32400',
            local: true,
            relay: false,
          },
        ],
      },
    ]);
  } else {
    response.writeHead(404).end();
  }
}).listen(Number(plexPort), '127.0.0.1');

// A fake identity provider (the logic of the server tests' `fake-oidc.ts`): it approves at once, as
// a browser already signed in there would, checks the secret, the PKCE verifier and the code's
// single use, and signs an RS256 ID token. `POST /__user` says who the next sign-in is.
{
  const issuer = `http://127.0.0.1:${oidcPort}`;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e', use: 'sig', alg: 'RS256' };
  const b64 = (value) => Buffer.from(value).toString('base64url');
  const codes = new Map();
  let user = 'vincent';
  let counter = 0;
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', issuer);
    const json = (body, status = 200) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      if (url.pathname === '/.well-known/openid-configuration') {
        json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        });
      } else if (url.pathname === '/jwks') {
        json({ keys: [jwk] });
      } else if (url.pathname === '/authorize') {
        const query = url.searchParams;
        const back = new URL(query.get('redirect_uri') ?? '');
        back.searchParams.set('state', query.get('state') ?? '');
        if (
          query.get('client_id') !== oidcClientId ||
          query.get('code_challenge_method') !== 'S256'
        ) {
          back.searchParams.set('error', 'invalid_request');
        } else {
          const code = `code-${String(++counter)}`;
          codes.set(code, {
            challenge: query.get('code_challenge'),
            nonce: query.get('nonce'),
            redirectUri: query.get('redirect_uri'),
            user,
          });
          back.searchParams.set('code', code);
        }
        response.writeHead(302, { location: back.toString() }).end();
      } else if (request.method === 'POST' && url.pathname === '/token') {
        const form = new URLSearchParams(body);
        const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1];
        const [id, secret] = basic
          ? Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent)
          : [form.get('client_id'), form.get('client_secret')];
        const entry = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verifier = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (id !== oidcClientId || secret !== oidcClientSecret) {
          json({ error: 'invalid_client' }, 401);
        } else if (
          !entry ||
          entry.redirectUri !== form.get('redirect_uri') ||
          entry.challenge !== verifier
        ) {
          json({ error: 'invalid_grant' }, 400);
        } else {
          const now = Math.floor(Date.now() / 1000);
          const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }));
          const claims = b64(
            JSON.stringify({
              iss: issuer,
              aud: oidcClientId,
              sub: 'e2e-sub',
              iat: now,
              exp: now + 300,
              nonce: entry.nonce,
              preferred_username: entry.user,
            }),
          );
          const signature = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(privateKey);
          json({
            access_token: 'e2e-access',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: `${head}.${claims}.${b64(signature)}`,
          });
        }
      } else if (request.method === 'POST' && url.pathname === '/__user') {
        user = JSON.parse(body).username;
        json({ username: user });
      } else {
        response.writeHead(404).end();
      }
    });
  }).listen(Number(oidcPort), '127.0.0.1');
}

// `KINOSHELF_E2E_BINARY`: the standalone binary (an absolute path) instead of the built server, so
// the same specs prove the executable that gets released. It takes the environment as it is.
const binary = process.env.KINOSHELF_E2E_BINARY;
if (binary) {
  const child = spawn(binary, ['serve'], { stdio: ['ignore', 'ignore', 'inherit'] });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (error) => {
    console.error(`Cannot run ${binary}: ${error.message}`);
    process.exit(1);
  });
  // The fake TMDB and plex.tv die with this process, which follows the binary.
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  const serverMain = new URL('../server/dist/main.js', import.meta.url);
  await import(serverMain.href);
}
