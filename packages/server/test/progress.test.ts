import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type SearchQuery } from '@kinoshelf/core';
import { NOTIFY_INTERVAL_MS, ProgressTracker } from '../src/progress.js';
import { cleanup, fakeProvider, harness, makeDir, put } from './harness.js';

afterEach(() => {
  vi.useRealTimers();
  return cleanup();
});

describe('ProgressTracker', () => {
  it('follows an analysis through its phases, then forgets it', () => {
    const tracker = new ProgressTracker(() => undefined);
    expect(tracker.of('j')).toBeUndefined();
    tracker.start('j');
    tracker.found('j', 12);
    expect(tracker.of('j')).toMatchObject({ phase: 'discover', found: 12, total: 12, done: 0 });
    tracker.discovered('j', 12);
    expect(tracker.of('j')).toMatchObject({ phase: 'read', done: 0, total: 12 });
    tracker.parsed('j', 7, 12);
    expect(tracker.of('j')).toMatchObject({ phase: 'read', done: 7, total: 12 });
    tracker.identifying('j');
    expect(tracker.of('j')).toMatchObject({ phase: 'identify', done: 0, total: 12 });
    tracker.identified('j', 5, 12, 'a/b.mkv');
    expect(tracker.of('j')).toMatchObject({
      phase: 'identify',
      done: 5,
      total: 12,
      current: 'a/b.mkv',
    });
    tracker.planning('j');
    expect(tracker.of('j')).toMatchObject({ phase: 'plan', done: 5 });
    tracker.finish('j');
    expect(tracker.of('j')).toBeUndefined();
    // A late report of a finished job is ignored, not resurrected.
    tracker.identified('j', 6, 12, 'c.mkv');
    expect(tracker.of('j')).toBeUndefined();
  });

  it('follows a transfer file by file, then forgets it', () => {
    const tracker = new ProgressTracker(() => undefined);
    expect(tracker.runningTransfer()).toBeUndefined();
    tracker.startTransfer('e', 40);
    expect(tracker.transferOf('e')).toEqual({
      phase: 'files',
      done: 0,
      total: 40,
      current: null,
    });
    tracker.transferred('e', 12, 'a/b.mkv');
    expect(tracker.runningTransfer()).toEqual({
      phase: 'files',
      done: 12,
      total: 40,
      current: 'a/b.mkv',
    });
    // The files are settled: the library's rows are being written, with a count of their own.
    tracker.writing('e', 200, 245);
    expect(tracker.transferOf('e')).toEqual({
      phase: 'library',
      done: 200,
      total: 245,
      current: null,
    });
    tracker.finishTransfer('e');
    expect(tracker.transferOf('e')).toBeUndefined();
    // A late report of a finished transfer is ignored, not resurrected.
    tracker.transferred('e', 13, 'c.mkv');
    expect(tracker.transferOf('e')).toBeUndefined();
  });

  it('counts the seconds since anything moved, by its own clock', () => {
    let now = 1_000_000;
    const tracker = new ProgressTracker(
      () => undefined,
      () => now,
    );
    tracker.start('j');
    now += 4500;
    expect(tracker.of('j')?.idleSeconds).toBe(4);
    tracker.identified('j', 1, 2, 'x.mkv');
    expect(tracker.of('j')?.idleSeconds).toBe(0);
  });

  it('adds up the scopes of a burst, and says everything when one of them has none', () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const tracker = new ProgressTracker(notify, () => Date.now());
    tracker.start('a');
    expect(notify).toHaveBeenLastCalledWith({ jobIds: ['a'] });
    tracker.start('b');
    tracker.found('a', 3);
    tracker.announce({ entryIds: ['e'] });
    vi.advanceTimersByTime(NOTIFY_INTERVAL_MS);
    expect(notify).toHaveBeenLastCalledWith({ jobIds: ['b', 'a'], entryIds: ['e'] });
    tracker.found('a', 4);
    tracker.announce();
    vi.advanceTimersByTime(NOTIFY_INTERVAL_MS);
    expect(notify).toHaveBeenLastCalledWith(undefined);
  });

  it('tells a scope that only names libraries or arrival folders, which a page waits for', () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const tracker = new ProgressTracker(notify, () => Date.now());
    tracker.start('a');
    vi.advanceTimersByTime(NOTIFY_INTERVAL_MS);
    notify.mockClear();

    // At once (the interval is over), then inside the interval of the one before.
    tracker.announce({ libraryIds: ['films'] });
    expect(notify).toHaveBeenLastCalledWith({ libraryIds: ['films'] });
    tracker.announce({ libraryIds: ['series'], folderIds: ['inbox'] });
    tracker.announce({ libraryIds: ['films'] });
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(NOTIFY_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({
      libraryIds: ['series', 'films'],
      folderIds: ['inbox'],
    });
  });

  it('tells the clients at once, then at most twice a second', () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const tracker = new ProgressTracker(notify, () => Date.now());
    tracker.start('j');
    expect(notify).toHaveBeenCalledTimes(1);
    for (let done = 1; done <= 100; done++) {
      tracker.identified('j', done, 100, 'x.mkv');
    }
    // A burst is one announcement, sent when the interval is over: the last state is what counts.
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(NOTIFY_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10 * NOTIFY_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('ProgressTracker, timers', () => {
  it('never tells "everything" for a timer that found nothing left to say', () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const tracker = new ProgressTracker(notify, () => Date.now());
    tracker.start('j');
    // Inside the interval: a timer is planned for the end of it.
    vi.advanceTimersByTime(100);
    tracker.found('j', 1);
    // The interval ends by the clock before the timer fires: this change is told at once.
    vi.setSystemTime(Date.now() + NOTIFY_INTERVAL_MS);
    tracker.found('j', 2);
    vi.advanceTimersByTime(10 * NOTIFY_INTERVAL_MS);
    expect(notify.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      { jobIds: ['j'] },
      { jobIds: ['j'] },
    ]);
  });
});

describe('the progress of a scan, over the API', () => {
  it('shows where a running analysis is, in the job and in the library, and nothing after', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const configDir = await makeDir();
    await put(join(configDir, 'config.yaml'), '');
    const h = await harness({
      configDir,
      config: await loadConfig(configDir),
      // Nothing is matched until the test says so.
      createProvider: () => ({
        ...fakeProvider,
        searchMovies: async (query: SearchQuery) => {
          await gate;
          return fakeProvider.searchMovies(query);
        },
      }),
    });
    const root = await makeDir();
    await put(join(root, 'Dune.2021.mkv'));
    await put(join(root, 'Alien.1979.mkv'));
    await h.request('POST', '/api/libraries', { name: 'Films', source: root, type: 'movie' });
    // The scan a library gets when it is made, held at the search by the gate.
    const jobId = (await h.request('GET', '/api/libraries')).json<
      { lastScan: { jobId: string } }[]
    >()[0]?.lastScan.jobId as string;

    type Job = {
      status: string;
      progress: { phase: string; found: number; done: number; total: number } | null;
    };
    const read = async (): Promise<Job> =>
      (await h.request('GET', `/api/jobs/${jobId}`)).json<Job>();
    try {
      await vi.waitFor(async () => {
        expect((await read()).progress).toMatchObject({
          phase: 'identify',
          done: 0,
          total: 2,
          found: 2,
        });
      });
      const library = (await h.request('GET', '/api/libraries/films/items')).json<{
        scan: { jobId: string; progress: { phase: string } | null } | null;
      }>();
      expect(library.scan).toMatchObject({ jobId, progress: { phase: 'identify' } });
    } finally {
      release();
    }
    await h.app.jobs.idle();
    expect(await read()).toMatchObject({ status: 'done', progress: null });
  });
});
