import type { Artwork } from './artwork.js';
import { access, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import {
  errnoCode,
  buildProfile,
  expectedNfoPaths,
  libraryProfile,
  KinoshelfError,
  findSubtitles,
  libraryId,
  checkNaming,
  type CustomNames,
  type ExternalSubtitle,
  type MovieDetails,
  type PlanItem,
  type SeriesDetails,
  type Config,
  type ConfigEdit,
  type LibraryConfig,
  type Metadata,
  type Naming,
} from '@kinoshelf/core';
import type { FastifyInstance } from 'fastify';
import { ApiError } from './api-error.js';
import type { ImdbNfo } from './imdb-nfo.js';
import type { NfoRegenerator, NfoTasks } from './nfo-regenerate.js';
import { hasCollections, type CollectionEditor, type CollectionStore } from './collections.js';
import { presentWrite, writeTaskSchema } from './collection-routes.js';
import type { LibraryPlanTask, LibraryPlanTasks } from './library-plan-tasks.js';
import type { WriteTasks } from './collection-tasks.js';
import { toCandidate, type CandidateBody } from './candidate-body.js';
import { isSystemFolder, resolvedPath, sharesFolder } from './system-paths.js';
import { largestFirst } from './versions.js';
import { isInside } from './notify/paths.js';
import type { SeriesFilesStore } from './series-files.js';
import {
  compare,
  knownOf,
  missingOf,
  type Completeness,
  type EpisodeReport,
} from './completeness.js';
import type { Execution, ExecutionStore } from './executions.js';
import type { Probe, ProbeQueue } from './probe.js';
import type { ExecutionReport } from './service.js';
import type { EntryStore } from './entries.js';
import type { EventBus, EventScope } from './events.js';
import type { JobStore } from './jobs.js';
import {
  ITEM_FILTERS,
  ITEM_SORTS,
  itemId,
  profileWrites,
  isUnsettled,
  resolutionOfItem,
  SHOW_FILTERS,
  SHOW_SORTS,
  SORT_DIRECTIONS,
  STATE_FILTERS,
  type ItemSort,
  type ShowSort,
  type SortDirection,
  type StateFilter,
  type RowCollection,
  type ItemState,
  type ShowStateFilter,
  type LibraryItem,
  type LibraryItemStore,
} from './library-items.js';
import type { ProgressTracker } from './progress.js';
import type { JobRunner } from './runner.js';
import {
  errorSchema,
  jobSchema,
  libraryCreateSchema,
  libraryItemSchema,
  workSchema,
  collectionSchema,
  fileSchema,
  matchBodySchema,
  versionSchema,
  libraryNamesSchema,
  libraryPatchSchema,
  librarySchema,
  namingReportSchema,
  paging,
  pathString,
  planTaskSchema,
  sizeSchema,
  progressSchema,
  transferProgressSchema,
  seasonSchema,
  showSchema,
  type Paging,
  MAX_SELECTION,
} from './schemas.js';
import type { ConfigStore } from './settings.js';

export interface LibraryContext {
  readonly config: ConfigStore;
  /** Kinoshelf's own folder: no library may read it, nor hold it. */
  readonly configDir: string;
  readonly jobs: JobStore;
  readonly entries: EntryStore;
  readonly items: LibraryItemStore;
  readonly executions: ExecutionStore;
  readonly probes: ProbeQueue;
  /** The missing episodes of a show, counted on opening it (and in the background otherwise). */
  readonly completeness: Completeness;
  readonly seriesFiles: SeriesFilesStore;
  /** Says whether the images of a work can be changed from its page, and which are there. */
  readonly artwork: Artwork;
  /** The collections of movies: what the provider says, and what the owner decided. */
  readonly collections: CollectionStore;
  /** Changes the collection of movies and writes their NFO again. */
  readonly collectionEditor: CollectionEditor;
  /** The changes of collection in flight: one per library, followed by the page. */
  readonly collectionWrites: WriteTasks;
  /** An undo, a tidy-up or a run of IMDb ratings is rewriting files: a change of collection waits. */
  readonly writeBlocked: () => boolean;
  readonly imdbNfo: ImdbNfo;
  /** Writes a library's NFO again from what TMDB says today. */
  readonly nfoRegenerator: NfoRegenerator;
  /** The regenerations in flight: one per library, followed by the page. */
  readonly nfoTasks: NfoTasks;
  /** A scan, a transfer, an undo, a tidy-up or another change of NFO is running. */
  readonly regenerateBlocked: () => boolean;
  /** Plans and queues the transfers of a scan's files (see `POST /api/plans/{id}/execute`). */
  readonly batch: {
    readonly dryRun: (
      jobId: string,
      entryIds: readonly string[],
      overrides?: ReadonlyMap<string, PlanItem>,
    ) => Promise<ExecutionReport>;
    readonly enqueue: (jobId: string, entryIds: readonly string[]) => Execution;
    /** Plans the version names of movies (see `Service.planVersions`). */
    readonly planVersions: (
      jobId: string,
      targets: readonly { entryId: string; path: string }[],
      screenSize?: string,
      onProgress?: (done: number, total: number, current: string) => void,
    ) => Promise<{
      ready: Map<string, PlanItem>;
      refused: Map<string, PlanItem>;
      failed: Map<string, Error>;
    }>;
    /** Plans again, against the disk as it is, what the scan planned (see `Service.planLive`). */
    readonly planLive: (
      jobId: string,
      libraryId: string,
      targets: readonly { entryId: string; path: string }[],
      onProgress?: (done: number, total: number, current: string) => void,
    ) => Promise<{
      ready: Map<string, PlanItem>;
      refused: Map<string, PlanItem>;
      unchanged: Set<string>;
      gone: Set<string>;
      failed: Map<string, Error>;
    }>;
    readonly commitPlans: (ready: ReadonlyMap<string, PlanItem>) => void;
  };
  /** The Organize, Complete and version renames being planned: one per library, followed by the page. */
  readonly planTasks: LibraryPlanTasks;
  /** Tells the log (under `scan`) that planning a work again failed, the others going on. */
  readonly planFailed: (libraryId: string, error: Error) => void;
  /** The provider's details of a work, for the page of one item. */
  readonly details: (
    kind: 'movie' | 'series',
    tmdbId: number,
  ) => Promise<MovieDetails | SeriesDetails | null>;
  readonly events: EventBus;
  readonly runner: JobRunner;
  /** A scan, a transfer, an undo or a tidy-up runs: what rewrites files of the library must wait. */
  readonly busy: () => boolean;
  readonly progress: ProgressTracker;
  /** Shapes a job like `GET /api/jobs/{id}`. */
  readonly presentJob: (job: ReturnType<JobStore['create']>) => unknown;
}

const presentPlanTask = (task: LibraryPlanTask) => ({ ...task });

type Kind = 'movie' | 'series';
type Into = { movie?: string; series?: string };
type Mode = 'copy' | 'hardlink' | 'move';
type Replace = NonNullable<LibraryConfig['replace']>;

interface CreateBody {
  name: string;
  source: string;
  type?: Kind;
  into?: Into;
  naming?: Naming;
  metadata?: Metadata;
  names?: CustomNames;
  replace?: Replace;
  mode?: Mode;
  threshold?: number;
  watch?: boolean;
}

/** `null` removes an optional field. */
interface PatchBody {
  name?: string;
  source?: string;
  type?: Kind;
  into?: Into | null;
  naming?: Naming | null;
  metadata?: Metadata | null;
  names?: CustomNames | null;
  replace?: Replace | null;
  mode?: Mode | null;
  threshold?: number | null;
  watch?: boolean;
}

/** A path the library names must be a folder that exists now, not a typo found at the first scan. */
async function requireFolder(path: string, configDir: string): Promise<void> {
  // A relative path would be read from wherever the server happens to run.
  if (!isAbsolute(path)) {
    throw new ApiError(400, 'fs.not-absolute');
  }
  // Judged where it ends up: `..` and links can lead anywhere the name does not say.
  if (await isSystemFolder(path)) {
    throw new ApiError(422, 'fs.system-folder', { path });
  }
  // The config folder holds `replaced/`, `backups/` and the database: scanned as media, they would
  // be offered as arrivals, tidied or renamed.
  if (sharesFolder(await resolvedPath(path), await resolvedPath(configDir))) {
    throw new ApiError(422, 'library.source-in-config');
  }
  try {
    if (!(await stat(path)).isDirectory()) {
      throw new ApiError(422, 'fs.not-a-directory', { path });
    }
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    const code = errnoCode(error);
    throw code === 'EACCES'
      ? new ApiError(422, 'fs.unreadable', { path })
      : new ApiError(422, 'fs.not-found', { path });
  }
}

async function validate(body: PatchBody, configDir: string): Promise<void> {
  if (body.source) {
    await requireFolder(body.source, configDir);
  }
  if (body.names) {
    // The core's own refusal, with its code and parameters, says what is wrong with a name; the
    // config's check afterwards would only say that the library is not valid.
    checkNaming(body.names);
  }
}

/** Where each library's folder really is, links resolved, to compare what the disk reads. */
async function realSources(libraries: readonly LibraryConfig[]): Promise<Map<string, string>> {
  return new Map(
    await Promise.all(
      libraries.map(async (library): Promise<[string, string]> => [
        library.id,
        await resolvedPath(library.source),
      ]),
    ),
  );
}

function requireSourceFree(
  libraries: readonly LibraryConfig[],
  source: string,
  real: string,
  realOthers: ReadonlyMap<string, string>,
  own?: string,
): void {
  const others = libraries.filter((library) => library.id !== own);
  // The real place of a library not seen when the paths were resolved (a race with another
  // request) is its written one.
  const placeOf = (library: LibraryConfig): string => realOthers.get(library.id) ?? library.source;
  const same = others.find((library) => library.source === source || placeOf(library) === real);
  if (same) {
    throw new ApiError(409, 'library.source-taken', { name: same.name });
  }
  // A folder inside another is read by both: the files of the inner one belong to two scans, and
  // a downloads folder holding a library would offer the library's own files as arrivals.
  const nested = others.find(
    (library) =>
      isInside(source, library.source) ||
      isInside(library.source, source) ||
      isInside(real, placeOf(library)) ||
      isInside(placeOf(library), real),
  );
  if (nested) {
    throw new ApiError(409, 'library.source-overlaps', { name: nested.name });
  }
}

/** The folder a file came in and which series of it: only the list of items fills it in. */
interface ReleaseOf {
  readonly release: string | null;
  readonly cluster: number;
  readonly files: number;
}

const presentItem = (item: LibraryItem, release?: ReleaseOf): unknown => ({
  id: itemId(item.path),
  path: item.path,
  state: item.state,
  kind: item.kind,
  title: item.title,
  year: item.year,
  tmdbId: item.tmdbId,
  season: item.season,
  episode: item.episode,
  episodeEnd: item.episodeEnd,
  resolution: resolutionOfItem(item),
  nfo: item.nfo,
  poster: item.poster,
  fanart: item.fanart,
  logo: item.logo,
  thumb: item.thumb,
  unavailable: item.unavailable,
  entryId: item.entryId,
  release: release?.release ?? null,
  cluster: release ? release.cluster : null,
  releaseFiles: release ? release.files : null,
});

const presentSubtitle = ({ language, forced, sdh }: ExternalSubtitle) => ({
  language: language ?? null,
  forced,
  sdh,
});

const presentFile = (probe: Probe | null | undefined): unknown =>
  probe
    ? {
        video: probe.video,
        audio: probe.audio,
        hdr: probe.hdr,
        audioLanguages: probe.audioLanguages,
        subtitleLanguages: probe.subtitleLanguages,
        size: probe.size,
        unreadable: probe.unreadable ?? null,
      }
    : null;

/** The file of a work as a version: what a list needs to name it, run it, and tell its NFO. */
const presentVersion = (item: LibraryItem, probe?: Probe | null): unknown => ({
  id: itemId(item.path),
  path: item.path,
  state: item.state,
  resolution: resolutionOfItem(item),
  nfo: item.nfo,
  entryId: item.entryId,
  file: presentFile(probe),
});

const STATE_ORDER: readonly ItemState[] = ['review', 'unrecognized', 'rename', 'incomplete', 'ok'];

/** `false` when any version lacks the file, `null` when none is told to write it. */
const allThere = (values: readonly (boolean | null)[]): boolean | null =>
  values.every((value) => value === null) ? null : !values.includes(false);

/**
 * An entry of a list: the first file with the state and files of all its versions. A movie held
 * in two qualities is one entry, which needs renaming when any version does.
 */
const presentCollection = (collection: RowCollection | undefined) =>
  collection
    ? {
        key: collection.key,
        name: collection.name,
        custom: collection.key.startsWith('custom:'),
        held: collection.held,
        total: collection.total,
      }
    : null;

const presentWork = (
  work: readonly LibraryItem[],
  probeOf: (path: string) => Probe | undefined,
  release?: ReleaseOf,
): unknown => {
  const [first] = work;
  if (!first) {
    return undefined;
  }
  const state = STATE_ORDER.find((candidate) => work.some((item) => item.state === candidate));
  // The entry stands for the file that waits for a person when there is one: validating it must
  // reach that file's entry, not the first version's.
  const lead = work.find((item) => item.state === 'review') ?? first;
  return {
    ...(presentItem(lead, release) as object),
    state: state ?? first.state,
    nfo: allThere(work.map((item) => item.nfo)),
    poster: allThere(work.map((item) => item.poster)),
    fanart: allThere(work.map((item) => item.fanart)),
    logo: allThere(work.map((item) => item.logo)),
    thumb: allThere(work.map((item) => item.thumb)),
    // The versions of a movie are one work: what TMDB lacks for one it lacks for all.
    unavailable: [...new Set(work.flatMap((item) => item.unavailable))],
    versions: largestFirst(work, resolutionOfItem).map((item) =>
      presentVersion(item, probeOf(item.path)),
    ),
  };
};

/** The year of an ISO date, if there is one. */
const yearOf = (date: string | undefined): number | null =>
  date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null;

const find = (config: Config, id: string): LibraryConfig => {
  const library = config.libraries?.find((candidate) => candidate.id === id);
  if (!library) {
    throw new ApiError(404, 'library.not-found');
  }
  return library;
};

/** `config.yaml` is the only home of libraries: every route edits it through the store. */
const imagesSchema = {
  type: 'object',
  nullable: true,
  description:
    'Which images the profile writes are on the disk (`poster`, `fanart`, `logo`), `null` when ' +
    'they cannot be changed from here: the profile writes none, or the work has no folder of its ' +
    'own. `GET .../images` can be asked only when this is not `null`.',
  required: ['poster', 'fanart', 'logo'],
  properties: {
    poster: { type: 'boolean' },
    fanart: { type: 'boolean' },
    logo: { type: 'boolean' },
  },
} as const;

const nfoFilesSchema = {
  type: 'array',
  description:
    'The NFO the profile wants for this item, checked on the disk now: the shared `movie.nfo` of ' +
    'a movie, the `<file>.nfo` of an episode. Empty when it writes none.',
  items: {
    type: 'object',
    required: ['path', 'present'],
    properties: { path: { type: 'string' }, present: { type: 'boolean' } },
  },
} as const;

/** A path is there, asked without holding the server: a busy or sleeping disk can take seconds. */
const isThere = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const ratingSchema = {
  type: 'object',
  nullable: true,
  required: ['value', 'votes'],
  properties: { value: { type: 'number' }, votes: { type: 'integer' } },
} as const;

const ratingsSchema = {
  type: 'object',
  description:
    "The vote averages on a scale of 10. IMDb's is there only when the setting is on and the work is in the downloaded file.",
  required: ['tmdb', 'imdb'],
  properties: { tmdb: ratingSchema, imdb: ratingSchema },
} as const;

/**
 * What the scan of a library is about: the library itself when it is organized in place, the
 * arrival folder when it is one (what is scanned there waits in Arrivals, it is no library's list).
 */
const scopeOfScan = (jobId: string, library: LibraryConfig): EventScope =>
  library.type === undefined
    ? { jobIds: [jobId], folderIds: [library.id] }
    : { jobIds: [jobId], libraryIds: [library.id] };

export function registerLibraryRoutes(api: FastifyInstance, ctx: LibraryContext): void {
  const { config: store, jobs, entries, items, probes, events, runner } = ctx;

  const present = (library: LibraryConfig): unknown => {
    const last = jobs.lastScan(library.id, library.source);
    return {
      id: library.id,
      name: library.name,
      source: library.source,
      type: library.type ?? null,
      into: library.into ?? null,
      naming: library.naming ?? null,
      metadata: library.metadata ?? null,
      names: library.names ?? null,
      replace: library.replace ?? null,
      mode: library.mode ?? null,
      threshold: library.threshold ?? null,
      watch: library.watch ?? false,
      lastScan: last
        ? { jobId: last.id, status: last.status, leftOut: jobs.leftOut(last.id).length }
        : null,
      scanning: jobs.scanPending(library.id, library.source),
    };
  };
  const write = async (makeLibraries: (current: Config) => LibraryConfig[]): Promise<Config> => {
    // The config checks the whole set (exactly one of `type` / `into`, `into` naming libraries of
    // the right type) before writing anything: its refusal is the request's.
    const next = await store
      .update((current): ConfigEdit[] => [{ path: ['libraries'], value: makeLibraries(current) }])
      .catch((error: unknown) => {
        throw error instanceof KinoshelfError && error.info.code === 'config.invalid'
          ? new ApiError(422, 'library.invalid', {
              detail: String(error.info.params?.detail ?? ''),
            })
          : error;
      });
    events.emit('settings');
    return next;
  };
  const idParams = { type: 'object', properties: { id: { type: 'string' } } } as const;

  api.get(
    '/api/libraries',
    {
      schema: {
        summary: 'The libraries, with the state of their last scan',
        description:
          'A library is a source folder (what a scan reads). With a `type` it is organized in place ' +
          'and is also a destination; with `into` (the ids of a movie and a series library) it is ' +
          'an arrival folder, with its own mode. `naming` and `metadata` go with `type`, `mode` with `into`; ' +
          'a field that is `null` follows the global setting. ' +
          '`lastScan` is the latest scan of the whole source, queued, running, failed or done ' +
          '(its job in `GET /api/jobs/{id}`); what the library holds is `GET /api/libraries/{id}/items`.',
        response: { 200: { type: 'array', items: librarySchema }, 401: errorSchema },
      },
    },
    () => (store.config.libraries ?? []).map(present),
  );

  api.post<{ Body: { names: CustomNames } }>(
    '/api/naming/preview',
    {
      schema: {
        summary: 'Check a library’s own names and show what they give',
        description:
          'The same check as `names` of `POST /api/libraries`, without saving: the names of a ' +
          'type go together (a movie’s folder and file, or a series’ folder, season folder and ' +
          'episode file). `complete` is a video that gave everything (ids, size, source, group, ' +
          'codecs), `bare` one that gave only the work: what is optional is left out. A name that ' +
          'cannot be used is a 422 with the core’s code (`profile.name-not-unique`, ' +
          '`profile.names-incomplete`, `profile.unknown-variable`, `profile.invalid-path`, `template.*`); ' +
          '`warnings` do not stop it from being used.',
        body: {
          type: 'object',
          required: ['names'],
          additionalProperties: false,
          properties: { names: libraryNamesSchema },
        },
        response: { 200: namingReportSchema, 400: errorSchema, 401: errorSchema, 422: errorSchema },
      },
    },
    (request) => {
      const { preview, warnings } = checkNaming(request.body.names);
      const paths = ({ movie, episode }: typeof preview.complete) => ({
        movie: [...movie.path],
        episode: [...episode.path],
      });
      return { complete: paths(preview.complete), bare: paths(preview.bare), warnings };
    },
  );

  api.post<{ Body: CreateBody }>(
    '/api/libraries',
    {
      schema: {
        summary: 'Add a library',
        description:
          'The id is made from the name; a library organized in place (`type`) is scanned at once. The source must be an existing ' +
          'folder (422 `fs.not-found`, `fs.not-a-directory`, `fs.unreadable`), exactly one of `type` and `into` is given and `into` names libraries of the right type (422 `library.invalid`), no other library may have the same source (409 ' +
          '`library.source-taken`) nor one that contains it or lies inside it (409 `library.source-overlaps`).',
        body: libraryCreateSchema,
        response: {
          201: librarySchema,
          400: errorSchema,
          401: errorSchema,
          409: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      await validate(body, ctx.configDir);
      // Written without `..` or a trailing slash; the links are only resolved to compare.
      const source = resolve(body.source);
      const real = await resolvedPath(source);
      const realOthers = await realSources(store.config.libraries ?? []);
      let created: LibraryConfig | undefined;
      await write((current) => {
        const libraries = current.libraries ?? [];
        requireSourceFree(libraries, source, real, realOthers);
        const id = libraryId(body.name, new Set(libraries.map((library) => library.id)));
        created = {
          id,
          name: body.name,
          source,
          ...(body.type !== undefined && { type: body.type }),
          ...(body.into !== undefined && { into: body.into }),
          ...(body.naming !== undefined && { naming: body.naming }),
          ...(body.metadata !== undefined && { metadata: body.metadata }),
          ...(body.names !== undefined && { names: body.names }),
          ...(body.replace !== undefined && { replace: body.replace }),
          ...(body.mode !== undefined && { mode: body.mode }),
          ...(body.threshold !== undefined && { threshold: body.threshold }),
          ...(body.watch !== undefined && { watch: body.watch }),
        };
        return [...libraries, created];
      });
      // What a library holds is known from the start: the arrivals are compared with it, so its
      // scan is queued with the library, ahead of anything that comes after.
      if (created?.type) {
        const scan = jobs.create(created.source, false, created.id);
        events.emitIn(scopeOfScan(scan.id, created), 'jobs');
        runner.kick();
      }
      return reply.code(201).send(present(created as LibraryConfig));
    },
  );

  api.patch<{ Params: { id: string }; Body: PatchBody }>(
    '/api/libraries/:id',
    {
      schema: {
        summary: 'Change a library',
        description:
          'Only what is sent changes; `null` removes `naming`, `metadata`, `mode`, `threshold`, `replace` or `into`; ' +
          'the type never changes. The id never changes. ' +
          'Same validation as `POST /api/libraries`. Files already planned keep the settings they ' +
          'were planned with; the next scan uses the new ones.',
        params: idParams,
        body: libraryPatchSchema,
        response: {
          200: librarySchema,
          400: errorSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const previous = find(store.config, id);
      await validate(request.body, ctx.configDir);
      const source = request.body.source === undefined ? undefined : resolve(request.body.source);
      const real = source === undefined ? undefined : await resolvedPath(source);
      const realOthers = await realSources(store.config.libraries ?? []);
      let updated: LibraryConfig | undefined;
      await write((current) => {
        const existing = find(current, id);
        const libraries = current.libraries ?? [];
        if (source !== undefined && real !== undefined) {
          requireSourceFree(libraries, source, real, realOthers, id);
        }
        const merged: Record<string, unknown> = { ...existing };
        for (const [key, value] of Object.entries(request.body)) {
          if (value === null) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete merged[key];
          } else if (value !== undefined) {
            merged[key] = key === 'source' ? source : value;
          }
        }
        updated = merged as unknown as LibraryConfig;
        return libraries.map((library) =>
          library.id === id ? (updated as LibraryConfig) : library,
        );
      });
      if (source !== undefined && source !== previous.source) {
        // What the old folder held is not what the new one holds: the next scan tells.
        items.forget(id);
        ctx.completeness.forget(id);
      }
      return present(updated as LibraryConfig);
    },
  );

  api.delete<{ Params: { id: string } }>(
    '/api/libraries/:id',
    {
      schema: {
        summary: 'Remove a library',
        description:
          'Forgets the library and what its scans saw: its files stay where they are, and the jobs ' +
          'it started keep their history. 409 `library.in-use` while an arrival folder sends its ' +
          'files to it.',
        params: idParams,
        response: { 204: { type: 'null' }, 401: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      find(store.config, id);
      await write((current) => {
        find(current, id);
        const user = (current.libraries ?? []).find(
          ({ into }) => into?.movie === id || into?.series === id,
        );
        if (user) {
          throw new ApiError(409, 'library.in-use', { name: user.name });
        }
        return (current.libraries ?? []).filter((library) => library.id !== id);
      });
      // A library made again under the same name gets the same id: it starts empty.
      items.forget(id);
      ctx.completeness.forget(id);
      return reply.code(204).send();
    },
  );

  api.post<{ Params: { id: string } }>(
    '/api/libraries/:id/scan',
    {
      schema: {
        summary: 'Scan a library now',
        description:
          'Queues an analysis of the whole source with the library’s settings; nothing is written ' +
          'to the disk. Poll `GET /api/jobs/{id}` (or follow the `jobs` event), then read ' +
          '`GET /api/libraries/{id}/items` and run chosen items with `POST /api/libraries/{id}/execute`. ' +
          '409 `library.scan-in-progress` while a scan of this library is queued or running.',
        params: idParams,
        response: { 202: jobSchema, 401: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    (request, reply) => {
      const library = find(store.config, request.params.id);
      if (jobs.scanPending(library.id, library.source)) {
        throw new ApiError(409, 'library.scan-in-progress');
      }
      const job = jobs.create(library.source, false, library.id);
      events.emitIn(scopeOfScan(job.id, library), 'jobs');
      runner.kick();
      return reply.code(202).send(ctx.presentJob(job));
    },
  );

  api.post<{ Params: { id: string }; Body: { path: string; candidate?: CandidateBody } }>(
    '/api/libraries/:id/rescan',
    {
      schema: {
        summary: 'Scan one folder of a library again',
        description:
          'Queues an analysis of a movie’s folder, a show’s or a season’s (or a file), read as it ' +
          'would be inside a scan of the whole source. When it ends, the rows under that path ' +
          'replace the library’s; the others stay. The library must hold a type. 422 ' +
          '`library.outside` for a path that is not strictly inside the source, `fs.not-found` for ' +
          'one that is gone; 409 `library.scan-in-progress` while a scan of this library is queued ' +
          'or running. With a `candidate` (the work the folder was wrongly matched to is corrected), ' +
          'its files are named after that work rather than searched for, so the rows come back ' +
          'to rename; the candidate must be of the library’s type (422 `library.wrong-type`).',
        params: idParams,
        body: {
          type: 'object',
          required: ['path'],
          properties: {
            path: pathString,
            candidate: matchBodySchema,
          },
          additionalProperties: false,
        },
        response: {
          202: jobSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const library = find(store.config, request.params.id);
      if (library.type === undefined) {
        throw new ApiError(409, 'library.not-typed');
      }
      const path = resolve(request.body.path);
      if (path === library.source || !isInside(path, library.source)) {
        throw new ApiError(422, 'library.outside');
      }
      await stat(path).catch(() => {
        throw new ApiError(422, 'fs.not-found', { path });
      });
      if (jobs.scanPending(library.id, library.source)) {
        throw new ApiError(409, 'library.scan-in-progress');
      }
      const { candidate } = request.body;
      if (candidate && candidate.kind !== library.type) {
        throw new ApiError(422, 'library.wrong-type', { name: library.name });
      }
      const job = jobs.create(
        path,
        false,
        library.id,
        true,
        candidate ? toCandidate(candidate) : undefined,
      );
      events.emitIn(scopeOfScan(job.id, library), 'jobs');
      runner.kick();
      return reply.code(202).send(ctx.presentJob(job));
    },
  );

  api.get<{
    Params: { id: string };
    Querystring: Paging & {
      state?: StateFilter;
      multi?: boolean;
      q?: string;
      collection?: string;
      sort?: ItemSort;
      dir?: SortDirection;
    };
  }>(
    '/api/libraries/:id/items',
    {
      schema: {
        summary: 'What a library holds, as its last scan saw it',
        description:
          'Read from the snapshot a scan leaves, never from the disk: listing costs nothing, and ' +
          'transfers and undos keep it in step. `state` filters (`missing-nfo` and ' +
          '`missing-artwork` look at the files, so one without either shows under both); `q` ' +
          'matches the title or the file name; `multi=true` keeps the works held in several ' +
          'versions, whatever the state. `counts` do not depend on the filters. ' +
          '`scannedAt` is `null` until a scan of the source has ended; `scan` is the one queued ' +
          'or running. `writes` says which columns the profile gives a page. In a movie library ' +
          'that writes NFO, `collections` is true and `collection` (a key `tmdb:<id>` or ' +
          '`custom:<name>`, see `GET /api/libraries/{id}/collections`) narrows the list to the ' +
          'movies filed under it. `sort` orders it (`title`, `year`), `dir` (`asc` or `desc`) ' +
          'turning it over; each sort has its own default direction.',
        params: idParams,
        querystring: {
          type: 'object',
          properties: {
            state: { type: 'string', enum: STATE_FILTERS },
            multi: { type: 'boolean' },
            q: { type: 'string', minLength: 1, maxLength: 200 },
            collection: { type: 'string', minLength: 1 },
            sort: { type: 'string', enum: ITEM_SORTS },
            dir: { type: 'string', enum: SORT_DIRECTIONS },
            ...paging,
          },
        },
        response: {
          200: {
            type: 'object',
            required: [
              'library',
              'scannedAt',
              'scan',
              'transfer',
              'counts',
              'total',
              'groups',
              'items',
            ],
            properties: {
              library: {
                type: 'object',
                required: ['writes', 'collections'],
                properties: {
                  collections: {
                    type: 'boolean',
                    description: 'The library files its movies under collections (it writes NFO).',
                  },
                  writes: {
                    type: 'object',
                    required: ['nfo', 'artwork', 'logo', 'thumb'],
                    properties: {
                      nfo: { type: 'boolean' },
                      artwork: { type: 'boolean' },
                      logo: { type: 'boolean' },
                      thumb: { type: 'boolean' },
                    },
                  },
                },
              },
              scannedAt: { type: 'string', format: 'date-time', nullable: true },
              scan: {
                type: 'object',
                nullable: true,
                required: ['jobId', 'status', 'progress', 'transfer'],
                properties: {
                  jobId: { type: 'string', format: 'uuid' },
                  status: { type: 'string', enum: ['queued', 'running'] },
                  /** Where the analysis is; null while it waits its turn. */
                  progress: progressSchema,
                  /** The transfer this scan waits behind, if any. */
                  transfer: transferProgressSchema,
                },
              },
              /** The transfer going on (the queue runs one at a time), so a page shows a batch it started. */
              transfer: transferProgressSchema,
              counts: {
                type: 'object',
                required: [
                  'all',
                  ...ITEM_FILTERS,
                  'missing-episodes',
                  'missing-show-files',
                  'incomplete-versions',
                ],
                description:
                  'A movie library counts movies, however many versions each has. A series library ' +
                  'counts shows, except `review` and `unrecognized`: those files belong to no show, ' +
                  'so they stay counted as files.',
                properties: Object.fromEntries(
                  [
                    'all',
                    ...ITEM_FILTERS,
                    'missing-episodes',
                    'missing-show-files',
                    'incomplete-versions',
                  ].map((key) => [key, { type: 'integer' }]),
                ),
              },
              total: { type: 'integer', description: 'Items matching the filters, for paging.' },
              groups: {
                type: 'integer',
                description:
                  'The same items counted as a validation settles them: the episodes of one release ' +
                  'and series are one.',
              },
              items: { type: 'array', items: workSchema },
            },
          },
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
          422: errorSchema,
        },
      },
    },
    (request) => {
      const library = find(store.config, request.params.id);
      if (library.type === undefined) {
        // An arrival folder holds what waits to go elsewhere: that is `GET /api/arrivals`.
        throw new ApiError(409, 'library.not-typed');
      }
      const profile = buildProfile(libraryProfile(library, store.config));
      const { state, multi, q, limit, offset, collection, sort, dir } = request.query;
      // A collection exists for a player only through the NFO: without one there is nothing to show.
      const collections = hasCollections(library, store.config);
      const page = items.page(library.id, {
        ...(state && { filter: state }),
        ...(multi && { multi }),
        ...(collections && collection && { collection }),
        // A series library's files to validate are listed as the groups a validation settles.
        ...(library.type === 'series' && { grouped: true }),
        ...(sort && { sort }),
        ...(dir && { dir }),
        ...(q && { query: q }),
        limit,
        offset,
      });
      const releases = ctx.entries.releasesOf(
        page.items.flatMap((item) => (item.entryId === null ? [] : [item.entryId])),
      );
      const probed = items.probesOf(
        library.id,
        page.works.flatMap((work) => work.map(({ path }) => path)),
      );
      const last = jobs.lastScan(library.id, library.source);
      const running = last?.status === 'queued' || last?.status === 'running' ? last : undefined;
      return {
        library: { writes: profileWrites(profile, library.type), collections },
        // A scan that found nothing leaves no row, yet it did end.
        scannedAt:
          items.scannedAt(library.id) ?? (last?.status === 'done' ? last.finishedAt : null),
        scan: running
          ? {
              jobId: running.id,
              status: running.status,
              progress: ctx.progress.of(running.id) ?? null,
              transfer:
                running.status === 'queued' ? (ctx.progress.runningTransfer() ?? null) : null,
            }
          : null,
        transfer: ctx.progress.runningTransfer() ?? null,
        counts: items.counts(library.id, library.type === 'series'),
        total: page.total,
        groups: page.groups,
        items: page.works.map((work) => {
          const entryId = work[0]?.entryId;
          return presentWork(
            work,
            (path) => probed.get(path),
            entryId == null ? undefined : releases.get(entryId),
          );
        }),
      };
    },
  );

  /**
   * The files that are versions of an item: those of a movie sit in its folder; an episode's NFO is
   * its own, so it stands alone. A file still to validate is no version of the film its guess names.
   */
  const versionFilesOf = (library: LibraryConfig, item: LibraryItem): LibraryItem[] =>
    item.kind === 'movie' && item.tmdbId !== null && !isUnsettled(item)
      ? largestFirst(
          items
            .inFolder(library.id, dirname(item.path))
            .filter(
              (row) => row.kind === 'movie' && row.tmdbId === item.tmdbId && !isUnsettled(row),
            ),
          resolutionOfItem,
        )
      : [item];

  api.get<{ Params: { id: string; itemId: string } }>(
    '/api/libraries/:id/items/:itemId',
    {
      schema: {
        summary: 'The page of one item of a library',
        description:
          'The item as the list gives it, plus what the provider knows of the work (summary, ' +
          'runtime in minutes, genres, `posterPath` and `backdropPath` for `GET /api/images`). ' +
          'Best effort: with no TMDB answer the fields are empty and the page still works. What ' +
          'lies on the disk (the files, `ffprobe`, subtitles, images, NFO) is read apart, by ' +
          '`.../files` and `.../presence`.',
        params: {
          type: 'object',
          properties: { id: { type: 'string' }, itemId: { type: 'string' } },
        },
        response: {
          200: {
            type: 'object',
            required: [
              ...libraryItemSchema.required,
              'overview',
              'runtime',
              'ratings',
              'genres',
              'posterPath',
              'backdropPath',
              'logoPath',
              'collectionChoice',
            ],
            properties: {
              ...libraryItemSchema.properties,
              collectionChoice: {
                type: 'object',
                nullable: true,
                description:
                  'The collection section of a movie of a library that writes NFO; `null` for ' +
                  'anything else. `tmdb` is what TMDB says whatever the owner decided, `choice` ' +
                  'what the NFO follows (`tmdb`, `none` or `custom` with `name`), `effective` the ' +
                  'collection the movie is filed under. `parts` lists the movies of the TMDB ' +
                  'collection with the ones the library holds (`present`); `customNames` are the ' +
                  'owner’s own collections of the library, for shortcuts.',
                required: ['tmdb', 'choice', 'name', 'effective', 'parts', 'customNames'],
                properties: {
                  tmdb: {
                    type: 'object',
                    nullable: true,
                    required: ['id', 'name'],
                    properties: { id: { type: 'integer' }, name: { type: 'string' } },
                  },
                  choice: { type: 'string', enum: ['tmdb', 'none', 'custom'] },
                  name: { type: 'string', nullable: true },
                  effective: collectionSchema,
                  parts: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['id', 'title', 'year', 'present'],
                      properties: {
                        id: { type: 'integer' },
                        title: { type: 'string' },
                        year: { type: 'integer', nullable: true },
                        present: { type: 'boolean' },
                      },
                    },
                  },
                  customNames: { type: 'array', items: { type: 'string' } },
                },
              },
              overview: { type: 'string', nullable: true },
              runtime: { type: 'integer', nullable: true },
              ratings: ratingsSchema,
              genres: { type: 'array', items: { type: 'string' } },
              posterPath: { type: 'string', nullable: true },
              backdropPath: { type: 'string', nullable: true },
              logoPath: { type: 'string', nullable: true },
            },
          },
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request) => {
      const library = find(store.config, request.params.id);
      const [item] = items.byItemIds(library.id, [request.params.itemId]);
      if (!item) {
        throw new ApiError(404, 'library.item-not-found');
      }
      const details =
        item.kind !== null && item.tmdbId !== null
          ? await ctx.details(item.kind, item.tmdbId).catch(() => null)
          : null;
      return {
        ...(presentItem(item) as object),
        overview: details?.overview ?? null,
        runtime: details?.kind === 'movie' ? (details.runtime ?? null) : null,
        ratings: { tmdb: details?.rating ?? null, imdb: details?.imdbRating ?? null },
        genres: details?.genres ?? [],
        posterPath: details?.posterPath ?? null,
        backdropPath: details?.backdropPath ?? null,
        logoPath: details?.logoPath ?? null,
        collectionChoice:
          item.kind === 'movie' && item.tmdbId !== null && !isUnsettled(item)
            ? collectionChoiceOf(library, item)
            : null,
      };
    },
  );

  api.get<{ Params: { id: string; itemId: string } }>(
    '/api/libraries/:id/items/:itemId/files',
    {
      schema: {
        summary: 'The files of an item, as ffprobe reads them, with their subtitles',
        description:
          'The files of the movie (this one alone for anything else), each with what `ffprobe` ' +
          'reads of it (`file`: codec, audio, size in bytes; read now unless the snapshot has it ' +
          'up to date) and the subtitle files lying beside it now. Read apart from the page of the ' +
          'item, which must not wait for the disk or for a probe: the page asks when it is shown, ' +
          'and drops the answer if the user moved on. Best effort: with no `ffprobe`, `file` is ' +
          'empty.',
        params: {
          type: 'object',
          properties: { id: { type: 'string' }, itemId: { type: 'string' } },
        },
        response: {
          200: {
            type: 'object',
            required: ['file', 'versions'],
            properties: {
              file: fileSchema,
              versions: {
                type: 'array',
                description:
                  'The files of the movie (this one alone for anything else), each read as `file` is.',
                items: { ...versionSchema },
              },
            },
          },
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request) => {
      const library = find(store.config, request.params.id);
      const [item] = items.byItemIds(library.id, [request.params.itemId]);
      if (!item) {
        throw new ApiError(404, 'library.item-not-found');
      }
      const files = versionFilesOf(library, item);
      const [probed, subtitles] = await Promise.all([
        Promise.all(files.map((row) => probes.now(library.id, row.path))),
        // What lies beside the video now, which a probe tied to its size and date cannot tell.
        Promise.all(files.map((row) => findSubtitles(row.path))),
      ]);
      return {
        file: presentFile(probed[files.findIndex((row) => row.path === item.path)]),
        versions: files.map((row, index) => ({
          ...(presentVersion(row, probed[index]) as object),
          subtitles: (subtitles[index] ?? []).map(presentSubtitle),
        })),
      };
    },
  );

  api.get<{ Params: { id: string; itemId: string } }>(
    '/api/libraries/:id/items/:itemId/presence',
    {
      schema: {
        summary: 'Which images and NFO of an item are on the disk',
        description:
          'Read apart from the page of the item, which must not wait for the disk: the page asks ' +
          'when it is shown, and drops the answer if the user moved on. `images` says which of the ' +
          'poster, fanart and logo are in place (`null` when they cannot be changed from here); ' +
          '`nfoFiles` the NFO the profile wants and whether each is there.',
        params: {
          type: 'object',
          properties: { id: { type: 'string' }, itemId: { type: 'string' } },
        },
        response: {
          200: {
            type: 'object',
            required: ['images', 'nfoFiles'],
            properties: { images: imagesSchema, nfoFiles: nfoFilesSchema },
          },
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request) => {
      const library = find(store.config, request.params.id);
      const [item] = items.byItemIds(library.id, [request.params.itemId]);
      if (!item) {
        throw new ApiError(404, 'library.item-not-found');
      }
      const files = versionFilesOf(library, item);
      const profile = buildProfile(libraryProfile(library, store.config));
      const folder = dirname(item.path);
      const expected =
        item.kind === null
          ? []
          : expectedNfoPaths(
              profile,
              item.kind,
              // A movie directly in the library's folder has none of its own: nothing is shared.
              folder === resolve(library.source) ? [] : [folder],
              files.map((row) => basename(row.path, extname(row.path))),
            );
      const [images, nfoFiles] = await Promise.all([
        ctx.artwork.presence(() => ctx.artwork.movie(library, item)),
        Promise.all(expected.map(async (path) => ({ path, present: await isThere(path) }))),
      ]);
      return { images, nfoFiles };
    },
  );

  /** The collection section of a movie's page. */
  const collectionChoiceOf = (library: LibraryConfig, item: LibraryItem) => {
    if (!hasCollections(library, store.config) || item.tmdbId === null) {
      return null;
    }
    const provider = ctx.collections.ofMovie(item.tmdbId);
    const override = ctx.collections.override(library.id, item.tmdbId);
    const effective = items.collectionsOf(library.id, [item.path]).get(item.path);
    const held = provider
      ? items.movieIdsIn(library.id, `tmdb:${String(provider.id)}`)
      : new Set<number>();
    return {
      tmdb: provider ? { id: provider.id, name: provider.name } : null,
      choice: override ? override.mode : 'tmdb',
      name: override?.mode === 'custom' ? override.name : null,
      effective: presentCollection(effective),
      parts: (provider?.parts ?? [])
        .map((part) => ({ ...part, present: held.has(part.id) }))
        .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.title.localeCompare(b.title)),
      customNames: ctx.collections.customNames(library.id),
    };
  };

  api.put<{
    Params: { id: string };
    Body: {
      items: string[];
      choice: 'tmdb' | 'none' | 'custom';
      name?: string;
    };
  }>(
    '/api/libraries/:id/collection',
    {
      schema: {
        summary: 'Change the collection of movies and write their NFO again',
        description:
          'The owner’s choice for each movie: `tmdb` (the one TMDB names, the default: it clears ' +
          'any override), `none`, or `custom` with a `name`. The choice is kept apart from TMDB’s ' +
          'record, so a refresh does not overwrite it. Only the `<set>` of the NFO changes, and ' +
          'nothing moves: the NFO is generated again as a whole, so one that was edited since is ' +
          'left as it is (`kept`). The batch can be undone from the history. Answers 202 at once: the ' +
          'change reads each movie and writes each NFO, so `GET /api/libraries/{id}/collection/write` ' +
          'follows it. 409 `library.no-collections` for a library that writes no NFO, 409 ' +
          '`collection.write-in-progress`, 409 `collection.write-busy` (an undo, a tidy-up or a run of ' +
          'IMDb ratings is rewriting files).',
        params: idParams,
        body: {
          type: 'object',
          required: ['items', 'choice'],
          properties: {
            items: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_SELECTION,
              items: { type: 'string' },
              description: 'The `id`s of the movies in `GET /api/libraries/{id}/items`.',
            },
            choice: { type: 'string', enum: ['tmdb', 'none', 'custom'] },
            name: { type: 'string', maxLength: 200 },
          },
          additionalProperties: false,
        },
        response: {
          202: writeTaskSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
          422: errorSchema,
          502: errorSchema,
        },
      },
    },
    (request, reply) => {
      const library = find(store.config, request.params.id);
      const { items: ids, choice, name } = request.body;
      // Checked now, so a refusal is the answer; only the work that lasts runs in the background.
      const change = ctx.collectionEditor.prepare(
        library,
        ids,
        choice === 'custom' ? { mode: 'custom', name: name ?? '' } : { mode: choice },
      );
      if (ctx.collectionWrites.isRunning(library.id)) {
        throw new ApiError(409, 'collection.write-in-progress');
      }
      if (ctx.writeBlocked()) {
        throw new ApiError(409, 'collection.write-busy');
      }
      const scope = { libraryIds: [library.id] };
      const task = ctx.collectionWrites.start(
        library.id,
        'set',
        (onProgress) => change.run(onProgress),
        (ended) => {
          if (ended.result?.batchId) {
            events.emitIn(scope, 'history');
          }
          events.emitIn(scope, 'jobs');
        },
      );
      return reply.code(202).send(presentWrite(task));
    },
  );

  api.post<{ Params: { id: string }; Body: { tmdbId: number } }>(
    '/api/libraries/:id/imdb-nfo',
    {
      schema: {
        summary: 'Add IMDb’s rating to the NFO of one movie or show',
        description:
          'Adds IMDb’s rating to the NFO of the work, in the file as it is (the IMDb id is the one ' +
          'the NFO names, TMDB is not asked), on the same terms as a collection change: only an ' +
          'NFO Kinoshelf wrote and nobody edited since (`kept` otherwise), the old one set aside, ' +
          'the batch undoable from the history. An NFO that already has the rating (`already`) or ' +
          'whose work the downloaded file does not know (`noRating`) is left alone. ' +
          '409 `imdb.not-enabled` / `imdb.not-downloaded` while the setting is off or the file ' +
          'is not there yet, and 409 `maintenance.imdb-nfo-busy` while a scan, a transfer, a tidy-up ' +
          'or an undo runs.',
        params: idParams,
        body: {
          type: 'object',
          required: ['tmdbId'],
          properties: { tmdbId: { type: 'integer' } },
          additionalProperties: false,
        },
        response: {
          200: {
            type: 'object',
            required: ['rewritten', 'already', 'noRating', 'kept', 'missing', 'batchId'],
            properties: {
              rewritten: { type: 'integer' },
              already: { type: 'integer' },
              noRating: { type: 'integer' },
              kept: { type: 'integer' },
              missing: { type: 'integer' },
              batchId: { type: 'string', nullable: true },
            },
          },
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request) => {
      const library = find(store.config, request.params.id);
      if (library.type === undefined) {
        throw new ApiError(409, 'library.not-typed');
      }
      if (ctx.busy()) {
        throw new ApiError(409, 'maintenance.imdb-nfo-busy');
      }
      const { tmdbId } = request.body;
      if (!ctx.imdbNfo.works(library).includes(tmdbId)) {
        throw new ApiError(404, 'library.item-not-found');
      }
      const { rewritten, already, noRating, kept, missing, batchId } = await ctx.imdbNfo.apply(
        library,
        { tmdbIds: [tmdbId] },
      );
      if (batchId !== null) {
        events.emitIn({ libraryIds: [library.id] }, 'history');
      }
      return { rewritten, already, noRating, kept, missing, batchId };
    },
  );

  const nfoRegenerateSchema = {
    type: 'object',
    required: ['dryRun', 'tmdbIds', 'status', 'done', 'total', 'current', 'result', 'error'],
    properties: {
      dryRun: { type: 'boolean' },
      tmdbIds: { type: 'array', nullable: true, items: { type: 'integer' } },
      status: { type: 'string', enum: ['running', 'done', 'failed'] },
      done: { type: 'integer', description: 'Works handled.' },
      total: { type: 'integer', description: 'Works to handle.' },
      current: { type: 'string', nullable: true },
      result: {
        type: 'object',
        nullable: true,
        required: [
          'works',
          'dryRun',
          'rewritten',
          'unchanged',
          'kept',
          'missing',
          'unknown',
          'batchId',
        ],
        properties: {
          works: { type: 'integer' },
          dryRun: { type: 'boolean' },
          rewritten: {
            type: 'integer',
            description: 'NFO written again (would be, on a dry run).',
          },
          unchanged: { type: 'integer', description: 'NFO that already say what TMDB gives.' },
          kept: {
            type: 'integer',
            description: 'NFO Kinoshelf did not write or that were edited since: left as they are.',
          },
          missing: { type: 'integer', description: 'NFO not on the disk yet.' },
          unknown: { type: 'integer', description: 'Works TMDB does not know any more.' },
          batchId: {
            type: 'string',
            nullable: true,
            description: 'To undo, when any was written.',
          },
        },
      },
      error: {
        type: 'object',
        nullable: true,
        required: ['code', 'params'],
        properties: {
          code: { type: 'string' },
          params: { type: 'object', additionalProperties: true },
        },
      },
    },
  } as const;

  api.post<{
    Params: { id: string };
    Body: { dryRun?: boolean; tmdbIds?: number[] } | undefined;
  }>(
    '/api/libraries/:id/nfo-regenerate',
    {
      schema: {
        summary: 'Write the NFO of a library, or of some works, again',
        description:
          'Generates the NFO again from what TMDB says today, so what was added since they were ' +
          'written (a rating, tags, a certification, a change of language) reaches them. A movie’s ' +
          'NFO in each folder it sits in, a show’s `tvshow.nfo` and the NFO of each of its videos ' +
          'are written together. Only an NFO Kinoshelf wrote and nobody edited since is replaced ' +
          '(`kept` otherwise: by hand, or by a player); the old one goes to `replaced/` and the ' +
          'batch can be undone from the history. `dryRun` reads everything and writes nothing: ' +
          'its result counts what would be rewritten. `tmdbIds` narrows it to some works. Answers ' +
          '202 at once, `GET /api/libraries/{id}/nfo-regenerate` follows it. 409 ' +
          '`library.no-nfo`, `nfo.regenerate-in-progress`, `nfo.regenerate-busy`.',
        params: idParams,
        body: {
          type: 'object',
          properties: {
            dryRun: { type: 'boolean' },
            tmdbIds: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_SELECTION,
              items: { type: 'integer' },
            },
          },
          additionalProperties: false,
        },
        response: {
          202: nfoRegenerateSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    (request, reply) => {
      const library = find(store.config, request.params.id);
      if (library.type === undefined) {
        throw new ApiError(409, 'library.not-typed');
      }
      const dryRun = request.body?.dryRun ?? false;
      const tmdbIds = request.body?.tmdbIds;
      // Checked now, so a refusal is the answer; only the work that lasts runs in the background.
      const change = ctx.nfoRegenerator.prepare(library, tmdbIds);
      if (ctx.nfoTasks.isRunning(library.id)) {
        throw new ApiError(409, 'nfo.regenerate-in-progress');
      }
      if (ctx.regenerateBlocked()) {
        throw new ApiError(409, 'nfo.regenerate-busy');
      }
      const task = ctx.nfoTasks.start(
        library.id,
        change,
        { dryRun, ...(tmdbIds !== undefined && { tmdbIds }) },
        (ended) => {
          if (ended.result?.batchId) {
            events.emitIn({ libraryIds: [library.id] }, 'history');
          }
        },
      );
      return reply.code(202).send({ ...task });
    },
  );

  api.get<{ Params: { id: string } }>(
    '/api/libraries/:id/nfo-regenerate',
    {
      schema: {
        summary: 'The latest regeneration of the NFO of a library',
        description:
          'How far the run started by `POST /api/libraries/{id}/nfo-regenerate` got, and what it ' +
          'came to. Kept in memory: a restart forgets it. `regeneration` is `null` when none ran.',
        params: idParams,
        response: {
          200: {
            type: 'object',
            required: ['regeneration'],
            properties: { regeneration: { ...nfoRegenerateSchema, nullable: true } },
          },
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    (request) => {
      const library = find(store.config, request.params.id);
      const task = ctx.nfoTasks.of(library.id);
      return { regeneration: task ? { ...task } : null };
    },
  );

  const seriesLibrary = (id: string): LibraryConfig => {
    const library = find(store.config, id);
    if (library.type === undefined) {
      throw new ApiError(409, 'library.not-typed');
    }
    if (library.type !== 'series') {
      throw new ApiError(409, 'library.not-series');
    }
    return library;
  };

  api.get<{
    Params: { id: string };
    Querystring: Paging & {
      q?: string;
      missing?: boolean;
      incomplete?: boolean;
      state?: ShowStateFilter;
      multi?: boolean;
      sort?: ShowSort;
      dir?: SortDirection;
    };
  }>(
    '/api/libraries/:id/shows',
    {
      schema: {
        summary: 'The shows of a series library',
        description:
          'One row per work (files nobody identified are not shows: they are in `GET ' +
          '/api/libraries/{id}/items`, filtered by state). `missing` is the number of aired ' +
          'episodes no file holds, as last counted: `null` until it was (it is counted on ' +
          'opening a show, and in the background when no job runs), never by this request. ' +
          '`missing=true` keeps the shows that lack some; `incomplete=true` those lacking a file the profile ' +
          'writes for the show or a season (`tvshow.nfo`, an image: see `nfo`, `poster`, `fanart`, `logo`); ' +
          '`state` keeps the shows holding a file of that state, as `GET /api/libraries/{id}/items` filters, ' +
          '`multi=true` those held in several versions (with or without a state). `sort` orders the ' +
          'shows (by title, year or `missing`, uncounted last) and `dir` turns it over. 409 `library.not-series` for a movie library.',
        params: idParams,
        querystring: {
          type: 'object',
          properties: {
            q: { type: 'string', minLength: 1, maxLength: 200 },
            missing: { type: 'boolean' },
            incomplete: { type: 'boolean' },
            state: { type: 'string', enum: [...SHOW_FILTERS] },
            multi: { type: 'boolean' },
            sort: { type: 'string', enum: SHOW_SORTS },
            dir: { type: 'string', enum: SORT_DIRECTIONS },
            ...paging,
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['total', 'items'],
            properties: {
              total: { type: 'integer' },
              items: { type: 'array', items: showSchema },
            },
          },
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    (request) => {
      const library = seriesLibrary(request.params.id);
      const { q, missing, incomplete, state, multi, sort, dir, limit, offset } = request.query;
      return items.shows(library.id, {
        ...(q && { query: q }),
        ...(missing && { missing }),
        ...(incomplete && { incomplete }),
        ...(state && { state }),
        ...(multi && { multi }),
        ...(sort && { sort }),
        ...(dir && { dir }),
        limit,
        offset,
      });
    },
  );

  const presentEpisode = (episode: EpisodeReport): unknown => ({
    season: episode.season,
    episode: episode.episode,
    title: episode.title,
    airDate: episode.airDate,
    overview: episode.overview,
    runtime: episode.runtime,
    state: episode.state,
    versions: episode.versions.map((version) => presentItem(version)),
    nfo: episode.nfo,
  });

  api.get<{ Params: { id: string; tmdbId: number } }>(
    '/api/libraries/:id/shows/:tmdbId',
    {
      schema: {
        summary: 'A show, season by season, with the episodes it lacks',
        description:
          'What the library holds of the show against what the provider lists (cached, one request ' +
          'per season at most). An episode is `present` (`item` is its file; a multi-episode file ' +
          'serves each of its episodes), `missing` (aired, no file), `unaired` (not out, or no ' +
          'date: never counted), or `extra` (a file the provider does not know). Season 0 ' +
          '(specials) lists what is there and is never missing. Counting here refreshes the ' +
          'number `GET /api/libraries/{id}/shows` gives. When the provider cannot be asked, ' +
          '`determined` is `false` and the seasons list only the files.',
        params: {
          type: 'object',
          properties: { id: { type: 'string' }, tmdbId: { type: 'integer' } },
        },
        response: {
          200: {
            type: 'object',
            required: [
              'tmdbId',
              'title',
              'year',
              'overview',
              'ratings',
              'genres',
              'posterPath',
              'backdropPath',
              'logoPath',
              'status',
              'determined',
              'missing',
              'known',
              'seasons',
            ],
            properties: {
              tmdbId: { type: 'integer' },
              title: { type: 'string', nullable: true },
              year: { type: 'integer', nullable: true },
              overview: { type: 'string', nullable: true },
              ratings: ratingsSchema,
              genres: { type: 'array', items: { type: 'string' } },
              posterPath: { type: 'string', nullable: true },
              backdropPath: { type: 'string', nullable: true },
              logoPath: { type: 'string', nullable: true },
              status: { type: 'string', nullable: true, description: 'The provider’s wording.' },
              determined: { type: 'boolean' },
              missing: { type: 'integer', nullable: true },
              known: {
                type: 'integer',
                nullable: true,
                description:
                  'Episodes the provider lists, specials left out: the total `missing` is read against.',
              },
              seasons: { type: 'array', items: seasonSchema },
            },
          },
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request) => {
      const library = seriesLibrary(request.params.id);
      const { tmdbId } = request.params;
      const files = items.ofShow(library.id, tmdbId);
      if (files.length === 0) {
        throw new ApiError(404, 'library.item-not-found');
      }
      const counted = await ctx.completeness.report(library.id, tmdbId).catch(() => null);
      const details = counted?.details;
      const seasons =
        counted?.seasons ??
        // Without the provider only the files can be told: grouped by season, none missing.
        compare(files, [], [], '0000-00-00', items.versionAcks(library.id, tmdbId));
      // The list of shows follows what this page just counted.
      return {
        tmdbId,
        title: details?.title ?? files[0]?.title ?? null,
        year: yearOf(details?.firstAirDate) ?? files[0]?.year ?? null,
        overview: details?.overview ?? null,
        ratings: { tmdb: details?.rating ?? null, imdb: details?.imdbRating ?? null },
        genres: details?.genres ?? [],
        posterPath: details?.posterPath ?? null,
        backdropPath: details?.backdropPath ?? null,
        logoPath: details?.logoPath ?? null,
        status: details?.status ?? null,
        determined: counted !== null,
        missing: counted ? missingOf(counted.seasons) : null,
        known: counted ? knownOf(counted.seasons) : null,
        seasons: seasons.map((season) => ({
          season: season.season,
          name: season.name,
          posterPath: season.posterPath ?? null,
          poster: ctx.seriesFiles.get(library.id, tmdbId, season.season)?.poster ?? null,
          missing: season.missing,
          versions: season.versions,
          acknowledged: season.acknowledged,
          nfo: season.nfo,
          episodes: season.episodes.map(presentEpisode),
        })),
      };
    },
  );

  api.get<{ Params: { id: string; tmdbId: number } }>(
    '/api/libraries/:id/shows/:tmdbId/presence',
    {
      schema: {
        summary: 'Which images of a show are on the disk',
        description:
          'Read apart from the page of the show, which must not wait for the disk: the page asks ' +
          'when it is shown, and drops the answer if the user moved on. `images` says which of the ' +
          'poster, fanart and logo are in place (`null` when they cannot be changed from here).',
        params: {
          type: 'object',
          properties: { id: { type: 'string' }, tmdbId: { type: 'integer' } },
        },
        response: {
          200: { type: 'object', required: ['images'], properties: { images: imagesSchema } },
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request) => {
      const library = seriesLibrary(request.params.id);
      const { tmdbId } = request.params;
      if (items.ofShow(library.id, tmdbId).length === 0) {
        throw new ApiError(404, 'library.item-not-found');
      }
      return { images: await ctx.artwork.presence(() => ctx.artwork.show(library, tmdbId)) };
    },
  );

  for (const accept of [true, false]) {
    api.route<{ Params: { id: string; tmdbId: number; season: number } }>({
      method: accept ? 'PUT' : 'DELETE',
      url: '/api/libraries/:id/shows/:tmdbId/seasons/:season/versions/accepted',
      schema: {
        summary: accept
          ? 'Accept a season’s versions as they are'
          : 'Stop accepting a season’s versions as they are',
        description: accept
          ? 'For a season held in several pictures where one lacks episodes the others have and ' +
            'nothing can change that (no 4K release of them). The season stops counting under ' +
            '`incomplete-versions` until its files change (an episode arrives, goes or changes picture).'
          : 'Lifts the acceptance: the season counts again under `incomplete-versions`.',
        params: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            tmdbId: { type: 'integer' },
            season: { type: 'integer' },
          },
        },
        response: { 204: { type: 'null' } },
      },
      handler: (request, reply) => {
        const library = seriesLibrary(request.params.id);
        const { tmdbId, season } = request.params;
        if (!items.acknowledgeSeason(library.id, tmdbId, season, accept)) {
          throw new ApiError(404, 'library.item-not-found');
        }
        events.emitIn({ libraryIds: [library.id] }, 'history');
        return reply.code(204).send();
      },
    });
  }

  api.post<{
    Params: { id: string };
    Body: { items: string[]; dryRun?: boolean; version?: boolean; screenSize?: string };
  }>(
    '/api/libraries/:id/execute',
    {
      schema: {
        summary: 'Rename or complete a selection of the items of a library',
        description:
          'Runs what the last scan planned for the chosen items (`id` of `GET /api/libraries/{id}/items`): ' +
          'the videos to rename, and the NFO and images missing beside the ones already in place. ' +
          'It writes only what is planned and never overwrites a file. One plan per scan job the ' +
          'items come from, under one batch. With `dryRun` every precondition is checked and nothing ' +
          'is written (200, the report of `POST /api/plans/{id}/execute`, entries being the items’ ' +
          '`entryId`); otherwise the transfers are queued (202) and the batch appears in the history. ' +
          'Items with nothing to do (done, never scanned, unknown) are listed in `skipped`; 409 ' +
          '`library.nothing-to-do` when none is left, 409 `library.transfer-in-progress` when a batch still waiting or running holds one of them. With `version`, the movies chosen are renamed ' +
          'to say their version (`Title (2021) - 2160p`) even when they are already named as the ' +
          'profile wants; the size comes from the file name, and a movie whose name gives none is ' +
          'skipped (409 `library.version-unavailable` when that is all of them). `screenSize` ' +
          '(`1080p`, `2160p`…) names the size when the file name gives none, or corrects it.',
        params: idParams,
        body: {
          type: 'object',
          required: ['items'],
          additionalProperties: false,
          properties: {
            items: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_SELECTION,
              items: { type: 'string', maxLength: 64 },
            },
            dryRun: { type: 'boolean' },
            version: { type: 'boolean' },
            screenSize: sizeSchema,
          },
        },
        response: {
          202: planTaskSchema,
          401: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    (request, reply) => {
      const library = find(store.config, request.params.id);
      if (library.type === undefined) {
        throw new ApiError(409, 'library.not-typed');
      }
      const { dryRun = false, version = false, screenSize } = request.body;
      const rows = items.byItemIds(library.id, request.body.items);
      if (!dryRun) {
        // A batch still waiting or running holds its entries: a second one would do the same work twice.
        const pending = ctx.executions.pendingEntries();
        const held = rows.some(({ scanJobId, entryId }) => {
          if (scanJobId === null || !pending.has(scanJobId)) {
            return false;
          }
          const entryIds = pending.get(scanJobId);
          return entryIds === null || (entryId !== null && entryIds?.has(entryId) === true);
        });
        if (held) {
          throw new ApiError(409, 'library.transfer-in-progress');
        }
      }
      if (ctx.planTasks.isRunning(library.id)) {
        throw new ApiError(409, 'library.plan-in-progress');
      }
      // What the scan said can still run, by the job that scanned it. Only this is read from the
      // snapshot: what each file will do is planned again against the disk, in the background.
      const targets = new Map<string, { entryId: string; path: string }[]>();
      const runnable = new Map<string, Set<string>>();
      for (const row of rows) {
        const { scanJobId, entryId } = row;
        if (scanJobId === null || entryId === null) {
          continue;
        }
        if (!runnable.has(scanJobId)) {
          // The files that can take a version are movies and episodes nobody settled, whatever the scan made of them.
          runnable.set(
            scanJobId,
            version ? entries.versionableIds(scanJobId) : entries.executableIds(scanJobId),
          );
        }
        if (runnable.get(scanJobId)?.has(entryId)) {
          targets.set(scanJobId, [...(targets.get(scanJobId) ?? []), { entryId, path: row.path }]);
        }
      }
      if (targets.size === 0) {
        throw new ApiError(409, 'library.nothing-to-do');
      }
      const scope = { libraryIds: [library.id] };
      const task = ctx.planTasks.start(
        library.id,
        dryRun,
        async (onProgress) => {
          const skipped = new Set(request.body.items);
          const plans = new Map<string, Map<string, PlanItem>>();
          let refused = 0;
          let cause: Error | undefined;
          for (const [jobId, files] of targets) {
            const planned = version
              ? await ctx.batch.planVersions(jobId, files, screenSize, onProgress)
              : await ctx.batch.planLive(jobId, library.id, files, onProgress);
            refused += planned.refused.size;
            for (const error of new Set(planned.failed.values())) {
              cause ??= error;
              ctx.planFailed(library.id, error);
            }
            if (planned.ready.size > 0) {
              plans.set(jobId, planned.ready);
            }
          }
          if (plans.size === 0) {
            // Nothing could be planned because the provider failed: say that, not "nothing to do".
            if (cause !== undefined) {
              throw cause;
            }
            throw new ApiError(
              409,
              version && refused > 0 ? 'library.version-unavailable' : 'library.nothing-to-do',
            );
          }
          const named = new Set([...plans.values()].flatMap((planned) => [...planned.keys()]));
          for (const row of rows) {
            if (row.entryId !== null && named.has(row.entryId)) {
              skipped.delete(itemId(row.path));
            }
          }
          if (dryRun) {
            const reports = await Promise.all(
              [...plans].map(([jobId, planned]) =>
                ctx.batch.dryRun(jobId, [...planned.keys()], planned),
              ),
            );
            return {
              report: {
                batchId: reports[0]?.batchId ?? '',
                dryRun: true,
                items: reports.flatMap((report) => report.items),
              },
              skipped: [...skipped],
            };
          }
          const executions = [...plans].map(([jobId, planned]) => {
            ctx.batch.commitPlans(planned);
            return ctx.batch.enqueue(jobId, [...planned.keys()]);
          });
          runner.kick();
          return { executions, skipped: [...skipped] };
        },
        () => {
          events.emitIn(scope, 'jobs');
        },
      );
      return reply.code(202).send(presentPlanTask(task));
    },
  );

  api.get<{ Params: { id: string } }>(
    '/api/libraries/:id/execute',
    {
      schema: {
        summary: 'Follow the latest Organize, Complete or version rename of a library',
        description:
          'The task `POST /api/libraries/{id}/execute` started: `status`, how far it got (`done` of `total` ' +
          'files planned again, `current` the last), then the `report` of a `dryRun` or the `executions` ' +
          'queued, with the `skipped` items, or the `error`. In memory: a restart forgets it; `null` ' +
          'when none ran since. Announced by the `progress` event.',
        params: idParams,
        response: {
          200: {
            type: 'object',
            required: ['task'],
            properties: { task: { ...planTaskSchema, nullable: true } },
          },
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    (request) => {
      const library = find(store.config, request.params.id);
      const task = ctx.planTasks.of(library.id);
      return { task: task ? presentPlanTask(task) : null };
    },
  );
}
