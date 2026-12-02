import type { Database } from '@kinoshelf/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AttemptLimiter } from './attempts.js';
import { serverCommand } from './command.js';
import { generateApiKey, hasApiKey, isValidApiKey, setApiKey } from './auth.js';
import { isLocalHost } from './local-host.js';
import { cookieIsSecure } from './oidc-config.js';
import { errorSchema } from './schemas.js';
import {
  createSession,
  endSession,
  OWNER_ACCOUNT_ID,
  readCookie,
  sessionOf,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  sessionCookie,
} from './sessions.js';

const sessionSchema = {
  type: 'object',
  required: ['authenticated'],
  properties: {
    authenticated: { type: 'boolean' },
    setup: {
      type: 'boolean',
      description:
        'No API key exists yet: the first launch can create one (`POST /api/setup/api-key`).',
    },
  },
} as const;

const sessionStateSchema = {
  ...sessionSchema,
  required: ['authenticated', 'command', 'oidc'],
  properties: {
    ...sessionSchema.properties,
    oidc: {
      type: 'object',
      nullable: true,
      description:
        'Single sign-on, when a provider is set up and an identity is linked: the sign-in page ' +
        'then offers a button that starts `GET /api/auth/oidc/start`.',
      required: ['label'],
      properties: { label: { type: 'string' } },
    },
    command: {
      type: 'string',
      description: "What to type to run the server's commands, such as `api-key create`.",
    },
  },
} as const;

export const sessionToken = (request: FastifyRequest): string | undefined =>
  readCookie(request.headers.cookie, SESSION_COOKIE);

/** The account of a request: its session's, or the owner's for a script holding the key. */
export function accountOf(database: Database, request: FastifyRequest): number {
  const token = sessionToken(request);
  return (
    (token === undefined ? undefined : sessionOf(database, token)?.accountId) ?? OWNER_ACCOUNT_ID
  );
}

/**
 * `SameSite=Strict` already keeps the cookie off cross-site requests; this also refuses a write
 * whose `Origin` names another host, for the browsers and proxies that do not honor it.
 */
export function sameOrigin(request: FastifyRequest): boolean {
  const { origin } = request.headers;
  if (origin === undefined) {
    return true;
  }
  try {
    // `request.host` is the Host header, or X-Forwarded-Host from a trusted proxy.
    return new URL(origin).host === request.host;
  } catch {
    return false;
  }
}

/**
 * The UI signs in with the API key, so there is one secret to look after. The key is only
 * exchanged for a cookie: a script keeps using it directly as a bearer token.
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  database: Database,
  /** Host names the first-launch key may be created through, besides the local ones. */
  allowed: readonly string[] = [],
  attempts: AttemptLimiter = new AttemptLimiter(),
  /** The button the sign-in page offers: set once a provider is configured and an identity linked. */
  oidcButton: () => { label: string } | null = () => null,
  /** Where the public address may be set (`KINOSHELF_PUBLIC_URL`), for the cookie's `Secure`. */
  env: Readonly<Record<string, string | undefined>> = {},
): void {
  app.get(
    '/api/session',
    {
      schema: {
        summary: 'Tell whether the browser has a valid session',
        security: [],
        response: { 200: sessionStateSchema },
      },
    },
    (request) => {
      const token = sessionToken(request);
      return {
        authenticated: token !== undefined && sessionOf(database, token) !== undefined,
        setup: !hasApiKey(database),
        command: serverCommand(),
        oidc: oidcButton(),
      };
    },
  );

  // Open to whoever reaches the server first, like the first-run screen of other self-hosted apps,
  // and only until a key exists. It opens no session: the key has to be used to sign in, which
  // proves it was written down. The check and the write run in one synchronous step.
  app.post(
    '/api/setup/api-key',
    {
      schema: {
        summary: 'Create the first API key',
        description:
          'Only while no key exists (409 `setup.already-done` after), and only through a local ' +
          'host name (403 `setup.host-not-allowed`; see `KINOSHELF_ALLOWED_HOSTS`). The key is ' +
          'returned once and only its hash is kept.',
        security: [],
        response: {
          200: {
            type: 'object',
            required: ['apiKey'],
            properties: { apiKey: { type: 'string' } },
          },
          401: errorSchema,
          403: errorSchema,
          409: errorSchema,
        },
      },
    },
    (request, reply) => {
      if (!sameOrigin(request)) {
        return reply.code(401).send({ error: { code: 'auth.unauthorized' } });
      }
      // Origin and Host agree on a rebinding attacker's own domain: the name itself is checked.
      if (!isLocalHost(request.host, allowed)) {
        return reply.code(403).send({
          error: { code: 'setup.host-not-allowed', params: { host: request.host } },
        });
      }
      if (hasApiKey(database)) {
        return reply
          .code(409)
          .send({ error: { code: 'setup.already-done', params: { command: serverCommand() } } });
      }
      const apiKey = generateApiKey();
      setApiKey(database, apiKey);
      return reply.header('cache-control', 'no-store').send({ apiKey });
    },
  );

  app.post<{ Body: { apiKey: string } }>(
    '/api/session',
    {
      schema: {
        summary: 'Sign in to the web UI with the API key',
        security: [],
        body: {
          type: 'object',
          required: ['apiKey'],
          additionalProperties: false,
          properties: { apiKey: { type: 'string', minLength: 1 } },
        },
        response: { 200: sessionSchema, 401: errorSchema, 429: errorSchema, 503: errorSchema },
      },
    },
    (request, reply) => {
      if (!hasApiKey(database)) {
        return reply
          .code(503)
          .send({ error: { code: 'auth.not-configured', params: { command: serverCommand() } } });
      }
      if (!sameOrigin(request)) {
        return reply.code(401).send({ error: { code: 'auth.unauthorized' } });
      }
      const wait = attempts.waitFor(request.ip);
      if (wait > 0) {
        return reply
          .code(429)
          .header('retry-after', String(wait))
          .send({ error: { code: 'auth.too-many-attempts', params: { seconds: wait } } });
      }
      if (!isValidApiKey(database, request.body.apiKey)) {
        attempts.failed(request.ip);
        const notice = attempts.refusalNotice();
        if (notice) {
          request.log.warn(
            { ip: request.ip, ...(notice.suppressed > 0 && { suppressed: notice.suppressed }) },
            'Refused a sign-in with a wrong API key',
          );
        }
        return reply.code(401).send({ error: { code: 'auth.unauthorized' } });
      }
      attempts.succeeded(request.ip);
      const token = createSession(database, { accountId: OWNER_ACCOUNT_ID, method: 'key' });
      void reply.header(
        'set-cookie',
        sessionCookie(token, { secure: cookieIsSecure(request, env), maxAgeMs: SESSION_TTL_MS }),
      );
      return { authenticated: true };
    },
  );

  app.delete(
    '/api/session',
    {
      schema: {
        summary: 'Sign out of the web UI',
        security: [],
        response: { 204: { type: 'null' }, 401: errorSchema },
      },
    },
    (request, reply) => {
      if (!sameOrigin(request)) {
        return reply.code(401).send({ error: { code: 'auth.unauthorized' } });
      }
      const token = sessionToken(request);
      if (token !== undefined) {
        endSession(database, token);
      }
      return reply
        .header(
          'set-cookie',
          sessionCookie('', { secure: cookieIsSecure(request, env), maxAgeMs: 0 }),
        )
        .code(204)
        .send();
    },
  );
}
