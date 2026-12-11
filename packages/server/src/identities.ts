import type { Database } from '@kinoshelf/core';
import { endOidcSessions } from './sessions.js';

/**
 * Who an account is at an identity provider: the issuer, the claim read for the name and its value, and
 * the provider's `sub`. The owner reads and recognizes the claim (their choice, `preferred_username` by
 * default), but a claim can be edited, or taken over after an account is deleted at the provider: the
 * `sub`, which the provider never reuses, is kept when the link is made and must be the same at each
 * sign-in. The owner never types it; it is read from the provider while they are signed in.
 */
export interface Identity {
  issuer: string;
  claim: string;
  value: string;
  subject: string;
}

export interface LinkedIdentity {
  value: string;
  linkedAt: string;
}

/**
 * The account holding the issuer, claim and value of this identity, if any, and whether the `sub` is the one
 * kept at the link. A name that now belongs to another `sub` is not the owner: the caller refuses it.
 */
export function linkedAccount(
  database: Database,
  identity: Identity,
): { accountId: number; subjectMatches: boolean } | undefined {
  const row = database
    .prepare(
      'SELECT account_id, subject FROM account_identities WHERE issuer = ? AND claim = ? AND value = ?',
    )
    .get(identity.issuer, identity.claim, identity.value) as
    { account_id: number; subject: string } | undefined;
  return row === undefined
    ? undefined
    : { accountId: row.account_id, subjectMatches: row.subject === identity.subject };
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
    .prepare(
      'SELECT issuer, claim, value, subject, linked_at FROM account_identities WHERE account_id = ?',
    )
    .get(accountId) as
    | { issuer: string; claim: string; value: string; subject: string; linked_at: string }
    | undefined;
  return row === undefined
    ? undefined
    : {
        issuer: row.issuer,
        claim: row.claim,
        value: row.value,
        subject: row.subject,
        linkedAt: row.linked_at,
      };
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
  keepSession?: string,
): void {
  // One transaction: an identity held by another account makes the insert fail, and the link the
  // owner had must not have been deleted on the way.
  database.transaction(() => {
    const before = identityOf(database, accountId);
    database.prepare('DELETE FROM account_identities WHERE account_id = ?').run(accountId);
    database
      .prepare(
        'INSERT INTO account_identities (account_id, issuer, claim, value, subject, linked_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        accountId,
        identity.issuer,
        identity.claim,
        identity.value,
        identity.subject,
        now.toISOString(),
      );
    // The sessions the provider opened vouch for the identity that was linked, not for this one. The
    // session that asked for the link is spared (its hash comes from `start`: the callback's own
    // request carries no session cookie), and so is every session when nothing changed.
    if (
      before !== undefined &&
      (before.issuer !== identity.issuer ||
        before.claim !== identity.claim ||
        before.value !== identity.value ||
        before.subject !== identity.subject)
    ) {
      endOidcSessions(database, accountId, keepSession);
    }
  })();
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
