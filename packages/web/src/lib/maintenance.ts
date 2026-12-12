import type { ErrorBody } from './arrivals.js';
import type { LeftBehind } from './library-items.js';

/** What the maintenance cards read (`GET /api/maintenance`). */
export interface MaintenanceFigures {
  /** Analyses the History hides: what "Purge hidden analyses" forgets. */
  readonly hiddenAnalyses: number;
  readonly tmdbCache: { readonly entries: number; readonly bytes: number };
  /** The size of the database file. */
  readonly databaseBytes: number;
  /** The backups in the config folder, newest first. */
  readonly backups: readonly BackupFile[];
  readonly backupKeep: number;
  /** The latest backup and the latest compaction, since the server started. */
  readonly databaseTasks: readonly DatabaseTask[];
  /** What is set aside in `<config>/replaced/`, and what emptying would delete now. */
  readonly replaced: {
    readonly files: number;
    readonly bytes: number;
    readonly due: { readonly files: number; readonly bytes: number; readonly batches: number };
    /** The retention in force, in days (0: every file). */
    readonly days: number;
  };
  readonly replacedTask: ReplacedTask | null;
  /** The latest run that added IMDb's ratings to the NFO already written, since the start. */
  readonly imdbNfoTask: {
    readonly status: 'running' | 'done' | 'failed';
    readonly done: number;
    readonly total: number;
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly result: {
      readonly works: number;
      readonly rewritten: number;
      readonly already: number;
      readonly noRating: number;
      readonly kept: number;
      readonly missing: number;
      readonly batchId: string | null;
    } | null;
    readonly error: ErrorBody | null;
  } | null;
  /** IMDb's ratings file as the database holds it, whether the setting is on or not. */
  readonly imdbRatings: {
    readonly enabled: boolean;
    readonly entries: number;
    readonly fetchedAt: string | null;
    readonly task: {
      readonly status: 'running' | 'done' | 'failed';
      readonly done: number;
      readonly startedAt: string;
      readonly endedAt: string | null;
      readonly error: ErrorBody | null;
    } | null;
  };
}

export interface ReplacedTask {
  readonly status: 'running' | 'done' | 'failed';
  readonly done: number;
  readonly total: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly all: boolean;
  readonly freed: {
    readonly files: number;
    readonly bytes: number;
    readonly batches: number;
    readonly failed: number;
  } | null;
  readonly error: ErrorBody | null;
}

export interface BackupFile {
  readonly name: string;
  readonly bytes: number;
  readonly at: string;
}

export interface DatabaseTask {
  readonly kind: 'backup' | 'vacuum';
  readonly status: 'running' | 'done' | 'failed';
  /** Pages copied by a backup. */
  readonly done: number;
  readonly total: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly backup: { readonly file: BackupFile; readonly removed: number } | null;
  readonly size: { readonly before: number; readonly after: number } | null;
  readonly error: ErrorBody | null;
}

/** One folder the tidy-up looked at (`folders.items` of a task). */
export interface TidyFolder {
  readonly path: string;
  /** The sibling holding the video this folder duplicates. */
  readonly twin?: string;
  /** The twin was found by title and year, not by name: worth a look. */
  readonly approximate?: boolean;
  readonly empty?: boolean;
  readonly status: 'would-remove' | 'removed' | 'skipped' | 'failed';
  readonly reason?: 'other-files' | 'no-twin' | 'changed';
  readonly files: number;
  readonly moved?: number;
  readonly error?: ErrorBody;
}

/** One piece of metadata named after the video (`files.items` of a task). */
export interface TidyFile {
  readonly path: string;
  readonly kind: 'nfo' | 'poster' | 'fanart' | 'logo';
  /** The name Kinoshelf writes for the same thing. */
  readonly counterpart: string;
  readonly action?: 'rename' | 'remove';
  readonly status: 'would-do' | 'done' | 'skipped' | 'failed';
  readonly reason?:
    'ours' | 'format' | 'no-counterpart' | 'versions' | 'nfo-not-requested' | 'changed';
  readonly error?: ErrorBody;
}

/** One subtitle of a `Subs` folder (`subtitles.items` of a task). */
export interface TidySubtitle {
  readonly path: string;
  /** Beside the video: `<video>.<language>[.forced][.sdh].<ext>`. */
  readonly destination: string;
  readonly status: 'would-do' | 'done' | 'skipped' | 'failed';
  readonly reason?: 'destination-exists' | 'changed';
  readonly error?: ErrorBody;
}

/** One NFO or image Kinoshelf wrote (`metadata.items` of a task). */
export interface TidyMetadataFile {
  readonly path: string;
  readonly status: 'would-remove' | 'removed' | 'skipped' | 'failed';
  /** `changed`: edited since Kinoshelf wrote it, so it stays. */
  readonly reason?: 'changed' | 'gone';
  readonly error?: ErrorBody;
}

export interface TidyPart<T> {
  /** The batch of the History that undoes it, `null` when nothing was moved. */
  readonly batch: string | null;
  readonly items: readonly T[];
}

/** The latest tidy-up (or report) of a library: how far it has got while it runs, its result once it ends. */
export interface TidyTask {
  readonly library: string;
  readonly dryRun: boolean;
  readonly status: 'running' | 'done' | 'failed';
  readonly phase: 'reading' | 'folders' | 'files' | 'subtitles' | 'metadata';
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly folders: TidyPart<TidyFolder> | null;
  readonly files: TidyPart<TidyFile> | null;
  /** What stays in its `Subs` folder is in `left`, with the reason. */
  readonly subtitles: (TidyPart<TidySubtitle> & { readonly left: readonly LeftBehind[] }) | null;
  /** The NFO and images Kinoshelf wrote, taken aside from a library that no longer writes them. */
  readonly metadata: TidyPart<TidyMetadataFile> | null;
  readonly error: ErrorBody | null;
}

/** What `POST /api/maintenance/tidy` takes. */
export interface TidyRequest {
  readonly library: string;
  readonly dryRun: boolean;
  readonly nfo: boolean;
  readonly subtitles: boolean;
  readonly metadata: boolean;
}

/** What a task found or did, counted for the summary lines and the confirmation. */
export interface TidyTally {
  /** Folders that go (or went) aside. */
  readonly folders: number;
  /** Folders left alone, by the reason. */
  readonly left: Record<'other-files' | 'no-twin' | 'changed', number>;
  /** Folders whose twin was only found by title and year. */
  readonly approximate: number;
  readonly renames: number;
  readonly removals: number;
  /** `<video>.nfo` files left because they were not asked for. */
  readonly nfoLeft: number;
  /** Subtitles of a `Subs` folder that go (or went) next to their video. */
  readonly subtitles: number;
  /** Subtitles that stay in their `Subs` folder: no language in the name, or that language is taken. */
  readonly subtitlesLeft: number;
  /** NFO and images Kinoshelf wrote that go (or went) aside. */
  readonly metadata: number;
  /** Those that stay because they were edited since. */
  readonly metadataKept: number;
  readonly failed: number;
}

const TO_DO: ReadonlySet<string> = new Set(['would-remove', 'removed']);

export function tallyOf(task: TidyTask): TidyTally {
  const left = { 'other-files': 0, 'no-twin': 0, changed: 0 };
  let folders = 0;
  let approximate = 0;
  let failed = 0;
  for (const folder of task.folders?.items ?? []) {
    if (TO_DO.has(folder.status)) {
      folders++;
      if (folder.approximate) {
        approximate++;
      }
    } else if (folder.status === 'failed') {
      failed++;
    } else if (folder.reason) {
      left[folder.reason]++;
    }
  }
  let renames = 0;
  let removals = 0;
  let nfoLeft = 0;
  for (const file of task.files?.items ?? []) {
    if (file.status === 'would-do' || file.status === 'done') {
      if (file.action === 'rename') {
        renames++;
      } else {
        removals++;
      }
    } else if (file.status === 'failed') {
      failed++;
    } else if (file.reason === 'nfo-not-requested') {
      nfoLeft++;
    }
  }
  let subtitles = 0;
  for (const file of task.subtitles?.items ?? []) {
    if (file.status === 'would-do' || file.status === 'done') {
      subtitles++;
    } else if (file.status === 'failed') {
      failed++;
    }
  }
  const subtitlesLeft = task.subtitles?.left.length ?? 0;
  let metadata = 0;
  let metadataKept = 0;
  for (const file of task.metadata?.items ?? []) {
    if (TO_DO.has(file.status)) {
      metadata++;
    } else if (file.status === 'failed') {
      failed++;
    } else if (file.reason === 'changed') {
      metadataKept++;
    }
  }
  return {
    folders,
    left,
    approximate,
    renames,
    removals,
    nfoLeft,
    subtitles,
    subtitlesLeft,
    metadata,
    metadataKept,
    failed,
  };
}

/** Something would be moved: only then is there anything to confirm. */
export const hasWork = (tally: TidyTally): boolean =>
  tally.folders + tally.renames + tally.removals + tally.subtitles + tally.metadata > 0;

/** Folders that share a parent: a show's seasons, or the folders loose in the library (`parent` empty). */
export interface FolderGroup {
  /** The parent folder, relative to the library's source (`Show (2020)`), `''` for a folder directly in it. */
  readonly parent: string;
  readonly folders: readonly TidyFolder[];
}

/**
 * Folders grouped under their parent, so a series library reads `Show` then its `Season 1`,
 * `Season 2` instead of a column of identical names. Groups and folders are by name, the loose
 * folders (a movie library) first.
 */
export function groupFolders(folders: readonly TidyFolder[], source: string): FolderGroup[] {
  const root = source.replace(/\/+$/, '');
  const groups = new Map<string, TidyFolder[]>();
  for (const folder of folders) {
    const relative = folder.path.startsWith(`${root}/`)
      ? folder.path.slice(root.length + 1)
      : folder.path;
    const cut = relative.lastIndexOf('/');
    const parent = cut < 0 ? '' : relative.slice(0, cut);
    groups.set(parent, [...(groups.get(parent) ?? []), folder]);
  }
  const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });
  return [...groups]
    .sort(([a], [b]) => byName(a, b))
    .map(([parent, items]) => ({
      parent,
      folders: [...items].sort((a, b) => byName(a.path, b.path)),
    }));
}
