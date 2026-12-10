import { describe, expect, it } from 'vitest';
import { oidcSettings, publicUrlOf } from '../src/oidc-config.js';

const FILE = { oidc: { issuer: 'https://id.example.com', clientId: 'k', clientSecret: 's' } };

describe('oidcSettings', () => {
  it('is empty with nothing set', () => {
    expect(oidcSettings({}, {})).toMatchObject({ source: null, config: null });
  });

  it('applies the defaults to the file’s block', () => {
    expect(oidcSettings(FILE, {}).config).toEqual({
      issuer: 'https://id.example.com',
      clientId: 'k',
      clientSecret: 's',
      scopes: ['openid', 'profile', 'email'],
      usernameClaim: 'preferred_username',
      buttonLabel: 'id.example.com',
    });
  });

  it('takes the provider’s base address when the discovery document’s was typed', () => {
    const env = {
      KINOSHELF_OIDC_ISSUER: 'https://id.example.com/.well-known/openid-configuration',
      KINOSHELF_OIDC_CLIENT_ID: 'k',
      KINOSHELF_OIDC_CLIENT_SECRET: 's',
    };
    expect(oidcSettings({}, env).config?.issuer).toBe('https://id.example.com');
    const withPath = {
      ...env,
      KINOSHELF_OIDC_ISSUER: 'https://id.example.com/realm/.well-known/openid-configuration',
    };
    expect(oidcSettings({}, withPath).config?.issuer).toBe('https://id.example.com/realm');
    const slash = { ...env, KINOSHELF_OIDC_ISSUER: 'https://id.example.com/' };
    expect(oidcSettings({}, slash).config?.issuer).toBe('https://id.example.com/');
  });

  it('reads the scopes of the environment separated by spaces or commas', () => {
    const env = {
      KINOSHELF_OIDC_ISSUER: 'https://id.example.com',
      KINOSHELF_OIDC_CLIENT_ID: 'k',
      KINOSHELF_OIDC_CLIENT_SECRET: 's',
      KINOSHELF_OIDC_SCOPES: 'profile, groups',
    };
    expect(oidcSettings({}, env).config?.scopes).toEqual(['openid', 'profile', 'groups']);
  });

  it('does not mix: an issuer in the environment hides the file, even when it is incomplete', () => {
    const settings = oidcSettings(FILE, { KINOSHELF_OIDC_ISSUER: 'https://env.example.com' });
    expect(settings).toMatchObject({
      source: 'env',
      issuer: 'https://env.example.com',
      clientId: null,
      secretConfigured: false,
      config: null,
    });
  });

  it('is unusable with an issuer that is not an http(s) address', () => {
    const env = {
      KINOSHELF_OIDC_ISSUER: 'ftp://id.example.com',
      KINOSHELF_OIDC_CLIENT_ID: 'k',
      KINOSHELF_OIDC_CLIENT_SECRET: 's',
    };
    expect(oidcSettings({}, env).config).toBeNull();
  });
});

describe('publicUrlOf', () => {
  it('is unset by default and normalizes a bare origin', () => {
    expect(publicUrlOf({})).toBeUndefined();
    expect(publicUrlOf({ KINOSHELF_PUBLIC_URL: 'https://films.example.com/' })).toBe(
      'https://films.example.com',
    );
    expect(publicUrlOf({ KINOSHELF_PUBLIC_URL: 'http://nas:8484' })).toBe('http://nas:8484');
  });

  it.each([
    'films.example.com',
    'ftp://x.example',
    'https://x.example/app',
    'https://u:p@x.example',
  ])('refuses %s', (value) => {
    expect(() => publicUrlOf({ KINOSHELF_PUBLIC_URL: value })).toThrow(/KINOSHELF_PUBLIC_URL/);
  });
});
