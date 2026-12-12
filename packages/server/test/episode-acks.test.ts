import { join } from 'node:path';
import { FakeProvider, season, series } from '@kinoshelf/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { EpisodeAcks } from '../src/episode-acks.js';
import { cleanup, harness, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

interface Arrival {
  id: string;
  file: string;
  state: string;
  unknownEpisodes: { file: string; season: number | null; seasonKnown: boolean }[];
}

/** TMDB lists episodes 1 and 2 of season 1 of Zorp, and nothing of any other season. */
const provider = new FakeProvider(
  [series(77, 'Zorp', 2010)],
  { '77:1': season(1, [1, 2]) },
  ({ title }, candidate) => title.toLowerCase() === candidate.title.toLowerCase(),
);

async function arrivals(h: Harness): Promise<Arrival[]> {
  return (await h.request('GET', '/api/arrivals')).json<{ items: Arrival[] }>().items;
}

async function drop(h: Harness, names: string[]): Promise<string> {
  const folder = await makeDir();
  for (const name of names) {
    await put(join(folder, name));
  }
  await h.request('POST', '/api/jobs', { path: folder });
  await h.app.jobs.idle();
  return folder;
}

describe('episodes TMDB does not list', () => {
  it('are held back until they are accepted, then no longer, in a rescan too', async () => {
    const h = await harness({ createProvider: () => provider });
    const folder = await drop(h, ['Zorp.S01E01.mkv', 'Zorp.S01E02.mkv', 'Zorp.S01E09.mkv']);

    const before = await arrivals(h);
    const lost = before.find(({ file }) => file === 'Zorp.S01E09.mkv');
    expect(lost?.state).toBe('review');
    expect(lost?.unknownEpisodes.map(({ file }) => file)).toEqual(['Zorp.S01E09.mkv']);
    expect(before.find(({ file }) => file === 'Zorp.S01E01.mkv')?.state).toBe('ready');

    const accepted = await h.request('POST', `/api/entries/${lost?.id ?? ''}/accept-episodes`);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ accepted: 1 });
    // The warning is gone at once, with nothing validated.
    const after = (await arrivals(h)).find(({ id }) => id === lost?.id);
    expect(after?.unknownEpisodes).toEqual([]);
    expect(after?.state).toBe('review');

    // Nothing left to accept.
    const again = await h.request('POST', `/api/entries/${lost?.id ?? ''}/accept-episodes`);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('queue.no-unknown-episode');

    // The same folder analysed again: the episode is matched like the others.
    await h.request('POST', '/api/jobs', { path: folder });
    await h.app.jobs.idle();
    const rescanned = (await arrivals(h)).filter(({ file }) => file === 'Zorp.S01E09.mkv');
    expect(rescanned.map(({ state }) => state)).toContain('ready');
    expect(rescanned.every(({ unknownEpisodes }) => unknownEpisodes.length === 0)).toBe(true);
  });

  it('accepts a season TMDB lacks as a whole, so an episode arriving later is covered', async () => {
    const h = await harness({ createProvider: () => provider });
    await drop(h, ['Zorp.S01E01.mkv', 'Zorp.S04E01.mkv', 'Zorp.S04E02.mkv']);

    const [first] = (await arrivals(h)).filter(({ file }) => file.startsWith('Zorp.S04'));
    expect(first?.unknownEpisodes.map(({ seasonKnown }) => seasonKnown)).toEqual([false, false]);
    const accepted = await h.request('POST', `/api/entries/${first?.id ?? ''}/accept-episodes`);
    expect(accepted.json()).toEqual({ accepted: 2 });

    const accept = new EpisodeAcks(h.database).acceptance();
    const zorp = { provider: 'tmdb', id: 77 } as const;
    expect(accept(zorp, 4, 17)).toBe(true);
    expect(accept(zorp, 5, 1)).toBe(false);
    expect(accept({ provider: 'tmdb', id: 78 }, 4, 17)).toBe(false);
    // The episodes TMDB lists are not recorded: only what it lacks.
    expect(accept(zorp, 1, 1)).toBe(false);
  });

  it('refuses a release with nothing to accept', async () => {
    const h = await harness({ createProvider: () => provider });
    await drop(h, ['Zorp.S01E01.mkv', 'Zorp.S01E02.mkv']);
    const [file] = await arrivals(h);
    const answer = await h.request('POST', `/api/entries/${file?.id ?? ''}/accept-episodes`);
    expect(answer.statusCode).toBe(409);
  });
});
