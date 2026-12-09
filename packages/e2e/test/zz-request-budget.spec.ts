import { mkdir, writeFile } from 'node:fs/promises';
import { expect, test, type Request } from '@playwright/test';
import { AUTH_HEADERS, incoming } from '../support.js';
import { signIn, submit } from './helpers.js';

// The guard against an event that costs a request per tab (see `events.ts`): while a scan runs,
// each main page is left alone for a few seconds and may ask the server for almost nothing. A
// view that listens to `progress` without a condition, or reloads without waiting for its last
// call, fails here at once instead of slowing the whole interface during an onboarding.

/** Requests a page may send by itself during the window, once it has loaded. */
const BUDGET = 3;
/** The page's own loading, and what it reads right after (not what the budget is about). */
const SETTLE_MS = 2000;
/** How long a page is watched. */
const WINDOW_MS = 5000;
const FILES = 160;

test.setTimeout(150_000);

test('a scan in the background costs a page almost no request, and never two at once', async ({
  page,
  request,
}) => {
  // A finished job to open, before the scan: a job that is over has nothing to follow.
  const finished = await submit(request, 'budget-finished', ['Alien.1979.mkv']);

  // A library of many titles the fake TMDB answers slowly, so its scan outlasts every window.
  const source = incoming('budget-scan');
  await mkdir(source, { recursive: true });
  await Promise.all(
    Array.from({ length: FILES }, (_, index) =>
      writeFile(incoming('budget-scan', `Budgetscan.${String(index)}.2020.mkv`), 'video'),
    ),
  );
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Budget', source, type: 'movie' },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const scanning = async (): Promise<boolean> => {
    const libraries = (await (
      await request.get('/api/libraries', { headers: AUTH_HEADERS })
    ).json()) as { id: string; scanning: boolean }[];
    return libraries.find((library) => library.id === id)?.scanning ?? false;
  };
  await expect.poll(scanning).toBe(true);
  const { lastScan } = (
    (await (await request.get('/api/libraries', { headers: AUTH_HEADERS })).json()) as {
      id: string;
      lastScan: { jobId: string } | null;
    }[]
  ).find((library) => library.id === id) ?? { lastScan: null };
  const scanJob = lastScan?.jobId ?? '';
  expect(scanJob).not.toBe('');

  await signIn(page);

  // What the page asks of the API, counted per window. The event stream is not a request of the
  // page's own: it stays open on purpose.
  let counted: string[] = [];
  const everything: string[] = [];
  let watching = false;
  const open = new Map<string, number>();
  const overlaps: string[] = [];
  const key = (r: Request): string => `${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`;
  const isApi = (r: Request): boolean => {
    const { pathname } = new URL(r.url());
    return pathname.startsWith('/api/') && pathname !== '/api/events';
  };
  page.on('request', (r) => {
    if (!isApi(r)) {
      return;
    }
    const name = key(r);
    const running = (open.get(name) ?? 0) + 1;
    open.set(name, running);
    if (watching) {
      everything.push(name);
      counted.push(name);
      if (running > 1) {
        overlaps.push(name);
      }
    }
  });
  const done = (r: Request): void => {
    if (isApi(r)) {
      open.set(key(r), Math.max(0, (open.get(key(r)) ?? 1) - 1));
    }
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);

  // The page of a job that is over, like a library the scan is not about, has nothing to follow:
  // an event about another job does not make it read anything.
  const pages = [
    ['Libraries', '/libraries', BUDGET],
    ['another library', '/libraries/films', 0],
    ['Arrivals', '/arrivals', BUDGET],
    ['History', '/history', BUDGET],
    ['System > Logs', '/system?tab=logs', BUDGET],
    ['a finished job', `/history/${finished}`, 0],
  ] as const;
  const report: string[] = [];
  for (const [name, path, budget] of pages) {
    expect(await scanning(), `the scan was over before ${name}`).toBe(true);
    await page.goto(path);
    await page.waitForTimeout(SETTLE_MS);
    counted = [];
    overlaps.length = 0;
    watching = true;
    await page.waitForTimeout(WINDOW_MS);
    watching = false;
    // History opens its first line, which is the running scan: following the job it shows is what
    // the page is for (one read at a time, checked below), so that read is not counted against it.
    if (name === 'History') {
      counted = counted.filter((request) => request !== `GET /api/jobs/${scanJob}`);
    }
    if (counted.length > budget || overlaps.length > 0) {
      report.push(
        `${name}: ${String(counted.length)} requests (budget ${String(budget)})` +
          (overlaps.length > 0 ? `, at once: ${[...new Set(overlaps)].join(', ')}` : '') +
          `\n    ${counted.join('\n    ')}`,
      );
    }
  }

  // The panel is told by the stream: it never asks.
  expect(everything.filter((request) => request.includes('/api/activity'))).toEqual([]);

  // The page of the scanned library: its list is read again once when the scan ends, not before.
  await page.goto(`/libraries/${id}`);
  await page.waitForTimeout(SETTLE_MS);
  const lists: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname === `/api/libraries/${id}/items` || pathname === `/api/libraries/${id}/shows`) {
      lists.push(key(r));
    }
  });
  await page.waitForTimeout(WINDOW_MS);
  expect(lists, 'the list was read again while its scan was running').toEqual([]);

  // Stop the scan: the other specs' analyses wait for it.
  await request.post(`/api/jobs/${scanJob}/cancel`, { headers: AUTH_HEADERS });
  await expect.poll(scanning, { timeout: 30_000 }).toBe(false);
  await page.waitForTimeout(SETTLE_MS);
  expect(lists, 'the list is read once when the scan ends').toHaveLength(1);

  expect(report, report.join('\n')).toEqual([]);
});
