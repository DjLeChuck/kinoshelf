import { ExecutionStore } from '../src/executions.js';
import { MAX_HISTORY_OFFSET } from '../src/schemas.js';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteJournal } from '@kinoshelf/core';
import { cleanup, harness, batchOf, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

interface BatchBody {
  id: string;
  at: string;
  status: 'done' | 'undone' | 'failed';
  operations: number;
  modes: string[];
  failed: number;
  origin: { jobId: string; path: string } | null;
  error: { code: string } | null;
  items?: {
    source: string;
    destination: string | null;
    mode: string;
    status: string;
    error: { code: string } | null;
  }[];
}

/** Analyzes a folder holding `Dune.2021.mkv` and executes its plan; returns the batch id. */
async function run(
  h: Harness,
  /** Runs between the analysis and the transfer, to change what the disk holds. */
  between: () => Promise<unknown> = () => Promise.resolve(),
): Promise<{ source: string; batchId: string }> {
  const source = await makeDir();
  await put(join(source, 'Dune.2021.mkv'), 'dune');
  const job = (await h.request('POST', '/api/jobs', { path: source })).json<{ id: string }>();
  await h.app.jobs.idle();
  await between();
  const execution = (await h.request('POST', `/api/plans/${job.id}/execute`)).json<{
    id: string;
  }>();
  await h.app.jobs.idle();
  const batchId = batchOf(h, execution.id);
  return { source, batchId };
}

interface Line {
  id: string;
  kind: 'batch' | 'job';
  status: string;
  path: string | null;
  libraryId: string | null;
  operations: number;
  modes: string[];
  failed: number;
  error: { code: string } | null;
  routine: boolean;
  at: string;
  type: string | null;
  content: { transfers: number; nfo: number; images: number; removed: number } | null;
}

const view = async (h: Harness, query = ''): Promise<{ total: number; items: Line[] }> =>
  (await h.request('GET', `/api/history${query}`)).json<{ total: number; items: Line[] }>();

const list = async (h: Harness, query = ''): Promise<Line[]> => (await view(h, query)).items;

describe('GET /api/history', () => {
  it('refuses an offset that would read the whole journal', async () => {
    const h = await harness();
    expect(
      (await h.request('GET', `/api/history?offset=${String(MAX_HISTORY_OFFSET)}`)).statusCode,
    ).toBe(200);
    for (const offset of [MAX_HISTORY_OFFSET + 1, 1_000_000_000]) {
      expect((await h.request('GET', `/api/history?offset=${String(offset)}`)).statusCode).toBe(
        400,
      );
    }
    expect((await h.request('GET', `/api/history?offset=-1`)).statusCode).toBe(400);
  });

  it('is empty before anything ran', async () => {
    const h = await harness();
    expect(await list(h)).toEqual([]);
  });

  it('lists a batch with its origin, then marks it undone', async () => {
    const h = await harness();
    const { source, batchId } = await run(h);

    const [batch, ...rest] = await list(h);
    expect(rest).toEqual([]);
    expect(batch).toMatchObject({
      id: batchId,
      status: 'done',
      operations: 1,
      modes: ['copy'],
      failed: 0,
      path: source,
      kind: 'batch',
      error: null,
    });

    await h.undo(batchId);
    expect((await list(h))[0]?.status).toBe('undone');
  });

  it('shows an execution that moved nothing as failed, with the reason', async () => {
    const h = await harness();
    // The destination of the film is taken after the analysis, before the transfer.
    const { batchId } = await run(h, () =>
      put(
        join(h.destination, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}.mkv'),
        'someone else',
      ),
    );

    const [batch] = await list(h);
    expect(batch).toMatchObject({
      id: batchId,
      status: 'failed',
      operations: 0,
      failed: 1,
      error: { code: 'destination.exists' },
    });
    const detail = (await h.request('GET', `/api/batches/${batchId}`)).json<BatchBody>();
    expect(detail.items).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'destination.exists' }) as unknown,
      }),
    ]);
  });

  it('lists a batch made outside the server, without an origin', async () => {
    const h = await harness();
    new SqliteJournal(h.database).record({
      kind: 'transfer',
      id: 'x1',
      batchId: 'from-cli',
      source: '/a.mkv',
      destination: '/b.mkv',
      mode: 'move',
      createdDirectories: [],
      at: '2026-10-28T08:00:00.000Z',
    });
    expect(await list(h)).toEqual([
      expect.objectContaining({ id: 'from-cli', path: null, modes: ['move'], status: 'done' }),
    ]);
  });

  it('pages, newest first', async () => {
    const h = await harness();
    const first = await run(h);
    const second = await run(h);
    expect((await list(h)).map((b) => b.id)).toEqual([second.batchId, first.batchId]);
    expect((await list(h, '?limit=1')).map((b) => b.id)).toEqual([second.batchId]);
    expect((await list(h, '?limit=1&offset=1')).map((b) => b.id)).toEqual([first.batchId]);
  });

  it('counts the batches the page does not read', async () => {
    const h = await harness();
    await run(h);
    await run(h);
    await run(h);
    const page = (await h.request('GET', '/api/history?limit=1')).json<{
      total: number;
      items: unknown[];
    }>();
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(3);
  });
});

describe('GET /api/history, filters', () => {
  /** Journals batches made by something else than a rename, as a refresh or a tidy-up would. */
  function journalBatches(h: Harness): void {
    const journal = new SqliteJournal(h.database);
    const base = { source: 'tmdb', createdDirectories: [] };
    journal.record({
      ...base,
      kind: 'generated',
      id: 'g1',
      batchId: 'refresh',
      destination: '/lib/movie.nfo',
      at: '2026-10-02T09:00:00.000Z',
    });
    journal.record({
      ...base,
      kind: 'replaced',
      id: 'r1',
      batchId: 'collection',
      destination: '/lib/movie.nfo',
      backup: '/cfg/replaced/r1',
      at: '2026-10-03T09:00:00.000Z',
    });
    journal.record({
      ...base,
      kind: 'removed',
      id: 'x1',
      batchId: 'tidy',
      destination: '/cfg/replaced/x1',
      backup: '/cfg/replaced/x1',
      at: '2026-10-05T09:00:00.000Z',
    });
  }
  const ids = (lines: Line[]): string[] => lines.map((line) => line.id);

  it('says what a line did, and calls a job an analysis', async () => {
    const h = await harness();
    journalBatches(h);
    await h.request('POST', '/api/jobs', { path: '/no/such/one' });
    await h.app.jobs.idle();
    const lines = await list(h);
    expect(lines.find((line) => line.id === 'collection')).toMatchObject({
      type: 'nfo',
      content: { transfers: 0, nfo: 1, images: 0, removed: 0 },
    });
    expect(lines.find((line) => line.kind === 'job')).toMatchObject({
      type: 'analysis',
      content: null,
    });
  });

  it('keeps one type, and leaves the jobs out', async () => {
    const h = await harness();
    journalBatches(h);
    await run(h);
    await h.request('POST', '/api/jobs', { path: '/no/such/one' });
    await h.app.jobs.idle();

    expect(ids(await list(h, '?type=tidy'))).toEqual(['tidy']);
    expect(ids(await list(h, '?type=nfo'))).toEqual(['collection']);
    expect((await list(h, '?type=transfer')).map((line) => line.type)).toEqual(['transfer']);
    expect((await view(h, '?type=metadata')).total).toBe(1);
  });

  it('keeps one status', async () => {
    const h = await harness();
    journalBatches(h);
    new SqliteJournal(h.database).markUndone('collection');
    await h.request('POST', '/api/jobs', { path: '/no/such/one' });
    await h.app.jobs.idle();

    expect(ids(await list(h, '?status=undone'))).toEqual(['collection']);
    expect(ids(await list(h, '?status=done'))).toEqual(['tidy', 'refresh']);
    const failed = await view(h, '?status=failed');
    expect(failed.items.map((line) => line.kind)).toEqual(['job']);
    expect(failed.total).toBe(1);
  });

  it('keeps a period, its start included and its end not', async () => {
    const h = await harness();
    journalBatches(h);
    const lines = await view(
      h,
      '?since=2026-10-02T09:00:00.000Z&until=2026-10-05T09:00:00.000Z&limit=1',
    );
    expect(ids(lines.items)).toEqual(['collection']);
    expect(lines.total).toBe(2);
  });
});

describe('GET /api/batches/:id', () => {
  it('details every operation', async () => {
    const h = await harness();
    const { batchId } = await run(h);
    const detail = (await h.request('GET', `/api/batches/${batchId}`)).json<BatchBody>();
    expect(detail.items).toEqual([
      {
        source: expect.stringMatching(/Dune\.2021\.mkv$/) as string,
        destination: expect.stringMatching(/Dune \(2021\) \{tmdb-438631\}\.mkv$/) as string,
        mode: 'copy',
        status: 'done',
        error: null,
      },
    ]);
  });

  it('answers 404 for an unknown batch', async () => {
    const h = await harness();
    const response = await h.request('GET', '/api/batches/nope');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'batch.not-found' } });
  });
});

describe('GET /api/history, jobs', () => {
  const submit = async (h: Harness, path: string, apply = false): Promise<string> =>
    (await h.request('POST', '/api/jobs', { path, apply })).json<{ id: string }>().id;

  it('lists a job that failed, with its cause, and no job that has a batch', async () => {
    const h = await harness();
    const { batchId } = await run(h);
    const failed = await submit(h, '/no/such/path');
    await h.app.jobs.idle();

    const lines = await list(h);
    // The job of the batch is its batch: one line, not two.
    expect(lines.map((line) => [line.kind, line.id])).toEqual(
      expect.arrayContaining([
        ['job', failed],
        ['batch', batchId],
      ]),
    );
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.id === failed)).toMatchObject({
      status: 'failed',
      path: '/no/such/path',
      error: { code: 'discover.not-found' },
      routine: false,
    });
  });

  it('lists a job that waits or runs', async () => {
    const h = await harness();
    // Nothing kicks the runner before `idle`, so the job is still queued.
    const queued = await submit(h, await makeDir());
    expect((await list(h))[0]).toMatchObject({ id: queued, kind: 'job', routine: false });
  });

  it('keeps saying a job works while its transfer waits', async () => {
    const h = await harness();
    const source = await makeDir();
    await put(join(source, 'Dune.2021.mkv'));
    const analysed = await submit(h, source);
    await h.app.jobs.idle();
    // Stored but not kicked: the analysis is done, its transfer is not.
    new ExecutionStore(h.database).create(analysed);

    const line = (await view(h, '?type=analysis')).items.find((item) => item.id === analysed);
    expect(line).toMatchObject({ kind: 'job', status: 'queued' });
    const job = (await h.request('GET', `/api/jobs/${analysed}`)).json<{
      execution: { status: string; progress: unknown };
    }>();
    expect(job.execution).toMatchObject({ status: 'queued', progress: null });
  });

  it('hides a job that finished and moved nothing, unless asked for analyses', async () => {
    const h = await harness();
    const source = await makeDir();
    await put(join(source, 'Dune.2021.mkv'));
    const analysed = await submit(h, source);
    await h.app.jobs.idle();

    expect(await view(h)).toEqual({ total: 0, items: [] });
    const all = await view(h, '?type=analysis');
    expect(all.total).toBe(1);
    expect(all.items[0]).toMatchObject({
      id: analysed,
      kind: 'job',
      status: 'done',
      routine: true,
    });
    // Hiding is a view: the job is still there.
    expect((await h.request('GET', `/api/jobs/${analysed}`)).statusCode).toBe(200);
  });

  it('lists the analyses, the ones that moved nothing too, and no batch', async () => {
    const h = await harness();
    await run(h);
    const source = await makeDir();
    await put(join(source, 'Dune.2021.mkv'));
    const routine = await submit(h, source);
    await submit(h, '/no/such/one');
    await h.app.jobs.idle();

    // The default view hides the routine one; asking for analyses lists it with the others.
    expect((await list(h)).some((line) => line.id === routine)).toBe(false);
    const analyses = await view(h, '?type=analysis');
    expect(analyses.total).toBe(2);
    expect(analyses.items.map((line) => [line.kind, line.type])).toEqual([
      ['job', 'analysis'],
      ['job', 'analysis'],
    ]);
    expect((await view(h, '?type=analysis&status=failed')).total).toBe(1);
  });

  it('counts the lines of the view and pages them together', async () => {
    const h = await harness();
    await submit(h, '/no/such/one');
    await submit(h, '/no/such/two');
    await h.app.jobs.idle();
    const { batchId } = await run(h);

    const first = await view(h, '?limit=2');
    expect(first.total).toBe(3);
    expect(first.items[0]?.id).toBe(batchId);
    expect((await view(h, '?limit=2&offset=2')).items).toHaveLength(1);
  });
});
