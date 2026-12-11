import type { Database } from '@kinoshelf/core';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { addressKey, type AttemptLimiter } from './attempts.js';
import { hasIdentityFor, linkedAccount, linkIdentity, unlinkIdentity } from './identities.js';
import { OidcError, type OidcClient, type OidcPurpose } from './oidc.js';
import { allowedHosts, isLocalHost } from './local-host.js';
import {
  cookieIsSecure,
  oidcSettings,
  publicOrigin,
  publicUrlOf,
  redirectUriOf,
} from './oidc-config.js';
import { errorSchema } from './schemas.js';
import { accountOf, sessionToken } from './session-routes.js';
import {
  createSession,
  hash,
  readCookie,
  SESSION_TTL_MS,
  sessionCookie,
  sessionOf,
} from './sessions.js';
import type { Config } from '@kinoshelf/core';

/** Holds the transaction's binding between the redirect to the provider and its callback. */
export const OIDC_COOKIE = 'kinoshelf_oidc';
const OIDC_COOKIE_PATH = '/api/auth/oidc';
const OIDC_COOKIE_TTL_S = 600;

export interface OidcRoutesContext {
  oidc: OidcClient;
  database: Database;
  config: () => Config;
  env: Readonly<Record<string, string | undefined>>;
  attempts: AttemptLimiter;
  /** `KINOSHELF_TRUST_PROXY` names a proxy: the host and protocol then come from it, not the client. */
  trustProxy: boolean;
  /** The `auth` component's logger. Never given a token, a `code` or a request address. */
  log: FastifyBaseLogger;
}

/**
 * Where a sign-in may send the browser back to: a path of this server and nothing else, or `/`.
 * Anything else makes an open redirect, to be followed after a successful sign-in.
 */
export function safeReturn(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 2000 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    // A backslash is a slash to a browser, and tabs and line breaks are dropped from a URL.
    /[\\\u0000-\u001f\u007f]/.test(value)
  ) {
    return '/';
  }
  return value;
}

const cookieOf = (value: string, maxAge: number, secure: boolean): string =>
  [
    `${OIDC_COOKIE}=${value}`,
    `Path=${OIDC_COOKIE_PATH}`,
    'HttpOnly',
    // Lax, not Strict: the provider's redirect back is a navigation from another site, and a
    // Strict cookie would not come with it.
    'SameSite=Lax',
    `Max-Age=${String(maxAge)}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');

/**
 * The codes a sign-in that nobody is signed in for may show. `start` is public: telling "not set up"
 * from "not linked" from "provider unreachable" (and its error text, addresses of the local network
 * included) would let anyone probe the installation. The rest is one answer; the cause is in the log.
 */
const PUBLIC_SIGNIN_CODES = new Set([
  'auth.too-many-attempts',
  'auth.oidc-expired',
  'auth.oidc-host-not-allowed',
  'auth.oidc-provider-error',
  'auth.oidc-subject-changed',
]);

function shownError(purpose: OidcPurpose, error: OidcError): OidcError {
  return purpose === 'link' || PUBLIC_SIGNIN_CODES.has(error.code)
    ? error
    : new OidcError('auth.oidc-failed');
}

/** What a refused sign-in or link shows: the page it started from, and the code to translate. */
function failureUrl(
  purpose: OidcPurpose,
  error: { code: string; params?: Readonly<Record<string, string | number>> | undefined },
): string {
  const detail = error.params === undefined ? undefined : Object.values(error.params)[0];
  const query = new URLSearchParams(
    purpose === 'signin' ? { 'signin-error': error.code } : { 'sso-error': error.code },
  );
  if (detail !== undefined) {
    query.set(purpose === 'signin' ? 'signin-detail' : 'sso-detail', String(detail));
  }
  return purpose === 'signin' ? `/?${query.toString()}` : `/settings?${query.toString()}#sso`;
}

const asOidcError = (error: unknown): OidcError =>
  error instanceof OidcError ? error : new OidcError('auth.oidc-failed', undefined, String(error));

/** The sign-in button of `GET /api/session`: a provider is set up and someone is linked to it. */
export function oidcButton(ctx: Pick<OidcRoutesContext, 'config' | 'env' | 'database'>) {
  return (): { label: string } | null => {
    const { config } = oidcSettings(ctx.config(), ctx.env);
    return config !== null &&
      hasIdentityFor(ctx.database, { issuer: config.issuer, claim: config.usernameClaim })
      ? { label: config.buttonLabel }
      : null;
  };
}

/**
 * `start` and `callback` are navigations of the browser, so they never answer with JSON: a failure
 * sends the user back to a page with the code in the address. They are public, and not covered by
 * `sameOrigin` (a navigation carries no reliable `Origin`): what protects them is the `state`,
 * which works once and only for the browser holding the cookie.
 */
export function registerOidcPublicRoutes(app: FastifyInstance, ctx: OidcRoutesContext): void {
  const secureOf = (request: FastifyRequest): boolean => cookieIsSecure(request, ctx.env);
  const redirect = (reply: FastifyReply, url: string, status: 302 | 303): FastifyReply =>
    reply.header('cache-control', 'no-store').redirect(url, status);

  app.get<{ Querystring: { purpose?: string; return?: string } }>(
    '/api/auth/oidc/start',
    {
      schema: {
        summary: 'Start a sign-in (or the link of the account) through the identity provider',
        description:
          'A navigation, not an API call: it answers with a redirect to the provider, or back to ' +
          'the page with `signin-error` / `sso-error` and the code of the refusal.',
        security: [],
        querystring: {
          type: 'object',
          properties: {
            purpose: { type: 'string', description: '`signin` (default) or `link`.' },
            return: { type: 'string', description: 'A path of this server to come back to.' },
          },
        },
        response: { 302: { type: 'null' }, 303: { type: 'null' } },
      },
    },
    async (request, reply) => {
      const purpose: OidcPurpose = request.query.purpose === 'link' ? 'link' : 'signin';
      const returnTo = safeReturn(request.query.return);
      /** Where the browser goes: the provider; throws a refusal, or answers for one that is not. */
      const settle = async (): Promise<{ url: string; status: 302 | 303 }> => {
        const { config } = oidcSettings(ctx.config(), ctx.env);
        if (config === null) {
          throw new OidcError('auth.oidc-not-configured');
        }
        let accountId: number | undefined;
        let sessionHash: string | undefined;
        if (purpose === 'link') {
          // The session cookie comes here (same origin), not to the callback: it is read now.
          const token = sessionToken(request);
          const session = token === undefined ? undefined : sessionOf(ctx.database, token);
          if (session === undefined) {
            return { url: failureUrl(purpose, { code: 'auth.unauthorized' }), status: 303 };
          }
          accountId = session.accountId;
          sessionHash = hash(token ?? '');
        } else {
          const wait = ctx.attempts.waitFor(request.ip);
          if (wait > 0) {
            return {
              url: failureUrl(purpose, {
                code: 'auth.too-many-attempts',
                params: { seconds: wait },
              }),
              status: 303,
            };
          }
          if (
            !hasIdentityFor(ctx.database, { issuer: config.issuer, claim: config.usernameClaim })
          ) {
            throw new OidcError('auth.oidc-not-linked');
          }
        }
        // The address the provider will send the browser back to is built from what the request
        // says: `Host` is the client's to write, and the route is public. It is believed only when
        // the owner said the address (`KINOSHELF_PUBLIC_URL`), a declared proxy gave it, or the
        // name is one no page on the internet can make its own (as for the first key).
        if (
          publicUrlOf(ctx.env) === undefined &&
          !ctx.trustProxy &&
          !isLocalHost(request.host, allowedHosts(ctx.env))
        ) {
          throw new OidcError('auth.oidc-host-not-allowed', {}, `host ${request.host}`);
        }
        const { url, binding } = await ctx.oidc.begin({
          purpose,
          ...(accountId === undefined ? {} : { accountId }),
          ...(sessionHash === undefined ? {} : { sessionHash }),
          returnTo,
          redirectUri: redirectUriOf(publicOrigin(request, ctx.env)),
          address: addressKey(request.ip),
        });
        void reply.header('set-cookie', cookieOf(binding, OIDC_COOKIE_TTL_S, secureOf(request)));
        return { url: url.toString(), status: 302 };
      };

      let target: { url: string; status: 302 | 303 };
      try {
        target = await settle();
      } catch (error) {
        const refusal = asOidcError(error);
        ctx.log.warn(
          { code: refusal.code, params: refusal.params, cause: refusal.detail },
          'OIDC sign-in not started',
        );
        target = { url: failureUrl(purpose, shownError(purpose, refusal)), status: 303 };
      }
      return redirect(reply, target.url, target.status);
    },
  );

  app.get(
    '/api/auth/oidc/callback',
    {
      schema: {
        summary: 'Where the identity provider sends the browser back',
        description:
          'A navigation: the sign-in ends with a redirect to the page asked for, or back to the ' +
          'sign-in page (or the settings, for a link) with the code of the refusal.',
        security: [],
        response: { 303: { type: 'null' } },
      },
    },
    async (request, reply) => {
      const secure = secureOf(request);
      // The query holds the `code`: it is read here and handed to the library, and never logged.
      const search = new URL(request.raw.url ?? '', 'http://callback.invalid').search;
      const transaction = ctx.oidc.transactions.take(
        new URLSearchParams(search).get('state'),
        readCookie(request.headers.cookie, OIDC_COOKIE),
      );
      const cookies = [cookieOf('', 0, secure)];
      const finish = (url: string): FastifyReply =>
        redirect(reply.header('set-cookie', cookies), url, 303);

      if (transaction === undefined) {
        // No telling what it was for, or whose: the sign-in page is where anyone starts again.
        return finish(failureUrl('signin', { code: 'auth.oidc-expired' }));
      }
      const { purpose } = transaction;
      /** Where the browser ends up; throws a refusal. */
      const settle = async (): Promise<string> => {
        const identity = await ctx.oidc.complete(transaction, search);

        if (purpose === 'link') {
          if (transaction.accountId === undefined) {
            throw new OidcError('auth.oidc-expired');
          }
          try {
            linkIdentity(
              ctx.database,
              transaction.accountId,
              identity,
              new Date(),
              transaction.sessionHash,
            );
          } catch (error) {
            // Held by another account: refused, never moved from one to the other.
            throw new OidcError('auth.oidc-failed', undefined, String(error));
          }
          ctx.log.info(
            { issuer: identity.issuer, claim: identity.claim, value: identity.value },
            'Linked the account to an identity provider',
          );
          return '/settings?sso=linked#sso';
        }

        const linked = linkedAccount(ctx.database, identity);
        if (linked === undefined) {
          ctx.log.warn(
            { ip: request.ip, issuer: identity.issuer, value: identity.value },
            'Refused a sign-in through an identity that is not linked',
          );
          throw new OidcError('auth.oidc-not-linked');
        }
        if (!linked.subjectMatches) {
          // The name is the owner's, but the provider says it is now someone else's: an account recreated
          // under it, or a name taken over. Never an owner's session; linking again says it is theirs.
          ctx.log.warn(
            { ip: request.ip, issuer: identity.issuer, value: identity.value },
            'Refused a sign-in: the name is linked, but to another identity at the provider',
          );
          throw new OidcError('auth.oidc-subject-changed');
        }
        const { accountId } = linked;
        ctx.attempts.succeeded(request.ip);
        // Strict, as for a sign-in with the key: it accompanies the page's own requests after the
        // redirect, which is all it is for.
        cookies.push(
          sessionCookie(createSession(ctx.database, { accountId, method: 'oidc' }), {
            secure,
            maxAgeMs: SESSION_TTL_MS,
          }),
        );
        return transaction.returnTo;
      };

      let url: string;
      try {
        url = await settle();
      } catch (error) {
        const refusal = asOidcError(error);
        if (purpose === 'signin') {
          ctx.attempts.failed(request.ip);
        }
        // The cause, for the owner reading the log: a clock that is out of step looks like an
        // expired token here. Never the code, nor a token.
        ctx.log.warn(
          { code: refusal.code, params: refusal.params, cause: refusal.detail },
          'OIDC sign-in refused',
        );
        url = failureUrl(purpose, shownError(purpose, refusal));
      }
      return finish(url);
    },
  );
}

/** Behind the key like the rest of `/api`; writes by cookie must be `sameOrigin`, the hook sees to it. */
export function registerOidcProtectedRoutes(api: FastifyInstance, ctx: OidcRoutesContext): void {
  api.post(
    '/api/auth/oidc/test',
    {
      schema: {
        summary: 'Check the saved OIDC settings against the provider',
        description:
          'Reads the provider’s discovery document and keys (10 seconds at most). What is tested ' +
          'is what is saved, not what a form holds.',
        response: {
          200: {
            type: 'object',
            required: ['ok', 'issuer', 'methods'],
            properties: {
              ok: { type: 'boolean' },
              issuer: { type: 'string' },
              methods: { type: 'array', items: { type: 'string' } },
            },
          },
          401: errorSchema,
          409: errorSchema,
          502: errorSchema,
        },
      },
    },
    async () => {
      // A test that read a cached discovery would prove nothing.
      ctx.oidc.invalidate();
      const { issuer, methods } = await ctx.oidc.check();
      return { ok: true, issuer, methods };
    },
  );

  api.delete(
    '/api/auth/oidc/identity',
    {
      schema: {
        summary: 'Unlink the account of the session from its identity at the provider',
        response: { 204: { type: 'null' }, 401: errorSchema },
      },
    },
    (request, reply) => {
      unlinkIdentity(ctx.database, accountOf(ctx.database, request));
      return reply.code(204).send();
    },
  );
}
