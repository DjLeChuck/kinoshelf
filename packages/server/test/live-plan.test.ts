import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { itemId } from '../src/library-items.js';
import { cleanup, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

async function scanned() {
  const root = await makeDir();
  const dune = await put(join(root, 'Dune.2021.mkv'), 'dune');
  const h = await harness({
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
  return { h, root, dune };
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
    const gone = await h.select('films', { items: [itemId(dune)], dryRun: true });
    expect(gone.statusCode).toBe(409);
    expect(gone.json()).toEqual({ error: { code: 'library.nothing-to-do' } });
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
