import { Database } from '../src/index.js';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MemoryJournal,
  SqliteJournal,
  type Journal,
  type JournalEntry,
  type TransferJournalEntry,
} from '../src/index.js';
import { cleanup, makeDir } from './workspace.js';

afterEach(cleanup);

const entry = (
  id: string,
  batchId: string,
  extra: Partial<TransferJournalEntry> = {},
): TransferJournalEntry => ({
  kind: 'transfer',
  id,
  batchId,
  source: `/src/${id}.mkv`,
  destination: `/lib/${id}.mkv`,
  mode: 'copy',
  at: '2026-10-28T12:00:00.000Z',
  createdDirectories: [],
  ...extra,
});

function behavesLikeAJournal(name: string, make: () => Journal | Promise<Journal>) {
  describe(name, () => {
    it('is empty at first', async () => {
      const journal = await make();
      expect(journal.lastBatchId()).toBeNull();
      expect(journal.entriesOf('nope')).toEqual([]);
    });

    it('returns the entries of a batch in the order they were recorded, fields intact', async () => {
      const journal = await make();
      const first = entry('a', 'b1', {
        mode: 'move',
        createdDirectories: ['/lib/x', '/lib/x/y'],
        identity: { size: 1234, mtimeMs: 1793690000123.456 },
      });
      journal.record(first);
      journal.record(entry('b', 'b2'));
      journal.record(entry('c', 'b1', { mode: 'hardlink' }));

      expect(journal.entriesOf('b1').map((e) => e.id)).toEqual(['a', 'c']);
      expect(journal.entriesOf('b1')[0]).toEqual(first);
    });

    it('records generated and downloaded files, counted but with no mode', async () => {
      const journal = await make();
      const generated: JournalEntry = {
        kind: 'generated',
        id: 'g',
        batchId: 'b1',
        source: '',
        destination: '/lib/movie.nfo',
        at: '2026-10-28T12:00:00.000Z',
        createdDirectories: [],
      };
      const downloaded: JournalEntry = {
        ...generated,
        kind: 'downloaded',
        id: 'd',
        source: 'https://image.example/p.jpg',
        destination: '/lib/poster.jpg',
      };
      journal.record(entry('a', 'b1', { mode: 'move' }));
      journal.record(generated);
      journal.record(downloaded);
      journal.record({ ...generated, id: 'g2', batchId: 'only-nfo' });

      expect(journal.entriesOf('b1')).toEqual([
        entry('a', 'b1', { mode: 'move' }),
        generated,
        downloaded,
      ]);
      const [onlyNfo, b1] = [journal.batches()[0], journal.batches()[1]];
      expect(b1).toMatchObject({ batchId: 'b1', operations: 3, modes: ['move'] });
      expect(onlyNfo).toMatchObject({ batchId: 'only-nfo', operations: 1, modes: [] });
    });

    it('sums up one batch alone, as the list does', async () => {
      const journal = await make();
      expect(journal.batch('b1')).toBeUndefined();
      journal.record(entry('a', 'b1', { at: '2026-10-28T09:00:00.000Z' }));
      journal.record(entry('b', 'b2', { mode: 'move', at: '2026-10-28T10:00:00.000Z' }));
      journal.record(entry('c', 'b1', { mode: 'hardlink', at: '2026-10-28T09:05:00.000Z' }));
      journal.markUndone('b2');

      expect(journal.batch('b1')).toEqual({
        batchId: 'b1',
        at: '2026-10-28T09:00:00.000Z',
        operations: 2,
        modes: ['copy', 'hardlink'],
        undone: false,
        type: 'transfer',
        content: { transfers: 2, nfo: 0, images: 0, removed: 0 },
      });
      expect(journal.batch('b2')).toEqual(journal.batches().find((b) => b.batchId === 'b2'));
      expect(journal.batch('nope')).toBeUndefined();
    });

    it('lists batches, the most recent first, with their size, modes and state', async () => {
      const journal = await make();
      expect(journal.batches()).toEqual([]);
      journal.record(entry('a', 'b1', { at: '2026-10-28T09:00:00.000Z' }));
      journal.record(entry('b', 'b2', { mode: 'move', at: '2026-10-28T10:00:00.000Z' }));
      journal.record(entry('c', 'b1', { mode: 'hardlink', at: '2026-10-28T09:05:00.000Z' }));
      journal.record(entry('d', 'b1', { mode: 'hardlink', at: '2026-10-28T09:06:00.000Z' }));
      journal.markUndone('b2');

      const b1 = {
        batchId: 'b1',
        at: '2026-10-28T09:00:00.000Z',
        operations: 3,
        modes: ['copy', 'hardlink'],
        undone: false,
        type: 'transfer',
        content: { transfers: 3, nfo: 0, images: 0, removed: 0 },
      };
      const b2 = {
        batchId: 'b2',
        at: '2026-10-28T10:00:00.000Z',
        operations: 1,
        modes: ['move'],
        undone: true,
        type: 'transfer',
        content: { transfers: 1, nfo: 0, images: 0, removed: 0 },
      };
      // By when a batch started: b1 went on after b2 began, and is still the older one.
      expect(journal.batches()).toEqual([b2, b1]);
      expect(journal.batches(1)).toEqual([b2]);
      expect(journal.countBatches()).toBe(2);
    });

    it('tells what a batch mostly did, and filters on it, on the state and on the date', async () => {
      const journal = await make();
      const made = (id: string, batchId: string, kind: 'generated' | 'downloaded', at: string) =>
        ({
          kind,
          id,
          batchId,
          source: 'tmdb',
          destination: kind === 'generated' ? '/lib/movie.nfo' : '/lib/poster.jpg',
          at,
          createdDirectories: [],
        }) as const;
      const replaced = (id: string, batchId: string, file: string, at: string) =>
        ({
          kind: 'replaced',
          id,
          batchId,
          source: 'tmdb',
          destination: `/lib/${file}`,
          backup: `/cfg/replaced/${id}`,
          at,
          createdDirectories: [],
        }) as const;
      journal.record(entry('t', 'rename', { at: '2026-10-01T09:00:00.000Z' }));
      journal.record(made('g', 'rename', 'generated', '2026-10-01T09:00:01.000Z'));
      journal.record(made('g2', 'refresh', 'generated', '2026-10-02T09:00:00.000Z'));
      journal.record(made('d2', 'refresh', 'downloaded', '2026-10-02T09:00:01.000Z'));
      journal.record(replaced('r', 'collection', 'movie.nfo', '2026-10-03T09:00:00.000Z'));
      journal.record(replaced('r2', 'collection', 'poster.jpg', '2026-10-03T09:00:01.000Z'));
      journal.record(replaced('r3', 'artwork', 'fanart.jpg', '2026-10-04T09:00:00.000Z'));
      journal.record({
        kind: 'removed',
        id: 'x',
        batchId: 'tidy',
        source: '/lib/old/movie.nfo',
        destination: '/cfg/replaced/x',
        backup: '/cfg/replaced/x',
        at: '2026-10-05T09:00:00.000Z',
        createdDirectories: [],
      });
      journal.markUndone('refresh');

      const typeOf = (id: string) => journal.batch(id)?.type;
      expect(['rename', 'refresh', 'collection', 'artwork', 'tidy'].map(typeOf)).toEqual([
        'transfer',
        'metadata',
        'nfo',
        'images',
        'tidy',
      ]);
      expect(journal.batch('rename')?.content).toEqual({
        transfers: 1,
        nfo: 1,
        images: 0,
        removed: 0,
      });
      expect(journal.batch('collection')?.content).toEqual({
        transfers: 0,
        nfo: 1,
        images: 1,
        removed: 0,
      });

      const ids = (filter: Parameters<Journal['batches']>[1]) =>
        journal.batches(undefined, filter).map((batch) => batch.batchId);
      expect(ids({ type: 'nfo' })).toEqual(['collection']);
      expect(ids({ undone: true })).toEqual(['refresh']);
      expect(ids({ undone: false })).toEqual(['tidy', 'artwork', 'collection', 'rename']);
      // The start is included, the end is not.
      expect(ids({ since: '2026-10-02T09:00:00.000Z', until: '2026-10-04T09:00:00.000Z' })).toEqual(
        ['collection', 'refresh'],
      );
      expect(journal.batches(1, { undone: false }).map((batch) => batch.batchId)).toEqual(['tidy']);
      expect(journal.countBatches({ undone: false })).toBe(4);
      expect(journal.countBatches({ type: 'tidy', undone: true })).toBe(0);
      expect(journal.countBatches()).toBe(5);
    });

    it('reports the batch of the most recent entry as the last one', async () => {
      const journal = await make();
      journal.record(entry('a', 'b1'));
      journal.record(entry('b', 'b2'));
      expect(journal.lastBatchId()).toBe('b2');
    });

    it('falls back to the previous batch once the last is undone', async () => {
      const journal = await make();
      journal.record(entry('a', 'b1'));
      journal.record(entry('b', 'b2'));
      journal.markUndone('b2');
      expect(journal.lastBatchId()).toBe('b1');
      journal.markUndone('b1');
      expect(journal.lastBatchId()).toBeNull();
      expect(journal.entriesOf('b2')).toHaveLength(1); // history is kept
    });

    it('tells an undone batch from a pending or unknown one', async () => {
      const journal = await make();
      journal.record(entry('a', 'b1'));
      journal.record(entry('b', 'b1'));
      journal.record(entry('c', 'b2'));
      expect(journal.isUndone('b1')).toBe(false);
      journal.markUndone('b1');
      expect(journal.isUndone('b1')).toBe(true);
      expect(journal.isUndone('b2')).toBe(false);
      expect(journal.isUndone('ghost')).toBe(false);
      expect(journal.lastBatchId()).toBe('b2');
    });

    it('marks some entries of a batch undone, keeping the batch pending', async () => {
      const journal = await make();
      journal.record(entry('a', 'b1'));
      journal.record(entry('b', 'b1'));
      journal.markUndone('b1', ['b']);
      expect([...journal.undoneEntryIds('b1')]).toEqual(['b']);
      expect(journal.isUndone('b1')).toBe(false);
      expect(journal.lastBatchId()).toBe('b1');
      journal.markUndone('b1', []);
      expect([...journal.undoneEntryIds('b1')]).toEqual(['b']);
      journal.markUndone('b1');
      expect(journal.isUndone('b1')).toBe(true);
    });

    it('ignores an unknown batch when marking undone', async () => {
      const journal = await make();
      journal.record(entry('a', 'b1'));
      journal.markUndone('ghost');
      expect(journal.lastBatchId()).toBe('b1');
    });
  });
}

behavesLikeAJournal('MemoryJournal', () => new MemoryJournal());
behavesLikeAJournal('SqliteJournal', () => new SqliteJournal(new Database(':memory:')));

describe('SqliteJournal storage', () => {
  it('survives reopening the database file', async () => {
    const file = join(await makeDir(), 'kinoshelf.sqlite');
    const first = new Database(file);
    new SqliteJournal(first).record(entry('a', 'b1', { createdDirectories: ['/lib/x'] }));
    first.close();

    const reopened = new Database(file);
    const journal = new SqliteJournal(reopened);
    expect(journal.lastBatchId()).toBe('b1');
    expect(journal.entriesOf('b1')[0]?.createdDirectories).toEqual(['/lib/x']);
    reopened.close();
  });

  it('applies each migration once and keeps its data across openings', () => {
    const sqlite = new Database(':memory:');
    new SqliteJournal(sqlite).record(entry('a', 'b1'));
    new SqliteJournal(sqlite); // opening again must not fail nor wipe anything

    const applied = sqlite.prepare('SELECT name FROM schema_migrations').all();
    expect(applied).toEqual([{ name: 'core:001-initial' }]);
    expect(new SqliteJournal(sqlite).lastBatchId()).toBe('b1');
  });

  it('skips a migration another process applied between its first look and its turn', async () => {
    const file = join(await makeDir(), 'shared.sqlite');
    const other = new Database(file);
    // This one read `schema_migrations` before the other applied anything: its first look is stale.
    class Stale extends Database {
      #stale = true;
      override prepare<P extends unknown[] = unknown[], R = unknown>(sql: string) {
        const statement = super.prepare<P, R>(sql);
        if (this.#stale && sql.startsWith('SELECT name FROM schema_migrations')) {
          this.#stale = false;
          return new Proxy(statement, {
            get: (target, key): unknown =>
              key === 'all' ? () => [] : Reflect.get(target, key, target),
          });
        }
        return statement;
      }
    }
    const late = new Stale(file);
    late.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)',
    );
    new SqliteJournal(other);

    expect(() => new SqliteJournal(late)).not.toThrow();
    expect(late.prepare('SELECT name FROM schema_migrations').all()).toEqual([
      { name: 'core:001-initial' },
    ]);
    other.close();
    late.close();
  });

  it('shares a database with other tables and other modules migrations', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec('CREATE TABLE tmdb_http_cache (key TEXT)');
    sqlite.pragma('user_version = 7');
    const journal = new SqliteJournal(sqlite);
    journal.record(entry('a', 'b1'));
    expect(journal.lastBatchId()).toBe('b1');
    expect(sqlite.pragma('user_version', { simple: true })).toBe(7);
  });

  it('refuses a duplicate entry id', () => {
    const journal = new SqliteJournal(new Database(':memory:'));
    journal.record(entry('a', 'b1'));
    expect(() => {
      journal.record(entry('a', 'b2'));
    }).toThrow();
  });
});
