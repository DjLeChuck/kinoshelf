import { describe, expect, it } from 'vitest';
import type { Settings } from '../src/lib/settings.js';
import {
  ssoConfigured,
  ssoDirty,
  ssoErrorOf,
  ssoForm,
  ssoPatch,
  ssoStartUrl,
  scopesOf,
} from '../src/lib/sso.js';

const none: Settings['oidc'] = {
  source: null,
  issuer: null,
  clientId: null,
  secretConfigured: false,
  scopes: ['openid', 'profile', 'email'],
  usernameClaim: 'preferred_username',
  buttonLabel: null,
  redirectUri: 'http://nas/api/auth/oidc/callback',
  identity: null,
};
const saved: Settings['oidc'] = {
  ...none,
  source: 'file',
  issuer: 'https://id.example.com',
  clientId: 'kinoshelf',
  secretConfigured: true,
  buttonLabel: 'id.example.com',
};

describe('ssoForm', () => {
  it('shows defaults as empty fields, so they stay defaults', () => {
    expect(ssoForm(saved)).toMatchObject({
      enabled: true,
      issuer: 'https://id.example.com',
      scopes: '',
      usernameClaim: '',
      buttonLabel: '',
      clientSecret: '',
    });
  });

  it('shows what the owner chose', () => {
    expect(
      ssoForm({
        ...saved,
        scopes: ['openid', 'groups'],
        usernameClaim: 'email',
        buttonLabel: 'SSO',
      }),
    ).toMatchObject({ scopes: 'openid groups', usernameClaim: 'email', buttonLabel: 'SSO' });
  });

  it('is off with nothing saved', () => {
    expect(ssoForm(none).enabled).toBe(false);
  });
});

describe('ssoPatch', () => {
  it('removes the block when switched off', () => {
    expect(ssoPatch({ ...ssoForm(saved), enabled: false })).toEqual({ oidc: null });
  });

  it('sends the secret only when one was typed, and defaults as null', () => {
    expect(ssoPatch(ssoForm(saved))).toEqual({
      oidc: {
        issuer: 'https://id.example.com',
        clientId: 'kinoshelf',
        scopes: null,
        usernameClaim: null,
        buttonLabel: null,
      },
    });
    expect(ssoPatch({ ...ssoForm(saved), clientSecret: ' s3cret ' })).toMatchObject({
      oidc: { clientSecret: 's3cret' },
    });
  });

  it('splits the scopes on spaces and commas', () => {
    expect(scopesOf('openid, groups  email')).toEqual(['openid', 'groups', 'email']);
    expect(ssoPatch({ ...ssoForm(saved), scopes: 'openid,groups' })).toMatchObject({
      oidc: { scopes: ['openid', 'groups'] },
    });
  });

  it('sends the default scopes as a removal', () => {
    expect(ssoPatch({ ...ssoForm(saved), scopes: 'openid profile email' })).toMatchObject({
      oidc: { scopes: null },
    });
  });
});

describe('ssoDirty', () => {
  it('is clean as loaded, and with spaces around a value', () => {
    expect(ssoDirty(ssoForm(saved), saved)).toBe(false);
    expect(ssoDirty({ ...ssoForm(saved), issuer: ' https://id.example.com ' }, saved)).toBe(false);
  });

  it.each([
    ['issuer', { issuer: 'https://other.example.com' }],
    ['client id', { clientId: 'other' }],
    ['secret', { clientSecret: 'x' }],
    ['scopes', { scopes: 'openid groups' }],
    ['claim', { usernameClaim: 'email' }],
    ['label', { buttonLabel: 'SSO' }],
    ['switch', { enabled: false }],
  ])('is dirty once the %s changed', (_name, changes) => {
    expect(ssoDirty({ ...ssoForm(saved), ...changes }, saved)).toBe(true);
  });

  it('is dirty when switched on with nothing saved', () => {
    expect(ssoDirty({ ...ssoForm(none), enabled: true }, none)).toBe(true);
  });
});

describe('ssoConfigured', () => {
  it('needs an issuer, a client and a secret', () => {
    expect(ssoConfigured(saved)).toBe(true);
    expect(ssoConfigured(none)).toBe(false);
    expect(ssoConfigured({ ...saved, secretConfigured: false })).toBe(false);
  });
});

describe('ssoStartUrl', () => {
  it('encodes the page to come back to', () => {
    expect(ssoStartUrl('signin', '/libraries/films?state=rename')).toBe(
      '/api/auth/oidc/start?purpose=signin&return=%2Flibraries%2Ffilms%3Fstate%3Drename',
    );
  });
});

describe('ssoErrorOf', () => {
  it('believes only the codes the server uses', () => {
    expect(ssoErrorOf('auth.oidc-not-linked', null)).toEqual({ code: 'auth.oidc-not-linked' });
    expect(ssoErrorOf('auth.oidc-subject-changed', null)).toEqual({
      code: 'auth.oidc-subject-changed',
    });
    expect(ssoErrorOf('request.invalid', 'x')).toBeUndefined();
    expect(ssoErrorOf('<script>', null)).toBeUndefined();
    expect(ssoErrorOf(null, null)).toBeUndefined();
  });

  it('names the parameter of the code the detail belongs to', () => {
    expect(ssoErrorOf('auth.oidc-provider-error', 'access_denied')).toEqual({
      code: 'auth.oidc-provider-error',
      params: { error: 'access_denied' },
    });
    expect(ssoErrorOf('auth.too-many-attempts', '42')).toEqual({
      code: 'auth.too-many-attempts',
      params: { seconds: '42' },
    });
    // A code with no parameter ignores a detail it was never given a name for.
    expect(ssoErrorOf('auth.oidc-expired', 'x')).toEqual({ code: 'auth.oidc-expired' });
  });
});
