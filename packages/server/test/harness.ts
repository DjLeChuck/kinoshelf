import { stat } from 'node:fs/promises';
import { Database, KinoshelfError, type ImageFetcher } from '@kinoshelf/core';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Config, MetadataProvider } from '@kinoshelf/core';
import {
  FakeProvider,
  cleanup as cleanupDirectories,
  makeDir,
  movie,
  put,
} from '@kinoshelf/core/testing';
import { buildApp, type AppOptions } from '../src/app.js';
import { generateApiKey, setApiKey } from '../src/auth.js';
import { migrated } from '../src/database.js';
import { EntryStore } from '../src/entries.js';
import { ExecutionStore, type Execution } from '../src/executions.js';
import { presentEntry } from '../src/routes.js';
import type { Prober } from '../src/probe.js';

const apps: FastifyInstance[] = [];

export { makeDir, put };

/** Registers an app built by a test, so `cleanup` closes it. */
export function track(app: FastifyInstance): FastifyInstance {
  apps.push(app);
  return app;
}

export async function cleanup(): Promise<void> {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await cleanupDirectories();
}

/** Knows two films, so a `Dune.2021` file matches and anything else is unrecognized. */
const base = new FakeProvider(
  [movie(438631, 'Dune', 2021), movie(348, 'Alien', 1979)],
  {},
  ({ title }, candidate) => title.toLowerCase().startsWith(candidate.title.toLowerCase()),
);

// A plain object, so a test can spread it and override one method.
export const fakeProvider: MetadataProvider = {
  name: base.name,
  searchMovies: (query) => base.searchMovies(query),
  searchSeries: (query) => base.searchSeries(query),
  getSeason: (id, season) => base.getSeason(id, season),
  getMovieDetails: (id) => base.getMovieDetails(id),
  getSeriesDetails: (id) => base.getSeriesDetails(id),
  getCollection: (id) => base.getCollection(id),
  listImages: (id) => base.listImages(id),
  listEpisodeImages: (id, season) => base.listEpisodeImages(id, season),
  listCollectionImages: (id) => base.listCollectionImages(id),
  imageUrl: (path, size) => base.imageUrl(path, size),
};

/** Reads no file: a codec chosen by the name, so a test can tell what was probed. */
export const fakeProber: Prober = async (path) => {
  const info = await stat(path);
  const picture = /probe(\d{3,4})/.exec(path)?.[1];
  return {
    video: path.includes('hevc') ? 'hevc' : 'h264',
    audio: 'aac 2.0',
    hdr: path.includes('hdr') ? 'hdr10' : null,
    audioLanguages: ['eng', 'fre'],
    subtitleLanguages: ['fre'],
    // `probe1080` in a name stands for a picture the name itself does not announce.
    picture: picture === undefined ? null : `${picture}p`,
    size: info.size,
    mtime: Math.floor(info.mtimeMs),
  };
};

/**
 * No test reaches the network: the provider's image addresses (`https://image.test/…`) are not
 * served, and the failure is instant. Left to the real `fetch`, a resolver that takes seconds to
 * answer made a transfer outlast the test's timeout on a CI runner.
 */
export const offlineImages: ImageFetcher = (url) =>
  Promise.reject(new KinoshelfError('execute.download-failed', { url, status: 'network' }));

export interface Harness {
  readonly app: FastifyInstance;
  readonly database: Database;
  readonly apiKey: string;
  readonly destination: string;
  /** An authenticated request. */
  readonly request: (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => Promise<LightMyRequestResponse>;
  /**
   * Validates a file and waits for the work to end, answering as the route did when it was
   * synchronous: the file with its `followers`. A request refused up front keeps its status.
   */
  readonly match: (entryId: string, body: object) => Promise<MatchAnswer>;
  /**
   * Undoes (or checks) a batch and waits for the task to end, answering as the route did when it
   * was synchronous: the report. A request refused up front keeps its status.
   */
  readonly undo: (batchId: string | null | undefined, body?: object) => Promise<MatchAnswer>;
  /**
   * A change of collection (`PUT …/collection`, a rename) and the wait for its task, answering as
   * the routes did when they were synchronous: the result. A request refused up front, or a dry
   * run, keeps its status.
   */
  readonly write: (method: 'PUT' | 'POST', url: string, payload?: object) => Promise<MatchAnswer>;
  /**
   * Organizes, completes or names the version of items of a library (`POST …/execute`) and waits for
   * the task that plans them again, answering as the route did when it was synchronous: a check is a
   * 200 with its report and `skipped`, a run a 202 with its `executions` and `skipped`, and what the
   * task refused keeps its status and its `{ error }`. A request refused up front keeps its own.
   */
  readonly select: (libraryId: string, body: object) => Promise<MatchAnswer>;
}

/** What `Harness.match` answers: the status and the body, read as a response's. */
export type MatchAnswer = Pick<LightMyRequestResponse, 'statusCode' | 'json'>;

/**
 * The two libraries organized in place that give every kind of work a destination. Both read the
 * same folder, which is all a test needs to find what was written in one place.
 */
/** The names and metadata most tests expect; the defaults are no-id and nfo. */
export const PINNED = { naming: 'with-id', metadata: 'none' } as const;

export const librariesAt = (root: string) =>
  [
    { id: 'films', name: 'Films', source: root, type: 'movie' },
    { id: 'shows', name: 'Shows', source: root, type: 'series' },
  ] as const;

/** The same two libraries, as the text of a `config.yaml`. */
export const librariesYaml = (root: string): string =>
  `naming: with-id\nmetadata: none\n` +
  `libraries:\n  - {id: films, name: Films, source: ${root}, type: movie}\n` +
  `  - {id: shows, name: Shows, source: ${root}, type: series}\n`;

/** `realProvider` skips the fake TMDB, to exercise the key lookup. */
export async function harness(
  overrides: Partial<AppOptions> & { config?: Config; realProvider?: boolean } = {},
): Promise<Harness> {
  const { realProvider = false, ...options } = overrides;
  const database = migrated(new Database(':memory:'));
  const apiKey = generateApiKey();
  setApiKey(database, apiKey);
  const destination = await makeDir();
  const app = await buildApp({
    version: '1.2.3',
    configDir: '/nonexistent',
    database,
    env: {},
    ...(!realProvider && { createProvider: () => fakeProvider }),
    // Nothing in a test is a real video: the real `ffprobe` has its own test.
    prober: fakeProber,
    fetchImage: offlineImages,
    // Nothing is probed for a size either, unless a test gives the sizes it wants.
    sizeReader: () => Promise.resolve(undefined),
    ...options,
    // A test's own config still gets the profile most tests expect, unless it sets one.
    config: { ...PINNED, ...(options.config ?? { libraries: [...librariesAt(destination)] }) },
  });
  apps.push(app);
  const request: Harness['request'] = (method, url, payload) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${apiKey}` },
      ...(payload && { payload }),
    });
  return {
    app,
    database,
    apiKey,
    destination,
    request,
    write: async (method, url, payload) => {
      const started = await request(method, url, payload);
      if (started.statusCode !== 202) {
        return started;
      }
      const library = /^\/api\/libraries\/([^/]+)\//.exec(url)?.[1] ?? '';
      for (;;) {
        const { write } = (
          await request('GET', `/api/libraries/${library}/collection/write`)
        ).json<{
          write: { status: string; result: object | null; error: object | null } | null;
        }>();
        if (write?.status === 'done') {
          return { statusCode: 200, json: (() => write.result) as MatchAnswer['json'] };
        }
        if (write?.status === 'failed') {
          return { statusCode: 500, json: (() => ({ error: write.error })) as MatchAnswer['json'] };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    select: async (libraryId, body) => {
      const url = `/api/libraries/${libraryId}/execute`;
      const started = await request('POST', url, body);
      if (started.statusCode !== 202) {
        return started;
      }
      for (;;) {
        const { task } = (await request('GET', url)).json<{
          task: {
            status: string;
            dryRun: boolean;
            report: object | null;
            executions: object[] | null;
            skipped: string[];
            error: { code: string; params?: object } | null;
          } | null;
        }>();
        if (task?.status === 'done') {
          const { report, executions, skipped } = task;
          return {
            statusCode: task.dryRun ? 200 : 202,
            json: (() =>
              task.dryRun
                ? { ...report, skipped }
                : { executions, skipped }) as MatchAnswer['json'],
          };
        }
        if (task?.status === 'failed') {
          return { statusCode: 409, json: (() => ({ error: task.error })) as MatchAnswer['json'] };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    undo: async (batchId, body) => {
      const started = await request('POST', `/api/batches/${String(batchId)}/undo`, body);
      if (started.statusCode !== 202) {
        return started;
      }
      for (;;) {
        const { undo } = (await request('GET', `/api/batches/${String(batchId)}/undo`)).json<{
          undo: { status: string; report: object | null; error: object | null } | null;
        }>();
        if (undo?.status === 'done') {
          return { statusCode: 200, json: (() => undo.report) as MatchAnswer['json'] };
        }
        if (undo?.status === 'failed') {
          return { statusCode: 500, json: (() => ({ error: undo.error })) as MatchAnswer['json'] };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    match: async (entryId, body) => {
      const started = await request('POST', `/api/entries/${entryId}/match`, body);
      if (started.statusCode !== 202) {
        return started;
      }
      for (;;) {
        const state = await request('GET', `/api/entries/${entryId}/match`);
        const answer = state.json<{
          status: string;
          entry?: object;
          followers?: string[];
          error?: object;
        }>();
        if (answer.status === 'done') {
          return {
            statusCode: 200,
            json: (() => ({ ...answer.entry, followers: answer.followers })) as MatchAnswer['json'],
          };
        }
        if (answer.status === 'failed') {
          return {
            statusCode: 500,
            json: (() => ({ error: answer.error })) as MatchAnswer['json'],
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
  };
}

/**
 * The files of a job, shaped as `match` answers one. No route lists them (the web reads the
 * arrivals and the libraries); tests read the store to see what an analysis decided.
 */
export function jobEntries<T>(h: Pick<Harness, 'database'>, jobId: string): T[] {
  return new EntryStore(h.database)
    .list(jobId)
    .map((entry) => JSON.parse(JSON.stringify(presentEntry(entry))) as T);
}

/** A queued transfer and how it went, read from the store (the web follows the history instead). */
export function executionOf(h: Pick<Harness, 'database'>, id: string): Execution {
  const execution = new ExecutionStore(h.database).get(id);
  if (!execution) {
    throw new Error(`no execution ${id}`);
  }
  return execution;
}

/** The batch a finished transfer made. */
export function batchOf(h: Pick<Harness, 'database'>, executionId: string): string {
  const { batchId } = executionOf(h, executionId);
  if (batchId === null) {
    throw new Error(`execution ${executionId} made no batch`);
  }
  return batchId;
}
