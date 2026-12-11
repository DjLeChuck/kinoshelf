import { join } from 'node:path';
import { Database, buildProfile } from '@kinoshelf/core';
import type { OperationResult } from '@kinoshelf/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrated } from '../src/database.js';
import { EntryStore, type Entry } from '../src/entries.js';
import type { JobStore } from '../src/jobs.js';
import {
  LibraryItemStore,
  LibrarySnapshot,
  WRITE_LOT,
  type LibraryItem,
  type RowChange,
} from '../src/library-items.js';
import { cleanup, harness, jobEntries, makeDir, put } from './harness.js';

afterEach(() => {
  vi.restoreAllMocks();
  return cleanup();
});

// The rule these tests hold (AGENTS.md, "Activity"): work done per file never loops over a single
// SQLite write. A commit is an `fsync` and the driver is synchronous, so a loop of `put` over a few
// hundred files held the whole server (measured: 1 s for 250 rows on an SSD, more on a NAS pool).
// Counting the regroupings is how it is held: each one is a commit's worth of work and a pass over
// the library's rows.

const film = (index: number, extra: Partial<LibraryItem> = {}): LibraryItem => ({
  libraryId: 'films',
  path: `/films/Film ${String(index)}.mkv`,
  kind: 'movie',
  tmdbId: 1000 + index,
  title: `Film ${String(index)}`,
  year: 2000,
  season: null,
  episode: null,
  episodeEnd: null,
  state: 'rename',
  nfo: false,
  poster: false,
  fanart: false,
  logo: false,
  thumb: null,
  entryId: null,
  scanJobId: null,
  scannedAt: '2026-12-08T00:00:00.000Z',
  unavailable: [],
  picture: null,
  ...extra,
});

const regroupings = () =>
  vi.spyOn(LibraryItemStore.prototype as unknown as { regroup: () => void }, 'regroup');

describe('writing many rows', () => {
  it('writes a lot at once: one regrouping for 200 rows, not one per row', async () => {
    const store = new LibraryItemStore(migrated(new Database(':memory:')));
    store.replace(
      'films',
      Array.from({ length: 250 }, (_, i) => film(i)),
    );
    const spy = regroupings();
    const changes: RowChange[] = Array.from({ length: 250 }, (_, i) => ({
      libraryId: 'films',
      path: film(i).path,
      item: film(i, { state: 'ok', nfo: true }),
    }));
    const lots: number[] = [];
    await store.apply(changes, (written) => lots.push(written));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(lots).toEqual([WRITE_LOT, 250]);
    expect(store.all('films').filter((row) => row.state === 'ok')).toHaveLength(250);
  });

  it('moves a row and keeps what was probed of the file', async () => {
    const store = new LibraryItemStore(migrated(new Database(':memory:')));
    store.replace('films', [film(1)]);
    store.setProbe('films', film(1).path, {
      video: 'HEVC',
      audio: 'EAC3',
      hdr: null,
      audioLanguages: [],
      subtitleLanguages: [],
      picture: '1080p',
      size: 10,
      mtime: 20,
      unreadable: null,
    });
    const to = '/films/Film 1 (2000)/Film 1 (2000).mkv';
    await store.apply([
      {
        libraryId: 'films',
        path: to,
        from: film(1).path,
        item: film(1, { path: to, state: 'ok' }),
      },
    ]);
    expect(store.get('films', film(1).path)).toBeUndefined();
    expect(store.get('films', to)).toMatchObject({ state: 'ok' });
    expect(store.probeOf('films', to)).toMatchObject({ video: 'HEVC', size: 10 });
  });
});

describe('the end of a transfer in an organized library', () => {
  it('writes each film once, in two regroupings for 250 films', async () => {
    const store = new LibraryItemStore(migrated(new Database(':memory:')));
    const changed = vi.fn();
    const profile = { naming: 'no-id', metadata: 'nfo' } as const;
    const snapshot = new LibrarySnapshot({
      config: () => ({
        libraries: [{ id: 'films', name: 'Films', source: '/films', type: 'movie', ...profile }],
      }),
      jobs: {
        get: () => ({ id: 'job', libraryId: 'films', path: '/films', rescan: false }),
        settings: () => ({ profile }),
      } as unknown as JobStore,
      entries: {} as unknown as EntryStore,
      store,
      changed,
    });
    const built = buildProfile(profile);
    expect(built).toBeDefined();
    const FILMS = 250;
    store.replace(
      'films',
      Array.from({ length: FILMS }, (_, i) => film(i)),
    );
    const done = Array.from({ length: FILMS }, (_, i) => {
      const folder = `/films/Film ${String(i)} (2000)`;
      const names = [
        { type: 'transfer', role: 'main', destination: `${folder}/Film ${String(i)} (2000).mkv` },
        { type: 'write-file', destination: `${folder}/movie.nfo` },
        { type: 'write-file', destination: `${folder}/Film ${String(i)} (2000).nfo` },
        { type: 'download', destination: `${folder}/poster.jpg` },
        { type: 'download', destination: `${folder}/fanart.jpg` },
        { type: 'download', destination: `${folder}/clearlogo.png` },
      ];
      return {
        entry: { id: `e${String(i)}`, path: film(i).path } as Entry,
        results: names.map((operation) => ({
          operation,
          status: 'done',
        })) as unknown as OperationResult[],
      };
    });
    const spy = regroupings();
    const written: number[] = [];
    await snapshot.transferred('job', done, (n) => written.push(n));

    // Two lots of at most 200 rows: 250 films with six files each are 250 writes, not 1 500.
    expect(spy).toHaveBeenCalledTimes(2);
    expect(written).toEqual([WRITE_LOT, FILMS]);
    // The library is told once, when everything is written.
    expect(changed).toHaveBeenCalledTimes(1);
    const rows = store.all('films');
    expect(rows).toHaveLength(FILMS);
    expect(rows.every((row) => row.state === 'ok' && row.nfo && row.poster)).toBe(true);
    expect(rows[0]?.path).toBe('/films/Film 0 (2000)/Film 0 (2000).mkv');
  });
});

describe('validating a release in an organized library', () => {
  it('stores the choice of 40 episodes in one write and one regrouping', async () => {
    const root = await makeDir();
    const EPISODES = 40;
    for (let i = 1; i <= EPISODES; i++) {
      await put(join(root, 'Pack', `Zorp.S01E${String(i).padStart(2, '0')}.mkv`));
    }
    const h = await harness({
      config: { libraries: [{ id: 'shows', name: 'Shows', source: root, type: 'series' }] },
    });
    const scan = await h.request('POST', '/api/libraries/shows/scan');
    await h.app.jobs.idle();
    const entries = jobEntries<{ id: string; path: string }>(h, scan.json<{ id: string }>().id);
    expect(entries).toHaveLength(EPISODES);
    const first = entries.find((entry) => entry.path.endsWith('S01E01.mkv'));

    const setMatches = vi.spyOn(EntryStore.prototype, 'setMatches');
    const regroup = regroupings();
    const setDuplicates = vi.spyOn(EntryStore.prototype, 'setDuplicates');
    const answer = await h.match(first?.id ?? '', {
      kind: 'series',
      id: { provider: 'tmdb', id: 77 },
      title: 'Zorp',
      year: 2010,
    });

    expect(answer.statusCode).toBe(200);
    expect(answer.json<{ followers: string[] }>().followers).toHaveLength(EPISODES - 1);
    expect(setMatches).toHaveBeenCalledTimes(1);
    expect(setMatches.mock.calls[0]?.[0]).toHaveLength(EPISODES);
    expect(setDuplicates).toHaveBeenCalledTimes(1);
    expect(regroup).toHaveBeenCalledTimes(1);
  });
});

describe('the server stays reachable while the library is written', () => {
  /** The longest time the loop went without running a timer-like turn while `work` ran. */
  async function longestStall(work: () => Promise<void>): Promise<number> {
    let longest = 0;
    let last = performance.now();
    let running = true;
    const tick = (): void => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (running) {
        setImmediate(tick);
      }
    };
    setImmediate(tick);
    await work();
    running = false;
    await new Promise<void>((resolve) => setImmediate(resolve));
    return longest;
  }

  /** A library of 3 000 films on a file, and the end of the transfer of 250 of them: the stall it makes. */
  async function stallOfATransfer(): Promise<number> {
    // A file, not memory: the cost that froze the page is the commit, which a memory base never pays.
    const directory = await makeDir();
    const store = new LibraryItemStore(migrated(new Database(join(directory, 'stall.sqlite'))));
    const profile = { naming: 'no-id', metadata: 'nfo' } as const;
    const snapshot = new LibrarySnapshot({
      config: () => ({
        libraries: [{ id: 'films', name: 'Films', source: '/films', type: 'movie', ...profile }],
      }),
      jobs: {
        get: () => ({ id: 'job', libraryId: 'films', path: '/films', rescan: false }),
        settings: () => ({ profile }),
      } as unknown as JobStore,
      entries: {} as unknown as EntryStore,
      store,
    });
    store.replace(
      'films',
      Array.from({ length: 3000 }, (_, i) => film(i)),
    );
    const done = Array.from({ length: 250 }, (_, i) => {
      const folder = `/films/Film ${String(i)} (2000)`;
      const names = [
        { type: 'transfer', role: 'main', destination: `${folder}/Film ${String(i)} (2000).mkv` },
        { type: 'write-file', destination: `${folder}/movie.nfo` },
        { type: 'download', destination: `${folder}/poster.jpg` },
        { type: 'download', destination: `${folder}/fanart.jpg` },
        { type: 'download', destination: `${folder}/clearlogo.png` },
      ];
      return {
        entry: { id: `e${String(i)}`, path: film(i).path } as Entry,
        results: names.map((operation) => ({
          operation,
          status: 'done',
        })) as unknown as OperationResult[],
      };
    });
    return longestStall(() => snapshot.transferred('job', done));
  }

  it('never holds the loop for 100 ms at the end of a transfer of 250 films in a library of 3 000', async () => {
    // The best of three, each on a fresh library: a busy machine (the whole suite runs in parallel)
    // stretches any one pass, while a loop that is really held shows in every one of them.
    const stalls: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      stalls.push(await stallOfATransfer());
    }
    expect(Math.min(...stalls)).toBeLessThan(100);
  });
});
