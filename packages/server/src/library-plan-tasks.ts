import type { Execution } from './executions.js';
import { failureOf, type MatchFailure } from './matches.js';
import type { ExecutionReport } from './service.js';

/**
 * The latest "Organize", "Complete" or "Add the version" of a library: planned again against the disk
 * as it is, then either reported (`dryRun`) or queued. `report` is set by a check, `executions` by a run.
 */
export interface LibraryPlanTask {
  status: 'running' | 'done' | 'failed';
  /** A check reads the disk and the provider but changes nothing. */
  dryRun: boolean;
  /** Files planned out of those chosen. */
  done: number;
  total: number;
  /** The last file read (where it was). */
  current: string | null;
  report: ExecutionReport | null;
  executions: Execution[] | null;
  /** Items of the selection with nothing to do now, or whose file is gone. */
  skipped: string[];
  error: MatchFailure | null;
}

/** What the work of a task says it came to. */
export interface LibraryPlanOutcome {
  report?: ExecutionReport;
  executions?: Execution[];
  skipped: string[];
}

/**
 * The plans in flight and the latest of each library, in the memory of the server like an undo's.
 * Planning again reads the disk and asks the provider for each work, which takes as long as the
 * selection is long (a share, a cold cache), so a request only starts it and the page follows the
 * `progress` event. One at a time per library: two would queue the same files twice.
 */
export class LibraryPlanTasks {
  private readonly tasks = new Map<string, LibraryPlanTask>();

  constructor(
    /** Tells the clients something moved (the `progress` topic, scoped to the library). */
    private readonly announce: (libraryId: string) => void,
  ) {}

  of(libraryId: string): LibraryPlanTask | undefined {
    return this.tasks.get(libraryId);
  }

  /** The latest task of every library, by library id. */
  all(): [string, LibraryPlanTask][] {
    return [...this.tasks];
  }

  isRunning(libraryId: string): boolean {
    return this.tasks.get(libraryId)?.status === 'running';
  }

  start(
    libraryId: string,
    dryRun: boolean,
    work: (
      onProgress: (done: number, total: number, current: string) => void,
    ) => Promise<LibraryPlanOutcome>,
    ended: (task: LibraryPlanTask) => void,
  ): LibraryPlanTask {
    const task: LibraryPlanTask = {
      status: 'running',
      dryRun,
      done: 0,
      total: 0,
      current: null,
      report: null,
      executions: null,
      skipped: [],
      error: null,
    };
    this.tasks.set(libraryId, task);
    this.announce(libraryId);
    void work((done, total, current) => {
      Object.assign(task, { done, total, current: current || null });
      this.announce(libraryId);
    })
      .then((outcome) => {
        task.report = outcome.report ?? null;
        task.executions = outcome.executions ?? null;
        task.skipped = outcome.skipped;
        task.status = 'done';
      })
      .catch((error: unknown) => {
        task.error = failureOf(error);
        task.status = 'failed';
      })
      .finally(() => {
        task.current = null;
        this.announce(libraryId);
        try {
          ended(task);
        } catch {
          // Telling that it ended must not become an unhandled rejection.
        }
      });
    return task;
  }
}
