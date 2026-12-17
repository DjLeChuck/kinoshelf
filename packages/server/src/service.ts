import { randomUUID } from 'node:crypto';
import { lstat, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative } from 'node:path';
import {
  buildProfile,
  libraryProfile,
  createPlan,
  GuessitParser,
  hasVersionSibling,
  MetadataLoader,
  type LoadedMetadata,
  executePlan,
  madeByUs,
  mapLimited,
  undoBatch,
  selectItems,
  type Candidate,
  classifyItem,
  type ErrorInfo,
  type ExternalId,
  type ImageFetcher,
  type ImageSize,
  type ImageCandidate,
  type CollectionImages,
  type WorkImages,
  type Journal,
  type LibraryConfig,
  type MetadataProvider,
  type CollectionInfo,
  type MovieDetails,
  type ParsedMedia,
  type SeasonInfo,
  type SeriesDetails,
  type Operation,
  type TransferOperation,
  type OperationResult,
  type Classification,
  type Plan,
  type PlanInput,
  type PlanItem,
  type UndoEntryResult,
  REPLACED_DIRECTORY,
  type JournalEntry,
} from '@kinoshelf/core';
import { ApiError } from './api-error.js';
import type { Prober, SizeReader, TraitReader } from './probe.js';
import { replacingFor, type Replacing } from './replacing.js';
import { CollectionStore } from './collections.js';
import {
  isPresent,
  DuplicateScope,
  type Duplicate,
  type DuplicateFinder,
  type DuplicateKind,
} from './duplicates.js';
import {
  workKindOf as kindOf,
  type ArrivalState,
  type EntrySeed,
  type EntryStore,
  type Entry,
  type StoredCandidate,
  type StoredError,
} from './entries.js';
import { EpisodeAcks, type EpisodeAck } from './episode-acks.js';
import type { Execution, ExecutionStore } from './executions.js';
import type { Job, JobStore, PlanSettings } from './jobs.js';
import { typedLibraryHolding, WRITE_LOT, type LibrarySnapshot } from './library-items.js';
import type { MatchState, MatchTracker } from './matches.js';
import type { ExecutionOutcome, OutcomeFile } from './notify/message.js';
import {
  defaultMetadataLanguage,
  makeProvider,
  sizeReaderOf,
  withSizeReader,
  withTraitReader,
  type ProcessorDeps,
} from './processor.js';

export interface OperationReport {
  readonly type: Operation['type'];
  readonly role: string | null;
  readonly mode: string | null;
  readonly source: string | null;
  readonly destination: string;
  readonly status: OperationResult['status'];
  readonly error: ErrorInfo | null;
}

export interface ExecutionReport {
  readonly batchId: string;
  readonly dryRun: boolean;
  readonly items: readonly {
    readonly entryId: string;
    readonly results: readonly OperationReport[];
    /** Subtitles of a `Subs` folder the plan left where they are, with the reason. */
    readonly leftBehind?: readonly { readonly path: string; readonly reason: string }[];
  }[];
}

export interface UndoReport {
  readonly batchId: string;
  readonly dryRun: boolean;
  readonly entries: readonly {
    readonly source: string;
    readonly destination: string;
    readonly mode: string;
    readonly status: UndoEntryResult['status'];
    readonly error: ErrorInfo | null;
  }[];
}

export interface SearchQuery {
  readonly query: string;
  readonly year?: number;
  readonly kind?: 'movie' | 'series';
  readonly language?: string;
}

export interface ServiceDeps extends ProcessorDeps {
  readonly jobs: JobStore;
  readonly entries: EntryStore;
  readonly executions: ExecutionStore;
  readonly journal: Journal;
  /** What each library holds, kept in step with what is matched, transferred and undone. */
  readonly snapshot: LibrarySnapshot;
  /** Tells what an arrival's destination library already holds. */
  readonly duplicates: DuplicateFinder;
  /** The validations in flight: one match at a time per release, with their progress. */
  readonly matches: MatchTracker;
  /** Reads a video, to compare an arrival with the file it might replace. */
  readonly prober: Prober;
  /** Reads a folder of a library again: an undo brought back a video its rows have forgotten. */
  readonly rescan: (path: string, libraryId: string) => void;
  /** Replaces the download of the images a plan writes, for tests: the default is the network. */
  readonly fetchImage?: ImageFetcher;
}

const report = (result: OperationResult): OperationReport => ({
  type: result.operation.type,
  role: result.operation.type === 'transfer' ? result.operation.role : null,
  mode: result.operation.type === 'transfer' ? result.operation.mode : null,
  source: result.operation.type === 'transfer' ? result.operation.source : null,
  destination: result.operation.destination,
  status: result.status,
  error: result.error ?? null,
});

/**
 * What the HTTP routes do beyond reading the stores: match by hand, transfer, undo, search.
 * Each step goes through the core (planner, executor, journal), so the rules that keep the
 * disk safe (no overwrite, no hardlink fallback) are the core's, not re-implemented here.
 */
/** Files compared with the library at once: each costs a `stat`, on a share that is a round trip. */
const DUPLICATES_AT_ONCE = 8;

/** Maps `items` with at most `limit` calls in flight, the results in the order of the items. */
async function mapAtMost<T, R>(
  limit: number,
  items: readonly T[],
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * The planner's readers, telling `onRead` which file each read is for: `reads` holds the distinct
 * files read so far (a file asked twice, for its size and its codecs, is one).
 */
function counted(
  sizes: { sizeOf?: SizeReader },
  traits: { traitsOf: TraitReader },
  onRead: (path: string) => void,
  reads: Set<string>,
): { sizeOf?: SizeReader; traitsOf: TraitReader } {
  const seen = (path: string): void => {
    reads.add(path);
    onRead(path);
  };
  const { sizeOf } = sizes;
  return {
    ...(sizeOf && {
      sizeOf: async (path: string) => {
        try {
          return await sizeOf(path);
        } finally {
          seen(path);
        }
      },
    }),
    traitsOf: async (path: string) => {
      try {
        return await traits.traitsOf(path);
      } finally {
        seen(path);
      }
    },
  };
}

export class Service {
  constructor(private readonly deps: ServiceDeps) {}

  /** Where a file a plan replaces is kept for undo: the same folder as an image the user changed. */
  private backupDir(): string {
    return join(this.deps.configDir, 'replaced');
  }

  async search(query: SearchQuery): Promise<Candidate[]> {
    const provider: MetadataProvider = query.language
      ? makeProvider(this.deps, query.language)
      : this.provider();
    const search = { title: query.query, ...(query.year !== undefined && { year: query.year }) };
    const [movies, series] = await Promise.all([
      query.kind === 'series' ? [] : provider.searchMovies(search),
      query.kind === 'movie' ? [] : provider.searchSeries(search),
    ]);
    return [...movies, ...series];
  }

  /**
   * A human picked the candidate: it overrides the score. The files are planned like the others,
   * so a name that cannot be built or a destination already taken still lands in conflict.
   *
   * What is wrong with the request is thrown now (unknown file, already settled, held by a
   * transfer, a release already being matched). The planning itself takes as long as the release
   * is long (one metadata read per episode, and a probe where a name says no size), so it runs on
   * its own: the answer is in `matches`, which the client reads as it moves and when it ends.
   */
  startMatch(
    entryId: string,
    candidate: Candidate,
    options: { libraryId?: string; screenSize?: string } = {},
  ): void {
    const entry = this.pendingEntry(entryId);
    const asked = options.libraryId;
    const libraryId = this.chosenLibrary(entry, candidate, asked);
    // The choice is about the series, so the rest of the release follows.
    const mates = candidate.kind === 'series' ? this.deps.entries.releaseMates(entry) : [];
    this.requireFree(mates);
    const lock = this.lockOf(entry);
    this.deps.matches.begin(entry.id, lock, 1 + mates.length);
    void this.runMatch(entry, mates, candidate, libraryId, asked, options.screenSize)
      .then((followers) => {
        this.deps.matches.finish(entry.id, lock, followers);
      })
      .catch((error: unknown) => {
        this.deps.matches.fail(entry.id, lock, error);
      });
  }

  /**
   * Plans the file and its release mates, one plan for all of them like an analysis does (so two
   * versions of one episode in the release take a label together). A mate that cannot follow (the
   * provider is down for it, say) stays as it was and can be settled on its own; the file itself
   * failing fails the match. A size picked by hand is this file's: its mates have their own.
   */
  private async runMatch(
    entry: Entry,
    mates: readonly Entry[],
    candidate: Candidate,
    libraryId: string | null,
    asked: string | undefined,
    screenSize: string | undefined,
  ): Promise<string[]> {
    const main =
      screenSize === undefined ? entry : { ...entry, parsed: { ...entry.parsed, screenSize } };
    const groups = new Map<string, { libraryId: string | null; files: Entry[] }>();
    const group = (id: string | null): Entry[] => {
      const key = id ?? '';
      const found = groups.get(key) ?? { libraryId: id, files: [] };
      groups.set(key, found);
      return found.files;
    };
    group(libraryId).push(main);
    for (const mate of mates) {
      try {
        group(this.chosenLibrary(mate, candidate, asked)).push(mate);
      } catch {
        // See above.
      }
    }
    const followers: string[] = [];
    let done = 0;
    const tracker = this.deps.matches;
    for (const { libraryId: id, files } of groups.values()) {
      try {
        const planned = await this.planGroup(
          files,
          main,
          candidate,
          id,
          (current) => {
            done += 1;
            tracker.progress(entry.id, done, basename(current));
          },
          (read, total, current) => {
            tracker.phase(entry.id, 'files', read, total, basename(current));
          },
        );
        tracker.phase(entry.id, 'saving', 0, planned.length, null);
        const classes = planned.map(({ item }) => classifyItem(item));
        // One transaction for the release, one write of its rows, one pass over the library's
        // episodes: per file, each was a commit and a regrouping of the whole library.
        this.deps.entries.setMatches(
          planned.map(({ file, item }, index) => ({
            id: file.id,
            classification: classes[index] as Classification,
            item,
          })),
          { candidate, score: 100 },
          { libraryId: id },
        );
        await this.deps.snapshot.matched(
          planned.map(({ file }) => ({ entry: this.require(file.id), candidate })),
        );
        await this.markReleaseDuplicates(
          planned.map(({ file }) => file),
          candidate.id,
        );
        planned.forEach(({ file }, index) => {
          if (file.id !== entry.id && classes[index] !== 'conflict') {
            followers.push(file.id);
          }
        });
      } catch (error) {
        if (files.includes(main)) {
          throw error;
        }
      }
    }
    return followers;
  }

  /** What the last validation of this file did, for the client that started it. */
  matchOf(entryId: string): { state: MatchState; entry: Entry | undefined } {
    const state = this.deps.matches.get(entryId);
    if (!state) {
      throw new ApiError(404, 'queue.match-unknown');
    }
    return { state, entry: state.status === 'done' ? this.require(entryId) : undefined };
  }

  /** The key a release is matched under: its series in its folder, or the file when it stands alone. */
  private lockOf(entry: Entry): string {
    return entry.release !== null && entry.parsed.kind === 'episode'
      ? `${entry.jobId}|${entry.release}|${String(entry.cluster)}`
      : entry.id;
  }

  /**
   * Plans files that share a destination library in one go. `main` must plan (its metadata fails
   * the whole group); another file whose metadata cannot be read is left out.
   */
  private async planGroup(
    files: readonly Entry[],
    main: Entry,
    candidate: Candidate,
    libraryId: string | null,
    onLoaded: (path: string) => void,
    /** The plan reads a file with ffprobe (`read` of `total` files so far, the last one named). */
    onRead?: (read: number, total: number, path: string) => void,
  ): Promise<{ file: Entry; item: PlanItem }[]> {
    const settings = this.settingsFor(files[0] ?? main, libraryId);
    const profile = buildProfile(settings.profile);
    const provider = this.provider();
    const loader = new MetadataLoader({ provider, profile });
    const collections = new CollectionStore(this.deps.database);
    const planned: Entry[] = [];
    const inputs: PlanInput[] = [];
    for (const file of files) {
      try {
        const { collection, ...metadata } = await loader.forCandidate(candidate, file.parsed);
        if (candidate.kind === 'movie') {
          collections.record(candidate.id.id, collection);
        }
        const override =
          candidate.kind === 'movie' ? collections.override(libraryId, candidate.id.id) : undefined;
        inputs.push({
          parsed: withQuality(file.parsed),
          candidate,
          ...metadata,
          ...(override && { collectionOverride: override }),
        });
        planned.push(file);
      } catch (error) {
        if (file === main) {
          throw error;
        }
      }
      onLoaded(file.path);
    }
    const reads = new Set<string>();
    const plan = await createPlan(inputs, {
      profile,
      destinationRoot: settings.destinationRoot,
      mode: settings.mode,
      ...(loader.needsMetadata && { imageUrl: provider.imageUrl.bind(provider) }),
      ...counted(
        withSizeReader(this.deps),
        withTraitReader(this.deps, libraryId),
        (path) => {
          onRead?.(reads.size, planned.length, path);
        },
        reads,
      ),
      madeByUs: (path) => madeByUs(this.deps.journal, path),
    });
    return planned.map((file, index) => {
      const item = plan.items[index];
      if (!item) {
        throw new Error('the planner returned no item for one input');
      }
      return { file, item };
    });
  }

  /** What the provider knows of a work (cached by the provider's own cache); `null` if nothing. */
  async details(
    kind: 'movie' | 'series',
    tmdbId: number,
  ): Promise<MovieDetails | SeriesDetails | null> {
    const provider = this.provider();
    const id = { provider: provider.name, id: tmdbId };
    return kind === 'movie' ? provider.getMovieDetails(id) : provider.getSeriesDetails(id);
  }

  /**
   * A movie as its NFO is written: the details with the overview of its collection, which the
   * movie's own record lacks (`MetadataLoader` does the same when a scan writes the file). The
   * collection is the provider's, whatever the owner decided; the caller applies that.
   */
  async movie(
    tmdbId: number,
  ): Promise<{ details: MovieDetails; collection: CollectionInfo | null } | null> {
    const provider = this.provider();
    const details = await provider.getMovieDetails({ provider: provider.name, id: tmdbId });
    if (!details) {
      return null;
    }
    if (!details.collection?.id) {
      return { details, collection: null };
    }
    const collection = await provider.getCollection(details.collection.id);
    if (!collection) {
      return { details, collection: null };
    }
    return {
      details: {
        ...details,
        collection: {
          ...details.collection,
          ...(collection.overview !== undefined && { overview: collection.overview }),
        },
      },
      collection,
    };
  }

  /**
   * A show and all its seasons with their episodes (the provider's cache makes each one a single
   * request); `null` if the provider does not know it.
   */
  async seasons(
    tmdbId: number,
  ): Promise<{ details: SeriesDetails; seasons: readonly SeasonInfo[] } | null> {
    const provider = this.provider();
    const id = { provider: provider.name, id: tmdbId };
    const details = await provider.getSeriesDetails(id);
    if (!details) {
      return null;
    }
    const seasons = await Promise.all(
      details.seasons.map(({ season }) => provider.getSeason(id, season)),
    );
    return { details, seasons: seasons.filter((season) => season !== null) };
  }

  /** The images the provider offers for a work, in the configured language. */
  async listImages(kind: 'movie' | 'series', tmdbId: number): Promise<WorkImages | null> {
    const provider = this.provider();
    return provider.listImages({ provider: provider.name, id: tmdbId }, kind);
  }

  /** The posters and backgrounds the provider offers for a collection. */
  async listCollectionImages(tmdbId: number): Promise<CollectionImages | null> {
    const provider = this.provider();
    return provider.listCollectionImages({ provider: provider.name, id: tmdbId });
  }

  /** The stills the provider offers for an episode, in the configured language. */
  async listStills(
    tmdbId: number,
    season: number,
    episode: number,
  ): Promise<readonly ImageCandidate[] | null> {
    const provider = this.provider();
    return provider.listEpisodeImages({ provider: provider.name, id: tmdbId }, season, episode);
  }

  imageUrl(path: string, size: ImageSize): string {
    return this.provider().imageUrl(path, size);
  }

  private provider(): MetadataProvider {
    const { config } = this.deps;
    return makeProvider(this.deps, config.metadataLanguage ?? defaultMetadataLanguage(this.deps));
  }

  /**
   * Plans one file. The NFO and images the profile asks for need the provider's details, fetched
   * here since the planner stays off the network. A failure surfaces like any provider error,
   * unless `lenient`: a preview then still shows where the file goes, without its companions.
   */
  private async planWith(
    entry: Entry,
    candidate: Candidate,
    options: {
      lenient?: boolean;
      applyVersion?: boolean;
      libraryId?: string | null;
      /** The library's file it takes the place of (see `replacingOf`). */
      replacing?: Replacing | undefined;
    } = {},
  ): Promise<PlanItem> {
    const settings = this.settingsFor(entry, options.libraryId);
    const profile = buildProfile(settings.profile);
    const provider = this.provider();
    const loader = new MetadataLoader({ provider, profile });
    let loaded: LoadedMetadata = {};
    try {
      loaded = await loader.forCandidate(candidate, entry.parsed);
    } catch (error) {
      if (!options.lenient) {
        throw error;
      }
    }
    const { collection, ...metadata } = loaded;
    const collections = new CollectionStore(this.deps.database);
    if (candidate.kind === 'movie') {
      collections.record(candidate.id.id, collection);
    }
    const override =
      candidate.kind === 'movie'
        ? collections.override(options.libraryId, candidate.id.id)
        : undefined;
    const plan = await createPlan(
      [
        {
          parsed: withQuality(entry.parsed),
          candidate,
          ...metadata,
          ...(override && { collectionOverride: override }),
          ...(options.applyVersion && { applyVersion: true }),
          ...(options.replacing && { replacing: options.replacing }),
        },
      ],
      {
        profile,
        destinationRoot: settings.destinationRoot,
        mode: settings.mode,
        ...(loader.needsMetadata && { imageUrl: provider.imageUrl.bind(provider) }),
        ...withSizeReader(this.deps),
        ...withTraitReader(this.deps, options.libraryId),
        madeByUs: (path) => madeByUs(this.deps.journal, path),
      },
    );
    const item = plan.items[0];
    if (!item) {
      throw new Error('the planner returned no item for one input');
    }
    return item;
  }

  /** Where the file would go with this candidate, without recording anything. */
  async preview(
    entryId: string,
    candidate: Candidate,
    libraryId?: string,
    screenSize?: string,
  ): Promise<PlanItem> {
    const found = this.pendingEntry(entryId);
    const entry =
      screenSize === undefined ? found : { ...found, parsed: { ...found.parsed, screenSize } };
    const chosen = this.chosenLibrary(entry, candidate, libraryId);
    return this.planWith(entry, candidate, {
      lenient: true,
      libraryId: chosen,
      replacing: await this.replacingOf(
        entry,
        candidate.id,
        this.destinationOf({ ...entry, destinationLibraryId: chosen }).libraryId,
      ),
    });
  }

  /**
   * The folder a release of episodes goes into, when the preview of one of its files would
   * otherwise stand for all of them: the first folder under the library's root. `null` for a file
   * alone, a movie, or a layout with no folder of the series.
   */
  previewFolder(
    entryId: string,
    candidate: Candidate,
    destination: string | null,
    libraryId?: string,
  ): string | null {
    const entry = this.pendingEntry(entryId);
    if (candidate.kind !== 'series' || destination === null) {
      return null;
    }
    if (this.deps.entries.releaseMates(entry).length === 0) {
      return null;
    }
    // The root the planner used, so the folder is the one the preview's path is in.
    const roots = this.settingsFor(
      entry,
      this.chosenLibrary(entry, candidate, libraryId),
    ).destinationRoot;
    const root = typeof roots === 'string' ? roots : roots.series;
    if (root === undefined) {
      return null;
    }
    const [first, ...rest] = relative(root, destination).split('/');
    return first && first !== '..' && rest.length > 0 ? join(root, first) : null;
  }

  /**
   * Where a file of an arrival goes by default. An
   * arrival is told by its job: one of an arrival folder (its `into`), or sent by hand, which
   * goes to the first library of its kind. `null` for a file of a library organized in place
   * (it stays where it is) or one whose kind is unknown.
   */
  destinationOf(entry: Entry, job?: Job): { libraryId: string | null } {
    const chosen = this.typedLibrary(entry.destinationLibraryId);
    return { libraryId: (chosen ?? this.defaultLibrary(entry, job))?.id ?? null };
  }

  /** What the library holds of an arrival, in the words of the web (names, not ids). */
  duplicateOf(entry: Entry): {
    kind: DuplicateKind;
    path: string;
    file: string;
    libraryId: string;
    libraryName: string;
    resolution: string | null;
    itemId: string;
    tmdbId: number | null;
    title: string | null;
    season: number | null;
    episode: number | null;
    size: number | null;
    replaces: boolean;
    replacedIsKept: boolean;
    forced: 'asked' | 'confirmed' | null;
  } | null {
    const { duplicate } = entry;
    if (!duplicate) {
      return null;
    }
    const library = this.deps.config.libraries?.find(({ id }) => id === duplicate.libraryId);
    return {
      kind: duplicate.kind,
      path: duplicate.path,
      file: basename(duplicate.path),
      libraryId: duplicate.libraryId,
      libraryName: library?.name ?? duplicate.libraryId,
      ...this.deps.duplicates.describe(duplicate.libraryId, duplicate.path),
      size: duplicate.size,
      forced: duplicate.forced,
      replaces: entry.item?.replaces !== undefined,
      replacedIsKept: entry.item?.replaces?.keptIn !== null,
    };
  }

  /** The arrival folders: where files wait for a destination. */
  arrivalFolders(): LibraryConfig[] {
    return (this.deps.config.libraries ?? []).filter(({ into }) => into !== undefined);
  }

  /**
   * The libraries a file could go to: every typed one. The name's reading of the kind is a guess
   * (a movie called `Jeanne Dielman, 23, quai du Commerce` reads as an episode), so the web narrows
   * the list to the kind of the candidate chosen, by each library's `type`.
   */
  destinationOptions(): LibraryConfig[] {
    return (this.deps.config.libraries ?? []).filter(({ type }) => type !== undefined);
  }

  /**
   * The analysis of an arrival folder (or of a path sent by hand) used the global profile; once
   * stored, each file already matched with confidence is planned again for the library it goes
   * to (its profile, its root), so the names follow where they end up. Files that are not matched
   * keep waiting: their choice is for a human.
   */
  async planArrivals(job: Job): Promise<void> {
    const library = this.deps.config.libraries?.find(({ id }) => id === job.libraryId);
    if (library?.type !== undefined) {
      return;
    }
    for (const entry of this.deps.entries.executable(job.id)) {
      const kind = kindOf(entry);
      const best = entry.candidates[0];
      const id = entry.item?.externalId.id;
      if (kind === null || id === undefined || best?.id.id !== id) {
        continue;
      }
      const planned = this.defaultLibrary(entry);
      if (!planned || planned.type !== kind) {
        continue;
      }
      // A file that cannot be planned (the provider is down) keeps its plan: the global profile's
      // one is still a good one.
      try {
        const item = await this.planWith(entry, toCandidate(best), { libraryId: planned.id });
        this.deps.entries.setMatch(entry.id, classifyItem(item), item);
      } catch {
        continue;
      }
    }
    await this.markDuplicates(job);
  }

  /**
   * The file of `libraryId` the entry takes the place of by that library's criteria. Only for what
   * arrives: a file already inside a library is never used to replace another of it.
   */
  private async replacingOf(
    entry: Entry,
    work: ExternalId | undefined,
    libraryId: string | null,
  ): Promise<Replacing | undefined> {
    const library = this.typedLibrary(libraryId);
    if (
      !library?.replace ||
      work?.provider !== 'tmdb' ||
      library.type !== kindOf(entry) ||
      typedLibraryHolding(this.deps.config, entry.path)
    ) {
      return undefined;
    }
    return replacingFor({
      entry,
      library,
      files: this.deps.duplicates.filesOf(entry, library.id, work.id),
      prober: this.deps.prober,
    });
  }

  /**
   * Once the verdicts are stored, plans again the files whose replacement starts or stops to apply:
   * the plan is what says a file replaces another. A file of the library is replaced by one
   * arrival only: the next one in line is a human's to settle.
   */
  private async planReplacements(ids: readonly string[]): Promise<void> {
    const claimed = new Set<string>();
    for (const id of ids) {
      const entry = this.require(id);
      const current = entry.item?.replaces;
      const other = entry.duplicate?.kind === 'other-version';
      const stored = entry.candidates.find((c) => c.id.id === entry.item?.externalId.id);
      // Without a candidate to plan from, or a verdict either way, nothing can change.
      if (!stored || (!current && !other)) {
        continue;
      }
      const { libraryId } = this.destinationOf(entry);
      let replacing = other
        ? await this.replacingOf(entry, entry.item?.externalId, libraryId)
        : undefined;
      if (replacing && claimed.has(replacing.path)) {
        replacing = undefined;
      }
      if (replacing) {
        claimed.add(replacing.path);
      }
      if (
        current?.path === replacing?.path &&
        current?.mtimeMs === replacing?.mtimeMs &&
        current?.keptIn === replacing?.keptIn
      ) {
        continue;
      }
      try {
        const item = await this.planWith(
          { ...entry, parsed: entry.item?.parsed ?? entry.parsed },
          toCandidate(stored),
          { libraryId, replacing },
        );
        this.deps.entries.setMatch(id, classifyItem(item), item);
      } catch {
        // The provider is down: the plan stands, and the executor checks the file it replaces.
      }
    }
  }

  /**
   * Compares each file of an arrival job with the library it goes to, once the plans are final, so
   * Arrivals can tell what is already there without reading the disk.
   */
  private async markDuplicates(job: Job): Promise<void> {
    const entries = this.deps.entries
      .list(job.id)
      .filter(
        ({ classification }) => classification !== 'unrecognized' && classification !== 'compliant',
      );
    // Lots, like the library's rows: one transaction each (a commit per file is an `fsync` per file),
    // the rows of a work read once per lot, and the event loop let through between two.
    for (let start = 0; start < entries.length; start += WRITE_LOT) {
      const scope = new DuplicateScope();
      const verdicts = await mapAtMost(
        DUPLICATES_AT_ONCE,
        entries.slice(start, start + WRITE_LOT),
        (entry) =>
          this.verdictOfFile(entry, entry.item?.externalId ?? entry.candidates[0]?.id, {
            job,
            scope,
          }),
      );
      this.deps.entries.setDuplicates(verdicts);
      await this.planReplacements(verdicts.map(({ id }) => id));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Stores what the destination library holds of a file (or nothing). `validated`: a human chose
   * this work for the file, so an other version they were told of, or a file they asked to process
   * anyway, is theirs to add: it is `confirmed` and goes out like the others.
   */
  private async markDuplicate(
    entry: Entry,
    work: ExternalId | undefined,
    options: { job?: Job; validated?: boolean } = {},
  ): Promise<void> {
    this.deps.entries.setDuplicates([await this.verdictOfFile(entry, work, options)]);
  }

  /** The verdict to store for a file, not yet written. */
  private async verdictOfFile(
    entry: Entry,
    work: ExternalId | undefined,
    options: { job?: Job; validated?: boolean; scope?: DuplicateScope } = {},
  ): Promise<{ id: string; duplicate: Duplicate | null; forced: 'asked' | 'confirmed' | null }> {
    const fresh = this.require(entry.id);
    const libraryId = this.destinationOf(fresh, options.job).libraryId;
    const verdict = await this.verdictFor(fresh, work, libraryId, options.scope);
    const asked = entry.duplicate?.forced != null && entry.duplicate.path === verdict?.path;
    return {
      id: entry.id,
      duplicate: verdict,
      forced:
        options.validated && verdict && (verdict.kind === 'other-version' || asked)
          ? 'confirmed'
          : null,
    };
  }

  /**
   * The files of a release compared with the library: its rows of the show are read once, the files
   * they hold `stat`ed once, a few at a time, and the verdicts written in one transaction.
   */
  private async markReleaseDuplicates(
    files: readonly Entry[],
    work: ExternalId | undefined,
  ): Promise<void> {
    const scope = new DuplicateScope();
    const verdicts = await mapAtMost(DUPLICATES_AT_ONCE, files, (file) =>
      this.verdictOfFile(file, work, { validated: true, scope }),
    );
    this.deps.entries.setDuplicates(verdicts);
    await this.planReplacements(verdicts.map(({ id }) => id));
  }

  /** What `libraryId` holds of the file's work: nothing for a kind that library does not take. */
  private async verdictFor(
    entry: Entry,
    work: ExternalId | undefined,
    libraryId: string | null,
    scope?: DuplicateScope,
  ): Promise<Duplicate | null> {
    const kind = kindOf(entry);
    return kind !== null &&
      work?.provider === 'tmdb' &&
      libraryId !== null &&
      this.typedLibrary(libraryId)?.type === kind
      ? this.deps.duplicates.verdict(entry, libraryId, work.id, scope)
      : null;
  }

  /**
   * A library's rows changed (a scan ended, a transfer or an undo patched them): the files waiting
   * in Arrivals for it are compared again, with the same code as the analysis and no search on
   * TMDB. A file the library now holds leaves "Ready"; one whose library file is gone comes back.
   * What a transfer holds, or a validation is rewriting, is left alone. `present` counts the files
   * that are now certainly there.
   */
  async reevaluate(
    libraryId: string,
    progress?: (checked: number) => void,
  ): Promise<{ changed: number; present: number }> {
    const { entries, executions, matches, jobs } = this.deps;
    const arrivalIds = this.arrivalFolders().map(({ id }) => id);
    const held = executions.pendingEntries();
    const jobOf = new Map<string, Job | undefined>();
    let after = 0;
    let checked = 0;
    let changed = 0;
    let present = 0;
    for (;;) {
      const batch = entries.pendingBatch(arrivalIds, after, 200);
      if (batch.entries.length === 0) {
        return { changed, present };
      }
      after = batch.last;
      for (const entry of batch.entries) {
        if (!jobOf.has(entry.jobId)) {
          jobOf.set(entry.jobId, jobs.get(entry.jobId));
        }
        const holding = held.get(entry.jobId);
        if (
          this.destinationOf(entry, jobOf.get(entry.jobId)).libraryId !== libraryId ||
          holding === null ||
          holding?.has(entry.id) ||
          matches.locked(this.lockOf(entry))
        ) {
          continue;
        }
        const verdict = await this.verdictFor(
          entry,
          entry.item?.externalId ?? entry.candidates[0]?.id,
          libraryId,
        );
        const before = entry.duplicate;
        // Unchanged keeps what the owner chose ("process anyway", a validation).
        if (before?.kind !== verdict?.kind || before?.path !== verdict?.path) {
          entries.setDuplicate(entry.id, verdict);
          changed += 1;
          present += verdict !== null && isPresent(verdict.kind) ? 1 : 0;
        }
        // Even an unchanged verdict: the file in the library may have changed under the same name.
        await this.planReplacements([entry.id]);
      }
      checked += batch.entries.length;
      progress?.(checked);
      // The disk is read for each file: let requests through between two batches.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Sets aside the waiting arrivals whose file is no longer on the disk (moved, renamed or deleted
   * by hand, or by another tool): nothing could transfer them, and nothing else would take them
   * out of Arrivals. Only a file the disk says is absent (`ENOENT`, `ENOTDIR`) goes: a share that
   * cannot be read says nothing, and one whose arrival folder is gone is left alone as a whole.
   * What a transfer holds or a validation is rewriting is left too. Not journaled: it is an
   * `ignored` entry, no file was touched, and "Check all" brings back what is there again.
   */
  async setAsideGone(
    progress?: (checked: number) => void,
    /** Gets the arrival folder of each file set aside (`null`: a path sent by hand). */
    touched?: Set<string | null>,
  ): Promise<number> {
    const { entries, executions, matches, jobs } = this.deps;
    const arrivalIds = this.arrivalFolders().map(({ id }) => id);
    const held = executions.pendingEntries();
    const rootUp = new Map<string, boolean>();
    const reachable = async (job: Job | undefined): Promise<boolean> => {
      const source = this.deps.config.libraries?.find(({ id }) => id === job?.libraryId)?.source;
      if (source === undefined) {
        return true;
      }
      let up = rootUp.get(source);
      if (up === undefined) {
        up = await stat(source).then(
          (info) => info.isDirectory(),
          () => false,
        );
        rootUp.set(source, up);
      }
      return up;
    };
    const jobOf = new Map<string, Job | undefined>();
    let [after, checked, gone] = [0, 0, 0];
    for (;;) {
      const batch = entries.pendingBatch(arrivalIds, after, 200, true);
      if (batch.entries.length === 0) {
        return gone;
      }
      after = batch.last;
      for (const entry of batch.entries) {
        if (!jobOf.has(entry.jobId)) {
          jobOf.set(entry.jobId, jobs.get(entry.jobId));
        }
        const holding = held.get(entry.jobId);
        if (holding === null || holding?.has(entry.id) || matches.locked(this.lockOf(entry))) {
          continue;
        }
        if ((await isAbsent(entry.path)) && (await reachable(jobOf.get(entry.jobId)))) {
          entries.resolve(entry.id, 'ignored');
          touched?.add(jobOf.get(entry.jobId)?.libraryId ?? null);
          gone += 1;
        }
      }
      checked += batch.entries.length;
      progress?.(checked);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  private typedLibrary(id: string | null | undefined): LibraryConfig | undefined {
    return id == null
      ? undefined
      : this.deps.config.libraries?.find((library) => library.id === id && library.type);
  }

  /**
   * Where an arrival goes by default. A file of a library organized in place is not an arrival:
   * what its scan planned stands.
   */
  private defaultLibrary(
    entry: Entry,
    job = this.deps.jobs.get(entry.jobId),
  ): LibraryConfig | undefined {
    const kind = kindOf(entry);
    const libraries = this.deps.config.libraries ?? [];
    const from = libraries.find(({ id }) => id === job?.libraryId);
    if (kind === null || from?.type !== undefined) {
      return undefined;
    }
    if (from?.into !== undefined) {
      // An arrival folder sends only what it names: a kind it leaves out waits in Arrivals, it
      // does not go to some other library of that kind.
      const id = from.into[kind];
      return id === undefined ? undefined : libraries.find((library) => library.id === id);
    }
    return libraries.find(({ type }) => type === kind);
  }

  /** The library a human picks for a candidate, checked against its kind. */
  private chosenLibrary(entry: Entry, candidate: Candidate, asked?: string): string | null {
    if (asked !== undefined) {
      const library = this.deps.config.libraries?.find(({ id }) => id === asked);
      if (!library) {
        throw new ApiError(404, 'library.not-found');
      }
      if (library.type !== candidate.kind) {
        throw new ApiError(422, 'library.wrong-type', { name: library.name });
      }
      return library.id;
    }
    const current = this.typedLibrary(entry.destinationLibraryId);
    const chosen = current?.type === candidate.kind ? current : undefined;
    return chosen?.id ?? null;
  }

  /**
   * Accepts the episodes of a release that TMDB does not list (its numbering differs, or it lacks
   * the season): from now on they are matched as if it did, in a rescan and anywhere the series
   * comes in. A season TMDB lacks entirely is accepted whole, so an episode arriving later is
   * covered; otherwise, the episodes of the files. 409 `queue.no-unknown-episode` when none is.
   */
  acceptUnknownEpisodes(entryId: string): { accepted: number } {
    const entry = this.pendingEntry(entryId);
    const group = this.deps.entries.releaseGroup(entry);
    const files = group.some(({ id }) => id === entry.id) ? group : [entry, ...group];
    this.requireFree(files);

    const acks: EpisodeAck[] = [];
    const unknown = files.filter(({ candidates, parsed }) => {
      const [best] = candidates;
      if (
        best?.episodeUnknown !== true ||
        best.id.provider !== 'tmdb' ||
        parsed.kind !== 'episode' ||
        parsed.season === undefined
      ) {
        return false;
      }
      const base = { tmdbId: best.id.id, season: parsed.season };
      if (best.seasonUnknown === true) {
        acks.push({ ...base, episode: null });
      } else {
        acks.push(...parsed.episodes.map((episode) => ({ ...base, episode })));
      }
      return true;
    });
    if (unknown.length === 0) {
      throw new ApiError(409, 'queue.no-unknown-episode');
    }
    new EpisodeAcks(this.deps.database).accept(acks);
    this.deps.entries.clearUnknownEpisodes(unknown.map(({ id }) => id));
    return { accepted: unknown.length };
  }

  /** Sets a file aside, and with it the rest of its release. */
  ignore(entryId: string): Entry {
    const entry = this.pendingEntry(entryId);
    const mates = this.deps.entries.releaseMates(entry);
    this.requireFree(mates);
    this.deps.entries.resolve(entry.id, 'ignored');
    for (const mate of mates) {
      this.deps.entries.resolve(mate.id, 'ignored');
    }
    return this.require(entryId);
  }

  /**
   * Sets many files aside at once, a release counting for all its episodes. What a transfer waiting
   * or running holds (or a validation is rewriting) is left alone and counted apart. The write is
   * one statement: a state of several hundred files is not as many requests or events.
   */
  ignoreMany(target: { ids: readonly string[] } | { state: ArrivalState; source?: string }): {
    ignored: number;
    held: number;
  } {
    const { entries } = this.deps;
    return this.setAside(
      entries.withReleaseMates(
        entries.seeds(
          'ids' in target
            ? target
            : {
                state: target.state,
                arrivalIds: this.arrivalFolders().map(({ id }) => id),
                ...(target.source !== undefined && { source: target.source }),
              },
        ),
      ),
    );
  }

  /**
   * Sets aside the episodes of a release the library already holds, and only those: the rest of a
   * release that is partly there stays to be transferred. Where `ignore` takes the whole release.
   */
  ignorePresentOf(entryId: string): { ignored: number; held: number } {
    const entry = this.require(entryId);
    const there = this.deps.entries
      .releaseGroup(entry)
      .filter(({ duplicate }) => duplicate !== null && duplicate.kind !== 'other-version')
      .filter(({ duplicate }) => duplicate?.forced === null);
    if (there.length === 0) {
      throw new ApiError(409, 'queue.not-duplicate');
    }
    return this.setAside(
      there.map(({ id, jobId, release, cluster }) => ({
        id,
        jobId,
        release,
        cluster,
        episode: true,
      })),
    );
  }

  /** The write behind both: what a transfer or a validation holds is left out and counted. */
  private setAside(seeds: readonly EntrySeed[]): { ignored: number; held: number } {
    const { entries, executions, matches } = this.deps;
    const pending = executions.pendingEntries();
    const free: string[] = [];
    let held = 0;
    for (const seed of seeds) {
      const holding = pending.get(seed.jobId);
      const lock =
        seed.episode && seed.release !== null
          ? `${seed.jobId}|${seed.release}|${String(seed.cluster)}`
          : seed.id;
      if (holding === null || holding?.has(seed.id) || matches.locked(lock)) {
        held += 1;
      } else {
        free.push(seed.id);
      }
    }
    return { ignored: entries.ignoreAll(free), held };
  }

  /**
   * "Process anyway": a file the library already holds goes back to review with its candidate, and
   * the rest of its release with it. Validating it then adds it, as any other version.
   */
  processAnyway(entryId: string): Entry {
    const entry = this.pendingEntry(entryId);
    if (entry.duplicate === null || entry.duplicate.forced !== null) {
      throw new ApiError(409, 'queue.not-duplicate');
    }
    const mates = this.deps.entries.releaseMates(entry);
    this.requireFree(mates);
    this.deps.entries.forceDuplicates([entry.id, ...mates.map(({ id }) => id)]);
    return this.require(entryId);
  }

  /** What a transfer of the job would do, checked against the disk, with nothing written. */
  async dryRun(
    jobId: string,
    entryIds?: readonly string[],
    overrides?: ReadonlyMap<string, PlanItem>,
  ): Promise<ExecutionReport> {
    const { groups, held } = await this.prepare(jobId, entryIds, {
      ...(overrides && { overrides }),
    });
    const items: ExecutionReport['items'][number][] = [];
    let batchId = '';
    for (const { plan, entryOfItem } of groups) {
      const batch = await executePlan(plan, {
        journal: this.deps.journal,
        dryRun: true,
        backupDir: this.backupDir(),
      });
      batchId ||= batch.batchId;
      items.push(
        ...batch.items.map((result) => ({
          entryId: entryOfItem.get(result.itemId)?.id ?? result.itemId,
          results: result.results.map(report),
          ...(result.leftBehind && { leftBehind: result.leftBehind }),
        })),
      );
    }
    // A file whose destination is taken for good is reported as the run would: not done.
    for (const { entry, destination } of held) {
      items.push({
        entryId: entry.id,
        results: [
          {
            type: 'transfer',
            role: 'main',
            mode: null,
            source: entry.path,
            destination,
            status: 'skipped',
            error: { code: 'destination.exists', params: { path: destination } },
          },
        ],
      });
    }
    return { batchId, dryRun: true, items };
  }

  /**
   * Queues the transfer: a copy can last minutes, longer than a request should. Transfers of one
   * job wait their turn rather than being refused: a file validated while another copy runs must
   * not be left matched and never transferred.
   */
  enqueue(jobId: string, entryIds?: readonly string[]): Execution {
    this.requireDoneJob(jobId);
    const holding = this.deps.executions.pendingEntries().get(jobId);
    // A transfer of the whole job holds every file of it.
    if (holding === null) {
      throw new ApiError(409, 'queue.entry-held');
    }
    // What a transfer already waiting or running holds, or a validation is rewriting the plan of,
    // is left out: stacking it would do the same work twice, or run a plan that changes under it.
    const free = (entry: Entry): boolean =>
      !holding?.has(entry.id) && !this.deps.matches.locked(this.lockOf(entry));
    if (entryIds === undefined) {
      const executable = this.deps.entries.executable(jobId);
      const kept = executable.filter(free);
      if (kept.length === executable.length) {
        return this.deps.executions.create(jobId);
      }
      if (kept.length === 0) {
        throw new ApiError(409, 'queue.entry-held');
      }
      return this.deps.executions.create(
        jobId,
        kept.map(({ id }) => id),
      );
    }
    if (entryIds.length === 0) {
      throw new ApiError(409, 'library.nothing-to-do');
    }
    const kept = entryIds.filter((id) => {
      const entry = this.deps.entries.get(id);
      return entry === undefined || free(entry);
    });
    if (kept.length === 0) {
      throw new ApiError(409, 'queue.entry-held');
    }
    return this.deps.executions.create(jobId, kept);
  }

  /**
   * The folders an execution reads from and writes to: what a job analysing any of them must not
   * run beside. `undefined` when they cannot be told, which the runner takes as "everything".
   */
  touches(execution: Execution): string[] | undefined {
    try {
      const job = this.deps.jobs.get(execution.jobId);
      if (!job) {
        return undefined;
      }
      const selected = execution.entryIds && new Set(execution.entryIds);
      const roots = this.deps.entries
        .executable(execution.jobId)
        .filter((entry) => !selected || selected.has(entry.id))
        .flatMap((entry) => {
          const root = this.settingsFor(entry).destinationRoot;
          return typeof root === 'string'
            ? [root]
            : [root.movie, root.series].filter((one): one is string => one !== undefined);
        });
      return [job.path, ...roots];
    } catch {
      return undefined;
    }
  }

  /**
   * Plans, for movies of a library, the name that says their version (`- 2160p`), whether or not
   * they are already named as the profile wants. `ready` is what would be renamed; `refused` is what
   * cannot be (no size in the name, a profile without a naming for versions). A file with nothing
   * to change is in neither.
   */
  async planVersions(
    jobId: string,
    /** `path` is where the library's row says the video is now, which may not be where the scan saw it. */
    targets: readonly { entryId: string; path: string }[],
    screenSize?: string,
    onProgress?: (done: number, total: number, current: string) => void,
  ): Promise<{
    ready: Map<string, PlanItem>;
    refused: Map<string, PlanItem>;
    failed: Map<string, Error>;
  }> {
    this.requireDoneJob(jobId);
    const ready = new Map<string, PlanItem>();
    const refused = new Map<string, PlanItem>();
    const failed = new Map<string, Error>();
    let done = 0;
    for (const { entryId: id, path } of targets) {
      done += 1;
      const found = this.deps.entries.get(id);
      const stored = found?.candidates.find(({ id: c }) => c.id === found.item?.externalId.id);
      if (!found || found.jobId !== jobId || found.parsed.kind === 'unknown' || !stored) {
        continue;
      }
      // Nothing is planned from a file that is not there, nor asked of the provider.
      if (!(await exists(path))) {
        continue;
      }
      const entry = { ...found, parsed: { ...found.parsed, path } };
      // A size chosen by hand wins over what the name says, which wins over what the file shows.
      const size =
        screenSize ??
        withQuality(entry.parsed).screenSize ??
        (await sizeReaderOf(this.deps)?.(entry.parsed.path));
      const named =
        size === undefined ? entry : { ...entry, parsed: { ...entry.parsed, screenSize: size } };
      let item: PlanItem;
      try {
        item = await this.planWith(named, toCandidate(stored), { applyVersion: true });
      } catch (error) {
        // The provider cannot give this work: the others go on, and the caller says why.
        failed.set(id, asError(error));
        continue;
      }
      onProgress?.(done, targets.length, path);
      if (item.status === 'ready') {
        ready.set(id, item);
      } else if (item.status === 'conflict') {
        refused.set(id, item);
      }
    }
    return { ready, refused, failed };
  }

  /**
   * Plans again, against the disk and the provider as they are now, files of a library that the scan
   * planned: what "Organize" and "Complete" run, so the preview says what the run will do and not what
   * the scan saw. A work's files are planned together (the show's own files go with one episode, not
   * with each). `path` is where the library's row says the video is, which a move since the scan
   * (here or by another tool) may have changed.
   *
   * `ready` has something to do; `refused` is a conflict (the destination is taken…); `unchanged` is
   * already as the profile wants; `gone` is a file that is no longer there, never planned.
   */
  async planLive(
    jobId: string,
    libraryId: string,
    targets: readonly { entryId: string; path: string }[],
    onProgress?: (done: number, total: number, current: string) => void,
  ): Promise<{
    ready: Map<string, PlanItem>;
    refused: Map<string, PlanItem>;
    unchanged: Set<string>;
    gone: Set<string>;
    failed: Map<string, Error>;
  }> {
    this.requireDoneJob(jobId);
    const ready = new Map<string, PlanItem>();
    const refused = new Map<string, PlanItem>();
    const unchanged = new Set<string>();
    const gone = new Set<string>();
    const failed = new Map<string, Error>();
    const groups = new Map<string, { candidate: Candidate; files: Entry[] }>();
    for (const { entryId, path } of targets) {
      const entry = this.deps.entries.get(entryId);
      const stored = entry?.candidates.find(({ id }) => id.id === entry.item?.externalId.id);
      if (!entry || entry.jobId !== jobId || entry.parsed.kind === 'unknown' || !stored) {
        unchanged.add(entryId);
        continue;
      }
      // Nothing is planned from a file that is not there: the executor would only fail on it.
      if (!(await exists(path))) {
        gone.add(entryId);
        continue;
      }
      const key = JSON.stringify(stored.id);
      const group = groups.get(key) ?? { candidate: toCandidate(stored), files: [] };
      group.files.push({ ...entry, parsed: { ...entry.parsed, path } });
      groups.set(key, group);
    }
    const total = [...groups.values()].reduce((sum, { files }) => sum + files.length, 0);
    let done = 0;
    // The works are told apart a few at a time: on a cold cache each is a request to the provider,
    // and a library of a thousand films one after another waits a thousand round trips.
    await mapLimited([...groups.values()], WORKS_AT_ONCE, async ({ candidate, files }) => {
      const [main] = files;
      if (!main) {
        return;
      }
      let planned: { file: Entry; item: PlanItem }[];
      try {
        planned = await this.planGroup(files, main, candidate, libraryId, (current) => {
          done += 1;
          onProgress?.(done, total, current);
        });
      } catch (error) {
        // One work the provider cannot give (it is down for it, say) must not cost the others:
        // its files are left out, and the caller says why.
        for (const file of files) {
          failed.set(file.id, asError(error));
        }
        return;
      }
      for (const { file, item } of planned) {
        if (item.status === 'conflict') {
          refused.set(file.id, item);
        } else if (item.status === 'ready' && item.operations.length > 0) {
          ready.set(file.id, item);
        } else {
          unchanged.add(file.id);
        }
      }
    });
    return { ready, refused, unchanged, gone, failed };
  }

  /** Makes the planned version names what the files wait to do, so a transfer can run them. */
  commitPlans(ready: ReadonlyMap<string, PlanItem>): void {
    for (const [id, item] of ready) {
      this.deps.entries.setMatch(id, 'to-rename', item);
    }
  }

  /**
   * Transfers the files of an execution, run by the queue worker. The plan is rebuilt from the
   * stored items and the settings of the job, and the executor re-checks each destination right
   * before writing. Each file is settled as soon as it is transferred, in step with the journal:
   * after a crash the execution only has what is left to do.
   */
  async run(
    execution: Execution,
    onSettled?: (done: number, total: number, path: string) => void,
    onStart?: (total: number) => void,
    /** The files are settled: the library's rows are being written (`written` of `rows`). */
    onLibrary?: (written: number, rows: number) => void,
  ): Promise<ExecutionOutcome> {
    const { groups, held } = await this.prepare(execution.jobId, execution.entryIds ?? undefined, {
      persist: true,
    });
    // A resumed execution keeps its batch: what it did before the crash and what it does now are
    // one batch in the journal, so one undo reverts them all.
    const batchId = execution.batchId ?? randomUUID();
    if (!execution.batchId) {
      this.deps.executions.setBatch(execution.id, batchId);
    }

    const total = groups.reduce((sum, group) => sum + group.entryOfItem.size, 0) + held.length;
    onStart?.(total);
    let done = 0;
    let failed = 0;
    const files: OutcomeFile[] = [];
    // Left waiting in Arrivals with the conflict, not marked failed: nothing was attempted.
    for (const { entry, destination } of held) {
      failed++;
      files.push({
        path: entry.path,
        destination,
        kind: 'movie',
        status: 'failed',
        error: { code: 'destination.exists', params: { path: destination } },
      });
      onSettled?.(done + failed, total, entry.path);
    }
    const settled: { entry: Entry; results: readonly OperationResult[] }[] = [];
    for (const { plan, entryOfItem } of groups) {
      await this.transferGroup(plan, entryOfItem, batchId, (entry, results) => {
        const status = this.settle(entry, results, batchId);
        settled.push({ entry, results });
        if (status === 'done') {
          done++;
        } else {
          failed++;
        }
        const main = results.find(
          (r) => r.operation.type === 'transfer' && r.operation.role === 'main',
        );
        files.push({
          path: entry.path,
          destination: main?.operation.destination ?? null,
          kind: entry.parsed.kind === 'episode' ? 'series' : 'movie',
          status,
          ...(status === 'failed' && { error: main?.error ?? { code: 'main-not-done' } }),
        });
        onSettled?.(done + failed, total, entry.path);
      });
    }
    onLibrary?.(0, settled.length);
    await this.deps.snapshot.transferred(execution.jobId, settled, onLibrary);
    await this.planWhatIsLeft(this.deps.snapshot.stillToWrite(execution.jobId, settled));
    return { summary: { done, failed }, files };
  }

  /**
   * A video moved without everything the profile writes beside it (a version named by hand only
   * renames): its entry is planned again where the video is now, so "Complete" finds the files
   * still to write instead of an entry with nothing left to do.
   */
  private async planWhatIsLeft(left: readonly { entry: Entry; path: string }[]): Promise<void> {
    for (const { entry, path } of left) {
      const stored = entry.candidates.find(({ id }) => id.id === entry.item?.externalId.id);
      if (!stored) {
        continue;
      }
      const item = await this.planWith(
        { ...entry, parsed: { ...entry.parsed, path } },
        toCandidate(stored),
        { lenient: true },
      );
      if (item.status === 'ready' && item.operations.length > 0) {
        this.deps.entries.setMatch(entry.id, 'to-rename', item);
      }
    }
  }

  private async transferGroup(
    plan: Plan,
    entryOfItem: ReadonlyMap<string, Entry>,
    batchId: string,
    settle: (entry: Entry, results: readonly OperationResult[]) => void,
  ): Promise<void> {
    await executePlan(plan, {
      journal: this.deps.journal,
      backupDir: this.backupDir(),
      batchId,
      ...(this.deps.fetchImage && { fetchImage: this.deps.fetchImage }),
      onItem: (result) => {
        const entry = entryOfItem.get(result.itemId);
        if (entry) {
          settle(entry, result.results);
        }
      },
    });
  }

  /**
   * The plans of a job: its matched files not transferred yet, optionally only some of them. A
   * plan has one profile and one root, so files bound for different libraries make different
   * plans (executed under one batch). There is always at least one, possibly empty.
   */
  private async prepare(
    jobId: string,
    entryIds?: readonly string[],
    options: { persist?: boolean; overrides?: ReadonlyMap<string, PlanItem> } = {},
  ): Promise<{
    groups: { plan: Plan; entryOfItem: Map<string, Entry> }[];
    held: { entry: Entry; destination: string }[];
  }> {
    const job = this.requireDoneJob(jobId);
    const { overrides } = options;
    // Versions asked for by hand come with their own plan: the stored one says nothing to do.
    const executable = overrides
      ? [...overrides].map(([id, item]): Entry => ({ ...this.require(id), item }))
      : this.deps.entries.executable(jobId);
    const selected = entryIds && new Set(entryIds);
    // A show's files ride on one episode of the plan: left out, it hands them to a chosen one.
    const items = selected
      ? new Map(
          selectItems(
            executable.flatMap((entry) => (entry.item ? [entry.item] : [])),
            new Set(executable.filter((e) => selected.has(e.id)).flatMap((e) => e.item?.id ?? [])),
          ).map((item) => [item.id, item]),
        )
      : undefined;
    const chosen = executable.flatMap((entry) => {
      if (!entry.item || (selected && !selected.has(entry.id))) {
        return [];
      }
      const item = items?.get(entry.item.id) ?? entry.item;
      return [item === entry.item ? entry : { ...entry, item }];
    });
    const held: { entry: Entry; destination: string }[] = [];
    const entries: Entry[] = [];
    for (const entry of chosen) {
      const fresh = overrides ? entry : await this.refreshed(entry, options.persist === true);
      if ('held' in fresh) {
        held.push({ entry, destination: fresh.held });
      } else {
        entries.push(fresh);
      }
    }

    const groups = new Map<string, { settings: PlanSettings; entries: Entry[] }>();
    for (const entry of entries) {
      const settings = this.settingsFor(entry);
      const key = JSON.stringify(settings);
      const group = groups.get(key) ?? { settings, entries: [] };
      group.entries.push(entry);
      groups.set(key, group);
    }
    if (groups.size === 0) {
      groups.set('', { settings: this.settingsOf(jobId), entries: [] });
    }
    const planned = [...groups.values()].map(({ settings, entries: members }, index) => {
      const profile = buildProfile(settings.profile);
      const plan: Plan = {
        id: index === 0 ? job.id : `${job.id}#${String(index + 1)}`,
        createdAt: new Date().toISOString(),
        profileId: profile.id,
        destinationRoot: settings.destinationRoot,
        mode: settings.mode,
        items: members.flatMap((entry) => (entry.item ? [entry.item] : [])),
      };
      const entryOfItem = new Map(
        members.flatMap((entry) => (entry.item ? [[entry.item.id, entry] as const] : [])),
      );
      return { plan, entryOfItem };
    });
    return { groups: planned, held };
  }

  /**
   * A stored plan is as old as the analysis: another transfer may have taken the name since (the
   * same movie in a second quality, from another release). A movie whose destination is now taken
   * is planned again against the disk as it is, which may find it a free name of its quality. If
   * none is left, it is held in Arrivals as a conflict rather than sent to fail. Other works are
   * left as they were: they cannot be told apart by a name.
   */
  private async refreshed(entry: Entry, persist: boolean): Promise<Entry | { held: string }> {
    const main = entry.item?.operations.find(
      (operation): operation is TransferOperation =>
        operation.type === 'transfer' && operation.role === 'main',
    );
    // A name taken by the very file it replaces is not taken: the executor checks that one.
    if (
      !entry.item ||
      !main ||
      entry.parsed.kind === 'unknown' ||
      entry.item.replaces?.path === main.destination
    ) {
      return entry;
    }
    const taken = await lstat(main.destination).then(
      () => true,
      () => false,
    );
    // A name that is free may still have a version of the work beside it now, which a file saying
    // no size should be told apart from (reading it is what `planWith` does when it can).
    const crowded =
      !taken &&
      entry.item.parsed.screenSize === undefined &&
      sizeReaderOf(this.deps) !== undefined &&
      (await hasVersionSibling(
        dirname(main.destination),
        basename(main.destination, extname(main.destination)),
        main.source,
      ));
    if (!taken && !crowded) {
      return entry;
    }
    const stored = entry.candidates.find(({ id }) => id.id === entry.item?.externalId.id);
    if (!stored) {
      return entry;
    }
    let item: PlanItem;
    try {
      // The stored plan's own reading of the name: a size chosen by hand lives only there.
      item = await this.planWith({ ...entry, parsed: entry.item.parsed }, toCandidate(stored), {
        replacing: entry.item.replaces,
      });
    } catch {
      // The provider is down: the stored plan stands, and the executor still refuses to overwrite.
      return entry;
    }
    if (persist) {
      this.deps.entries.setMatch(entry.id, classifyItem(item), item);
    }
    return item.status === 'ready' ? { ...entry, item } : { held: main.destination };
  }

  private requireDoneJob(jobId: string): Job {
    const job = this.deps.jobs.get(jobId);
    if (!job) {
      throw new ApiError(404, 'job.not-found');
    }
    if (job.status !== 'done') {
      throw new ApiError(409, 'job.not-done', { status: job.status });
    }
    return job;
  }

  /**
   * Any batch that was not undone yet can be, not only the last: each entry is checked against
   * the disk as it is, so a later batch is never damaged (see `undoBatch`).
   */
  /** What an undo needs before it starts: a batch that exists and is not undone (cheap, so asked up front). */
  assertUndoable(batchId: string): void {
    const { journal } = this.deps;
    if (journal.entriesOf(batchId).length === 0) {
      throw new ApiError(404, 'batch.not-found');
    }
    if (journal.isUndone(batchId)) {
      throw new ApiError(409, 'batch.already-undone');
    }
  }

  async undo(
    batchId: string,
    options: {
      dryRun: boolean;
      onProgress?: (done: number, total: number, current: string) => void;
    },
  ): Promise<UndoReport> {
    const { journal, entries } = this.deps;
    if (journal.entriesOf(batchId).length === 0) {
      throw new ApiError(404, 'batch.not-found');
    }
    if (journal.isUndone(batchId)) {
      throw new ApiError(409, 'batch.already-undone');
    }
    const result = await undoBatch(journal, batchId, {
      dryRun: options.dryRun,
      ...(options.onProgress && { onProgress: options.onProgress }),
    });
    if (!result) {
      throw new ApiError(404, 'batch.not-found');
    }
    // Marked undone only when nothing failed: otherwise the files stay as they were.
    if (!options.dryRun && journal.isUndone(batchId)) {
      // A file the undo kept where it was (the last copy, an original place taken since) stays
      // in the library.
      const kept = new Set(
        result.entries
          .filter(
            ({ status, error }) =>
              status === 'skipped' && error?.code !== 'undo.destination-missing',
          )
          .map(({ entry }) => entry.id),
      );
      await this.deps.snapshot.undone(journal.entriesOf(batchId).filter(({ id }) => !kept.has(id)));
      entries.reopenBatch(batchId);
      this.rescanRestored(journal.entriesOf(batchId).filter(({ id }) => !kept.has(id)));
    }
    return {
      batchId: result.batchId,
      dryRun: result.dryRun,
      entries: result.entries.map((e) => ({
        source: e.entry.source,
        destination: e.entry.destination,
        // A generated or downloaded file has no transfer mode: its kind says what it was.
        mode: e.entry.mode ?? e.entry.kind,
        status: e.status,
        error: e.error ?? null,
      })),
    };
  }

  /** The videos an undo put back where a replacement had taken them from, read again. */
  private rescanRestored(restored: readonly JournalEntry[]): void {
    for (const entry of restored) {
      if (entry.kind !== 'removed' || !entry.backup.includes(REPLACED_DIRECTORY)) {
        continue;
      }
      const library = typedLibraryHolding(this.deps.config, entry.destination);
      if (library) {
        const folder = dirname(entry.destination);
        this.deps.rescan(folder === library.source ? entry.destination : folder, library.id);
      }
    }
  }

  /** `done` when the video itself went through; anything else needs a human again. */
  private settle(
    entry: Entry,
    results: readonly OperationResult[],
    batchId: string,
  ): 'done' | 'failed' {
    const main = results.find(
      (r) => r.operation.type === 'transfer' && r.operation.role === 'main',
    );
    if (main?.status === 'done') {
      this.deps.entries.resolve(entry.id, 'done', { batchId });
      return 'done';
    }
    const error: StoredError = main?.error ?? { code: 'main-not-done' };
    if (main?.error?.code === 'destination.exists' && entry.item) {
      // The name was taken between the plan and the write (the executor never overwrites): the
      // file waits as a conflict, with its reason, instead of failing without one.
      this.deps.entries.setMatch(entry.id, 'conflict', {
        ...entry.item,
        status: 'conflict',
        operations: [],
        conflicts: [{ reason: 'destination-exists', path: main.operation.destination }],
      });
      return 'failed';
    }
    this.deps.entries.resolve(entry.id, 'failed', { error });
    return 'failed';
  }

  private pendingEntry(id: string): Entry {
    const entry = this.deps.entries.get(id);
    if (!entry) {
      throw new ApiError(404, 'queue.entry-not-found');
    }
    if (entry.resolution === 'done' || entry.resolution === 'ignored') {
      throw new ApiError(409, 'queue.entry-resolved', { resolution: entry.resolution });
    }
    if (this.deps.matches.locked(this.lockOf(entry))) {
      throw new ApiError(409, 'queue.match-in-progress');
    }
    this.requireFree([entry]);
    return entry;
  }

  /**
   * A transfer waiting or running holds its files: changing their plan, or setting them aside,
   * would change what that transfer does under it.
   */
  private requireFree(entries: readonly Entry[]): void {
    const held = this.deps.executions.pendingEntries();
    for (const { id, jobId } of entries) {
      const holding = held.get(jobId);
      if (holding === null || holding?.has(id)) {
        throw new ApiError(409, 'queue.entry-held');
      }
    }
  }

  private require(id: string): Entry {
    const entry = this.deps.entries.get(id);
    if (!entry) {
      throw new ApiError(404, 'queue.entry-not-found');
    }
    return entry;
  }

  /**
   * How a file is planned and transferred: what its job used, except where it goes. A file sent
   * to a library (by hand, or by default for an arrival) takes that
   * library's profile and root; the mode stays the one of its source.
   */
  private settingsFor(entry: Entry, libraryId?: string | null): PlanSettings {
    const base = this.settingsOf(entry.jobId);
    const library =
      this.typedLibrary(libraryId ?? entry.destinationLibraryId) ?? this.defaultLibrary(entry);
    if (!library) {
      return base;
    }
    return {
      profile: libraryProfile(library, this.deps.config),
      mode: base.mode,
      destinationRoot: library.source,
    };
  }

  private settingsOf(jobId: string): PlanSettings {
    const settings = this.deps.jobs.settings(jobId);
    if (!settings) {
      throw new ApiError(409, 'job.not-done');
    }
    return settings;
  }
}

const parser = new GuessitParser();

/**
 * A file analyzed before names carried their quality has no size or source in what was stored:
 * they are read again from its name, which says the same today as then. Only what is missing is
 * added, so a size chosen by hand is kept.
 */
function withQuality(parsed: ParsedMedia): ParsedMedia {
  if (parsed.kind === 'unknown' || parsed.screenSize !== undefined) {
    return parsed;
  }
  const { screenSize, source } = parser.parse(parsed.path);
  return screenSize === undefined
    ? parsed
    : {
        ...parsed,
        screenSize,
        ...(source !== undefined && parsed.source === undefined && { source }),
      };
}

/** What the planner reads of a candidate the queue kept: title, year and id. */
function toCandidate(stored: StoredCandidate): Candidate {
  return {
    kind: stored.kind,
    id: stored.id,
    title: stored.title,
    originalTitle: stored.originalTitle,
    alternativeTitles: [],
    ...(stored.year !== undefined && { year: stored.year }),
    ...(stored.posterPath !== undefined && { posterPath: stored.posterPath }),
  };
}

/** Works planned at once (as many as the analysis of a scan reads details for). */
const WORKS_AT_ONCE = 4;

/** What was thrown, as an error (a provider may throw anything). */
const asError = (thrown: unknown): Error =>
  thrown instanceof Error ? thrown : new Error(String(thrown));

/** Whether something is at the path (a link counts, whatever it points at). */
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** A share that does not answer: one `lstat` must not hold the whole pass for ever. */
const ABSENCE_TIMEOUT_MS = 30_000;

/** Whether the disk says the path is not there: any other answer, or none, says nothing. */
async function isAbsent(path: string): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      lstat(path),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`No answer for ${path}`));
        }, ABSENCE_TIMEOUT_MS);
      }),
    ]);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  } finally {
    clearTimeout(timer);
  }
}
