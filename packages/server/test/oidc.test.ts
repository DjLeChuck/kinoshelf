import { afterEach, describe, expect, it } from 'vitest';
import {
  DISCOVERY_RETRY_MS,
  MAX_TRANSACTIONS,
  MAX_TRANSACTIONS_PER_ADDRESS,
  OidcClient,
  OidcTransactions,
  TRANSACTION_TTL_MS,
  type OidcTransaction,
} from '../src/oidc.js';
import type { OidcConfig } from '../src/oidc-config.js';
import { CLIENT_ID, CLIENT_SECRET, fakeOidc, type Behavior, type FakeOidc } from './fake-oidc.js';
import { closeFakeServers } from './fake-server.js';

afterEach(closeFakeServers);

const REDIRECT = 'https://kino.example.com/api/auth/oidc/callback';

const configFor = (issuer: string, changes: Partial<OidcConfig> = {}): OidcConfig => ({
  issuer,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  scopes: ['openid', 'profile', 'email'],
  usernameClaim: 'preferred_username',
  buttonLabel: 'Fake',
  ...changes,
});

async function setup(behavior: Behavior = {}, changes: Partial<OidcConfig> = {}) {
  const provider = await fakeOidc(behavior);
  const client = new OidcClient({ config: () => configFor(provider.url, changes), env: {} });
  return { provider, client };
}

/** The whole round trip but the last step: what the browser brings back to the callback. */
async function comeBack(client: OidcClient, provider: FakeOidc) {
  const { url, binding } = await client.begin({
    purpose: 'signin',
    returnTo: '/',
    redirectUri: REDIRECT,
  });
  const callback = await provider.approve(url);
  const transaction = client.transactions.take(callback.searchParams.get('state'), binding);
  if (transaction === undefined) {
    throw new Error('the transaction is gone');
  }
  return { transaction, search: callback.search, binding };
}

describe('OidcClient', () => {
  it('signs in: the identity is the issuer, the claim and its value', async () => {
    const { provider, client } = await setup();
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toEqual({
      issuer: provider.url,
      claim: 'preferred_username',
      value: 'vincent',
      subject: 'user-1',
    });
  });

  it('refuses an ID token with no subject', async () => {
    const { provider, client } = await setup({ claims: { sub: '' } });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('sends PKCE, the state, the nonce and the scopes the provider is checked against', async () => {
    const { provider, client } = await setup();
    const { url } = await client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT });
    expect(url.origin).toBe(provider.url);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: 'openid profile email',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('nonce')).toBeTruthy();
  });

  it.each<[string, Behavior]>([
    ['an ID token for another audience', { audience: 'someone-else' }],
    ['an ID token from another issuer', { tokenIssuer: 'https://evil.example.com' }],
    ['a nonce that is not the one asked for', { wrongNonce: true }],
    ['an expired ID token', { expired: true }],
    ['an ID token signed by a key the provider does not publish', { otherKey: true }],
    ['a token endpoint that fails', { tokenStatus: 500 }],
  ])('refuses %s', async (_name, behavior) => {
    const { provider, client } = await setup(behavior);
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('says what the provider refused with', async () => {
    const { provider, client } = await setup({ authorizeError: 'access_denied' });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-provider-error',
      params: { error: 'access_denied' },
    });
  });

  it('refuses a user the provider gave no claim for', async () => {
    const { provider, client } = await setup({ claims: { email: 'a@b.c' } });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-claim-missing',
      params: { claim: 'preferred_username' },
    });
  });

  it('refuses a claim that is not text', async () => {
    const { provider, client } = await setup({ claims: { preferred_username: 42 } });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-claim-missing',
    });
  });

  it('reads the claim named in the settings', async () => {
    const { provider, client } = await setup({}, { usernameClaim: 'email' });
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toMatchObject({
      claim: 'email',
      value: 'vincent@example.com',
    });
  });

  it('merges the claims the ID token leaves to the user-info endpoint (Authelia)', async () => {
    const { provider, client } = await setup({ claimsInUserinfo: true });
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toMatchObject({ value: 'vincent' });
  });

  it('fails when the claim is only in the user-info endpoint and it fails', async () => {
    const { provider, client } = await setup({ claimsInUserinfo: true, userinfoFails: true });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('does not need the user-info endpoint when the ID token has the claim', async () => {
    const { provider, client } = await setup({ userinfoFails: true });
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toMatchObject({ value: 'vincent' });
  });

  it('works with a provider that publishes no user-info endpoint', async () => {
    const { provider, client } = await setup({ noUserinfo: true });
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toMatchObject({ value: 'vincent' });
  });

  it('asks for the secret in the body when that is all the provider offers', async () => {
    const { provider, client } = await setup({ authMethods: ['client_secret_post'] });
    const { transaction, search } = await comeBack(client, provider);
    expect(await client.complete(transaction, search)).toMatchObject({ value: 'vincent' });
    const token = provider.received.find((entry) => entry.url === '/token');
    expect(token?.headers.authorization).toBeUndefined();
  });

  it('prefers the Authorization header when the provider offers both', async () => {
    const { provider, client } = await setup();
    const { transaction, search } = await comeBack(client, provider);
    await client.complete(transaction, search);
    const token = provider.received.find((entry) => entry.url === '/token');
    expect(token?.headers.authorization).toMatch(/^Basic /);
  });

  it('refuses an ID token signed with the client secret (HS256), as Authentik sends with no key', async () => {
    const { provider, client } = await setup({ hs256: true });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('refuses a wrong secret', async () => {
    const { provider, client } = await setup({}, { clientSecret: 'not-the-secret' });
    const { transaction, search } = await comeBack(client, provider);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('does not trade a code twice', async () => {
    const { provider, client } = await setup();
    const { transaction, search } = await comeBack(client, provider);
    await client.complete(transaction, search);
    await expect(client.complete(transaction, search)).rejects.toMatchObject({
      code: 'auth.oidc-failed',
    });
  });

  it('refuses a plain HTTP issuer on a public name, and accepts one on 127.0.0.1', async () => {
    const provider = await fakeOidc();
    expect(provider.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const client = new OidcClient({
      config: () => configFor('http://id.example.com'),
      env: {},
    });
    await expect(
      client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT }),
    ).rejects.toMatchObject({ code: 'auth.oidc-insecure-issuer' });
  });

  it('refuses a plain HTTP issuer on a public IP, and accepts private ones', async () => {
    const attempt = (issuer: string, env: Record<string, string> = {}) =>
      new OidcClient({
        config: () => configFor(issuer),
        env,
        // Past the address check the provider is asked: here it does not answer.
        fetch: () => Promise.reject(new Error('connection refused')),
      }).begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT });
    for (const issuer of [
      'http://203.0.113.5',
      'http://93.184.216.34:8080',
      'http://[2606:4700::1]',
    ]) {
      await expect(attempt(issuer)).rejects.toMatchObject({ code: 'auth.oidc-insecure-issuer' });
    }
    for (const issuer of [
      'http://192.168.1.20:9091',
      'http://10.0.0.5',
      'http://127.0.0.1:8080',
      'http://[::1]:8080',
      'http://[fd00::5]',
      'http://nas:9091',
      'http://id.home.arpa',
    ]) {
      // Not refused as insecure: it goes on to ask the provider, which is down.
      await expect(attempt(issuer)).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    }
    // A public IP the owner listed is theirs to vouch for.
    await expect(
      attempt('http://203.0.113.5', { KINOSHELF_ALLOWED_HOSTS: '203.0.113.5' }),
    ).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
  });

  it('accepts a plain HTTP issuer on a name KINOSHELF_ALLOWED_HOSTS lists', async () => {
    const client = new OidcClient({
      config: () => configFor('http://id.example.com'),
      env: { KINOSHELF_ALLOWED_HOSTS: 'id.example.com' },
      // Past the HTTP check, the provider is asked: here it is down.
      fetch: () => Promise.reject(new Error('connection refused')),
    });
    await expect(
      client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT }),
    ).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
  });

  it('says so when the provider cannot be reached, and tries again next time', async () => {
    const client = new OidcClient({ config: () => configFor('http://127.0.0.1:1'), env: {} });
    const attempt = () => client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT });
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
  });

  it('does not ask a provider that just failed again for a few seconds', async () => {
    let now = 0;
    let asked = 0;
    const client = new OidcClient({
      config: () => configFor('https://id.example.com'),
      env: {},
      now: () => now,
      fetch: () => {
        asked += 1;
        return Promise.reject(new Error('connection refused'));
      },
    });
    const attempt = () => client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT });
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    expect(asked).toBe(1);
    now = DISCOVERY_RETRY_MS;
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    expect(asked).toBe(2);
    client.invalidate();
    await expect(attempt()).rejects.toMatchObject({ code: 'auth.oidc-unreachable' });
    expect(asked).toBe(3);
  });

  it('is not configured without settings', async () => {
    const client = new OidcClient({ config: () => null, env: {} });
    await expect(
      client.begin({ purpose: 'signin', returnTo: '/', redirectUri: REDIRECT }),
    ).rejects.toMatchObject({ code: 'auth.oidc-not-configured' });
  });

  it('reads the discovery once, until the settings change', async () => {
    const { provider, client } = await setup();
    await comeBack(client, provider);
    await comeBack(client, provider);
    const discoveries = () =>
      provider.received.filter((entry) => entry.url === '/.well-known/openid-configuration');
    expect(discoveries()).toHaveLength(1);
    client.invalidate();
    await comeBack(client, provider);
    expect(discoveries()).toHaveLength(2);
  });

  it('checks the discovery and the keys, and says how the secret is asked for', async () => {
    const { provider, client } = await setup({ authMethods: ['client_secret_post'] });
    expect(await client.check()).toEqual({ issuer: provider.url, methods: ['client_secret_post'] });
    expect(provider.received.some((entry) => entry.url === '/jwks')).toBe(true);
  });
});

describe('OidcTransactions', () => {
  const transaction = (state: string, changes: Partial<OidcTransaction> = {}): OidcTransaction => ({
    state,
    nonce: 'n',
    verifier: 'v',
    purpose: 'signin',
    returnTo: '/',
    redirectUri: REDIRECT,
    binding: 'cookie',
    expiresAt: Date.now() + TRANSACTION_TTL_MS,
    ...changes,
  });

  it('gives a state back once', () => {
    const transactions = new OidcTransactions();
    transactions.add(transaction('s1'));
    expect(transactions.take('s1', 'cookie')?.state).toBe('s1');
    expect(transactions.take('s1', 'cookie')).toBeUndefined();
  });

  it('refuses an unknown state, no state, and another browser’s cookie', () => {
    const transactions = new OidcTransactions();
    transactions.add(transaction('s1'));
    expect(transactions.take('other', 'cookie')).toBeUndefined();
    expect(transactions.take(null, 'cookie')).toBeUndefined();
    expect(transactions.take('s1', 'someone-else')).toBeUndefined();
    // The attempt used it up: the real browser has to start again.
    expect(transactions.take('s1', 'cookie')).toBeUndefined();
  });

  it('refuses a missing cookie', () => {
    const transactions = new OidcTransactions();
    transactions.add(transaction('s1'));
    expect(transactions.take('s1', undefined)).toBeUndefined();
  });

  it('forgets a transaction after ten minutes', () => {
    let now = 1_000_000;
    const transactions = new OidcTransactions(() => now);
    transactions.add(transaction('s1', { expiresAt: now + TRANSACTION_TTL_MS }));
    now += TRANSACTION_TTL_MS;
    expect(transactions.take('s1', 'cookie')).toBeUndefined();
  });

  it('keeps at most a hundred, the oldest falling first', () => {
    const transactions = new OidcTransactions();
    for (let i = 0; i <= MAX_TRANSACTIONS; i++) {
      transactions.add(transaction(`s${String(i)}`, { address: `ip${String(i)}` }));
    }
    expect(transactions.size).toBe(MAX_TRANSACTIONS);
    expect(transactions.take('s0', 'cookie')).toBeUndefined();
    expect(transactions.take(`s${String(MAX_TRANSACTIONS)}`, 'cookie')).toBeDefined();
  });

  it('lets one address hold only its share, its own oldest falling first', () => {
    const transactions = new OidcTransactions();
    for (let i = 0; i < MAX_TRANSACTIONS_PER_ADDRESS + 3; i++) {
      transactions.add(transaction(`a${String(i)}`, { address: 'flood' }));
    }
    expect(transactions.size).toBe(MAX_TRANSACTIONS_PER_ADDRESS);
    expect(transactions.take('a0', 'cookie')).toBeUndefined();
    expect(transactions.take('a7', 'cookie')).toBeDefined();
  });

  it('keeps a lone sign-in when many addresses fill the room', () => {
    const transactions = new OidcTransactions();
    transactions.add(transaction('owner', { address: 'owner' }));
    for (let i = 0; i < MAX_TRANSACTIONS * 2; i++) {
      transactions.add(transaction(`s${String(i)}`, { address: `ip${String(i % 40)}` }));
    }
    expect(transactions.size).toBe(MAX_TRANSACTIONS);
    expect(transactions.take('owner', 'cookie')).toBeDefined();
  });

  it('is cleared of the expired ones when another is added', () => {
    let now = 0;
    const transactions = new OidcTransactions(() => now);
    transactions.add(transaction('old', { expiresAt: 10 }));
    now = 20;
    transactions.add(transaction('new', { expiresAt: now + 10 }));
    expect(transactions.size).toBe(1);
  });
});
