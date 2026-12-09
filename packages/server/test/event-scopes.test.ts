import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventScope, EventTopic } from '../src/events.js';
import { cleanup, harness, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

// What each emitter says an event is about: a view reloads only for its own library, job, entry or
// arrival folder, so an emitter that names the wrong thing leaves a page stale (or reloading for
// nothing). The events are read off the bus, which is what the stream writes.

interface Seen {
  readonly topic: EventTopic;
  readonly scope: EventScope | undefined;
}

async function setup() {
  const configDir = await makeDir();
  await put(join(configDir, 'config.yaml'), 'naming: with-id\nmetadata: none\n');
  const h = await harness({ configDir, config: await loadConfig(configDir) });
  const films = await makeDir();
  const downloads = await makeDir();
  await h.request('POST', '/api/libraries', { name: 'Films', source: films, type: 'movie' });
  await h.request('POST', '/api/libraries', {
    name: 'Downloads',
    source: downloads,
    into: { movie: 'films' },
  });
  await h.app.jobs.idle();
  await h.app.reevaluation.idle();
  const seen: Seen[] = [];
  h.app.events.subscribe((topic, data) => {
    seen.push({ topic, scope: data as EventScope | undefined });
  });
  return { h, films, downloads, seen };
}

const of = (seen: readonly Seen[], ...topics: EventTopic[]): Seen[] =>
  seen.filter(({ topic }) => topics.includes(topic));

const scanArrivals = async (h: Harness): Promise<string> => {
  const response = await h.request('POST', '/api/libraries/downloads/scan');
  await h.app.jobs.idle();
  await h.app.reevaluation.idle();
  return response.json<{ id: string }>().id;
};

describe('the scope of an event', () => {
  it('names the library and the job of a scan of a library organized in place', async () => {
    const { h, films, seen } = await setup();
    await put(join(films, 'Dune.2021.mkv'));
    const response = await h.request('POST', '/api/libraries/films/scan');
    const { id } = response.json<{ id: string }>();
    await h.app.jobs.idle();
    await h.app.reevaluation.idle();

    const jobs = of(seen, 'jobs', 'arrivals', 'history');
    expect(jobs.length).toBeGreaterThan(2);
    for (const { scope } of jobs) {
      expect(scope).toEqual({ jobIds: [id], libraryIds: ['films'] });
    }
  });

  it('names the arrival folder, never a library, for the analysis of an arrival folder', async () => {
    const { h, downloads, seen } = await setup();
    await put(join(downloads, 'Dune.2021.mkv'));
    const id = await scanArrivals(h);

    const analysis = of(seen, 'jobs', 'arrivals').filter(({ scope }) => scope?.jobIds?.[0] === id);
    expect(analysis.map(({ topic }) => topic)).toContain('arrivals');
    for (const { scope } of analysis) {
      expect(scope).toEqual({ jobIds: [id], folderIds: ['downloads'] });
    }
  });

  it('names the arrival folder and the file when a file is set aside', async () => {
    const { h, downloads, seen } = await setup();
    await put(join(downloads, 'Mystery.Home.Video.mkv'));
    await scanArrivals(h);
    const { items } = (await h.request('GET', '/api/arrivals')).json<{
      items: { id: string; jobId: string }[];
    }>();
    const [entry] = items;
    seen.length = 0;
    expect((await h.request('POST', `/api/entries/${entry?.id}/ignore`)).statusCode).toBe(200);

    expect(of(seen, 'arrivals')).toEqual([
      {
        topic: 'arrivals',
        scope: { jobIds: [entry?.jobId], folderIds: ['downloads'], entryIds: [entry?.id] },
      },
    ]);
  });

  it('names the arrival folders whose files were gone from the disk', async () => {
    const { h, downloads, seen } = await setup();
    const gone = await put(join(downloads, 'Mystery.Home.Video.mkv'));
    await scanArrivals(h);
    await rm(gone);
    seen.length = 0;
    await h.request('POST', '/api/watch/scan', { all: true });
    await vi.waitFor(() => {
      expect(of(seen, 'arrivals')).toEqual([
        { topic: 'arrivals', scope: { folderIds: ['downloads'] } },
      ]);
    });
  });

  it('names no library for a transfer of an arrival folder: its files land elsewhere', async () => {
    const { h, downloads, seen } = await setup();
    await put(join(downloads, 'Dune.2021.mkv'));
    const jobId = await scanArrivals(h);
    seen.length = 0;
    expect((await h.request('POST', `/api/plans/${jobId}/execute`)).statusCode).toBe(202);
    await h.app.jobs.idle();

    const ended = of(seen, 'jobs', 'arrivals', 'history');
    expect(ended.length).toBeGreaterThan(1);
    for (const { scope } of ended) {
      expect(scope).toBeUndefined();
    }
  });

  it('names the library a comparison of the waiting arrivals is about', async () => {
    const { h, films, seen } = await setup();
    await put(join(films, 'Dune.2021.mkv'));
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    await h.app.reevaluation.idle();
    const runs = of(seen, 'progress').filter(({ scope }) => scope?.libraryIds?.[0] === 'films');
    expect(runs.length).toBeGreaterThan(0);
    for (const { scope } of runs) {
      expect(scope).toEqual({ libraryIds: ['films'] });
    }
  });
});
