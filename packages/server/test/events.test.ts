import type { ReadableStreamDefaultReader } from 'node:stream/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DONE_KEPT_MS } from '../src/activity.js';
import { EventBus } from '../src/events.js';
import { cleanup, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

/** Reads an event stream until `done` says enough, then cancels it. */
async function collect(response: Response, done: (text: string) => boolean): Promise<string> {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (!reader) {
    throw new Error('no body');
  }
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 5000;
  while (!done(text) && Date.now() < deadline) {
    const { value, done: ended } = await reader.read();
    if (ended) {
      break;
    }
    text += decoder.decode(value);
  }
  await reader.cancel();
  return text;
}

async function listening(overrides: Parameters<typeof harness>[0] = {}) {
  const h = await harness(overrides);
  const base = await h.app.listen({ host: '127.0.0.1', port: 0 });
  return { ...h, base, auth: { authorization: `Bearer ${h.apiKey}` } };
}

describe('EventBus', () => {
  it('fans out to subscribers until they unsubscribe', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const stop = bus.subscribe((topic) => seen.push(topic));
    bus.emit('jobs', 'arrivals');
    stop();
    bus.emit('history');
    expect(seen).toEqual(['jobs', 'arrivals']);
  });
});

describe('GET /api/events', () => {
  it('requires authentication', async () => {
    const { app } = await harness();
    expect((await app.inject('/api/events')).statusCode).toBe(401);
  });

  it('opens a text/event-stream with a ready event', async () => {
    const { base, auth } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(await collect(response, (t) => t.includes('event: ready'))).toContain('event: ready');
  });

  it('writes the scope of an event as its data, and `{}` when it has none', async () => {
    const { base, auth, app } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reading = collect(response, (t) => t.includes('event: history'));
    app.events.emitIn({ libraryIds: ['films'], jobIds: ['j'] }, 'jobs');
    app.events.emit('history');
    const text = await reading;
    expect(text).toContain('event: jobs\ndata: {"libraryIds":["films"],"jobIds":["j"]}\n');
    expect(text).toContain('event: history\ndata: {}\n');
  });

  it('writes every part of a scope, in the order of its fields', async () => {
    const { base, auth, app } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reading = collect(response, (t) => t.includes('event: arrivals'));
    app.events.emitIn(
      { libraryIds: ['films'], folderIds: ['downloads'], jobIds: ['j'], entryIds: ['e'] },
      'arrivals',
    );
    expect(await reading).toContain(
      'event: arrivals\ndata: {"libraryIds":["films"],"folderIds":["downloads"],"jobIds":["j"],"entryIds":["e"]}\n',
    );
  });

  it('sends the activity again only when it changed, and never a signal for it alone', async () => {
    const { base, auth, app } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reading = collect(response, (t) => t.includes('event: history'));
    // Nothing runs: these events leave the list as it was, which `ready` already told.
    app.events.emit('progress');
    app.events.emit('jobs');
    app.events.emit('progress');
    app.events.emit('history');
    const text = await reading;
    expect(text.match(/event: activity\n/g)).toHaveLength(1);
    expect(text.indexOf('event: ready')).toBeLessThan(text.indexOf('event: activity'));
  });

  it('sends a finished task leaving the activity with no other event', async () => {
    const { base, auth, request } = await listening({ configDir: await makeDir() });
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new TextDecoder();
    let text = '';
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          return;
        }
        text += decoder.decode(value);
      }
    })();
    const activities = (): string[][] =>
      [...text.matchAll(/event: activity\ndata: (.*)\n/g)].map((match) =>
        (JSON.parse(match[1] as string) as { tasks: { code: string }[] }).tasks.map(
          ({ code }) => code,
        ),
      );
    await vi.waitFor(() => {
      expect(activities()).toHaveLength(1);
    });
    // Timers only: the stream and the request keep their real clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      expect((await request('POST', '/api/maintenance/backup')).statusCode).toBe(202);
      await vi.waitFor(() => {
        expect(activities().flat()).toContain('backup');
      });
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(600);
        expect(activities().at(-1)).toEqual(['backup']);
        expect(
          (await request('GET', '/api/activity')).json<{ tasks: { status: string }[] }>().tasks[0]
            ?.status,
        ).toBe('done');
      });
      // Nobody asks and nothing else happens: the server looks by itself once the delay is over.
      await vi.advanceTimersByTimeAsync(DONE_KEPT_MS + 1000);
      await vi.waitFor(() => {
        expect(activities().at(-1)).toEqual([]);
      });
    } finally {
      vi.useRealTimers();
      await reader.cancel();
      await pump;
    }
  });

  it('sends where a scan is at most about twice a second, however many files it holds', async () => {
    const { base, auth } = await listening();
    const directory = await makeDir();
    await Promise.all(
      Array.from({ length: 300 }, (_, n) =>
        put(`${directory}/Show.S01E${String(n + 1).padStart(3, '0')}.mkv`),
      ),
    );
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const started = Date.now();
    const reading = collect(response, (t) => t.includes('event: arrivals'));
    await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ path: directory }),
    });
    const text = await reading;
    const seconds = Math.max(1, Math.ceil((Date.now() - started) / 1000));
    const progress = text.match(/event: progress\n/g)?.length ?? 0;
    expect(progress).toBeGreaterThan(0);
    // The first is told at once and the last closes the burst: two a second, plus those two.
    expect(progress).toBeLessThanOrEqual(2 * seconds + 2);
  });

  it('sends ready, then the current activity, which the client then makes no request for', async () => {
    const { base, auth } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const text = await collect(response, (t) => t.includes('event: activity'));
    expect(text.indexOf('event: ready')).toBeLessThan(text.indexOf('event: activity'));
    expect(text).toContain('data: {"tasks":[');
  });

  it('tells a client when a job is queued, then analyzed', async () => {
    const { base, auth } = await listening();
    const directory = await makeDir();
    await put(`${directory}/Dune.2021.mkv`);
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reading = collect(response, (t) => t.includes('event: arrivals'));
    await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ path: directory }),
    });
    const text = await reading;
    expect(text).toContain('event: jobs');
    expect(text).toContain('event: arrivals');
  });

  it('tells where an analysis is on a topic of its own, so lists do not reload with it', async () => {
    const { base, auth } = await listening();
    const directory = await makeDir();
    for (let n = 1; n <= 5; n++) {
      await put(`${directory}/Show.S01E0${String(n)}.mkv`);
    }
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reading = collect(response, (t) => t.includes('event: arrivals'));
    await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ path: directory }),
    });
    const text = await reading;
    expect(text).toContain('event: progress');
    // Queued, started, ended: never once per file.
    expect(text.match(/event: jobs\n/g)?.length).toBeLessThanOrEqual(3);
  });

  it('refuses a stream past 64 open ones, and takes one again once one closes', async () => {
    const { base, auth } = await listening();
    const open = await Promise.all(
      Array.from({ length: 64 }, () => fetch(`${base}/api/events`, { headers: auth })),
    );
    expect(open.every((response) => response.status === 200)).toBe(true);
    const refused = await fetch(`${base}/api/events`, { headers: auth });
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: { code: 'events.too-many' } });

    await open[0]?.body?.cancel();
    await expect
      .poll(async () => {
        const again = await fetch(`${base}/api/events`, { headers: auth });
        await again.body?.cancel();
        return again.status;
      })
      .toBe(200);
    await Promise.all(
      open.slice(1).map((response) => response.body?.cancel() ?? Promise.resolve()),
    );
  });

  it('asks proxies not to buffer the stream', async () => {
    const { base, auth } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    await response.body?.cancel();
  });

  it('does not keep the server from closing', async () => {
    const { app, base, auth } = await listening();
    const response = await fetch(`${base}/api/events`, { headers: auth });
    const reader = response.body?.getReader() as
      ReadableStreamDefaultReader<Uint8Array> | undefined;
    await reader?.read();
    await expect(app.close()).resolves.toBeUndefined();
    expect((await reader?.read())?.done).toBe(true);
  });
});
