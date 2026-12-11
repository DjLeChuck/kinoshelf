import { api, ApiError } from './api.js';
import {
  collectionBase,
  type CollectionDraft,
  type CollectionResult,
  type RenameResult,
} from './collections.js';
import { onTopics } from './events.svelte.js';

/** The change of collection a library last started (`GET /api/libraries/{id}/collection/write`). */
export interface WriteTask<Result extends CollectionResult = CollectionResult> {
  readonly purpose: 'set' | 'rename';
  readonly status: 'running' | 'done' | 'failed';
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly result: Result | null;
  readonly error: {
    readonly code: string;
    readonly params?: Record<string, string | number>;
  } | null;
}

/**
 * Reads the task until it is no longer running. The listener is set before the first read, and an
 * event that comes while a read is under way is remembered: none can slip between a read and the
 * wait for the next. A dropped stream announces itself again (`ready`) when it reconnects.
 */
async function untilEnded<Result extends CollectionResult>(
  libraryId: string,
): Promise<WriteTask<Result>> {
  let wake: (() => void) | undefined;
  let moved = false;
  // A function, so the compiler does not take the flag for always false: the listener sets it.
  const hasMoved = (): boolean => moved;
  // eslint-disable-next-line no-restricted-syntax -- only wakes this loop, which reads one at a time
  const stop = onTopics(['progress', 'ready'], () => {
    moved = true;
    wake?.();
  });
  try {
    for (;;) {
      moved = false;
      const { write } = await api.get<{ write: WriteTask<Result> | null }>(
        `/api/libraries/${libraryId}/collection/write`,
      );
      if (write && write.status !== 'running') {
        return write;
      }
      if (!hasMoved()) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    }
  } finally {
    stop();
  }
}

/** The result of a task the server just started, once it has ended: its failure is thrown. */
async function settled<Result extends CollectionResult>(
  libraryId: string,
  started: WriteTask<Result>,
): Promise<Result> {
  const task = started.status === 'running' ? await untilEnded<Result>(libraryId) : started;
  if (task.status === 'failed' || task.result === null) {
    throw new ApiError(500, task.error?.code ?? 'internal.unexpected', task.error?.params);
  }
  return task.result;
}

export const collectionWrites = {
  /** Files the movies (the `id`s of the list) under the choice, and writes their NFO again. */
  set: async (
    libraryId: string,
    items: readonly string[],
    draft: CollectionDraft,
  ): Promise<CollectionResult> =>
    settled(
      libraryId,
      await api.put<WriteTask>(`/api/libraries/${libraryId}/collection`, {
        items,
        choice: draft.mode,
        ...(draft.mode === 'custom' && { name: draft.name.trim() }),
      }),
    ),
  /** Renames an owner's own collection on all its movies. */
  rename: async (libraryId: string, key: string, name: string): Promise<RenameResult> =>
    settled(
      libraryId,
      await api.post<WriteTask<RenameResult>>(`${collectionBase(libraryId, key)}/rename`, {
        name,
        dryRun: false,
      }),
    ),
};
