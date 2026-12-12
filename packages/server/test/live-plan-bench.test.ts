import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import type { Candidate, MetadataProvider } from '@kinoshelf/core';
import { FakeProvider, movie } from '@kinoshelf/core/testing';
import { afterEach, describe, it } from 'vitest';
import { itemId } from '../src/library-items.js';
import { cleanup, fakeProber, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

// A measure, not a test: `KINOSHELF_BENCH=1 pnpm vitest run test/live-plan-bench.test.ts` scans a
// library of loose films, then times the check of "Organize" on all of them (the task that plans
// them again against the disk) and what the server's event loop and a page's request went through
// meanwhile. `KINOSHELF_BENCH_TMDB_MS` adds a delay to each read of a work's details, which stands
// for the network of a cold cache. Skipped otherwise.
const bench = process.env.KINOSHELF_BENCH === '1' ? describe : describe.skip;

const MOVIES = Number(process.env.KINOSHELF_BENCH_MOVIES ?? 1500);
const TMDB_MS = Number(process.env.KINOSHELF_BENCH_TMDB_MS ?? 0);

const WORDS = ['Red', 'Blue', 'Grim', 'Silent', 'Lost', 'Wild', 'Dark', 'Brave'];
const SUFFIX = 'abcdefghijklmnopqrstuvwxyz';
// Letters only: a digit in a name is read as an episode or a year.
const titleOf = (i: number): string =>
  `${WORDS[i % 8] ?? ''}${SUFFIX[Math.floor(i / 8) % 26] ?? ''} Harbor${SUFFIX[Math.floor(i / 208) % 26] ?? ''}${SUFFIX[Math.floor(i / 5408) % 26] ?? ''}`;

bench('planning a library again at the click', () => {
  it('measures', { timeout: 900_000 }, async () => {
    const root = await makeDir();
    const catalog: Candidate[] = [];
    const writes: Promise<unknown>[] = [];
    for (let i = 0; i < MOVIES; i++) {
      const year = 1950 + (i % 70);
      catalog.push(movie(1000 + i, titleOf(i), year));
      writes.push(put(join(root, `${titleOf(i).replaceAll(' ', '.')}.${String(year)}.mkv`), 'v'));
    }
    await Promise.all(writes);
    const base = new FakeProvider(
      catalog,
      {},
      ({ title }, candidate) =>
        title.toLowerCase().replaceAll(/[^a-z]/g, '') ===
        candidate.title.toLowerCase().replaceAll(/[^a-z]/g, ''),
    );
    let detailReads = 0;
    const provider: MetadataProvider = Object.assign(Object.create(base) as MetadataProvider, {
      getMovieDetails: async (id: Parameters<MetadataProvider['getMovieDetails']>[0]) => {
        detailReads += 1;
        if (TMDB_MS > 0) {
          await new Promise((resolve) => setTimeout(resolve, TMDB_MS));
        }
        return base.getMovieDetails(id);
      },
    });
    const configDir = await makeDir();
    const h = await harness({
      configDir,
      config: {
        ...(await loadConfig(configDir)),
        libraries: [
          {
            id: 'films',
            name: 'Films',
            source: root,
            type: 'movie',
            naming: 'with-id',
            metadata: 'nfo',
          },
        ],
      },
      createProvider: () => provider,
      prober: fakeProber,
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    const items = (
      await h.request('GET', '/api/libraries/films/items?limit=200&state=rename')
    ).json<{ total: number }>();
    const ids: string[] = [];
    for (let i = 0; i < MOVIES; i++) {
      const year = 1950 + (i % 70);
      ids.push(itemId(join(root, `${titleOf(i).replaceAll(' ', '.')}.${String(year)}.mkv`)));
    }
    const readsAfterScan = detailReads;

    const loop = monitorEventLoopDelay({ resolution: 10 });
    const waits: number[] = [];
    const probing = setInterval(() => {
      const at = performance.now();
      void h.request('GET', '/api/libraries').then(() => {
        waits.push(performance.now() - at);
      });
    }, 100);
    loop.enable();
    const started = performance.now();
    const answer = await h.select('films', { items: ids, dryRun: true });
    const seconds = (performance.now() - started) / 1000;
    loop.disable();
    clearInterval(probing);
    waits.sort((a, b) => a - b);
    const q = (p: number): number => Math.round(waits[Math.floor(waits.length * p)] ?? 0);
    console.log(
      [
        `films: ${String(MOVIES)} (${String(items.total)} to rename), TMDB delay ${String(TMDB_MS)} ms, answer ${String(answer.statusCode)}`,
        `check: ${seconds.toFixed(1)} s (${((seconds * 1000) / MOVIES).toFixed(1)} ms per film), detail reads ${String(detailReads - readsAfterScan)}`,
        `loop delay: max ${String(Math.round(loop.max / 1e6 - 10))} ms, p99 ${String(Math.round(loop.percentile(99) / 1e6 - 10))} ms`,
        `GET /api/libraries meanwhile (${String(waits.length)} probes): p50 ${String(q(0.5))} ms, p99 ${String(q(0.99))} ms, max ${String(Math.round(waits.at(-1) ?? 0))} ms`,
      ].join('\n'),
    );
  });
});
