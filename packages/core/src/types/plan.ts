import type { ErrorInfo } from './errors.js';
import type { ExternalId, ParsedMedia } from './media.js';
import type { LeftBehind } from '../planning/sidecars.js';
import type { Operation, OperationResult, TransferMode } from './operation.js';

/** Why an item cannot go where the profile wants it; the destination is never overwritten. */
export type ConflictReason =
  /** A file already exists at the destination: never overwritten by default. */
  | 'destination-exists'
  /** Two source files target the same destination within the batch. */
  | 'duplicate-destination'
  /**
   * Hardlink mode, but source and destination are on different filesystems. There is no
   * automatic fallback: the user must change the configuration or pick copy/move.
   */
  | 'hardlink-cross-device'
  /** The target name cannot be built (missing year, no episode number, unsafe segment…). */
  | 'unresolvable-name';

export interface Conflict {
  readonly reason: ConflictReason;
  /** The path concerned (for `unresolvable-name`: the source file). */
  readonly path: string;
  /** Why, when the reason alone is not enough (e.g. which template variable is missing). */
  readonly detail?: ErrorInfo;
}

/**
 * - `ready`: operations will be executed. Without a transfer among them, the video is already
 *   where the profile wants it and only the NFO and images beside it are missing.
 * - `in-place`: source already is at the target location (already compliant) and nothing is
 *   missing beside it: nothing to do, not a conflict.
 * - `conflict`: not executed, goes to the validation queue; `conflicts` is non-empty.
 */
export type PlanItemStatus = 'ready' | 'in-place' | 'conflict';

/** Where the videos a replacement keeps go, at the root of their library. */
export const REPLACED_DIRECTORY = '.kinoshelf-replaced';

/** How the video a replacement deletes is named until the new one is in place. */
export const DOOMED_SUFFIX = '.kinoshelf-old';

/** The file of the library an item takes the place of. */
export interface Replacement {
  readonly path: string;
  /** As it was judged: a file that changed since is left alone. */
  readonly size: number;
  readonly mtimeMs: number;
  /** Where the video is kept, on its own filesystem; `null`: it is deleted for good. */
  readonly keptIn: string | null;
  /** What goes with it (subtitles, NFO, thumbnail): always kept, in the backup folder. */
  readonly sidecars: readonly string[];
}

/** What is planned for one source file. */
export interface PlanItem {
  readonly id: string;
  readonly status: PlanItemStatus;
  readonly parsed: ParsedMedia;
  readonly externalId: ExternalId;
  readonly operations: readonly Operation[];
  /** The file set aside (or deleted) before the video takes its place. */
  readonly replaces?: Replacement;
  /**
   * Non-empty iff `status` is `conflict`. A conflict on a sidecar alone does not block the item:
   * the sidecar operation is skipped with a warning instead.
   */
  readonly conflicts: readonly Conflict[];
  /**
   * Images of a movie or a show the profile writes, that the provider has none to offer for and
   * that are not on the disk: nothing is planned for them, and a list says so instead of calling them present.
   */
  readonly unavailable?: readonly ('poster' | 'fanart' | 'logo')[];
  /**
   * Subtitles of the release's `Subs` folder that stay where they are, and why. Informs a preview;
   * nothing is planned for them.
   */
  readonly leftBehind?: readonly LeftBehind[];
}

/**
 * Where files go. Plex asks for movies and TV shows in separate libraries, so a destination
 * can be one root for everything or one per kind. A kind with no root has no library to receive
 * it (someone may keep only movies, or only series): its files are held back, never written
 * elsewhere.
 */
export type DestinationRoots = string | { readonly movie?: string; readonly series?: string };

export interface Plan {
  readonly id: string;
  /** ISO 8601 timestamp. */
  readonly createdAt: string;
  readonly profileId: string;
  /** Absolute root(s) every destination lives under. */
  readonly destinationRoot: DestinationRoots;
  readonly mode: TransferMode;
  readonly items: readonly PlanItem[];
}

export interface ItemResult {
  readonly itemId: string;
  readonly results: readonly OperationResult[];
  /** What the plan left behind (`PlanItem.leftBehind`), for a report to say. */
  readonly leftBehind?: readonly LeftBehind[];
}

export interface BatchResult {
  readonly batchId: string;
  readonly planId: string;
  /** `true`: nothing was written, `items` lists what would have been done. */
  readonly dryRun: boolean;
  readonly items: readonly ItemResult[];
}
