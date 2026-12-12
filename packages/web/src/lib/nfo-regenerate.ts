import type { Translate } from '@kinoshelf/i18n';
import { api, ApiError } from './api.js';
import { untilEnded } from './task-follow.js';

/** What a regeneration came to, in NFO files (`unknown` counts works): `GET …/nfo-regenerate`. */
export interface RegenerateResult {
  readonly works: number;
  readonly dryRun: boolean;
  readonly rewritten: number;
  readonly unchanged: number;
  readonly kept: number;
  readonly missing: number;
  readonly unknown: number;
  readonly batchId: string | null;
}

/** The regeneration a library last started. */
export interface RegenerateTask {
  readonly dryRun: boolean;
  readonly tmdbIds: readonly number[] | null;
  readonly status: 'running' | 'done' | 'failed';
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly result: RegenerateResult | null;
  readonly error: {
    readonly code: string;
    readonly params?: Record<string, string | number>;
  } | null;
}

export interface RegenerateRequest {
  readonly dryRun?: boolean;
  readonly tmdbIds?: readonly number[];
}

export const readRegeneration = async (libraryId: string): Promise<RegenerateTask | null> =>
  (
    await api.get<{ regeneration: RegenerateTask | null }>(
      `/api/libraries/${libraryId}/nfo-regenerate`,
    )
  ).regeneration;

/** Follows the latest regeneration of a library until it ends. */
export const followRegeneration = (
  libraryId: string,
  onUpdate?: (task: RegenerateTask) => void,
): Promise<RegenerateTask> => untilEnded(() => readRegeneration(libraryId), onUpdate);

/**
 * Starts a regeneration and resolves with it once it has ended. A failure is thrown, as the
 * server's code, so `messageOf` words it; what was rewritten before it is in the History.
 */
export async function regenerate(
  libraryId: string,
  request: RegenerateRequest,
  onUpdate?: (task: RegenerateTask) => void,
): Promise<RegenerateResult> {
  const started = await api.post<RegenerateTask>(
    `/api/libraries/${libraryId}/nfo-regenerate`,
    request,
  );
  const task =
    started.status === 'running' ? await followRegeneration(libraryId, onUpdate) : started;
  if (task.status === 'failed' || task.result === null) {
    throw new ApiError(500, task.error?.code ?? 'internal.unexpected', task.error?.params);
  }
  return task.result;
}

/** What a run did (or, for a check, would do), in one line; nothing to say gives the reason. */
export function regenerateSummary(result: RegenerateResult, t: Translate): string {
  const key = result.dryRun ? 'todo' : 'done';
  const parts = [
    result.rewritten > 0 && t(`web.nfo-regenerate.rewritten.${key}`, { count: result.rewritten }),
    result.unchanged > 0 && t('web.nfo-regenerate.unchanged', { count: result.unchanged }),
    result.kept > 0 && t('web.nfo-regenerate.kept', { count: result.kept }),
    result.missing > 0 && t('web.nfo-regenerate.missing', { count: result.missing }),
    result.unknown > 0 && t('web.nfo-regenerate.unknown', { count: result.unknown }),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : t('web.nfo-regenerate.nothing');
}
