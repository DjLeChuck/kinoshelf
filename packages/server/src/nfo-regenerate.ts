import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join } from 'node:path';
import {
  buildProfile,
  expectedNfoPaths,
  libraryProfile,
  renderEpisodeNfo,
  renderMovieNfo,
  renderSeriesNfo,
  rewriteNfo,
  seriesNfoName,
  withCollection,
  type CollectionInfo,
  type Config,
  type EpisodeInfo,
  type ImageSize,
  type Journal,
  type LibraryConfig,
  type MovieDetails,
  type SeasonInfo,
  type SeriesDetails,
} from '@kinoshelf/core';
import { ApiError } from './api-error.js';
import { movieNfoPlaces, type CollectionStore } from './collections.js';
import { isUnsettled, type LibraryItem, type LibraryItemStore } from './library-items.js';
import { failureOf, type MatchFailure } from './matches.js';

/**
 * NFO counted as they were handled (files), plus the works TMDB no longer knows:
 * - `rewritten`: the NFO says something else now (on a dry run: would be rewritten);
 * - `unchanged`: it already says exactly what TMDB gives today;
 * - `kept`: an NFO Kinoshelf did not write, or that someone edited since (by hand, or a player's
 *   own data): never overwritten;
 * - `missing`: no NFO yet, which "Complete" writes;
 * - `unknown`: works (not files) the provider does not know any more: nothing is read for them.
 */
export interface NfoCounts {
  rewritten: number;
  unchanged: number;
  kept: number;
  missing: number;
  unknown: number;
}

export interface NfoRegenerateResult extends NfoCounts {
  readonly works: number;
  readonly dryRun: boolean;
  /** The batch to undo, when anything was rewritten. */
  readonly batchId: string | null;
}

export type NfoProgress = (done: number, total: number, current: string) => void;

export interface NfoRegenerateDeps {
  readonly config: () => Config;
  readonly journal: Journal;
  readonly items: LibraryItemStore;
  readonly store: Pick<CollectionStore, 'override'>;
  /** A movie as its NFO is written (`Service.movie`). */
  readonly movie: (
    tmdbId: number,
  ) => Promise<{ details: MovieDetails; collection: CollectionInfo | null } | null>;
  /** A show with all its seasons (`Service.seasons`). */
  readonly seasons: (
    tmdbId: number,
  ) => Promise<{ details: SeriesDetails; seasons: readonly SeasonInfo[] } | null>;
  readonly imageUrl: (path: string, size: ImageSize) => string;
  /** The folder of a show, or `undefined` while none of its videos is in place. */
  readonly showFolder: (library: LibraryConfig, tmdbId: number) => string | undefined;
  /** Where the NFO about to be replaced is kept, so that undo can bring it back. */
  readonly backupDir: string;
  /** Folders whose NFO changed: the media servers are asked to look at them again. */
  readonly changed?: (folders: { path: string; kind: 'movie' | 'series' }[]) => void;
}

/** A check made, ready to run: nothing has been read from the provider or the disk yet. */
export interface PreparedRegeneration {
  readonly works: number;
  /** The batch a real run writes under, which the History lists when something was rewritten. */
  readonly batchId: string;
  /** Counts as it goes into `totals`, so a run that fails halfway still says what it did. */
  run(
    options: { readonly dryRun?: boolean; readonly onProgress?: NfoProgress },
    totals?: NfoCounts,
  ): Promise<NfoRegenerateResult>;
}

export const emptyCounts = (): NfoCounts => ({
  rewritten: 0,
  unchanged: 0,
  kept: 0,
  missing: 0,
  unknown: 0,
});

/** The libraries that write NFO: the only ones with something to regenerate. */
export const writesNfo = (library: LibraryConfig, config: Config): boolean =>
  library.type !== undefined && buildProfile(libraryProfile(library, config)).nfo !== null;

/**
 * Writes the NFO of a library's works again from what TMDB says today, so what was added to the
 * NFO since they were written (a rating, tags, a certification, a language) reaches them.
 * **Asked for, never run by itself**, and on the same terms as a collection change
 * (`rewriteNfo`): an NFO is generated whole, only replaced if Kinoshelf wrote it and nobody
 * touched it since, the old one goes to `<config>/replaced/` and one batch undoes the run. Every
 * NFO of a work is handled together (each version of a movie or an episode, the show's own), so
 * they do not diverge.
 */
export class NfoRegenerator {
  constructor(private readonly deps: NfoRegenerateDeps) {}

  /** The settled, identified works of a library, one per TMDB id, in their rows' order. */
  works(library: LibraryConfig, rows = this.deps.items.all(library.id)): number[] {
    const kind = library.type === 'series' ? 'series' : 'movie';
    return [
      ...new Set(
        rows
          .filter((row) => row.kind === kind && row.tmdbId !== null && !isUnsettled(row))
          .map((row) => row.tmdbId as number),
      ),
    ];
  }

  /** Checks the request, so a refusal is the answer; the work that lasts runs in `run`. */
  prepare(library: LibraryConfig, tmdbIds?: readonly number[]): PreparedRegeneration {
    const config = this.deps.config();
    if (!writesNfo(library, config)) {
      throw new ApiError(409, 'library.no-nfo');
    }
    const rows = this.deps.items.all(library.id);
    const known = this.works(library, rows);
    if (tmdbIds?.some((id) => !known.includes(id))) {
      throw new ApiError(404, 'library.item-not-found');
    }
    const ids = tmdbIds === undefined ? known : [...new Set(tmdbIds)];
    if (ids.length === 0) {
      throw new ApiError(409, 'library.nothing-to-do');
    }
    const batchId = randomUUID();
    return {
      works: ids.length,
      batchId,
      run: (options, totals = emptyCounts()) => this.run(library, ids, batchId, options, totals),
    };
  }

  private async run(
    library: LibraryConfig,
    ids: readonly number[],
    batchId: string,
    options: { readonly dryRun?: boolean; readonly onProgress?: NfoProgress },
    totals: NfoCounts,
  ): Promise<NfoRegenerateResult> {
    const { dryRun = false, onProgress = () => undefined } = options;
    const profile = buildProfile(libraryProfile(library, this.deps.config()));
    const kind = library.type === 'series' ? 'series' : 'movie';
    const folders = new Set<string>();
    // One read of the library, not one per work.
    const rows = this.deps.items.all(library.id).filter((row) => !isUnsettled(row));
    const write = async (destination: string, content: string, folder: string): Promise<void> => {
      const result = await rewriteNfo({
        journal: this.deps.journal,
        batchId,
        destination,
        content,
        backupDir: this.deps.backupDir,
        dryRun,
      });
      totals[result] += 1;
      if (result === 'rewritten') {
        folders.add(folder);
      }
    };
    let done = 0;
    for (const id of ids) {
      onProgress(done, ids.length, rows.find((row) => row.tmdbId === id)?.title ?? String(id));
      const handled =
        kind === 'movie'
          ? await this.movie(library, profile, rows, id, write)
          : await this.series(library, profile, rows, id, write);
      if (!handled) {
        totals.unknown += 1;
      }
      done += 1;
    }
    onProgress(ids.length, ids.length, '');
    if (!dryRun) {
      this.deps.changed?.([...folders].map((path) => ({ path, kind })));
    }
    return {
      works: ids.length,
      dryRun,
      ...totals,
      batchId: totals.rewritten > 0 && !dryRun ? batchId : null,
    };
  }

  /** A movie's NFO, one per folder it sits in. `false`: TMDB does not know it any more. */
  private async movie(
    library: LibraryConfig,
    profile: ReturnType<typeof buildProfile>,
    rows: readonly LibraryItem[],
    id: number,
    write: (destination: string, content: string, folder: string) => Promise<void>,
  ): Promise<boolean> {
    const places = movieNfoPlaces(this.deps.items, library, profile, rows, id);
    const movie = await this.deps.movie(id);
    if (!movie) {
      return false;
    }
    // The owner's choice of collection outranks TMDB's, as when the NFO was first written.
    const details = withCollection(movie.details, this.deps.store.override(library.id, id));
    const content = renderMovieNfo(details, {
      imageUrl: (path) => this.deps.imageUrl(path, 'preview'),
    });
    for (const [folder, paths] of places) {
      for (const destination of paths) {
        await write(destination, content, folder);
      }
    }
    return true;
  }

  /** A show's `tvshow.nfo`, then the NFO of each video. `false`: TMDB does not know it any more. */
  private async series(
    library: LibraryConfig,
    profile: ReturnType<typeof buildProfile>,
    rows: readonly LibraryItem[],
    id: number,
    write: (destination: string, content: string, folder: string) => Promise<void>,
  ): Promise<boolean> {
    const show = await this.deps.seasons(id);
    if (!show) {
      return false;
    }
    const nfoOptions = { imageUrl: (path: string) => this.deps.imageUrl(path, 'preview') };
    const folder = this.deps.showFolder(library, id);
    const name = seriesNfoName(profile);
    if (folder !== undefined && name !== undefined) {
      await write(join(folder, name), renderSeriesNfo(show.details, nfoOptions), folder);
    }
    const known = new Map<string, EpisodeInfo>(
      show.seasons.flatMap((season) =>
        season.episodes.map((episode): [string, EpisodeInfo] => [
          `${episode.season}x${episode.episode}`,
          episode,
        ]),
      ),
    );
    // One NFO per video: the versions of an episode are each rewritten, from the same details.
    const done = new Set<string>();
    for (const row of rows) {
      if (row.tmdbId !== id || row.season === null || row.episode === null) {
        continue;
      }
      const [destination] = expectedNfoPaths(
        profile,
        'series',
        [dirname(row.path)],
        [basename(row.path, extname(row.path))],
      );
      if (destination === undefined || done.has(destination)) {
        continue;
      }
      done.add(destination);
      const season = row.season;
      const episodes: EpisodeInfo[] = [];
      for (let number = row.episode; number <= (row.episodeEnd ?? row.episode); number += 1) {
        episodes.push(known.get(`${season}x${number}`) ?? { season, episode: number });
      }
      await write(
        destination,
        renderEpisodeNfo(show.details, episodes, nfoOptions),
        dirname(destination),
      );
    }
    return true;
  }
}

/** The latest regeneration of a library: how far it got, and what each NFO came to. */
export interface NfoTask {
  readonly dryRun: boolean;
  /** `tmdbIds` of the request when it named works, else the whole library. */
  readonly tmdbIds: readonly number[] | null;
  status: 'running' | 'done' | 'failed';
  done: number;
  total: number;
  current: string | null;
  result: NfoRegenerateResult | null;
  error: MatchFailure | null;
}

/**
 * The regenerations in flight and the last one of each library, in memory like an undo's. Reading
 * each work from TMDB and each NFO from the disk lasts, so a request only starts it and the page
 * follows the `progress` event. One at a time per library.
 */
export class NfoTasks {
  private readonly tasks = new Map<string, NfoTask>();

  constructor(private readonly announce: (libraryId: string) => void) {}

  of(libraryId: string): NfoTask | undefined {
    return this.tasks.get(libraryId);
  }

  all(): [string, NfoTask][] {
    return [...this.tasks];
  }

  isRunning(libraryId: string): boolean {
    return this.tasks.get(libraryId)?.status === 'running';
  }

  anyRunning(): boolean {
    return [...this.tasks.values()].some(({ status }) => status === 'running');
  }

  start(
    libraryId: string,
    change: PreparedRegeneration,
    options: { readonly dryRun: boolean; readonly tmdbIds?: readonly number[] },
    ended: (task: NfoTask) => void = () => undefined,
  ): NfoTask {
    const task: NfoTask = {
      dryRun: options.dryRun,
      tmdbIds: options.tmdbIds ?? null,
      status: 'running',
      done: 0,
      total: change.works,
      current: null,
      result: null,
      error: null,
    };
    this.tasks.set(libraryId, task);
    this.announce(libraryId);
    const totals = emptyCounts();
    void change
      .run(
        {
          dryRun: options.dryRun,
          onProgress: (done, total, current) => {
            Object.assign(task, { done, total, current: current || null });
            this.announce(libraryId);
          },
        },
        totals,
      )
      .then((result) => {
        task.result = result;
        task.status = 'done';
      })
      .catch((error: unknown) => {
        task.error = failureOf(error);
        task.status = 'failed';
        // What was rewritten before the failure is journaled: the History can undo it.
        task.result = {
          works: change.works,
          dryRun: options.dryRun,
          ...totals,
          batchId: totals.rewritten > 0 && !options.dryRun ? change.batchId : null,
        };
      })
      .finally(() => {
        task.current = null;
        this.announce(libraryId);
        ended(task);
      });
    return task;
  }
}
