import { describe, expect, it } from 'vitest';
import { applyMigrations, Database } from '@kinoshelf/core';
import { migrated, SERVER_MIGRATIONS } from '../src/database.js';

describe('server schema', () => {
  it('is created once and left alone by a second opening', () => {
    const database = new Database(':memory:');
    migrated(database);
    database
      .prepare("INSERT INTO jobs (id, path, status, created_at) VALUES ('j1', '/a', 'done', 'now')")
      .run();

    migrated(database);

    expect(database.prepare('SELECT name FROM schema_migrations').all()).toEqual([
      { name: 'server:001-initial' },
      { name: 'server:002-collection-tmdb-images' },
      { name: 'server:003-unreadable-videos' },
      { name: 'server:004-duplicate-arrivals' },
      { name: 'server:005-skipped-videos' },
      { name: 'server:006-accounts' },
      { name: 'server:007-episode-acks' },
    ]);
    expect(database.prepare('SELECT path, apply FROM jobs').get()).toEqual({
      path: '/a',
      apply: 0,
    });
  });

  it('keeps one row per file of a library', () => {
    const database = migrated(new Database(':memory:'));
    const item = database.prepare(
      "INSERT INTO library_items (library_id, path, state, scanned_at) VALUES (?, ?, 'ok', 'now')",
    );
    item.run('films', '/f/a.mkv');
    expect(() => item.run('shows', '/f/a.mkv')).not.toThrow();
    expect(() => item.run('films', '/f/a.mkv')).toThrow(/UNIQUE/);
  });

  it('gives the sessions of an older base the owner account', () => {
    const database = new Database(':memory:');
    applyMigrations(database, SERVER_MIGRATIONS.slice(0, 5));
    database
      .prepare("INSERT INTO sessions (hash, created_at, expires_at) VALUES ('h', 'now', 'later')")
      .run();

    migrated(database);

    expect(database.prepare('SELECT account_id, method FROM sessions').get()).toEqual({
      account_id: 1,
      method: 'key',
    });
    expect(database.prepare('SELECT id FROM accounts').all()).toEqual([{ id: 1 }]);
  });

  it('makes the owner account on a new base too, and holds one identity per account', () => {
    const database = migrated(new Database(':memory:'));
    expect(database.prepare('SELECT id FROM accounts').all()).toEqual([{ id: 1 }]);
    const link = database.prepare(
      "INSERT INTO account_identities (account_id, issuer, claim, value, subject, linked_at) VALUES (1, ?, 'c', ?, 's', 'now')",
    );
    link.run('https://a', 'x');
    expect(() => link.run('https://a', 'y')).toThrow(/UNIQUE/);
  });
});
