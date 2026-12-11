import { api, ApiError } from './api.js';
import { versionBody, type RunReport, type VersionRequest } from './library-items.js';
import { untilEnded } from './task-follow.js';

/** The Organize, Complete or version rename a library last started (`GET /api/libraries/{id}/execute`). */
export interface PlanTask {
  readonly status: 'running' | 'done' | 'failed';
  readonly dryRun: boolean;
  /** Files planned again out of those chosen. */
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly report: Omit<RunReport, 'skipped'> | null;
  readonly skipped: readonly string[];
  readonly error: {
    readonly code: string;
    readonly params?: Record<string, string | number>;
  } | null;
}

/** Starts the task and waits for it to end; what it refused is thrown like any API error. */
async function startPlan(
  libraryId: string,
  body: object,
  onProgress?: (task: PlanTask) => void,
): Promise<PlanTask> {
  const url = `/api/libraries/${libraryId}/execute`;
  const started = await api.post<PlanTask>(url, body);
  const task =
    started.status === 'running'
      ? await untilEnded(
          async () => (await api.get<{ task: PlanTask | null }>(url)).task,
          onProgress,
        )
      : started;
  if (task.status === 'failed' || (task.dryRun && task.report === null)) {
    throw new ApiError(409, task.error?.code ?? 'internal.unexpected', task.error?.params);
  }
  return task;
}

/** What the page asks of the server for Organize, Complete and the version rename. */
export const libraryPlans = {
  /**
   * What an Organize, Complete or version rename would do, planned again against the disk by the
   * server in the background: resolves with the report once it ends, `onProgress` hearing of the
   * files read meanwhile. A refusal of the task is thrown as the API's errors are.
   */
  preview: async (
    libraryId: string,
    items: readonly string[],
    version?: VersionRequest,
    onProgress?: (task: PlanTask) => void,
  ): Promise<RunReport> => {
    const task = await startPlan(
      libraryId,
      { items, dryRun: true, ...versionBody(version) },
      onProgress,
    );
    return { ...(task.report as NonNullable<PlanTask['report']>), skipped: task.skipped };
  },
  /** Plans the same again and queues it: resolves once it is queued (the History follows the batch). */
  run: async (
    libraryId: string,
    items: readonly string[],
    version?: VersionRequest,
    onProgress?: (task: PlanTask) => void,
  ): Promise<{ skipped: readonly string[] }> => {
    const task = await startPlan(libraryId, { items, ...versionBody(version) }, onProgress);
    return { skipped: task.skipped };
  },
};
