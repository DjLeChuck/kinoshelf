import type { Database } from '@kinoshelf/core';
import { endOidcSessions } from './sessions.js';

/**
 * Who an account is at an identity provider: the issuer, the claim read for the name and its value.
 * Never the provider's `sub`, which an owner cannot read to link by hand; the claim is the owner's
 * choice (`preferred_username` by default).
 */
export interface Identity {
  issuer: string;
  claim: string;
  value: string;
}

export interface LinkedIdentity {
  value: string;
  linkedAt: string;
}

/** The account holding this identity, if any. */
export function linkedAccount(database: Database, identity: Identity): number | undefined {
  const row = database
    .prepare(
      'SELECT account_id FROM account_identities WHERE issuer = ? AND claim = ? AND value = ?',
    )
    .get(identity.issuer, identity.claim, identity.value) as { account_id: number } | undefined;
  return row?.account_id;
}

/** Whether anyone could sign in through this issuer and claim: a link exists for them. */
export function hasIdentityFor(
  database: Database,
  { issuer, claim }: { issuer: string; claim: string },
): boolean {
  return (
    database
      .prepare('SELECT 1 FROM account_identities WHERE issuer = ? AND claim = ?')
      .get(issuer, claim) !== undefined
  );
}

/** What the account is linked to, for the issuer and claim in force (`undefined`: nothing). */
export function identityOf(
  database: Database,
  accountId: number,
): (Identity & { linkedAt: string }) | undefined {
  const row = database
    .prepare('SELECT issuer, claim, value, linked_at FROM account_identities WHERE account_id = ?')
    .get(accountId) as
    { issuer: string; claim: string; value: string; linked_at: string } | undefined;
  return row === undefined
    ? undefined
    : { issuer: row.issuer, claim: row.claim, value: row.value, linkedAt: row.linked_at };
}

/**
 * Links the account, replacing the identity it had. Throws if another account holds this one
 * (the `UNIQUE` constraint): the caller says so rather than stealing the link.
 */
export function linkIdentity(
  database: Database,
  accountId: number,
  identity: Identity,
  now = new Date(),
): void {
  database.prepare('DELETE FROM account_identities WHERE account_id = ?').run(accountId);
  database
    .prepare(
      'INSERT INTO account_identities (account_id, issuer, claim, value, linked_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(accountId, identity.issuer, identity.claim, identity.value, now.toISOString());
}

/** Cuts the link and ends the sessions it opened, the caller's own included if it came through the provider. */
export function unlinkIdentity(database: Database, accountId: number): void {
  database.prepare('DELETE FROM account_identities WHERE account_id = ?').run(accountId);
  endOidcSessions(database, accountId);
}

/** Forgets every link: the provider they pointed at is no longer configured. */
export function unlinkAll(database: Database): void {
  database.prepare('DELETE FROM account_identities').run();
  endOidcSessions(database);
}

/**
 * Forgets the links that no longer match the issuer or claim in force: they could never sign
 * anyone in again, and showing them as "linked" would lie. Returns how many went.
 */
export function dropStaleIdentities(
  database: Database,
  current: { issuer: string; claim: string },
): number {
  const { changes } = database
    .prepare('DELETE FROM account_identities WHERE issuer <> ? OR claim <> ?')
    .run(current.issuer, current.claim);
  if (changes > 0) {
    // Those sessions vouched for a link that has just been dropped.
    endOidcSessions(database);
  }
  return changes;
}
