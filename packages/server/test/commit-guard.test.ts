import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import type { Candidate, SeasonInfo } from '@kinoshelf/core';
import { FakeProvider, movie, season, series } from '@kinoshelf/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fakeProber, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

// The rule this test holds (AGENTS.md, "Activity"): work done per file never loops over a single
// SQLite write. A write outside a transaction is a commit, so an `fsync`, and the driver is
// synchronous: a few thousand of them held the whole server (pages that did not load, TMDB
// answers timing out). `Database.autocommits` counts them. The same onboarding is run over a
// small and a big set of files; the count may not follow the files. A new path that writes per file
// fails here until it writes in lots (one transaction), as `LibraryItemStore.apply` does.

// Writes that stay one per file on purpose, each with its reason. Nothing else may.
const DELIBERATE: Record<string, string> = {
  // The journal is what an undo reads: an operation is recorded as soon as it is done, so a
  // crash in the middle of a transfer still leaves every file that moved undoable.
  'INSERT INTO journal_entries': 'journal, one entry per operation',
  // A file is resolved as it is settled, so a restart does not transfer it again.
  'UPDATE job_entries SET resolution': 'resolution of an entry, as it is settled',
};
const deliberate = (sql: string): boolean =>
  Object.keys(DELIBERATE).some((start) => sql.replaceAll(/\s+/g, ' ').startsWith(start));

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
// Letters only: a digit in a name is read as an episode or a year.
const word = (index: number): string =>
  `${LETTERS[index % 26] ?? ''}${LETTERS[Math.floor(index / 26) % 26] ?? ''}${LETTERS[Math.floor(index / 676) % 26] ?? ''}`;
const titleOf = (index: number): string => `Harbor${word(index)} Lantern${word(index * 7 + 3)}`;

async function onboard(
  movies: number,
  episodes: number,
  arrivals: number,
): Promise<{ count: number; statements: [string, number][] }> {
  const films = await makeDir();
  const shows = await makeDir();
  const inbox = await makeDir();
  const catalog: Candidate[] = [];
  const seasons: Record<string, SeasonInfo | null> = {};
  const writes: Promise<unknown>[] = [];
  for (let i = 0; i < movies + arrivals; i++) {
    const year = 1950 + (i % 70);
    catalog.push(movie(1000 + i, titleOf(i), year));
    const name = `${titleOf(i).replaceAll(' ', '.')}.${String(year)}.1080p.BluRay.x264-GRP.mkv`;
    writes.push(
      i < movies
        ? put(join(films, `${titleOf(i)} (${String(year)})`, name), 'video')
        : put(join(inbox, name), 'video'),
    );
  }
  const title = 'Show Quiet Harbor';
  catalog.push(series(90000, title, 2015));
  seasons['90000:1'] = season(
    1,
    Array.from({ length: episodes }, (_, e) => e + 1),
  );
  for (let e = 1; e <= episodes; e++) {
    const code = `S01E${String(e).padStart(2, '0')}`;
    writes.push(
      put(
        join(shows, title, 'Season 1', `${title.replaceAll(' ', '.')}.${code}.1080p.mkv`),
        'video',
      ),
    );
  }
  await Promise.all(writes);

  const provider = new FakeProvider(
    catalog,
    seasons,
    ({ title: wanted }, candidate) =>
      wanted.toLowerCase().replaceAll(/[^a-z]/g, '') ===
      candidate.title.toLowerCase().replaceAll(/[^a-z]/g, ''),
  );
  const configDir = await makeDir();
  await put(join(configDir, 'config.yaml'), 'naming: with-id\nmetadata: nfo\n');
  const h = await harness({
    configDir,
    config: await loadConfig(configDir),
    createProvider: () => provider,
    prober: fakeProber,
  });
  await h.request('POST', '/api/libraries', { name: 'Films', source: films, type: 'movie' });
  await h.request('POST', '/api/libraries', { name: 'Series', source: shows, type: 'series' });
  await h.request('POST', '/api/libraries', {
    name: 'Incoming',
    source: inbox,
    into: { movie: 'films', series: 'series' },
  });
  await h.app.jobs.idle();
  await h.app.reevaluation.idle();
  // The transfer of what arrived, then what runs once the queue is dry.
  await h.request('POST', '/api/jobs', { path: inbox, apply: true });
  await h.app.jobs.idle();
  h.app.probes.kick();
  h.app.completeness.kick();
  await Promise.all([h.app.seriesFiles.idle(), h.app.completeness.idle(), h.app.probes.idle()]);
  await h.app.reevaluation.idle();
  const statements = h.database.autocommitStatements.filter(([sql]) => !deliberate(sql));
  return { count: statements.reduce((sum, [, n]) => sum + n, 0), statements };
}

describe('commits per file', () => {
  it('does not grow with the number of files', { timeout: 120_000 }, async () => {
    const small = await onboard(40, 6, 10);
    const big = await onboard(160, 24, 40);
    // 4x the files: a write per file would add hundreds. A few more rows of the same writes
    // (one per job, per execution) are allowed, not a multiple.
    const culprits = big.statements
      .filter(([sql]) => !deliberate(sql))
      .slice(0, 5)
      .map(([sql, n]) => `${String(n)} x ${sql.replaceAll(/\s+/g, ' ').slice(0, 100)}`)
      .join('\n');
    expect(
      big.count - small.count,
      `writes outside a transaction, most frequent first:\n${culprits}`,
    ).toBeLessThan(small.count * 0.5 + 10);
  });
});
