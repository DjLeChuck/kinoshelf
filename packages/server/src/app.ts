import { existsSync } from 'node:fs';
import { join } from 'node:path';
import swagger from '@fastify/swagger';
import {
  KinoshelfError,
  SqliteJournal,
  type ImageFetcher,
  type Journal,
  type LibraryConfig,
  REPLACED_DIRECTORY,
} from '@kinoshelf/core';
import type { Database } from '@kinoshelf/core';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { SqliteHttpCache } from '@kinoshelf/provider-tmdb';
import { ApiError } from './api-error.js';
import { hasApiKey, isValidApiKey } from './auth.js';
import { serverCommand } from './command.js';
import { MatchTracker } from './matches.js';
import { ProgressTracker } from './progress.js';
import { LOOP_WARN_MS, LoopMonitor } from './loop-delay.js';
import { sharesFolder } from './system-paths.js';
import { EntryStore } from './entries.js';
import { ActivityFeed } from './activity-feed.js';
import { EventBus, registerEventRoutes, type EventScope } from './events.js';
import { ExecutionStore } from './executions.js';
import { History } from './history.js';
import { registerImageRoutes } from './images.js';
import { JobStore, type Job } from './jobs.js';
import { registerLogRoutes } from './log-routes.js';
import { UndoTasks } from './undo-tasks.js';
import { LibraryPlanTasks } from './library-plan-tasks.js';
import { registerMaintenanceRoutes, type TidyTask } from './maintenance-routes.js';
import { DatabaseTasks } from './database-tasks.js';
import { imdbRatingsOf } from './imdb-ratings.js';
import { ImdbNfo, ImdbNfoTasks } from './imdb-nfo.js';
import { NfoRegenerator, NfoTasks } from './nfo-regenerate.js';
import { ReplacedFiles } from './replaced-files.js';
import { DEFAULT_BACKUP_KEEP, DEFAULT_REPLACED_RETENTION_DAYS } from './settings.js';
import { registerTmdbRoutes } from './tmdb-routes.js';
import { tmdbUsageOf } from './tmdb-usage.js';
import { LOG_LEVELS, LogStore, type LogLevel } from './logs.js';
import { createTranslator, detectLocale } from '@kinoshelf/i18n';
import type { DeliveryOptions } from './notify/delivery.js';
import { Notifier } from './notify/notifier.js';
import { revertedFolders } from './notify/paths.js';
import { CollectionImageStore } from './collection-images.js';
import { CollectionScreen } from './collection-screen.js';
import { registerCollectionRoutes } from './collection-routes.js';
import { SendTasks, WriteTasks } from './collection-tasks.js';
import { CollectionEditor, CollectionStore, hasCollections } from './collections.js';
import { DuplicateFinder } from './duplicates.js';
import { OidcClient } from './oidc.js';
import {
  oidcButton,
  registerOidcProtectedRoutes,
  registerOidcPublicRoutes,
  type OidcRoutesContext,
} from './oidc-routes.js';
import { oidcSettings } from './oidc-config.js';
import { Reevaluation } from './reevaluation.js';
import { createProcessor, type ProcessorDeps } from './processor.js';
import { forgetReplacedScans, purgeHistory, type LibraryScan } from './purge.js';
import { registerFsRoutes } from './fs-routes.js';
import { Artwork } from './artwork.js';
import { registerArtworkRoutes } from './artwork-routes.js';
import { registerLibraryRoutes } from './library-routes.js';
import { jobPresenter, registerRoutes } from './routes.js';
import { Completeness, CompletenessStore } from './completeness.js';
import { SeriesFiles, SeriesFilesStore } from './series-files.js';
import { ffprobe, probeFailure, ProbeQueue, type Prober } from './probe.js';
import { LibraryItemStore, LibrarySnapshot } from './library-items.js';
import { JobRunner, type ExecutionRunner, type JobProcessor } from './runner.js';
import { healthSchema } from './schemas.js';
import { Service } from './service.js';
import { sessionOf } from './sessions.js';
import { OnboardingStore } from './onboarding.js';
import { registerOnboardingRoutes } from './onboarding-routes.js';
import { PlexTv, type PlexTvOptions } from './notify/plex-auth.js';
import { registerPlexRoutes } from './plex-routes.js';
import { PlexSession } from './plex-session.js';
import { registerSettingsRoutes } from './settings-routes.js';
import { ConfigStore } from './settings.js';
import { Health } from './health.js';
import { registerDiagnosticRoutes } from './diagnostic-routes.js';
import { healthReport, type HealthReport } from './health-report.js';
import { registerHealthRoutes } from './health-routes.js';
import { Activity } from './activity.js';
import {
  collectionSendSource,
  collectionWriteSource,
  nfoRegenerateSource,
  libraryPlanSource,
  maintenanceSource,
  imdbSource,
  matchSource,
  reevaluationSource,
  scanSource,
  tidySource,
  transferSource,
  undoSource,
} from './activity-sources.js';
import { registerActivityRoutes } from './activity-routes.js';
import { registerWatchRoutes } from './watch-routes.js';
import { FolderWatcher, manualFolders, watcherSettings } from './watcher.js';
import { registerWeb } from './web.js';
import { allowedHosts } from './local-host.js';
import { AttemptLimiter } from './attempts.js';
import { registerSessionRoutes, sameOrigin, sessionToken } from './session-routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** What the clients are told; tests listen to it instead of opening a stream. */
    events: EventBus;
    /** The queue worker; tests await `jobs.idle()` instead of sleeping. */
    jobs: JobRunner;
    /** Tells the targets of `notify`; tests await `notifier.idle()` for what is in flight. */
    notifier: Notifier;
    /** Reads the videos' codecs in the background; tests await `probes.idle()`. */
    probes: ProbeQueue;
    /** Counts the missing episodes of the shows in the background; tests await `completeness.idle()`. */
    completeness: Completeness;
    /** Looks for the NFO and images of the shows in the background; tests await `seriesFiles.idle()`. */
    seriesFiles: SeriesFiles;
    /** Compares the waiting arrivals with a library that changed; tests await `reevaluation.idle()`. */
    reevaluation: Reevaluation;
    /** The folder watcher; tests await `watcher.idle()`. */
    watcher: FolderWatcher;
    /** Sign-in through an identity provider; reads the settings at each use. */
    oidc: OidcClient;
  }
}

export interface AppOptions extends Omit<ProcessorDeps, 'database'> {
  readonly version: string;
  /** Already migrated (see `database.ts`). */
  readonly database: Database;
  readonly logger?: boolean;
  /**
   * Where the logger writes, and what the System page reads. Without one, the lines are kept in
   * memory only (and only when `logger` is on).
   */
  readonly logs?: LogStore;
  /** The level to log at, until the System page changes it (default `info`). */
  readonly logLevel?: LogLevel;
  /** Replaces the real pipeline, for tests. */
  readonly processor?: JobProcessor;
  /** Wraps the real transfer, for tests that must hold one open (a gate before it runs). */
  readonly executeWith?: (run: ExecutionRunner) => ExecutionRunner;
  /**
   * Days after which a finished job, all its files settled, is forgotten. Checked at start and
   * every day. Unset or 0 keeps everything.
   */
  readonly retentionDays?: number;
  /**
   * Scans, at start, a typed library no scan was ever asked for (a `config.yaml` written by hand,
   * a first launch of the container). Off in tests, which count the jobs.
   */
  readonly scanNewLibraries?: boolean;
  /** How notifications are delivered (retries, timeout); tests make them instant. */
  readonly delivery?: DeliveryOptions;
  /** Replaces plex.tv's network and clock, for tests (the address is `KINOSHELF_PLEX_TV_URL`). */
  readonly plexTv?: PlexTvOptions;
  /** The built web UI to serve, if any (see `findWebRoot`). */
  readonly webRoot?: string;
  /** Replaces the network for poster downloads, for tests. */
  readonly fetch?: typeof fetch;
  /** Replaces the download of the provider's images when one is replaced, for tests. */
  readonly fetchImage?: ImageFetcher;
  /** Replaces `ffprobe`, for tests. */
  readonly prober?: Prober;
  /** Wraps or replaces the journal, for tests. */
  readonly journal?: (database: Database) => Journal;
}

/** The core's typed errors are the client's to fix or an upstream's fault, not a server bug. */
function statusOf(error: KinoshelfError): number {
  const { code } = error.info;
  return code.startsWith('tmdb.') ? 502 : code.startsWith('config.') ? 409 : 422;
}

/**
 * `KINOSHELF_TRUST_PROXY`: which reverse proxy may say what the browser asked for
 * (`X-Forwarded-For`, `-Proto`, `-Host`). Unset, nobody: the headers are ignored, since anyone
 * could send them. `true` trusts any, anything else is a comma-separated list of addresses or
 * ranges (`127.0.0.1,10.0.0.0/8`).
 */
export function trustProxyOf(value: string | undefined): boolean | string {
  const setting = value?.trim() ?? '';
  if (setting === '' || setting === 'false') {
    return false;
  }
  if (setting === 'true') {
    return true;
  }
  return setting;
}

/**
 * Builds the HTTP layer without listening, so tests can drive it with `inject`. Routes stay thin:
 * the logic lives in the core. Responses carry codes and parameters, never translated text.
 */

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const logs = options.logs ?? new LogStore();
  const trustProxy = trustProxyOf(options.env.KINOSHELF_TRUST_PROXY);
  const app = Fastify({
    logger:
      options.logger || options.logs
        ? {
            // An ISO date rather than pino's epoch milliseconds, which nobody reads in `docker logs`.
            timestamp: () => `,"time":"${new Date().toISOString()}"`,
            level: options.logLevel ?? 'info',
            // No pid or host name: one process per container, and they only fatten the file.
            base: null,
            stream: logs,
          }
        : false,
    // A request is one line, at `debug` (below): two at `info` each would drown the rest.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy,
    // A collection's key holds its name (200 characters, up to 9 bytes each once encoded): the
    // router's default of 100 answered 414 for a long one, which could then be neither renamed nor
    // given images.
    routerOptions: { maxParamLength: 2048 },
    // Fastify strips unknown fields by default; a client sending `dryRun` must hear it is not
    // supported rather than believe it was honored.
    ajv: { customOptions: { removeAdditional: false } },
  });
  // Every answer is what its type says: a JSON error never gets sniffed into a page.
  app.addHook('onSend', (_request, reply, payload, done) => {
    void reply.header('x-content-type-options', 'nosniff');
    done(null, payload);
  });
  // One line per answer, at `debug`; the page that reads the log must not fill it with its own reads.
  app.addHook('onResponse', (request, reply, done) => {
    const path = request.url.split('?')[0] ?? request.url;
    if (!path.startsWith('/api/logs') && path !== '/api/events') {
      request.log.debug(
        { component: 'http' },
        `${request.method} ${path} ${reply.statusCode} · ${Math.round(reply.elapsedTime)} ms`,
      );
    }
    done();
  });
  // Nobody is trusted to forward an address, yet one arrived: a reverse proxy is in front and
  // `KINOSHELF_TRUST_PROXY` does not name it, so every client counts as the proxy and ten wrong
  // keys lock everyone out, the owner included. Told once per run, not per request.
  let forwardedWarned = false;
  app.addHook('onRequest', (request, _reply, done) => {
    if (
      !forwardedWarned &&
      trustProxy === false &&
      request.headers['x-forwarded-for'] !== undefined
    ) {
      forwardedWarned = true;
      app.log
        .child({ component: 'auth' })
        .warn(
          { ip: request.ip },
          'A request carries X-Forwarded-For but KINOSHELF_TRUST_PROXY is not set: every client is counted as the proxy (' +
            request.ip +
            '). Set it to the proxy’s address.',
        );
    }
    done();
  });
  const events = new EventBus();
  logs.subscribe(() => {
    events.emit('logs');
  });
  // Each part of the server logs under its own name, which the System page filters on.
  const noted = (
    component: 'notify' | 'scan' | 'tmdb' | 'watcher' | 'collections' | 'maintenance' | 'auth',
  ) => app.log.child({ component });
  // What was sent to TMDB: counted by the provider, logged (429, abandoned calls) under `tmdb`.
  const tmdbUsage = tmdbUsageOf(options.database);
  tmdbUsage.log = noted('tmdb');
  tmdbUsage.onChange = () => {
    events.emit('tmdb');
  };
  // Opt-in: nothing is downloaded unless `imdbRatings` is on (see `refreshImdb`).
  const imdbRatings = imdbRatingsOf(options.database);
  imdbRatings.log = app.log;
  const refreshImdb = (): void => {
    if (options.config.imdbRatings) {
      // A side feature must never keep the server from starting.
      try {
        imdbRatings.refreshIfStale();
      } catch (error) {
        app.log.warn({ error: String(error) }, 'Could not check the IMDb ratings');
      }
    }
  };
  // Where each analysis is, told to the clients at most twice a second (see `ProgressTracker`).
  // A topic of its own: `jobs` makes every list reload, which a scan must not do twice a second.
  // The library of a job is told with it, when the job scans a typed library: a page of another
  // library then knows the event is not its own (`scopeOfJobs`, set once the job store exists).
  let scopeOfJobs: (scope: EventScope | undefined) => EventScope | undefined = (scope) => scope;
  const progress = new ProgressTracker((scope) => {
    events.emitIn(scopeOfJobs(scope), 'progress');
  });
  imdbRatings.onChange = () => {
    progress.announce();
  };
  // How long a job held the event loop, by phase: a request waits behind it (see `LoopMonitor`).
  const loop = new LoopMonitor((job, phases) => {
    const worst = Math.max(0, ...phases.map(({ maxMs }) => maxMs));
    const log = noted('scan');
    const summary = phases
      .map(
        ({ phase, ms, maxMs, p99Ms }) =>
          `${phase} ${String(ms)} ms (max ${String(maxMs)}, p99 ${String(p99Ms)})`,
      )
      .join(', ');
    const fields = { job, phases };
    if (worst > LOOP_WARN_MS) {
      log.warn(fields, `The event loop was held ${String(worst)} ms by a job: ${summary}`);
    } else {
      log.debug(fields, `Event loop during a job, worst ${String(worst)} ms: ${summary}`);
    }
  });
  progress.onPhase = (job, phase) => {
    if (phase === 'discover') {
      loop.begin(job, phase);
    } else {
      // The processor is done: what the runner does with the result is the next phase.
      loop.enter(job, phase === 'end' ? 'store' : phase);
    }
  };
  const undos = new UndoTasks(
    () => {
      progress.announce();
    },
    (error) => {
      app.log.error({ error: String(error) }, 'Telling that an undo ended failed');
    },
  );
  const collectionSends = new SendTasks(() => {
    progress.announce();
  });
  const collectionImages = new CollectionImageStore(
    options.database,
    join(options.configDir, 'collection-images'),
  );
  const planTasks = new LibraryPlanTasks((libraryId) => {
    progress.announce({ libraryIds: [libraryId] });
  });
  const collectionWrites = new WriteTasks((libraryId) => {
    progress.announce({ libraryIds: [libraryId] });
  });
  const nfoTasks = new NfoTasks((libraryId) => {
    progress.announce({ libraryIds: [libraryId] });
  });
  // Set once the screen exists (it needs the artwork, built with the routes): a scan that ends
  // asks the media servers whether they created the collections they lacked.
  let retryCollections: (libraryId?: string) => void = () => undefined;
  const entries = new EntryStore(options.database);
  const executions = new ExecutionStore(options.database);
  const jobs = new JobStore(options.database, entries, executions);
  /**
   * What an event about a job concerns: the job, and the library it scans when it is organized in
   * place, or the arrival folder it reads. A transfer of an arrival folder (or a job of a path)
   * sends files to other libraries, so no library is named for it: the pages of the libraries it
   * may land in reload as before.
   */
  const scopeOfJob = (
    job: { id: string; libraryId: string | null },
    task: 'analysis' | 'transfer' = 'analysis',
  ): EventScope | undefined => {
    const library = configStore.config.libraries?.find(({ id }) => id === job.libraryId);
    if (library === undefined) {
      return undefined;
    }
    if (library.type !== undefined) {
      return { jobIds: [job.id], libraryIds: [library.id] };
    }
    return task === 'analysis' ? { jobIds: [job.id], folderIds: [library.id] } : undefined;
  };
  scopeOfJobs = (scope) => {
    if (!scope?.jobIds) {
      return scope;
    }
    const libraryIds = new Set<string>();
    const folderIds = new Set<string>();
    for (const id of scope.jobIds) {
      const job = jobs.get(id);
      const named = job && scopeOfJob(job);
      if (named === undefined) {
        // A job whose files land elsewhere: the libraries it concerns are unknown, so anything.
        return undefined;
      }
      for (const library of named.libraryIds ?? []) {
        libraryIds.add(library);
      }
      for (const folder of named.folderIds ?? []) {
        folderIds.add(folder);
      }
    }
    return {
      ...scope,
      ...(libraryIds.size > 0 && { libraryIds: [...libraryIds] }),
      ...(folderIds.size > 0 && { folderIds: [...folderIds] }),
    };
  };
  const journal = options.journal?.(options.database) ?? new SqliteJournal(options.database);
  const items = new LibraryItemStore(options.database);
  const typedScans = (): LibraryScan[] =>
    (options.config.libraries ?? []).flatMap((library) =>
      library.type ? [{ libraryId: library.id, source: library.source }] : [],
    );
  // The lists are a cache rebuilt on a library's first read in a process: do it now, not in a request.
  for (const { libraryId } of typedScans()) {
    items.settle(libraryId);
  }
  const snapshot = new LibrarySnapshot({
    config: () => options.config,
    jobs,
    entries,
    store: items,
    changed: (libraryId) => {
      completeness.touch(libraryId);
      seriesFiles.touch(libraryId);
      // What waits in Arrivals for this library may now be in it already (or no longer).
      reevaluation.touch(libraryId);
    },
  });
  const matches = new MatchTracker((ended, entryId) => {
    if (ended) {
      // The job of the file says whose list it is (a library's to validate, an arrival folder's).
      const jobId = entries.get(entryId)?.jobId;
      const job = jobId === undefined ? undefined : jobs.get(jobId);
      const scope = job && scopeOfJob(job);
      events.emitIn({ entryIds: [entryId] }, 'progress');
      events.emitIn(scope && { ...scope, entryIds: [entryId] }, 'arrivals');
    } else {
      // A file at a time: through the limiter of the scans, so a release of 40 files is not 40 events.
      progress.announce({ entryIds: [entryId] });
    }
  });
  const service = new Service({
    ...options,
    matches,
    jobs,
    entries,
    executions,
    journal,
    snapshot,
    duplicates: new DuplicateFinder(items),
    prober: options.prober ?? ffprobe,
    rescan: (path, libraryId) => {
      const job = jobs.create(path, false, libraryId, true);
      events.emitIn(scopeOfJob(job), 'jobs');
      runner.kick();
    },
  });
  const history = new History(journal, executions, jobs);
  const plexTvUrl = (options.env.KINOSHELF_PLEX_TV_URL ?? '').trim();
  const plexSession = new PlexSession(
    options.database,
    new PlexTv({ ...(plexTvUrl !== '' && { clientsUrl: plexTvUrl }), ...options.plexTv }),
    options.plexTv?.now,
  );
  const notifier = new Notifier({
    plexSession,
    config: options.config,
    translate: createTranslator(detectLocale(undefined, options.config.locale, options.env)),
    log: {
      info: (message) => {
        noted('notify').info(message);
      },
      warn: (message) => {
        noted('notify').warn(message);
      },
      error: (error) => {
        noted('notify').error(error);
      },
    },
    ...(options.delivery && { delivery: options.delivery }),
  });
  const configStore = new ConfigStore(options.configDir, options.config, (config) => {
    watcher.configure(watcherSettings(config), manualFolders(config));
    notifier.configure(
      config,
      createTranslator(detectLocale(undefined, config.locale, options.env)),
    );
  });
  const typedLibraries = (): LibraryConfig[] =>
    (configStore.config.libraries ?? []).filter(({ type }) => type !== undefined);
  /** A scan of a typed library's source, or of a folder of it: what an arrival waits for. */
  const isLibraryScan = (job: Job): boolean => {
    const library = typedLibraries().find(({ id }) => id === job.libraryId);
    return library !== undefined && (job.rescan || job.path === library.source);
  };
  const typedScanPending = (): boolean =>
    typedLibraries().some((library) => jobs.scanPending(library.id, library.source));
  // Reads the videos' codecs once nothing else needs the disk; `runner` is only used when it runs.
  const probes = new ProbeQueue({
    store: items,
    prober: options.prober ?? ffprobe,
    busy: () => runner.busy,
    onError: (error, path) => {
      // One line: the path and ffprobe's own words. The stack and the command say nothing more.
      noted('scan').warn(
        `Could not read a video with ffprobe: ${path} (${probeFailure(error, path)})`,
      );
    },
  });
  // Counts the episodes each show lacks, with the same patience: after the jobs, never during.
  const completeness = new Completeness({
    items,
    store: new CompletenessStore(options.database),
    fetch: (tmdbId) => service.seasons(tmdbId),
    busy: () => runner.busy,
    onError: (error) => {
      noted('scan').warn(error, 'Could not count the missing episodes of a show');
    },
  });
  const reevaluation = new Reevaluation({
    run: (libraryId, progress) => service.reevaluate(libraryId, progress),
    // `progress` wakes the activity panel; `arrivals` the lists, only when a file changed place.
    announce: (changed, libraryId) => {
      // The run is about one library; what it set aside is anyone's waiting file, so no scope.
      events.emitIn({ libraryIds: [libraryId] }, 'progress');
      if (changed) {
        events.emit('arrivals');
      }
    },
    onError: (error) => {
      noted('scan').warn(error, 'Could not compare the waiting arrivals with a library');
    },
  });
  const seriesFilesStore = new SeriesFilesStore(options.database);
  // Looks for the files of a show and of a season once a library's rows change.
  const seriesFiles = new SeriesFiles({
    config: () => options.config,
    items,
    store: seriesFilesStore,
    onError: (error) => {
      noted('scan').warn(error, 'Could not look for the files of a show');
    },
    refreshed: (libraryId) => {
      events.emitIn({ libraryIds: [libraryId] }, 'history');
    },
  });
  const transfer: ExecutionRunner = async (execution) => {
    try {
      return await service.run(
        execution,
        (done, _total, path) => {
          progress.transferred(execution.id, done, path);
        },
        (total) => {
          progress.startTransfer(execution.id, total, execution.jobId);
        },
        (written, rows) => {
          progress.writing(execution.id, written, rows);
        },
      );
    } finally {
      progress.finishTransfer(execution.id);
    }
  };
  const runner = new JobRunner(
    jobs,
    executions,
    options.processor ??
      createProcessor({
        ...options,
        progress,
        onSkipped: ({ path, size, largest }) => {
          noted('scan').info(
            `Left out a video far smaller than its siblings (a sample?): ${path} (${size} bytes against ${largest})`,
          );
        },
        onUnreadable: (path, error) => {
          noted('scan').warn(error, `Left out a folder that cannot be read: ${path}`);
        },
      }),
    options.executeWith ? options.executeWith(transfer) : transfer,
    {
      // A scan runs beside a transfer only when they share no folder (see `JobRunner`).
      overlaps: (job, execution) => {
        const touched = service.touches(execution);
        return !touched || touched.some((root) => sharesFolder(root, job.path));
      },
      // The arrivals are compared with the libraries: they wait for a scan of one (see `JobRunner`).
      held: (job) => !isLibraryScan(job) && typedScanPending(),
      scanned: async (job) => {
        // Before the snapshot and the notification: a file is planned for the library it goes to.
        loop.enter(job.id, 'arrivals');
        await service.planArrivals(job);
        loop.enter(job.id, 'snapshot');
        snapshot.scanned(job);
        loop.enter(job.id, 'follow-up');
        if (options.retentionDays) {
          forgetReplacedScans(options.database, typedScans());
        }
        if (job.libraryId) {
          probes.refresh(job.libraryId);
          retryCollections(job.libraryId);
        }
      },
      idle: () => {
        // The comparison of the waiting arrivals is part of what a scan costs the loop.
        const measured = loop.current;
        if (measured !== undefined) {
          loop.enter(measured, 'reevaluation');
          void reevaluation.idle().then(() => {
            loop.end(measured);
          });
        }
        probes.kick();
        completeness.kick();
      },
      jobDone: (job) => {
        notifier.jobDone(job, entries.summary(job.id));
      },
      jobFailed: (job, error) => {
        loop.end(job.id);
        notifier.jobFailed(job, error);
      },
      executionDone: (job, execution, outcome) => {
        notifier.executionFinished(job, execution, outcome);
      },
      executionFailed: (job, execution, error) => {
        notifier.executionFailed(job, execution, error);
      },
      changed: (job, task, ...topics) => {
        events.emitIn(job && scopeOfJob(job, task), ...topics);
      },
    },
    (error) => {
      app.log.error(error);
    },
  );
  // The same queue as `POST /api/jobs`, fed by a folder instead of a client.
  const watcher = new FolderWatcher({
    database: options.database,
    submit: (path, apply, libraryId) => {
      const job = jobs.create(path, apply, libraryId);
      events.emitIn(scopeOfJob(job), 'jobs');
      runner.kick();
    },
    log: {
      warn: (message) => {
        noted('watcher').warn(message);
      },
    },
  });
  const health = new Health({
    database: options.database,
    config: () => configStore.config,
    watcher,
    plexSession,
    changed: () => {
      events.emit('health');
    },
  });
  const oidc = new OidcClient({
    config: () => oidcSettings(configStore.config, options.env).config,
    env: options.env,
  });
  // What the settings change (a library, Plex) may change the verdict at once.
  events.subscribe((topic) => {
    if (topic === 'settings') {
      oidc.invalidate();
      void health.check();
      refreshImdb();
    }
  });
  app.decorate('events', events);
  app.decorate('jobs', runner);
  app.decorate('probes', probes);
  app.decorate('completeness', completeness);
  app.decorate('seriesFiles', seriesFiles);
  app.decorate('reevaluation', reevaluation);
  app.decorate('watcher', watcher);
  app.decorate('notifier', notifier);
  app.decorate('oidc', oidc);

  let purgeTimer: NodeJS.Timeout | undefined;
  let imdbTimer: NodeJS.Timeout | undefined;
  let closeStreams = (): void => undefined;
  let closeFeed = (): void => undefined;
  const purge = (): void => {
    const purged = purgeHistory(options.database, {
      olderThanDays: options.retentionDays ?? 0,
      scans: typedScans(),
    });
    if (purged.jobs > 0) {
      app.log.info(purged, 'Forgot the history of finished jobs');
    }
    // Images no choice names any more (a choice that failed halfway, two that raced): they only take room.
    void collectionImages
      .sweep()
      .then((removed) => {
        if (removed > 0) {
          app.log.info({ removed }, 'Removed collection images no choice names');
        }
      })
      .catch((error: unknown) => {
        app.log.warn({ error: String(error) }, 'Looking for orphan collection images failed');
      });
    // Disposable, unlike the history: expired answers go whatever the retention.
    tmdbUsage.prune();
    const expired = new SqliteHttpCache(options.database).prune(Date.now());
    if (expired > 0) {
      app.log.info({ expired }, 'Forgot the expired TMDB answers');
    }
  };
  app.addHook('onReady', () => {
    if (options.scanNewLibraries) {
      // Before the watcher and the queue start: what the libraries hold is known when the first
      // arrival is compared with it, whoever wrote the configuration (a file, the welcome page).
      for (const library of typedLibraries()) {
        if (!jobs.lastScan(library.id, library.source)) {
          jobs.create(library.source, false, library.id);
        }
      }
    }
    runner.start();
    const typed = (options.config.libraries ?? []).flatMap((library) =>
      library.type ? [library.id] : [],
    );
    probes.rebuild(typed);
    completeness.rebuild(typed);
    typed.forEach((id) => {
      seriesFiles.touch(id);
    });
    watcher.configure(watcherSettings(options.config), manualFolders(options.config));
    health.start();
    purge();
    refreshImdb();
    imdbTimer = setInterval(refreshImdb, 3_600_000).unref();
    // Not kept alive by the timer: the process leaves when the server closes.
    purgeTimer = setInterval(purge, 86_400_000).unref();
  });
  // `preClose` runs before the server waits for its connections: an event stream never ends alone.
  app.addHook('preClose', () => {
    closeFeed();
    closeStreams();
  });
  app.addHook('onClose', async () => {
    clearInterval(purgeTimer);
    clearInterval(imdbTimer);
    health.stop();
    tmdbUsage.close();
    progress.close();
    watcher.stop();
    await watcher.idle();
    await runner.stop();
    await seriesFiles.idle();
    await reevaluation.idle();
    await probes.stop();
    await completeness.stop();
    await notifier.idle();
  });

  app.setErrorHandler(
    (error: Error & { validation?: unknown; statusCode?: number }, _req, reply) => {
      if (error instanceof ApiError) {
        return reply
          .code(error.status)
          .send({ error: { code: error.code, ...(error.params && { params: error.params }) } });
      }
      if (error instanceof KinoshelfError) {
        return reply.code(statusOf(error)).send({ error: error.info });
      }
      if (error.validation) {
        return reply
          .code(400)
          .send({ error: { code: 'request.invalid', params: { detail: error.message } } });
      }
      if (error.statusCode && error.statusCode < 500) {
        return reply
          .code(error.statusCode)
          .send({ error: { code: 'request.rejected', params: { detail: error.message } } });
      }
      app.log.error(error);
      return reply.code(500).send({ error: { code: 'internal.unexpected' } });
    },
  );

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Kinoshelf',
        description: 'Identify, rename and enrich a video library already on disk.',
        version: options.version,
      },
      components: {
        securitySchemes: {
          apiKey: {
            type: 'http',
            scheme: 'bearer',
            description:
              'Set with KINOSHELF_API_KEY, or create one with `kinoshelf-server api-key create`.',
          },
          session: {
            type: 'apiKey',
            in: 'cookie',
            name: 'kinoshelf_session',
            description: 'Opened by the web UI with `POST /api/session`.',
          },
        },
      },
      security: [{ apiKey: [] }, { session: [] }],
    },
  });

  // Public on purpose: Docker's HEALTHCHECK and monitors call it without a key.
  app.get('/health', { schema: { security: [], response: { 200: healthSchema } } }, () => ({
    status: 'ok' as const,
    version: options.version,
  }));

  // Wrong keys, per address, whether typed on the sign-in page or sent as a Bearer token.
  const attempts = new AttemptLimiter();
  const oidcRoutes: OidcRoutesContext = {
    oidc,
    database: options.database,
    config: () => configStore.config,
    env: options.env,
    attempts,
    trustProxy: trustProxy !== false,
    log: noted('auth'),
  };
  registerSessionRoutes(
    app,
    options.database,
    allowedHosts(options.env),
    attempts,
    oidcButton(oidcRoutes),
    options.env,
  );
  registerOidcPublicRoutes(app, oidcRoutes);

  await app.register((api, _options, done) => {
    api.addHook('onRequest', (request, reply, done) => {
      // Checked per request so `api-key create` takes effect without a restart.
      if (!hasApiKey(options.database)) {
        void reply
          .code(503)
          .send({ error: { code: 'auth.not-configured', params: { command: serverCommand() } } });
        return;
      }
      const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
      if (match?.[1]) {
        const wait = attempts.waitFor(request.ip);
        if (wait > 0) {
          void reply
            .code(429)
            .header('retry-after', String(wait))
            .send({ error: { code: 'auth.too-many-attempts', params: { seconds: wait } } });
          return;
        }
        if (isValidApiKey(options.database, match[1])) {
          attempts.succeeded(request.ip);
          done();
          return;
        }
        attempts.failed(request.ip);
        const notice = attempts.refusalNotice();
        if (notice) {
          request.log.warn(
            { ip: request.ip, ...(notice.suppressed > 0 && { suppressed: notice.suppressed }) },
            'Refused a request with a wrong API key',
          );
        }
      }
      // A browser session is only honored with the cookie's own safeguards: a write must come
      // from the UI's origin.
      const token = sessionToken(request);
      const safe = request.method === 'GET' || request.method === 'HEAD';
      if (
        token !== undefined &&
        sessionOf(options.database, token) !== undefined &&
        (safe || sameOrigin(request))
      ) {
        done();
        return;
      }
      void reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send({ error: { code: 'auth.unauthorized' } });
    });

    // Behind the key like the rest of /api: the contract is in the public repository anyway, but
    // a stranger has no reason to be told what this server answers.
    api.get('/api/openapi.json', { schema: { hide: true } }, () => app.swagger());
    closeStreams = registerEventRoutes(api, events);
    registerSettingsRoutes(api, {
      store: configStore,
      database: options.database,
      env: options.env,
      events,
      service,
      plexSession,
    });
    registerOidcProtectedRoutes(api, oidcRoutes);
    registerPlexRoutes(api, { session: plexSession, store: configStore, events });
    registerOnboardingRoutes(api, {
      store: new OnboardingStore(options.database),
      config: configStore,
      env: options.env,
      events,
      hasWork: () => jobs.hasJobBesides(typedLibraries()) || history.hasBatch(),
    });
    registerFsRoutes(api);
    const artwork = new Artwork({
      config: () => options.config,
      journal,
      items,
      snapshot,
      backupDir: join(options.configDir, 'replaced'),
      listImages: (kind, id) => service.listImages(kind, id),
      listStills: (id, season, episode) => service.listStills(id, season, episode),
      imageUrl: (path, size) => service.imageUrl(path, size),
      touched: (libraryId) => {
        seriesFiles.touch(libraryId);
      },
      changed: (folder) => {
        notifier.foldersChanged([folder]);
      },
      ...(options.fetchImage && { fetchImage: options.fetchImage }),
    });
    const collectionStore = new CollectionStore(options.database);
    const collectionEditor = new CollectionEditor({
      config: () => options.config,
      journal,
      items,
      store: collectionStore,
      movie: (tmdbId) => service.movie(tmdbId),
      imageUrl: (path, size) => service.imageUrl(path, size),
      backupDir: join(options.configDir, 'replaced'),
      changed: (folder) => {
        notifier.foldersChanged([folder]);
      },
    });
    const imdbNfo = new ImdbNfo({
      config: () => options.config,
      journal,
      items,
      ratings: imdbRatings,
      showFolder: (library, tmdbId) => {
        try {
          return artwork.show(library, tmdbId).folder;
        } catch {
          return undefined;
        }
      },
      backupDir: join(options.configDir, 'replaced'),
      changed: (folders) => {
        notifier.foldersChanged(folders);
      },
    });
    const nfoRegenerator = new NfoRegenerator({
      config: () => options.config,
      journal,
      items,
      store: collectionStore,
      movie: (tmdbId) => service.movie(tmdbId),
      seasons: (tmdbId) => service.seasons(tmdbId),
      imageUrl: (path, size) => service.imageUrl(path, size),
      showFolder: (library, tmdbId) => {
        try {
          return artwork.show(library, tmdbId).folder;
        } catch {
          return undefined;
        }
      },
      backupDir: join(options.configDir, 'replaced'),
      changed: (folders) => {
        notifier.foldersChanged(folders);
      },
    });
    const collectionScreen = new CollectionScreen({
      config: () => options.config,
      items,
      store: collectionStore,
      images: collectionImages,
      editor: collectionEditor,
      artwork,
      servers: () => notifier.mediaServers(),
      listImages: (tmdbId) => service.listCollectionImages(tmdbId),
      imageUrl: (path) => service.imageUrl(path, 'original'),
      log: noted('collections'),
      ...(options.fetchImage && { fetchImage: options.fetchImage }),
    });
    retryCollections = (libraryId) => {
      for (const library of options.config.libraries ?? []) {
        if (
          (libraryId !== undefined && library.id !== libraryId) ||
          !hasCollections(library, options.config) ||
          collectionSends.isRunning(library.id)
        ) {
          continue;
        }
        collectionSends.quiet(
          library.id,
          () => collectionScreen.retryMissing(library),
          (error) => {
            app.log.child({ component: 'collections' }).warn(error);
          },
        );
      }
    };
    registerCollectionRoutes(api, {
      config: () => options.config,
      screen: collectionScreen,
      sends: collectionSends,
      writes: collectionWrites,
      writeBlocked: () => writeBlocked(),
      events,
    });
    const tidyTasks = new Map<string, TidyTask>();
    /** What would move or rewrite the files a regeneration reads and replaces. */
    const regenerateBlocked = (): boolean =>
      runner.busy ||
      undos.anyRunning() ||
      imdbNfoTasks.task()?.status === 'running' ||
      collectionWrites.anyRunning() ||
      nfoTasks.anyRunning() ||
      [...tidyTasks.values()].some(({ status }) => status === 'running');
    registerLibraryRoutes(api, {
      config: configStore,
      configDir: options.configDir,
      artwork,
      collections: collectionStore,
      collectionEditor,
      collectionWrites,
      writeBlocked: () => writeBlocked(),
      imdbNfo,
      jobs,
      entries,
      items,
      executions,
      probes,
      completeness,
      seriesFiles: seriesFilesStore,
      planTasks,
      planFailed: (libraryId, error) => {
        noted('scan').warn(
          { library: libraryId, error: String(error) },
          'Planning a work again failed',
        );
      },
      batch: {
        planVersions: (jobId, targets, screenSize, onProgress) =>
          service.planVersions(jobId, targets, screenSize, onProgress),
        planLive: (jobId, libraryId, targets, onProgress) =>
          service.planLive(jobId, libraryId, targets, onProgress),
        commitPlans: (ready) => {
          service.commitPlans(ready);
        },
        dryRun: (jobId, entryIds, overrides) => service.dryRun(jobId, entryIds, overrides),
        enqueue: (jobId, entryIds) => service.enqueue(jobId, entryIds),
      },
      details: (kind, id) => service.details(kind, id),
      events,
      runner,
      busy: () =>
        runner.busy ||
        undos.anyRunning() ||
        nfoTasks.anyRunning() ||
        [...tidyTasks.values()].some(({ status }) => status === 'running'),
      nfoRegenerator,
      nfoTasks,
      regenerateBlocked: () => regenerateBlocked(),
      presentJob: jobPresenter({ jobs, entries, executions, progress }),
      progress,
    });
    registerArtworkRoutes(api, {
      config: () => options.config,
      artwork,
      items,
      events,
    });
    // One check at a time, in the background: it reads the disk for each waiting file.
    let sweeping = false;
    registerWatchRoutes(api, watcher, () => {
      if (sweeping) {
        return;
      }
      sweeping = true;
      const folders = new Set<string | null>();
      void service
        .setAsideGone(undefined, folders)
        .then((count) => {
          if (count > 0) {
            noted('watcher').info(`Set aside ${String(count)} waiting file(s) gone from the disk`);
            // Only the arrival lists changed: the folders it took files from, or anything when a
            // file belonged to none (a path sent by hand).
            events.emitIn(
              folders.has(null)
                ? undefined
                : { folderIds: [...folders].filter((id) => id !== null) },
              'arrivals',
            );
          }
        })
        .catch((error: unknown) => {
          noted('watcher').warn(error, 'Could not check the waiting files against the disk');
        })
        .finally(() => {
          sweeping = false;
        });
    });
    const report = (): Promise<HealthReport> =>
      healthReport({
        health,
        database: options.database,
        config: () => configStore.config,
        configDir: options.configDir,
        version: options.version,
        notifier,
        probes,
        completeness,
      });
    registerHealthRoutes(api, health, report);
    registerDiagnosticRoutes(api, {
      config: () => configStore.config,
      env: options.env,
      version: options.version,
      logs,
      tmdbUsage,
      report,
    });
    registerTmdbRoutes(api, tmdbUsage);
    const databaseTasks = new DatabaseTasks({
      log: noted('maintenance'),
      database: options.database,
      configDir: options.configDir,
      progress,
      busy: () => runner.busy,
      keep: () => configStore.config.backupKeep ?? DEFAULT_BACKUP_KEEP,
    });
    const imdbNfoTasks = new ImdbNfoTasks({
      writer: imdbNfo,
      config: () => options.config,
      progress,
      log: noted('maintenance'),
      busy: () =>
        runner.busy ||
        undos.anyRunning() ||
        collectionWrites.anyRunning() ||
        nfoTasks.anyRunning() ||
        [...tidyTasks.values()].some(({ status }) => status === 'running'),
    });
    /** Files of the libraries are being rewritten or moved by a maintenance task. */
    const rewriting = (): boolean =>
      imdbNfoTasks.task()?.status === 'running' ||
      collectionWrites.anyRunning() ||
      nfoTasks.anyRunning() ||
      [...tidyTasks.values()].some(({ status }) => status === 'running');
    /** What would rewrite the very files a change of collection rewrites. */
    const writeBlocked = (): boolean =>
      undos.anyRunning() ||
      imdbNfoTasks.task()?.status === 'running' ||
      nfoTasks.anyRunning() ||
      [...tidyTasks.values()].some(({ status }) => status === 'running');
    const tidyBlocked = (): boolean =>
      runner.busy ||
      undos.anyRunning() ||
      imdbNfoTasks.task()?.status === 'running' ||
      nfoTasks.anyRunning() ||
      collectionWrites.anyRunning();
    const replaced = new ReplacedFiles({
      log: noted('maintenance'),
      database: options.database,
      dir: join(options.configDir, 'replaced'),
      libraryDirs: () =>
        (configStore.config.libraries ?? [])
          .filter(({ type }) => type !== undefined)
          .map(({ source }) => join(source, REPLACED_DIRECTORY)),
      progress,
      busy: () => runner.busy || undos.anyRunning(),
      days: () => configStore.config.replacedRetentionDays ?? DEFAULT_REPLACED_RETENTION_DAYS,
    });
    registerMaintenanceRoutes(api, {
      config: () => configStore.config,
      jobs,
      journal,
      database: options.database,
      tmdbUsage,
      databaseTasks,
      replaced,
      imdbNfoTasks,
      log: noted('maintenance'),
      backupKeep: () => configStore.config.backupKeep ?? DEFAULT_BACKUP_KEEP,
      snapshot,
      events,
      progress,
      tidyTasks,
      tidyBlocked,
      configDir: options.configDir,
    });
    // Every background task in one list, for the panel the web shows on every page.
    const activity = new Activity([
      scanSource({ progress, jobs, config: () => configStore.config }),
      transferSource({ progress, jobs, executions }),
      undoSource(undos),
      matchSource(matches),
      reevaluationSource(reevaluation, () => configStore.config),
      tidySource(tidyTasks, () => configStore.config),
      maintenanceSource({ databaseTasks, replaced }),
      imdbSource(imdbRatings, imdbNfoTasks),
      collectionSendSource(collectionSends, () => configStore.config),
      collectionWriteSource(collectionWrites, () => configStore.config),
      nfoRegenerateSource(nfoTasks, () => configStore.config),
      libraryPlanSource(planTasks, () => configStore.config),
    ]);
    // A task is only known to have run if someone looked while it did, and a short one is over
    // before a client asks: the feed looks itself whenever something moves, and sends the list.
    const activityFeed = new ActivityFeed(activity, events);
    closeFeed = () => {
      activityFeed.close();
    };
    registerActivityRoutes(api, activity);
    registerLogRoutes(api, {
      logs,
      level: {
        get: () => LOG_LEVELS.find((level) => level === app.log.level) ?? 'info',
        set: (level) => {
          app.log.level = level;
        },
      },
    });
    registerImageRoutes(api, {
      cacheDir: join(options.configDir, 'images'),
      ...((options.env.KINOSHELF_TMDB_IMAGES_URL ?? '') !== '' && {
        baseUrl: (options.env.KINOSHELF_TMDB_IMAGES_URL ?? '').replace(/\/+$/, ''),
      }),
      ...(options.fetch && { fetch: options.fetch }),
    });
    registerRoutes(api, {
      jobs,
      entries,
      executions,
      service,
      runner,
      notifier,
      reverted: (report) => {
        notifier.foldersChanged(
          revertedFolders(report.entries, configStore.config.libraries ?? [], existsSync),
        );
      },
      events,
      scopeOfJob: (job) => scopeOfJob(job),
      history,
      progress,
      undos,
      rewriting,
    });
    done();
  });

  if (options.webRoot) {
    await registerWeb(app, options.webRoot);
  }

  await app.ready();
  return app;
}
