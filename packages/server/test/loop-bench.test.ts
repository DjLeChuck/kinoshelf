import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import type { Candidate, SeasonInfo } from '@kinoshelf/core';
import { FakeProvider, movie, season, series } from '@kinoshelf/core/testing';
import { afterEach, describe, it } from 'vitest';
import { LogStore } from '../src/logs.js';
import { cleanup, fakeProber, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

// A measure, not a test: `KINOSHELF_BENCH=1 pnpm vitest run test/loop-bench.test.ts` replays an
// onboarding (two libraries of several thousand files, an arrival folder) and prints how long the
// server's event loop was held, as a whole and by phase (`LoopMonitor`). Skipped otherwise.
const bench = process.env.KINOSHELF_BENCH === '1' ? describe : describe.skip;

const MOVIES = Number(process.env.KINOSHELF_BENCH_MOVIES ?? 3000);
const SHOWS = 40;
const SEASONS = 3;
const EPISODES = 10;
const ARRIVALS = 200;

const ADJECTIVES = Array.from(
  { length: 80 },
  (_, i) =>
    `${['Red', 'Blue', 'Grim', 'Silent', 'Lost', 'Wild', 'Dark', 'Brave'][i % 8]}${letters(i)}`,
);
function letters(i: number): string {
  // Letters only: a digit in a name is read as an episode or a year.
  return 'abcdefghij'[Math.floor(i / 8) % 10] ?? '';
}
const NOUNS = Array.from(
  { length: 60 },
  (_, i) => `Harbor${'abcdefghijklmnopqrstuvwxyz'[i % 26] ?? ''}${'abc'[Math.floor(i / 26)] ?? ''}`,
);
const titleOf = (index: number): string =>
  `${ADJECTIVES[index % ADJECTIVES.length] ?? ''} ${NOUNS[Math.floor(index / ADJECTIVES.length) % NOUNS.length] ?? ''}`;

bench('event loop during an onboarding scan', () => {
  it('measures', { timeout: 600_000 }, async () => {
    const films = await makeDir();
    const shows = await makeDir();
    const arrivals = await makeDir();
    const catalog: Candidate[] = [];
    const seasons: Record<string, SeasonInfo | null> = {};
    const writes: Promise<unknown>[] = [];
    for (let i = 0; i < MOVIES + ARRIVALS; i++) {
      const year = 1950 + (i % 70);
      catalog.push(movie(1000 + i, titleOf(i), year));
      const name = `${titleOf(i).replaceAll(' ', '.')}.${String(year)}.1080p.BluRay.x264-GRP.mkv`;
      writes.push(
        i < MOVIES
          ? put(join(films, `${titleOf(i)} (${String(year)})`, name), 'video')
          : put(join(arrivals, name), 'video'),
      );
    }
    for (let s = 0; s < SHOWS; s++) {
      const id = 90000 + s;
      const title = `Show ${titleOf(s * 7)}`;
      catalog.push(series(id, title, 2010 + (s % 10)));
      for (let n = 1; n <= SEASONS; n++) {
        seasons[`${String(id)}:${String(n)}`] = season(
          n,
          Array.from({ length: EPISODES }, (_, e) => e + 1),
        );
        for (let e = 1; e <= EPISODES; e++) {
          const code = `S${String(n).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
          writes.push(
            put(
              join(
                shows,
                title,
                `Season ${String(n)}`,
                `${title.replaceAll(' ', '.')}.${code}.1080p.mkv`,
              ),
              'video',
            ),
          );
        }
      }
    }
    await Promise.all(writes);
    const files = MOVIES + ARRIVALS + SHOWS * SEASONS * EPISODES;

    const provider = new FakeProvider(
      catalog,
      seasons,
      ({ title }, candidate) =>
        title.toLowerCase().replaceAll(/[^a-z]/g, '') ===
        candidate.title.toLowerCase().replaceAll(/[^a-z]/g, ''),
    );
    const configDir = await makeDir();
    await put(join(configDir, 'config.yaml'), 'naming: with-id\nmetadata: nfo\n');
    const logs = new LogStore();
    const h = await harness({
      configDir,
      config: await loadConfig(configDir),
      logs,
      createProvider: () => provider,
      prober: fakeProber,
    });
    await h.request('PUT', '/api/logs/level', { level: 'debug' });

    // Whatever the loop does while the whole thing runs, seen from outside the server's code.
    const whole = monitorEventLoopDelay({ resolution: 10 });
    whole.enable();
    const started = performance.now();
    await h.request('POST', '/api/libraries', { name: 'Films', source: films, type: 'movie' });
    await h.request('POST', '/api/libraries', { name: 'Series', source: shows, type: 'series' });
    await h.request('POST', '/api/libraries', {
      name: 'Incoming',
      source: arrivals,
      into: { movie: 'films', series: 'series' },
    });
    // A page's request while it runs: what a client would wait for.
    const waits: number[] = [];
    const stalls: { at: number; ms: number }[] = [];
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      if (now - last > 120) {
        stalls.push({ at: Date.now() - Math.round(now - last), ms: Math.round(now - last - 5) });
      }
      last = now;
    }, 5);
    const probing = setInterval(() => {
      const at = performance.now();
      void h.request('GET', '/api/libraries').then(() => {
        waits.push(performance.now() - at);
      });
    }, 100);
    await h.app.jobs.idle();
    await h.app.reevaluation.idle();
    clearInterval(probing);
    whole.disable();
    // What runs once the queue is dry: the files of the shows, the missing episodes, the probes.
    const after = monitorEventLoopDelay({ resolution: 10 });
    after.enable();
    const afterStarted = performance.now();
    h.app.probes.kick();
    h.app.completeness.kick();
    await Promise.all([h.app.seriesFiles.idle(), h.app.completeness.idle(), h.app.probes.idle()]);
    after.disable();
    clearInterval(ticker);
    const seconds = (performance.now() - started) / 1000;

    const lines = logs
      .page({ limit: 200, component: 'scan' })
      .entries.filter((entry) => /event loop/i.test(entry.message));
    const phases = lines.flatMap(
      (entry) => (entry.data.phases ?? []) as { phase: string; at: number; ms: number }[],
    );
    const where = stalls.map((stall) => {
      const phase = phases.find((p) => stall.at >= p.at && stall.at <= p.at + p.ms + 50);
      return `  stall ${String(stall.at)} ${String(stall.ms)} ms in ${phase?.phase ?? 'no phase'}`;
    });
    waits.sort((a, b) => a - b);
    const q = (p: number): number => Math.round(waits[Math.floor(waits.length * p)] ?? 0);
    console.log(
      [
        `files: ${String(files)}, run: ${seconds.toFixed(1)} s`,
        `loop delay overall: max ${String(Math.round(whole.max / 1e6 - 10))} ms, p99 ${String(Math.round(whole.percentile(99) / 1e6 - 10))} ms`,
        `GET /api/libraries during the run (${String(waits.length)} probes): p50 ${String(q(0.5))} ms, p99 ${String(q(0.99))} ms, max ${String(Math.round(waits.at(-1) ?? 0))} ms`,
        `after the queue (series files, completeness, probes, ${((performance.now() - afterStarted) / 1000).toFixed(1)} s): max ${String(Math.round(after.max / 1e6 - 10))} ms, p99 ${String(Math.round(after.percentile(99) / 1e6 - 10))} ms`,
        ...lines.map((entry) => entry.message),
        ...where,
      ].join('\n'),
    );
  });
});
