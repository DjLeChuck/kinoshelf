import {
  buildProfile,
  NAMINGS,
  renderProfileTemplate,
  type Naming,
  type Profile,
  type TemplateVariables,
} from '@kinoshelf/core';
import { tmdbKeyFromEnv } from '@kinoshelf/provider-tmdb';
import type { Database } from '@kinoshelf/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './api-error.js';
import { generateApiKey, hasApiKey, setApiKey } from './auth.js';
import type { EventBus } from './events.js';
import { dropStaleIdentities, identityOf, unlinkAll } from './identities.js';
import { oidcSettings, publicOrigin, redirectUriOf } from './oidc-config.js';
import { errorSchema, settingsPatchSchema, settingsSchema } from './schemas.js';
import type { PlexSession } from './plex-session.js';
import type { Service } from './service.js';
import {
  createSession,
  OWNER_ACCOUNT_ID,
  SESSION_TTL_MS,
  sessionCookie,
  sessionOf,
} from './sessions.js';
import { sessionToken } from './session-routes.js';
import { editsFor, presentSettings, type ConfigStore, type SettingsPatch } from './settings.js';

export interface SettingsContext {
  readonly store: ConfigStore;
  readonly database: Database;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly events: EventBus;
  readonly service: Service;
  readonly plexSession: PlexSession;
}

/** What a profile writes, rendered from its own templates so the UI never repeats them. */
function exampleOf(profile: Profile): { movie: string; series: string } {
  const render = (
    key: Exclude<keyof Profile['templates'], 'movieVersion' | 'episodeVersion'>,
    variables: TemplateVariables,
  ): string[] => renderProfileTemplate(profile, profile.templates[key], variables);
  // A file that arrives with its picture size in the name is written with it: the example shows that
  // case, the one most files are in, rather than a bare name. A rendered segment loses its leading
  // spaces, which ` - {version}` starts with, so the suffix goes behind a placeholder cut off again.
  const suffix = (key: 'movieVersion' | 'episodeVersion'): string =>
    renderProfileTemplate(profile, `_${profile.templates[key] ?? ''}`, { version: '1080p' })
      .join('')
      .slice(1);
  const movieVersion = suffix('movieVersion');
  const episodeVersion = suffix('episodeVersion');
  const movie = { title: 'Dune', year: 2021, tmdb: 438631 };
  const series = { title: 'The Bear', year: 2022, tmdb: 136315, season: 3, episode: 4 };
  const [movieFile = ''] = render('movieFile', movie);
  const [episodeFile = ''] = render('episodeFile', series);
  return {
    movie: [...render('movieFolder', movie), `${movieFile}${movieVersion}.mkv`].join('/'),
    series: [
      ...render('seriesFolder', series),
      ...render('seasonFolder', series),
      `${episodeFile}${episodeVersion}.mkv`,
    ].join('/'),
  };
}

/** What each naming writes (metadata does not change a name), for the UI to show an example. */
function namingExamples(): Record<Naming, { movie: string; series: string }> {
  return Object.fromEntries(
    NAMINGS.map((naming) => [naming, exampleOf(buildProfile({ naming, metadata: 'none' }))]),
  ) as Record<Naming, { movie: string; series: string }>;
}

const apiKeySource = (ctx: SettingsContext): 'env' | 'database' | null =>
  (ctx.env.KINOSHELF_API_KEY ?? '') !== '' ? 'env' : hasApiKey(ctx.database) ? 'database' : null;

/** Whether the user signed in with Plex, and whether plex.tv still accepts that. */
function plexAccount(session: PlexSession): 'signed-in' | 'expired' | null {
  const { connected, error } = session.account;
  return error ? 'expired' : connected ? 'signed-in' : null;
}

export function registerSettingsRoutes(api: FastifyInstance, ctx: SettingsContext): void {
  /** The account of the request: its session's, or the owner's for a script holding the key. */
  const accountOf = (request: FastifyRequest): number => {
    const token = sessionToken(request);
    return (
      (token === undefined ? undefined : sessionOf(ctx.database, token)?.accountId) ??
      OWNER_ACCOUNT_ID
    );
  };

  const presentOidc = (request: FastifyRequest): object => {
    const base = presentSettings(ctx.store.config, ctx.env) as { oidc: object };
    const { config } = oidcSettings(ctx.store.config, ctx.env);
    const linked = identityOf(ctx.database, accountOf(request));
    // A link to another issuer or claim could never sign in: it is not shown as one.
    const identity =
      config !== null && linked?.issuer === config.issuer && linked.claim === config.usernameClaim
        ? { value: linked.value, linkedAt: linked.linkedAt }
        : null;
    return {
      ...base.oidc,
      redirectUri: redirectUriOf(publicOrigin(request, ctx.env)),
      identity,
    };
  };

  const present = (request: FastifyRequest): unknown => ({
    ...(presentSettings(ctx.store.config, ctx.env) as object),
    oidc: presentOidc(request),
    apiKey: { source: apiKeySource(ctx) },
    plexAccount: plexAccount(ctx.plexSession),
    namingExamples: namingExamples(),
  });

  api.get(
    '/api/settings',
    {
      schema: {
        summary: 'The settings the UI edits',
        description:
          'Secrets are never returned: a key or a token is reported as set or not, and a ' +
          'webhook by its origin. They live in `config.yaml`, which this edits in place (comments ' +
          'are kept).',
        response: { 200: settingsSchema, 401: errorSchema },
      },
    },
    (request) => present(request),
  );

  api.patch<{ Body: SettingsPatch }>(
    '/api/settings',
    {
      schema: {
        summary: 'Change settings',
        description:
          'Only what is sent changes: `null` removes a value, a value sets it. `webhooks` is the ' +
          'whole list; name an existing one by its `id` to keep its URL. Applied at once, without ' +
          'a restart. An invalid result is refused (409 `config.invalid`) and nothing is written.',
        body: settingsPatchSchema,
        response: {
          200: settingsSchema,
          400: errorSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request) => {
      if (request.body.tmdb?.apiKey !== undefined && tmdbKeyFromEnv(ctx.env) !== undefined) {
        // The variable wins at every start and at every lookup: a key saved here would be dead.
        throw new ApiError(409, 'settings.tmdb-key-from-env');
      }
      if (
        request.body.oidc !== undefined &&
        oidcSettings(ctx.store.config, ctx.env).source === 'env'
      ) {
        // The variables win as a whole, so a block saved here would be dead.
        throw new ApiError(409, 'settings.oidc-from-env');
      }
      if (Object.keys(request.body).length > 0) {
        await ctx.store.update((current) => editsFor(request.body, current));
        if (request.body.oidc !== undefined) {
          // A link made at another issuer, or read from another claim, could never sign in again;
          // with the block removed, nothing is left for any link to point at.
          const { config } = oidcSettings(ctx.store.config, ctx.env);
          if (config === null) {
            unlinkAll(ctx.database);
          } else {
            dropStaleIdentities(ctx.database, {
              issuer: config.issuer,
              claim: config.usernameClaim,
            });
          }
        }
        ctx.events.emit('settings');
      }
      return present(request);
    },
  );

  api.post(
    '/api/settings/tmdb/test',
    {
      schema: {
        summary: 'Check that the TMDB key works',
        description: 'Runs a search with the key in use (`tmdb.invalid-key` if TMDB refuses it).',
        response: {
          200: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
          401: errorSchema,
          502: errorSchema,
          409: errorSchema,
        },
      },
    },
    async () => {
      await ctx.service.search({ query: 'matrix', kind: 'movie' });
      return { ok: true };
    },
  );

  api.post(
    '/api/settings/api-key',
    {
      schema: {
        summary: 'Replace the API key',
        description:
          'The new key is returned once and cannot be read again. Scripts using the old one ' +
          'stop working at once; a browser session stays open.',
        response: {
          200: { type: 'object', required: ['apiKey'], properties: { apiKey: { type: 'string' } } },
          401: errorSchema,
          409: errorSchema,
        },
      },
    },
    (request, reply) => {
      if (apiKeySource(ctx) === 'env') {
        // The variable would put the old key back at the next start.
        throw new ApiError(409, 'settings.api-key-from-env');
      }
      // Read before `setApiKey`, which ends every session, this one included.
      const token = sessionToken(request);
      const owner = token === undefined ? undefined : sessionOf(ctx.database, token);
      const apiKey = generateApiKey();
      setApiKey(ctx.database, apiKey);
      // Reopen it for the browser that asked, which just proved it holds one: same account, and
      // the key is what opened this one now.
      if (token !== undefined) {
        void reply.header(
          'set-cookie',
          sessionCookie(
            createSession(ctx.database, {
              accountId: owner?.accountId ?? OWNER_ACCOUNT_ID,
              method: 'key',
            }),
            { secure: request.protocol === 'https', maxAgeMs: SESSION_TTL_MS },
          ),
        );
      }
      return { apiKey };
    },
  );
}
