import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@kinoshelf/core';

export const SESSION_COOKIE = 'kinoshelf_session';

/** A session of the UI lasts a week; using it does not extend it, so a stolen cookie ages out. */
export const SESSION_TTL_MS = 7 * 86_400_000;

/** The only account there is for now: the owner's, made by the migration. */
export const OWNER_ACCOUNT_ID = 1;

/** How the session was opened: with the API key, or through an identity provider. */
export type SessionMethod = 'key' | 'oidc';

export interface SessionOwner {
  accountId: number;
  method: SessionMethod;
}

/** What the table keeps of a token: only this is ever stored, or compared. */
export const hash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Opens a session and returns its token, which only the browser's cookie ever holds. */
export function createSession(
  database: Database,
  { accountId, method }: SessionOwner,
  now = new Date(),
): string {
  const token = randomBytes(32).toString('base64url');
  database
    .prepare(
      'INSERT INTO sessions (hash, created_at, expires_at, account_id, method) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      hash(token),
      now.toISOString(),
      new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      accountId,
      method,
    );
  // Expired rows are only ever read through `sessionOf`; sweeping here keeps the table small.
  database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
  return token;
}

/** Whose session this is and how it was opened, `undefined` when the token is unknown or expired. */
export function sessionOf(
  database: Database,
  token: string,
  now = new Date(),
): SessionOwner | undefined {
  const row = database
    .prepare('SELECT account_id, method FROM sessions WHERE hash = ? AND expires_at > ?')
    .get(hash(token), now.toISOString()) as
    { account_id: number; method: SessionMethod } | undefined;
  return row === undefined ? undefined : { accountId: row.account_id, method: row.method };
}

/**
 * Ends the sessions opened through the identity provider. They vouch for an identity that is no longer
 * linked (or no longer configured): left alone, whoever held one, a stolen account at the provider
 * included, would stay signed in for the rest of its week after the owner cut the link. The sessions
 * opened with the key stay: the key is the owner's own, and `setApiKey` ends them all when replaced.
 * `except` is the hash of one session to spare: the one that has just linked another identity.
 */
export function endOidcSessions(database: Database, accountId?: number, except?: string): void {
  database
    .prepare(
      `DELETE FROM sessions WHERE method = 'oidc' AND (? IS NULL OR account_id = ?) AND hash IS NOT ?`,
    )
    .run(accountId ?? null, accountId ?? null, except ?? null);
}

export function endSession(database: Database, token: string): void {
  database.prepare('DELETE FROM sessions WHERE hash = ?').run(hash(token));
}

/** The value of one cookie, without a parser: the UI sets a single one. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      return value.join('=');
    }
  }
  return undefined;
}

/** `Secure` only over HTTPS, otherwise a UI served on a LAN address would never log in. */
export function sessionCookie(
  token: string,
  options: { secure: boolean; maxAgeMs: number },
): string {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(options.maxAgeMs / 1000)}`,
    ...(options.secure ? ['Secure'] : []),
  ].join('; ');
}
