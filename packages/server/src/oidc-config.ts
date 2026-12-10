import type { Config } from '@kinoshelf/core';
import type { FastifyRequest } from 'fastify';

type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_OIDC_SCOPES = ['openid', 'profile', 'email'];
export const DEFAULT_USERNAME_CLAIM = 'preferred_username';

/** The configuration in force, defaults applied. Everything that signs in reads only this. */
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  usernameClaim: string;
  buttonLabel: string;
}

export interface OidcSettings {
  /** Where the block comes from: all of it from the environment, or all of it from `config.yaml`. */
  source: 'env' | 'file' | null;
  /** `null` when nothing is set or the block is incomplete (an environment missing its secret). */
  config: OidcConfig | null;
  /** What is set, for the form to show, even when the block is incomplete. */
  issuer: string | null;
  clientId: string | null;
  secretConfigured: boolean;
}

const DISCOVERY_SUFFIX = /\/\.well-known\/openid-configuration\/?$/;

/**
 * The issuer is the provider's base address, not its discovery document: that address is a common thing to
 * paste, and discovery accepts it, but links are made and compared by issuer, so the two spellings must be
 * one. A trailing slash is left alone (some providers' issuers have one).
 */
export const issuerOf = (typed: string): string => typed.trim().replace(DISCOVERY_SUFFIX, '');

const filled = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value.trim();

const hostOf = (issuer: string): string => {
  try {
    return new URL(issuer).host;
  } catch {
    return issuer;
  }
};

const isHttpUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

function complete(fields: {
  issuer: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  scopes?: readonly string[] | undefined;
  usernameClaim?: string | undefined;
  buttonLabel?: string | undefined;
}): OidcConfig | null {
  const { issuer, clientId, clientSecret } = fields;
  if (issuer === undefined || clientId === undefined || clientSecret === undefined) {
    return null;
  }
  if (!isHttpUrl(issuer)) {
    return null;
  }
  const scopes = fields.scopes?.length ? [...fields.scopes] : [...DEFAULT_OIDC_SCOPES];
  return {
    issuer: issuerOf(issuer),
    clientId,
    clientSecret,
    // The ID token is what proves who signed in: without `openid` there is none.
    scopes: scopes.includes('openid') ? scopes : ['openid', ...scopes],
    usernameClaim: fields.usernameClaim ?? DEFAULT_USERNAME_CLAIM,
    buttonLabel: fields.buttonLabel ?? hostOf(issuer),
  };
}

/**
 * As soon as `KINOSHELF_OIDC_ISSUER` is set, the whole block comes from the environment and the
 * file's is ignored: no field-by-field mixing, so the Settings can say plainly what is in force.
 */
export function oidcSettings(config: Config, env: Env): OidcSettings {
  const issuerFromEnv = filled(env.KINOSHELF_OIDC_ISSUER);
  if (issuerFromEnv !== undefined) {
    const clientId = filled(env.KINOSHELF_OIDC_CLIENT_ID);
    return {
      source: 'env',
      issuer: issuerFromEnv,
      clientId: clientId ?? null,
      secretConfigured: filled(env.KINOSHELF_OIDC_CLIENT_SECRET) !== undefined,
      config: complete({
        issuer: issuerFromEnv,
        clientId,
        clientSecret: filled(env.KINOSHELF_OIDC_CLIENT_SECRET),
        scopes: filled(env.KINOSHELF_OIDC_SCOPES)
          ?.split(/[\s,]+/)
          .filter((scope) => scope !== ''),
        usernameClaim: filled(env.KINOSHELF_OIDC_USERNAME_CLAIM),
        buttonLabel: filled(env.KINOSHELF_OIDC_BUTTON_LABEL),
      }),
    };
  }
  const { oidc } = config;
  if (oidc === undefined) {
    return { source: null, config: null, issuer: null, clientId: null, secretConfigured: false };
  }
  return {
    source: 'file',
    issuer: oidc.issuer,
    clientId: oidc.clientId,
    secretConfigured: true,
    config: complete(oidc),
  };
}

/** The secrets of the block, for the log's `scrub` (the environment's and the file's). */
export function oidcSecrets(config: Config, env: Env): string[] {
  return [env.KINOSHELF_OIDC_CLIENT_SECRET ?? '', config.oidc?.clientSecret ?? ''];
}

/**
 * `KINOSHELF_PUBLIC_URL`: the address the browser reaches Kinoshelf at, when the proxy does not
 * tell it. `undefined` when unset; throws on a value that is not `http(s)://host[:port]`.
 */
export function publicUrlOf(env: Env): string | undefined {
  const value = filled(env.KINOSHELF_PUBLIC_URL);
  if (value === undefined) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('KINOSHELF_PUBLIC_URL must look like https://kinoshelf.example.com');
  }
  const bare = url.pathname === '/' && url.search === '' && url.hash === '';
  if (!['http:', 'https:'].includes(url.protocol) || !bare || url.username !== '') {
    throw new Error('KINOSHELF_PUBLIC_URL must be http(s)://host[:port], with no path');
  }
  return url.origin;
}

/** The origin the browser sees: the configured one, else what the request (or its proxy) says. */
export function publicOrigin(request: FastifyRequest, env: Env): string {
  return publicUrlOf(env) ?? `${request.protocol}://${request.host}`;
}

/**
 * Whether a cookie set now is `Secure`: one rule for the session cookie (key sign-in, key change)
 * and the OIDC ones, so a proxy that ends TLS cannot leave one of them readable over HTTP.
 */
export const cookieIsSecure = (request: FastifyRequest, env: Env): boolean =>
  publicOrigin(request, env).startsWith('https:');

export const redirectUriOf = (origin: string): string => `${origin}/api/auth/oidc/callback`;
