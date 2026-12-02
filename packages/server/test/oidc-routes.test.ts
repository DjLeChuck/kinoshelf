import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { identityOf, linkIdentity } from '../src/identities.js';
import { LogStore } from '../src/logs.js';
import { safeReturn } from '../src/oidc-routes.js';
import { sessionOf } from '../src/sessions.js';
import { CLIENT_ID, CLIENT_SECRET, fakeOidc, type Behavior, type FakeOidc } from './fake-oidc.js';
import { closeFakeServers } from './fake-server.js';
import { cleanup, harness, librariesAt, makeDir, type Harness } from './harness.js';

afterEach(async () => {
  await cleanup();
  await closeFakeServers();
});

const HOST = 'kinoshelf.local';
const CLAIM = 'preferred_username';

interface Setup extends Harness {
  provider: FakeOidc;
  logs: LogStore;
  /** What the browser does, from the address it is sent to. */
  start: (query: string, cookie?: string) => Promise<LightMyRequestResponse>;
  /** The provider's approval and the callback, as the browser follows them. */
  followToCallback: (
    started: LightMyRequestResponse,
    options?: { cookie?: string },
  ) => Promise<LightMyRequestResponse>;
}

async function setup(
  behavior: Behavior = {},
  options: { configured?: boolean; env?: Record<string, string>; linked?: string | null } = {},
): Promise<Setup> {
  const { configured = true, env = {}, linked = 'vincent' } = options;
  const provider = await fakeOidc(behavior);
  const logs = new LogStore();
  const h = await harness({
    logs,
    env,
    config: {
      libraries: [...librariesAt(await makeDir())],
      ...(configured && {
        oidc: { issuer: provider.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
      }),
    },
  });
  if (linked !== null) {
    linkIdentity(h.database, 1, {
      issuer: provider.url,
      claim: CLAIM,
      value: linked,
      subject: 'user-1',
    });
  }
  const start: Setup['start'] = (query, cookie) =>
    h.app.inject({
      method: 'GET',
      url: `/api/auth/oidc/start?${query}`,
      headers: { host: HOST, ...(cookie && { cookie }) },
    });
  const followToCallback: Setup['followToCallback'] = async (started, followed = {}) => {
    expect(started.statusCode).toBe(302);
    const callback = await provider.approve(String(started.headers.location));
    const binding = cookieValue(started, 'kinoshelf_oidc');
    return h.app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback${callback.search}`,
      headers: {
        host: HOST,
        cookie: followed.cookie ?? `kinoshelf_oidc=${binding}`,
      },
    });
  };
  return { ...h, provider, logs, start, followToCallback };
}

const setCookies = (response: { headers: Record<string, unknown> }): string[] => {
  const header = response.headers['set-cookie'];
  return Array.isArray(header) ? (header as string[]) : typeof header === 'string' ? [header] : [];
};
const cookieValue = (response: { headers: Record<string, unknown> }, name: string): string =>
  setCookies(response)
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(';')[0]
    ?.slice(name.length + 1) ?? '';

async function keySession(h: Harness): Promise<string> {
  const response = await h.app.inject({
    method: 'POST',
    url: '/api/session',
    headers: { host: HOST },
    payload: { apiKey: h.apiKey },
  });
  return String(response.headers['set-cookie']).split(';')[0] ?? '';
}

describe('signing in through the provider', () => {
  it('opens a session of the account, method oidc, and goes to the page asked for', async () => {
    const h = await setup();
    const started = await h.start('purpose=signin&return=/history');
    const callback = await h.followToCallback(started);

    expect(callback.statusCode).toBe(303);
    expect(callback.headers.location).toBe('/history');
    const session = cookieValue(callback, 'kinoshelf_session');
    expect(sessionOf(h.database, session)).toEqual({ accountId: 1, method: 'oidc' });
    expect(setCookies(callback).find((c) => c.startsWith('kinoshelf_session='))).toContain(
      'SameSite=Strict',
    );

    // The cookie is enough for the page's own requests, a write included.
    const cookie = `kinoshelf_session=${session}`;
    const state = await h.app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { host: HOST, cookie },
    });
    expect(state.json()).toMatchObject({ authenticated: true });
    expect(
      (await h.app.inject({ method: 'GET', url: '/api/history', headers: { cookie } })).statusCode,
    ).toBe(200);
  });

  it('sets the cookie of the transaction for the callback alone, and clears it after', async () => {
    const h = await setup();
    const started = await h.start('purpose=signin');
    const cookie = setCookies(started).find((c) => c.startsWith('kinoshelf_oidc=')) ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/auth/oidc');
    expect(cookie).toContain('Max-Age=600');
    expect(cookie).not.toContain('Secure');

    const callback = await h.followToCallback(started);
    expect(setCookies(callback).find((c) => c.startsWith('kinoshelf_oidc='))).toContain(
      'Max-Age=0',
    );
  });

  it('marks the cookie Secure when the public address is HTTPS', async () => {
    const h = await setup({}, { env: { KINOSHELF_PUBLIC_URL: 'https://films.example.com' } });
    const started = await h.start('purpose=signin');
    expect(setCookies(started).find((c) => c.startsWith('kinoshelf_oidc='))).toContain('Secure');
    const redirectUri = new URL(String(started.headers.location)).searchParams.get('redirect_uri');
    expect(redirectUri).toBe('https://films.example.com/api/auth/oidc/callback');
  });

  it.each([
    ['//evil.example.com', '/'],
    ['https://evil.example.com', '/'],
    ['/\\evil.example.com', '/'],
    ['/ok/path?x=1', '/ok/path?x=1'],
  ])('brings %s back to %s', async (asked, expected) => {
    const h = await setup();
    const callback = await h.followToCallback(
      await h.start(`purpose=signin&return=${encodeURIComponent(asked)}`),
    );
    expect(callback.headers.location).toBe(expected);
  });

  it('refuses an identity that is not linked, and counts it like a wrong key', async () => {
    const h = await setup({}, { linked: 'someone-else' });
    for (let i = 0; i < 10; i++) {
      const callback = await h.followToCallback(await h.start('purpose=signin'));
      expect(callback.statusCode).toBe(303);
      expect(callback.headers.location).toBe('/?signin-error=auth.oidc-failed');
      expect(cookieValue(callback, 'kinoshelf_session')).toBe('');
    }
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/session',
      headers: { host: HOST },
      payload: { apiKey: h.apiKey },
    });
    expect(key.statusCode).toBe(429);
    const again = await h.start('purpose=signin');
    expect(again.statusCode).toBe(303);
    expect(String(again.headers.location)).toContain('signin-error=auth.too-many-attempts');
  });

  describe('a name linked to another subject', () => {
    // The owner's name at the provider, now given to someone else (an account recreated, a name taken
    // over): the claim alone must never open the owner's session.
    const TAKEN_OVER = { claims: { sub: 'user-2', preferred_username: 'vincent' } };

    it('is refused, with its own code, and counted like a wrong key', async () => {
      const h = await setup(TAKEN_OVER);
      const callback = await h.followToCallback(await h.start('purpose=signin'));
      expect(callback.statusCode).toBe(303);
      expect(callback.headers.location).toBe('/?signin-error=auth.oidc-subject-changed');
      expect(cookieValue(callback, 'kinoshelf_session')).toBe('');
      expect(
        h.database.prepare("SELECT COUNT(*) AS n FROM sessions WHERE method = 'oidc'").get(),
      ).toEqual({
        n: 0,
      });
      expect(JSON.stringify(h.logs.page({ limit: 200 }).entries)).toContain('another identity');
    });

    it('is signed in again once the owner links it from a session', async () => {
      const h = await setup(TAKEN_OVER);
      const cookie = await keySession(h);
      const linked = await h.followToCallback(
        await h.start('purpose=link&return=/settings', cookie),
      );
      expect(linked.headers.location).toBe('/settings?sso=linked#sso');
      expect(identityOf(h.database, 1)).toMatchObject({ value: 'vincent', subject: 'user-2' });

      const signedIn = await h.followToCallback(await h.start('purpose=signin'));
      expect(signedIn.headers.location).toBe('/');
      expect(cookieValue(signedIn, 'kinoshelf_session')).not.toBe('');
    });
  });

  it('logs the refusal with who tried, and never a token or a code', async () => {
    const h = await setup({}, { linked: 'someone-else' });
    await h.request('PUT', '/api/logs/level', { level: 'debug' });
    await h.followToCallback(await h.start('purpose=signin'));
    const lines = JSON.stringify(h.logs.page({ limit: 200 }).entries);
    expect(lines).toContain('not linked');
    expect(lines).toContain('vincent');
    for (const secret of ['code-', 'access-', 'id_token', 'code_verifier', CLIENT_SECRET]) {
      expect(lines).not.toContain(secret);
    }
  });

  it.each<[string, Behavior]>([
    ['a wrong nonce', { wrongNonce: true }],
    ['an expired token', { expired: true }],
    ['a token signed with the client secret', { hs256: true }],
    ['a token signed by an unlisted key', { otherKey: true }],
    ['another audience', { audience: 'someone-else' }],
    ['another issuer', { tokenIssuer: 'https://elsewhere.example' }],
    ['claims only in a failing user-info', { claimsInUserinfo: true, userinfoFails: true }],
    ['no claim to read', { claims: { preferred_username: undefined } }],
  ])('writes no code and no token to the log when it fails on %s', async (_name, behavior) => {
    const h = await setup(behavior);
    await h.request('PUT', '/api/logs/level', { level: 'debug' });
    const started = await h.start('purpose=signin');
    const approved = await h.provider.approve(String(started.headers.location));
    const code = approved.searchParams.get('code') ?? '';
    const binding = cookieValue(started, 'kinoshelf_oidc');
    const callback = await h.app.inject({
      method: 'GET',
      url: `/api/auth/oidc/callback${approved.search}`,
      headers: { host: HOST, cookie: `kinoshelf_oidc=${binding}` },
    });
    // It really failed, and a reason was logged: this is not a test of an empty log.
    expect(String(callback.headers.location)).toContain('signin-error');
    const lines = JSON.stringify(h.logs.page({ limit: 500 }).entries);
    expect(lines).toContain('OIDC sign-in refused');
    expect(code.length).toBeGreaterThan(5);
    for (const secret of [code, 'access-', 'id_token', 'code_verifier', CLIENT_SECRET]) {
      expect(lines).not.toContain(secret);
    }
    // No JWT either: three base64url parts, the first of which starts a JSON header.
    expect(lines).not.toMatch(/eyJ[\w-]{8,}\.[\w-]{8,}\./);
  });

  describe('the address the provider sends the browser back to', () => {
    const startAt = (h: Setup, host: string) =>
      h.app.inject({
        method: 'GET',
        url: '/api/auth/oidc/start?purpose=signin',
        headers: { host },
      });

    it('is not built from a Host no one vouched for', async () => {
      const h = await setup();
      const refused = await startAt(h, 'kinoshelf.example.com');
      expect(refused.statusCode).toBe(303);
      expect(refused.headers.location).toBe('/?signin-error=auth.oidc-host-not-allowed');
      expect(refused.headers['set-cookie']).toBeUndefined();
    });

    it.each([
      ['an address the owner gave', { KINOSHELF_PUBLIC_URL: 'https://kinoshelf.example.com' }],
      ['a proxy the owner declared', { KINOSHELF_TRUST_PROXY: '127.0.0.1' }],
      ['a host the owner allowed', { KINOSHELF_ALLOWED_HOSTS: 'kinoshelf.example.com' }],
    ])('is built from %s', async (_name, env) => {
      const h = await setup({}, { env });
      const started = await startAt(h, 'kinoshelf.example.com');
      expect(started.statusCode).toBe(302);
    });

    it('is built from a local name or an IP address', async () => {
      const h = await setup();
      for (const host of ['kinoshelf.local', '192.168.1.20:8484', 'nas']) {
        expect((await startAt(h, host)).statusCode, host).toBe(302);
      }
    });
  });

  it('keeps the cause of an unreachable provider to the log, out of the address', async () => {
    const down = 'http://127.0.0.1:1';
    const logs = new LogStore();
    const h = await harness({
      logs,
      config: {
        libraries: [...librariesAt(await makeDir())],
        oidc: { issuer: down, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
      },
    });
    linkIdentity(h.database, 1, {
      issuer: down,
      claim: CLAIM,
      value: 'vincent',
      subject: 'user-1',
    });
    const started = await h.app.inject({
      method: 'GET',
      url: '/api/auth/oidc/start?purpose=signin',
      headers: { host: HOST },
    });
    expect(started.headers.location).toBe('/?signin-error=auth.oidc-failed');
    expect(JSON.stringify(logs.page({ limit: 200 }).entries)).toContain('auth.oidc-unreachable');
  });

  it('refuses a user nobody linked before even going to the provider', async () => {
    const h = await setup({}, { linked: null });
    const started = await h.start('purpose=signin');
    expect(started.statusCode).toBe(303);
    expect(started.headers.location).toBe('/?signin-error=auth.oidc-failed');
    expect(h.provider.received).toHaveLength(0);
  });

  it('answers like any other failure when nothing is configured', async () => {
    const h = await setup({}, { configured: false });
    const started = await h.start('purpose=signin');
    expect(started.headers.location).toBe('/?signin-error=auth.oidc-failed');
  });

  it('brings back what the provider refused with', async () => {
    const h = await setup({ authorizeError: 'access_denied' });
    const callback = await h.followToCallback(await h.start('purpose=signin'));
    expect(callback.headers.location).toBe(
      '/?signin-error=auth.oidc-provider-error&signin-detail=access_denied',
    );
  });

  it('turns every broken verification into a refusal, with the cause in the log only', async () => {
    const h = await setup({ audience: 'someone-else' });
    const callback = await h.followToCallback(await h.start('purpose=signin'));
    expect(callback.headers.location).toBe('/?signin-error=auth.oidc-failed');
    expect(JSON.stringify(h.logs.page({ limit: 50 }).entries)).toContain('OIDC sign-in refused');
  });

  it('refuses a callback without the cookie, with another, or with a state it never made', async () => {
    const h = await setup();
    const started = await h.start('purpose=signin');
    expect(
      (await h.followToCallback(started, { cookie: 'kinoshelf_oidc=other' })).headers.location,
    ).toBe('/?signin-error=auth.oidc-expired');
    const again = await h.start('purpose=signin');
    expect((await h.followToCallback(again, { cookie: 'x=1' })).headers.location).toBe(
      '/?signin-error=auth.oidc-expired',
    );
    const stranger = await h.app.inject({
      method: 'GET',
      url: '/api/auth/oidc/callback?state=never-made&code=x',
      headers: { host: HOST },
    });
    expect(stranger.headers.location).toBe('/?signin-error=auth.oidc-expired');
  });

  it('does not let a state work twice', async () => {
    const h = await setup();
    const started = await h.start('purpose=signin');
    const callback = await provider(h).approve(String(started.headers.location));
    const binding = cookieValue(started, 'kinoshelf_oidc');
    const send = () =>
      h.app.inject({
        method: 'GET',
        url: `/api/auth/oidc/callback${callback.search}`,
        headers: { host: HOST, cookie: `kinoshelf_oidc=${binding}` },
      });
    expect((await send()).headers.location).toBe('/');
    expect((await send()).headers.location).toBe('/?signin-error=auth.oidc-expired');
  });
});

const provider = (h: Setup): FakeOidc => h.provider;

describe('linking the account', () => {
  it('needs a session', async () => {
    const h = await setup({}, { linked: null });
    const started = await h.start('purpose=link&return=/settings');
    expect(started.statusCode).toBe(303);
    expect(started.headers.location).toBe('/settings?sso-error=auth.unauthorized#sso');
    expect(h.provider.received).toHaveLength(0);
  });

  it('links, from a session the callback never sees, and then signs in', async () => {
    const h = await setup({}, { linked: null });
    const cookie = await keySession(h);
    const started = await h.start('purpose=link&return=/settings', cookie);
    // The callback comes from the provider's site: the Strict session cookie is not with it.
    const callback = await h.followToCallback(started);
    expect(callback.headers.location).toBe('/settings?sso=linked#sso');
    expect(identityOf(h.database, 1)).toMatchObject({
      issuer: h.provider.url,
      claim: CLAIM,
      value: 'vincent',
      subject: 'user-1',
    });
    expect(cookieValue(callback, 'kinoshelf_session')).toBe('');

    const signedIn = await h.followToCallback(await h.start('purpose=signin'));
    expect(signedIn.headers.location).toBe('/');
    expect(sessionOf(h.database, cookieValue(signedIn, 'kinoshelf_session'))).toEqual({
      accountId: 1,
      method: 'oidc',
    });
  });

  it('refuses a refusal of the provider without linking anything', async () => {
    const h = await setup({ authorizeError: 'access_denied' }, { linked: null });
    const callback = await h.followToCallback(await h.start('purpose=link', await keySession(h)));
    expect(callback.headers.location).toBe(
      '/settings?sso-error=auth.oidc-provider-error&sso-detail=access_denied#sso',
    );
    expect(identityOf(h.database, 1)).toBeUndefined();
  });

  it('does not count a failed link against the address', async () => {
    const h = await setup({ audience: 'x' }, { linked: null });
    const cookie = await keySession(h);
    for (let i = 0; i < 11; i++) {
      await h.followToCallback(await h.start('purpose=link', cookie));
    }
    expect((await keySession(h)).startsWith('kinoshelf_session=')).toBe(true);
  });
});

describe('GET /api/session', () => {
  const buttonOf = async (h: Setup) =>
    (await h.app.inject({ method: 'GET', url: '/api/session', headers: { host: HOST } })).json<{
      oidc: { label: string } | null;
    }>().oidc;

  it('offers the button only when a provider is set up and someone is linked', async () => {
    expect(await buttonOf(await setup({}, { linked: null }))).toBeNull();
    expect(await buttonOf(await setup({}, { configured: false }))).toBeNull();
    const h = await setup();
    expect(await buttonOf(h)).toEqual({ label: new URL(h.provider.url).host });
  });

  it('shows the label of the settings', async () => {
    const provider = await fakeOidc();
    const h = await harness({
      config: {
        libraries: [...librariesAt(await makeDir())],
        oidc: {
          issuer: provider.url,
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          buttonLabel: 'Pocket ID',
        },
      },
    });
    linkIdentity(h.database, 1, {
      issuer: provider.url,
      claim: CLAIM,
      value: 'v',
      subject: 'user-1',
    });
    const response = await h.app.inject({ method: 'GET', url: '/api/session' });
    expect(response.json()).toMatchObject({ oidc: { label: 'Pocket ID' } });
  });
});

describe('unlinking', () => {
  it('removes the link, and the provider then offers nothing', async () => {
    const h = await setup();
    expect((await h.request('DELETE', '/api/auth/oidc/identity')).statusCode).toBe(204);
    expect(identityOf(h.database, 1)).toBeUndefined();
    const started = await h.start('purpose=signin');
    expect(started.headers.location).toBe('/?signin-error=auth.oidc-failed');
  });

  it('ends the sessions the provider opened', async () => {
    const h = await setup();
    const callback = await h.followToCallback(await h.start('purpose=signin'));
    const token = cookieValue(callback, 'kinoshelf_session');
    expect(sessionOf(h.database, token)).toBeDefined();
    expect((await h.request('DELETE', '/api/auth/oidc/identity')).statusCode).toBe(204);
    expect(sessionOf(h.database, token)).toBeUndefined();
  });

  it('is behind the key', async () => {
    const h = await setup();
    const response = await h.app.inject({ method: 'DELETE', url: '/api/auth/oidc/identity' });
    expect(response.statusCode).toBe(401);
    expect(identityOf(h.database, 1)).toBeDefined();
  });
});

describe('replacing the API key', () => {
  it('closes the sessions opened through the provider too', async () => {
    const h = await setup();
    const callback = await h.followToCallback(await h.start('purpose=signin'));
    const token = cookieValue(callback, 'kinoshelf_session');
    expect(sessionOf(h.database, token)).toBeDefined();
    expect((await h.request('POST', '/api/settings/api-key')).statusCode).toBe(200);
    expect(sessionOf(h.database, token)).toBeUndefined();
  });
});

describe('POST /api/auth/oidc/test', () => {
  it('reads the provider’s discovery and keys', async () => {
    const h = await setup({ authMethods: ['client_secret_post'] });
    const response = await h.request('POST', '/api/auth/oidc/test');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      issuer: h.provider.url,
      methods: ['client_secret_post'],
    });
  });

  it('reads the provider again each time', async () => {
    const h = await setup();
    await h.request('POST', '/api/auth/oidc/test');
    await h.request('POST', '/api/auth/oidc/test');
    expect(
      h.provider.received.filter((r) => r.url === '/.well-known/openid-configuration'),
    ).toHaveLength(2);
  });

  it('says what is wrong, with a code', async () => {
    const h = await setup({}, { configured: false });
    const none = await h.request('POST', '/api/auth/oidc/test');
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ error: { code: 'auth.oidc-not-configured' } });

    const down = await harness({
      config: {
        libraries: [...librariesAt(await makeDir())],
        oidc: { issuer: 'http://127.0.0.1:1', clientId: 'k', clientSecret: 's' },
      },
    });
    const response = await down.request('POST', '/api/auth/oidc/test');
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ error: { code: 'auth.oidc-unreachable' } });
  });

  it('is behind the key', async () => {
    const h = await setup();
    expect((await h.app.inject({ method: 'POST', url: '/api/auth/oidc/test' })).statusCode).toBe(
      401,
    );
  });
});

describe('safeReturn', () => {
  it.each([
    ['/', '/'],
    ['/libraries/films?state=rename', '/libraries/films?state=rename'],
    [undefined, '/'],
    ['', '/'],
    ['history', '/'],
    ['//evil.example.com', '/'],
    ['/\\evil.example.com', '/'],
    ['/\t/evil.example.com', '/'],
    ['/a\r\nset-cookie: x=1', '/'],
    ['https://evil.example.com/', '/'],
    ['javascript:alert(1)', '/'],
  ])('%j gives %j', (value, expected) => {
    expect(safeReturn(value)).toBe(expected);
  });
});

export type { Behavior };
