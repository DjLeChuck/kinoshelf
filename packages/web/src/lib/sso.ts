import type { Settings } from './settings.js';

export type SsoSettings = Settings['oidc'];

/** What the form holds, as typed. */
export interface SsoForm {
  enabled: boolean;
  issuer: string;
  clientId: string;
  /** Empty keeps the saved secret. */
  clientSecret: string;
  /** Separated by spaces or commas. */
  scopes: string;
  usernameClaim: string;
  /** Empty: the provider's host name. */
  buttonLabel: string;
}

export const DEFAULT_SCOPES = ['openid', 'profile', 'email'];
export const DEFAULT_CLAIM = 'preferred_username';

export const hostOf = (issuer: string): string => {
  try {
    return new URL(issuer).host;
  } catch {
    return issuer;
  }
};

export const scopesOf = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter((scope) => scope !== '');

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** The form for what is saved: a default is shown as an empty field, so it stays a default. */
export function ssoForm(sso: SsoSettings): SsoForm {
  const issuer = sso.issuer ?? '';
  return {
    enabled: sso.source !== null,
    issuer,
    clientId: sso.clientId ?? '',
    clientSecret: '',
    scopes: sameList(sso.scopes, DEFAULT_SCOPES) ? '' : sso.scopes.join(' '),
    usernameClaim: sso.usernameClaim === DEFAULT_CLAIM ? '' : sso.usernameClaim,
    buttonLabel:
      sso.buttonLabel === null || sso.buttonLabel === hostOf(issuer) ? '' : sso.buttonLabel,
  };
}

/**
 * The patch for the form, or `null` to remove the block. A field left empty goes back to its
 * default (`null`), and the secret is sent only when one was typed.
 */
export function ssoPatch(form: SsoForm): { oidc: object | null } {
  if (!form.enabled) {
    return { oidc: null };
  }
  const scopes = scopesOf(form.scopes);
  return {
    oidc: {
      issuer: form.issuer.trim(),
      clientId: form.clientId.trim(),
      ...(form.clientSecret.trim() !== '' && { clientSecret: form.clientSecret.trim() }),
      scopes: scopes.length === 0 || sameList(scopes, DEFAULT_SCOPES) ? null : scopes,
      usernameClaim: form.usernameClaim.trim() === '' ? null : form.usernameClaim.trim(),
      buttonLabel: form.buttonLabel.trim() === '' ? null : form.buttonLabel.trim(),
    },
  };
}

/** Whether the form holds something the server does not: a test would not be about the form. */
export function ssoDirty(form: SsoForm, sso: SsoSettings): boolean {
  const saved = ssoForm(sso);
  return (
    form.clientSecret.trim() !== '' ||
    form.enabled !== saved.enabled ||
    (form.enabled &&
      (form.issuer.trim() !== saved.issuer ||
        form.clientId.trim() !== saved.clientId ||
        !sameList(scopesOf(form.scopes), scopesOf(saved.scopes)) ||
        form.usernameClaim.trim() !== saved.usernameClaim ||
        form.buttonLabel.trim() !== saved.buttonLabel))
  );
}

/** Whether a provider is set up well enough to test it, link to it or sign in through it. */
export const ssoConfigured = (sso: SsoSettings): boolean =>
  sso.issuer !== null && sso.clientId !== null && sso.secretConfigured;

/** Where the browser goes to start a sign-in or the link (a navigation, not an API call). */
export function ssoStartUrl(purpose: 'signin' | 'link', returnTo: string): string {
  return `/api/auth/oidc/start?${new URLSearchParams({ purpose, return: returnTo }).toString()}`;
}

/** The codes a redirect may carry in the address: what the server can refuse a sign-in with. */
const KNOWN_ERRORS = new Set([
  'auth.unauthorized',
  'auth.too-many-attempts',
  'auth.oidc-claim-missing',
  'auth.oidc-expired',
  'auth.oidc-failed',
  'auth.oidc-host-not-allowed',
  'auth.oidc-insecure-issuer',
  'auth.oidc-not-configured',
  'auth.oidc-not-linked',
  'auth.oidc-provider-error',
  'auth.oidc-subject-changed',
  'auth.oidc-unreachable',
]);

/** The one parameter each code takes, as it comes back in `…-detail`. */
const DETAIL_PARAM: Record<string, string> = {
  'auth.too-many-attempts': 'seconds',
  'auth.oidc-claim-missing': 'claim',
  'auth.oidc-insecure-issuer': 'host',
  'auth.oidc-provider-error': 'error',
  'auth.oidc-unreachable': 'detail',
};

/**
 * What a sign-in or a link came back with, from the address: an address is anyone's to write, so
 * only a code the server uses is believed, and the detail is shown as text.
 */
export function ssoErrorOf(
  code: string | null,
  detail: string | null,
): { code: string; params?: Record<string, string> } | undefined {
  if (code === null || !KNOWN_ERRORS.has(code)) {
    return undefined;
  }
  const name = DETAIL_PARAM[code];
  return name !== undefined && detail !== null ? { code, params: { [name]: detail } } : { code };
}
