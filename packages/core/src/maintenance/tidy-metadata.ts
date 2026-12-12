import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { describeFsError } from '../execution/fs-ops.js';
import type { ErrorInfo } from '../types/errors.js';
import type { Journal } from '../types/journal.js';
import { takeOut } from './tidy-orphans.js';

export type MetadataSkipReason =
  /** Edited, or replaced by another file, since Kinoshelf wrote it (size or date differ). */
  | 'changed'
  /** Not there any more: removed by hand, or by a tool. Nothing to do, said so for the count. */
  | 'gone';

export interface TidiedMetadataFile {
  readonly path: string;
  /** The `would-` form is a dry run. */
  readonly status: 'would-remove' | 'removed' | 'skipped' | 'failed';
  readonly reason?: MetadataSkipReason;
  readonly error?: ErrorInfo;
}

export interface TidyMetadataOptions {
  readonly journal: Journal;
  /** Where what is taken out is kept (`<config>/replaced`), so undo can bring it back. */
  readonly backupDir: string;
  readonly dryRun: boolean;
  readonly batchId?: string;
  /** Told once the journal is read (`done` 0), then after each file. */
  readonly onProgress?: (done: number, total: number, current: string) => void;
}

export interface TidyMetadataResult {
  /** `null` when nothing was moved. */
  readonly batchId: string | null;
  readonly files: readonly TidiedMetadataFile[];
}

/**
 * Takes aside the NFO and images Kinoshelf wrote under `root` (a library that no longer writes
 * metadata), as one journaled batch, nothing deleted: each goes to `backupDir` (`removed`, so the
 * History undoes it). The journal says what Kinoshelf made, with its size and date as written, and
 * only a file still so is taken; one edited since, or that the journal does not know (another
 * tool's), stays, and the first is reported. The identity is checked again right before each move.
 *
 * It does not look at the profile: the caller decides that the library writes no metadata.
 */
export async function tidyMetadataFiles(
  root: string,
  options: TidyMetadataOptions,
): Promise<TidyMetadataResult> {
  const made = [...options.journal.madeFilesUnder(root)].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const batchId = options.batchId ?? randomUUID();
  const files: TidiedMetadataFile[] = [];
  let changed = 0;
  options.onProgress?.(0, made.length, '');

  for (const file of made) {
    options.onProgress?.(files.length, made.length, file.path);
    const now = await stat(file.path).then(
      (value) => value,
      () => undefined,
    );
    if (!now) {
      files.push({ path: file.path, status: 'skipped', reason: 'gone' });
      continue;
    }
    if (!now.isFile() || now.size !== file.identity.size || now.mtimeMs !== file.identity.mtimeMs) {
      files.push({ path: file.path, status: 'skipped', reason: 'changed' });
      continue;
    }
    if (options.dryRun) {
      files.push({ path: file.path, status: 'would-remove' });
      continue;
    }
    try {
      await takeOut(file.path, batchId, options);
      changed++;
      files.push({ path: file.path, status: 'removed' });
    } catch (error) {
      files.push({
        path: file.path,
        status: 'failed',
        error: describeFsError(error, file.path).info,
      });
    }
  }
  return { batchId: changed > 0 ? batchId : null, files };
}
