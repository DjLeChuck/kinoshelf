import { describe, expect, it } from 'vitest';
import { Database } from '@kinoshelf/core';
import { migrated } from '../src/database.js';
import {
  dropStaleIdentities,
  identityOf,
  linkedAccount,
  linkIdentity,
  unlinkAll,
  unlinkIdentity,
} from '../src/identities.js';
import { createSession, hash, sessionOf } from '../src/sessions.js';

const ME = {
  issuer: 'https://id.example',
  claim: 'preferred_username',
  value: 'vincent',
  subject: 'sub-1',
};

const fresh = () => migrated(new Database(':memory:'));

describe('identities', () => {
  it('finds the account of a linked identity, and only for that exact one', () => {
    const database = fresh();
    linkIdentity(database, 1, ME);
    expect(linkedAccount(database, ME)).toEqual({ accountId: 1, subjectMatches: true });
    expect(linkedAccount(database, { ...ME, value: 'other' })).toBeUndefined();
    expect(linkedAccount(database, { ...ME, issuer: 'https://evil.example' })).toBeUndefined();
    expect(linkedAccount(database, { ...ME, claim: 'email' })).toBeUndefined();
  });

  it('keeps the previous link when the new identity belongs to another account', () => {
    const database = fresh();
    database.prepare("INSERT INTO accounts (id, created_at) VALUES (2, 'now')").run();
    linkIdentity(database, 2, { ...ME, value: 'taken' });
    linkIdentity(database, 1, ME);
    expect(() => {
      linkIdentity(database, 1, { ...ME, value: 'taken' });
    }).toThrow();
    // The failed link did not take the owner's own away.
    expect(identityOf(database, 1)).toMatchObject({ value: 'vincent' });
    expect(linkedAccount(database, ME)).toEqual({ accountId: 1, subjectMatches: true });
  });

  it('tells a name that now belongs to another subject', () => {
    const database = fresh();
    linkIdentity(database, 1, ME);
    expect(linkedAccount(database, { ...ME, subject: 'sub-2' })).toEqual({
      accountId: 1,
      subjectMatches: false,
    });
  });

  it('replaces the identity of the account when linking again', () => {
    const database = fresh();
    linkIdentity(database, 1, ME, new Date('2026-12-01T10:00:00Z'));
    linkIdentity(database, 1, { ...ME, value: 'new' }, new Date('2026-12-02T10:00:00Z'));
    expect(identityOf(database, 1)).toEqual({
      ...ME,
      value: 'new',
      linkedAt: '2026-12-02T10:00:00.000Z',
    });
    expect(linkedAccount(database, ME)).toBeUndefined();
  });

  it('unlinks', () => {
    const database = fresh();
    linkIdentity(database, 1, ME);
    unlinkIdentity(database, 1);
    expect(identityOf(database, 1)).toBeUndefined();
  });

  it('drops what no longer matches the issuer or the claim in force, and keeps the rest', () => {
    const database = fresh();
    linkIdentity(database, 1, ME);
    expect(dropStaleIdentities(database, { issuer: ME.issuer, claim: ME.claim })).toBe(0);
    expect(identityOf(database, 1)).toBeDefined();
    expect(dropStaleIdentities(database, { issuer: ME.issuer, claim: 'email' })).toBe(1);
    expect(identityOf(database, 1)).toBeUndefined();
  });

  describe('the sessions the link opened', () => {
    // An account at the provider that was taken over opens sessions of a week: cutting the link must end them.
    const sessions = (database: Database) => ({
      oidc: createSession(database, { accountId: 1, method: 'oidc' }),
      key: createSession(database, { accountId: 1, method: 'key' }),
    });
    const alive = (database: Database, token: string) => sessionOf(database, token) !== undefined;

    it('ends them when unlinking, and keeps the ones the key opened', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc, key } = sessions(database);
      unlinkIdentity(database, 1);
      expect(alive(database, oidc)).toBe(false);
      expect(alive(database, key)).toBe(true);
    });

    it('ends them when no provider is left to point at', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc, key } = sessions(database);
      unlinkAll(database);
      expect(alive(database, oidc)).toBe(false);
      expect(alive(database, key)).toBe(true);
    });

    it('ends them when the link no longer matches the issuer or the claim, and only then', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc, key } = sessions(database);
      dropStaleIdentities(database, { issuer: ME.issuer, claim: ME.claim });
      expect(alive(database, oidc)).toBe(true);
      dropStaleIdentities(database, { issuer: ME.issuer, claim: 'email' });
      expect(alive(database, oidc)).toBe(false);
      expect(alive(database, key)).toBe(true);
    });

    it('ends them when another identity is linked, sparing the session that linked it', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc, key } = sessions(database);
      const asker = createSession(database, { accountId: 1, method: 'oidc' });

      linkIdentity(database, 1, { ...ME, value: 'someone-else' }, new Date(), hash(asker));

      expect(alive(database, oidc)).toBe(false);
      expect(alive(database, asker)).toBe(true);
      expect(alive(database, key)).toBe(true);
    });

    it('ends them when the same name is now another identity at the provider', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc } = sessions(database);
      linkIdentity(database, 1, { ...ME, subject: 'sub-2' });
      expect(alive(database, oidc)).toBe(false);
    });

    it('keeps them when the same identity is linked again', () => {
      const database = fresh();
      linkIdentity(database, 1, ME);
      const { oidc } = sessions(database);
      linkIdentity(database, 1, ME);
      expect(alive(database, oidc)).toBe(true);
    });
  });
});
