import { describe, expect, it } from 'vitest';
import { Database } from '@kinoshelf/core';
import { migrated } from '../src/database.js';
import {
  dropStaleIdentities,
  identityOf,
  linkedAccount,
  linkIdentity,
  unlinkIdentity,
} from '../src/identities.js';

const ME = { issuer: 'https://id.example', claim: 'preferred_username', value: 'vincent' };

const fresh = () => migrated(new Database(':memory:'));

describe('identities', () => {
  it('finds the account of a linked identity, and only for that exact one', () => {
    const database = fresh();
    linkIdentity(database, 1, ME);
    expect(linkedAccount(database, ME)).toBe(1);
    expect(linkedAccount(database, { ...ME, value: 'other' })).toBeUndefined();
    expect(linkedAccount(database, { ...ME, issuer: 'https://evil.example' })).toBeUndefined();
    expect(linkedAccount(database, { ...ME, claim: 'email' })).toBeUndefined();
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
});
