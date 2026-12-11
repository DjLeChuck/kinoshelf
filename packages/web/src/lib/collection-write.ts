import { api, ApiError } from './api.js';
import {
  collectionBase,
  type CollectionDraft,
  type CollectionResult,
  type RenameResult,
} from './collections.js';
import { untilEnded } from './task-follow.js';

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

const followWrite = <Result extends CollectionResult>(libraryId: string) =>
  untilEnded(async () => {
    const { write } = await api.get<{ write: WriteTask<Result> | null }>(
      `/api/libraries/${libraryId}/collection/write`,
    );
    return write;
  });

/** The result of a task the server just started, once it has ended: its failure is thrown. */
async function settled<Result extends CollectionResult>(
  libraryId: string,
  started: WriteTask<Result>,
): Promise<Result> {
  const task = started.status === 'running' ? await followWrite<Result>(libraryId) : started;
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
