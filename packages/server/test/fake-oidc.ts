import {
  createHash,
  createHmac,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { fakeServer, type Received } from './fake-server.js';

export const CLIENT_ID = 'kinoshelf';
export const CLIENT_SECRET = 'fake-oidc-secret';

/** What a test can break, one verification at a time. All off, the provider is a good one. */
export interface Behavior {
  /** The `aud` of the ID token. */
  audience?: string;
  /** The `iss` of the ID token. */
  tokenIssuer?: string;
  /** A `nonce` other than the one asked for. */
  wrongNonce?: boolean;
  /** An ID token that expired an hour ago. */
  expired?: boolean;
  /** An ID token signed with the client secret (HS256), as a provider with no signing key does. */
  hs256?: boolean;
  /** An ID token signed by a key the JWKS does not list. */
  otherKey?: boolean;
  /** The claims of the user; `undefined` keys are left out. */
  claims?: Record<string, unknown>;
  /** The claims are served by `/userinfo` only, as Authelia does. */
  claimsInUserinfo?: boolean;
  /** Publish no `userinfo_endpoint`. */
  noUserinfo?: boolean;
  /** `/userinfo` answers 500. */
  userinfoFails?: boolean;
  /** `/authorize` redirects back with `error=<this>`. */
  authorizeError?: string;
  /** `token_endpoint_auth_methods_supported`. */
  authMethods?: string[];
  /** `/token` answers this status instead of a token. */
  tokenStatus?: number;
}

export interface FakeOidc {
  /** The issuer, an `http://127.0.0.1` address: accepted as local. */
  readonly url: string;
  readonly received: Received[];
  readonly behavior: Behavior;
  /** The browser's part: follow `/authorize`, which approves at once. Returns the callback address. */
  approve(authorizationUrl: string | URL): Promise<URL>;
}

const b64 = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

function signHmac(payload: object): string {
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(JSON.stringify(payload));
  return `${head}.${body}.${b64(createHmac('sha256', CLIENT_SECRET).update(`${head}.${body}`).digest())}`;
}

function sign(key: KeyObject, kid: string, payload: object): string {
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = b64(JSON.stringify(payload));
  const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64(signature)}`;
}

/**
 * An OpenID Connect provider as the specification describes it, checking what a real one would:
 * the PKCE challenge against the verifier, the client's secret, the code's single use and the
 * redirection address. The ID token is signed with an RS256 key of its own.
 */
export async function fakeOidc(initial: Behavior = {}): Promise<FakeOidc> {
  const behavior: Behavior = { ...initial };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map<
    string,
    { challenge: string; nonce: string; redirectUri: string; clientId: string }
  >();
  const tokens = new Set<string>();
  let counter = 0;

  const identity = (): Record<string, unknown> => ({
    sub: 'user-1',
    ...(behavior.claims ?? { preferred_username: 'vincent', email: 'vincent@example.com' }),
  });
  const json = (body: unknown, status = 200) => ({
    status,
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

  const server = await fakeServer((request) => {
    const url = new URL(request.url, 'http://provider');
    const issuer = server.url;
    switch (url.pathname) {
      case '/.well-known/openid-configuration':
        return json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          ...(behavior.noUserinfo ? {} : { userinfo_endpoint: `${issuer}/userinfo` }),
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: behavior.authMethods ?? [
            'client_secret_basic',
            'client_secret_post',
          ],
        });
      case '/jwks':
        return json({ keys: [jwk] });
      case '/authorize': {
        const query = url.searchParams;
        const redirectUri = query.get('redirect_uri') ?? '';
        const back = new URL(redirectUri);
        if (query.get('state') !== null) {
          back.searchParams.set('state', query.get('state') ?? '');
        }
        const wrong =
          query.get('response_type') !== 'code' ||
          query.get('client_id') !== CLIENT_ID ||
          query.get('code_challenge_method') !== 'S256' ||
          !query.get('code_challenge') ||
          !(query.get('scope') ?? '').split(' ').includes('openid');
        if (wrong || behavior.authorizeError !== undefined) {
          back.searchParams.set(
            'error',
            wrong ? 'invalid_request' : (behavior.authorizeError ?? ''),
          );
        } else {
          const code = `code-${String(++counter)}`;
          codes.set(code, {
            challenge: query.get('code_challenge') ?? '',
            nonce: query.get('nonce') ?? '',
            redirectUri,
            clientId: CLIENT_ID,
          });
          back.searchParams.set('code', code);
        }
        return { status: 302, headers: { location: back.toString() } };
      }
      case '/token': {
        if (behavior.tokenStatus !== undefined) {
          return json({ error: 'server_error' }, behavior.tokenStatus);
        }
        const form = new URLSearchParams(request.body);
        const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1];
        const [user, secret] = basic
          ? Buffer.from(basic, 'base64').toString().split(':')
          : [form.get('client_id'), form.get('client_secret')];
        const method = basic ? 'client_secret_basic' : 'client_secret_post';
        const methods = behavior.authMethods ?? ['client_secret_basic', 'client_secret_post'];
        if (
          !methods.includes(method) ||
          decodeURIComponent(user ?? '') !== CLIENT_ID ||
          decodeURIComponent(secret ?? '') !== CLIENT_SECRET
        ) {
          return json({ error: 'invalid_client' }, 401);
        }
        const entry = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        if (
          form.get('grant_type') !== 'authorization_code' ||
          !entry ||
          entry.redirectUri !== form.get('redirect_uri') ||
          createHash('sha256').update(verifier).digest('base64url') !== entry.challenge
        ) {
          return json({ error: 'invalid_grant' }, 400);
        }
        const now = Math.floor(Date.now() / 1000);
        const accessToken = `access-${String(++counter)}`;
        tokens.add(accessToken);
        const payload = {
          iss: behavior.tokenIssuer ?? issuer,
          aud: behavior.audience ?? CLIENT_ID,
          sub: 'user-1',
          iat: behavior.expired ? now - 7200 : now,
          exp: behavior.expired ? now - 3600 : now + 300,
          nonce: behavior.wrongNonce ? 'not-the-nonce' : entry.nonce,
          ...(behavior.claimsInUserinfo ? {} : identity()),
        };
        const idToken = behavior.hs256
          ? signHmac(payload)
          : sign(
              behavior.otherKey
                ? createPrivateKey(other.export({ type: 'pkcs8', format: 'pem' }))
                : privateKey,
              'k1',
              payload,
            );
        return json({
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: idToken,
        });
      }
      case '/userinfo': {
        const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
        if (behavior.userinfoFails || bearer === undefined || !tokens.has(bearer)) {
          return json({ error: 'invalid_token' }, behavior.userinfoFails ? 500 : 401);
        }
        return json(identity());
      }
      default:
        return json({ error: 'not_found' }, 404);
    }
  });

  return {
    url: server.url,
    received: server.received,
    behavior,
    approve: async (authorizationUrl) => {
      const response = await fetch(authorizationUrl, { redirect: 'manual' });
      return new URL(response.headers.get('location') ?? '');
    },
  };
}
