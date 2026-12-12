import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { itemId } from '../src/library-items.js';
import { LogStore } from '../src/logs.js';
import { cleanup, fakeProvider, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

/** What TMDB was asked for the details of a work: a file that is gone must cost none. */
let detailReads = 0;
/** The works TMDB cannot give the details of (its id), as when it is down for them. */
const unreadable = new Set<number>();

async function scanned() {
  const root = await makeDir();
  const dune = await put(join(root, 'Dune.2021.mkv'), 'dune');
  detailReads = 0;
  unreadable.clear();
  const logs = new LogStore();
  const h = await harness({
    logs,
    createProvider: () => ({
      ...fakeProvider,
      getMovieDetails: (id) => {
        detailReads += 1;
        if (unreadable.has(id.id)) {
          return Promise.reject(new Error('tmdb is down for this one'));
        }
        return fakeProvider.getMovieDetails(id);
      },
    }),
    config: {
      libraries: [
        {
          id: 'films',
          name: 'Films',
          source: root,
          type: 'movie',
          naming: 'no-id',
          metadata: 'nfo',
        },
      ],
    },
  });
  await h.request('POST', '/api/libraries/films/scan');
  await h.app.jobs.idle();
  return { h, root, dune, logs };
}

interface Report {
  items: { results: { type: string; role?: string; source: string; destination: string }[] }[];
  skipped: string[];
}
const destinations = (report: Report) =>
  report.items.flatMap((i) => i.results.map((r) => r.destination)).sort();

describe('Organize and Complete plan again at the click', () => {
  it('previews a subtitle that arrived after the scan, and the run moves it', async () => {
    const { h, root, dune } = await scanned();
    // Another tool (Bazarr…) adds it after the scan: the scan's plan does not know it.
    await put(join(root, 'Dune.2021.fr.srt'), 'sub');

    const preview = await h.select('films', { items: [itemId(dune)], dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect(destinations(preview.json<Report>())).toContain(
      join(root, 'Dune (2021)', 'Dune (2021).fr.srt'),
    );

    const run = await h.select('films', { items: [itemId(dune)] });
    expect(run.statusCode).toBe(202);
    await h.app.jobs.idle();
    expect(await readdir(join(root, 'Dune (2021)'))).toContain('Dune (2021).fr.srt');
  });

  it('leaves out a file that is gone, instead of planning a move from nothing', async () => {
    const { h, dune } = await scanned();
    // The row still says it is there: only the disk knows.
    await rm(dune);
    const before = detailReads;
    const gone = await h.select('films', { items: [itemId(dune)], dryRun: true });
    expect(gone.statusCode).toBe(409);
    expect(gone.json()).toEqual({ error: { code: 'library.nothing-to-do' } });
    expect(detailReads).toBe(before);
  });

  it('leaves out a file another tool moved, plans the others, and finds it again after a scan', async () => {
    const { h, root, dune } = await scanned();
    const alien = await put(join(root, 'Alien.1979.mkv'), 'alien');
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    const there = join(root, 'Elsewhere', 'Dune.2021.mkv');
    await mkdir(join(root, 'Elsewhere'));
    await rename(dune, there);

    // The row still says the old place: the film is left out, never planned from nothing.
    const mixed = await h.select('films', {
      items: [itemId(dune), itemId(alien)],
      dryRun: true,
    });
    expect(mixed.statusCode).toBe(200);
    const report = mixed.json<Report>();
    expect(report.skipped).toEqual([itemId(dune)]);
    expect(report.items.flatMap((i) => i.results.map((r) => r.source))).toEqual(
      expect.not.arrayContaining([dune]),
    );
    const alone = await h.select('films', { items: [itemId(dune)], dryRun: true });
    expect(alone.json()).toEqual({ error: { code: 'library.nothing-to-do' } });
    expect(await readdir(root)).not.toContain('Dune (2021)');

    // A scan sees it where it is now, and the preview plans from there.
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    const found = await h.select('films', { items: [itemId(there)], dryRun: true });
    expect(found.statusCode).toBe(200);
    expect(found.json<Report>().items.flatMap((i) => i.results.map((r) => r.source))).toContain(
      there,
    );
  });

  it('names a version from where the file is now, not from where the scan saw it', async () => {
    const { h, root, dune } = await scanned();
    const first = await h.select('films', {
      items: [itemId(dune)],
      version: true,
      screenSize: '1080p',
    });
    expect(first.statusCode).toBe(202);
    await h.app.jobs.idle();
    const renamed = join(root, 'Dune (2021)', 'Dune (2021) - 1080p.mkv');
    expect(await readdir(join(root, 'Dune (2021)'))).toContain('Dune (2021) - 1080p.mkv');

    // The stored entry still says `Dune.2021.mkv`, which is gone: the row knows the new name.
    const again = await h.select('films', {
      items: [itemId(renamed)],
      version: true,
      screenSize: '2160p',
      dryRun: true,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json<Report>().items.flatMap((i) => i.results.map((r) => r.source))).toContain(
      renamed,
    );
  });

  it('asks nothing of the provider for the version of a file that is gone', async () => {
    const { h, dune } = await scanned();
    await rm(dune);
    const before = detailReads;
    const gone = await h.select('films', {
      items: [itemId(dune)],
      version: true,
      screenSize: '1080p',
      dryRun: true,
    });
    expect(gone.statusCode).toBe(409);
    expect(gone.json()).toEqual({ error: { code: 'library.nothing-to-do' } });
    expect(detailReads).toBe(before);
  });

  it('plans the other works when the provider cannot give one, and says so when none can', async () => {
    const { h, root, dune, logs } = await scanned();
    const alien = await put(join(root, 'Alien.1979.mkv'), 'alien');
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    const items = [itemId(dune), itemId(alien)];

    unreadable.add(348);
    const some = await h.select('films', { items, dryRun: true });
    expect(some.statusCode).toBe(200);
    const report = some.json<Report>();
    expect(report.skipped).toEqual([itemId(alien)]);
    expect(destinations(report)).toContain(join(root, 'Dune (2021)', 'Dune (2021).mkv'));
    expect(
      logs.page({ component: 'scan', q: 'Planning a work again failed', limit: 10 }).entries,
    ).toHaveLength(1);

    // Nothing planned because the provider failed is not "nothing to do": the cause is what is said.
    unreadable.add(438631);
    const none = await h.select('films', { items, dryRun: true });
    expect(none.statusCode).toBe(409);
    expect(none.json()).not.toEqual({ error: { code: 'library.nothing-to-do' } });
  });

  it('answers 202 with a task that `GET` follows, and keeps what it came to', async () => {
    const { h, dune } = await scanned();
    const url = '/api/libraries/films/execute';
    const started = await h.request('POST', url, { items: [itemId(dune)], dryRun: true });
    expect(started.statusCode).toBe(202);
    expect(started.json<{ status: string; dryRun: boolean }>()).toMatchObject({
      status: 'running',
      dryRun: true,
    });
    type Followed = {
      task: { status: string; report: { dryRun: boolean } | null; skipped: string[] };
    };
    let { task } = (await h.request('GET', url)).json<Followed>();
    while (task.status === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 5));
      ({ task } = (await h.request('GET', url)).json<Followed>());
    }
    expect(task).toMatchObject({ status: 'done', report: { dryRun: true }, skipped: [] });
  });

  it('refuses a second task of a library while one runs', async () => {
    const { h, dune } = await scanned();
    const url = '/api/libraries/films/execute';
    await h.request('POST', url, { items: [itemId(dune)], dryRun: true });
    const second = await h.request('POST', url, { items: [itemId(dune)], dryRun: true });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: { code: 'library.plan-in-progress' } });
  });
});
