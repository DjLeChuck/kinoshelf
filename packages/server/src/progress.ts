import type { EventScope } from './events.js';

/** Where an analysis is: looking for videos, reading their names, matching them, or building the plan. */
export type ScanPhase = 'discover' | 'read' | 'identify' | 'plan';

/** What a client shows of a running analysis. */
export interface ScanProgress {
  readonly phase: ScanPhase;
  /** Videos found so far (the total while `identify` and `plan`). */
  readonly found: number;
  readonly done: number;
  readonly total: number;
  /** The last file matched, relative to the scanned folder when it can be. */
  readonly current: string | null;
  /** Seconds since anything moved: the client says "still running" past a minute. */
  readonly idleSeconds: number;
}

/** What a client shows of a running transfer: files settled out of the files it will go through. */
export interface TransferProgress {
  /**
   * `files`: videos being settled. `library`: they are all settled and the library's rows are being
   * written (`done` of `total` rows), which is no longer a matter of one file at a time.
   */
  readonly phase: 'files' | 'library';
  readonly done: number;
  readonly total: number;
  /** The last file settled (its source path). */
  readonly current: string | null;
}

interface State {
  phase: ScanPhase;
  found: number;
  done: number;
  total: number;
  current: string | null;
  movedAt: number;
}

/** At most this often a change is announced: a scan of thousands of files must not flood clients. */
export const NOTIFY_INTERVAL_MS = 500;

/**
 * The progress of the analyses, kept in the memory of the server and never in the database: it
 * only means something while the job runs, and a restart runs the job again from the start. The
 * idle time is computed here, so it does not depend on the clock of the browser.
 */
interface Pending {
  all: boolean;
  libraries: Set<string>;
  folders: Set<string>;
  jobs: Set<string>;
  entries: Set<string>;
}

const emptyPending = (): Pending => ({
  all: false,
  libraries: new Set(),
  folders: new Set(),
  jobs: new Set(),
  entries: new Set(),
});

export class ProgressTracker {
  private readonly states = new Map<string, State>();
  private readonly transfers = new Map<string, TransferProgress>();
  private lastNotified = 0;
  private timer: NodeJS.Timeout | undefined;
  /** What moved since the last announcement: a scope added up, or everything. */
  private pending: Pending = emptyPending();
  private readonly transferJobs = new Map<string, string>();
  /** Told where each analysis is (the measure of the event loop, by phase). */
  onPhase: ((jobId: string, phase: ScanPhase | 'end') => void) | undefined;

  constructor(
    /** Tells the clients something moved (the `progress` topic) and what it is about, `undefined` for anything. */
    private readonly notify: (scope: EventScope | undefined) => void,
    private readonly now: () => number = Date.now,
  ) {}

  start(jobId: string): void {
    this.states.set(jobId, {
      phase: 'discover',
      found: 0,
      done: 0,
      total: 0,
      current: null,
      movedAt: this.now(),
    });
    this.onPhase?.(jobId, 'discover');
    this.changed({ jobIds: [jobId] });
  }

  found(jobId: string, found: number): void {
    this.update(jobId, { found, total: found });
  }

  /** The walk is over: every video is known, no name is read yet. */
  discovered(jobId: string, total: number): void {
    this.onPhase?.(jobId, 'read');
    this.update(jobId, { phase: 'read', found: total, done: 0, total });
  }

  /** Names read so far: the parser is synchronous and slow enough on a big library to be seen. */
  parsed(jobId: string, done: number, total: number): void {
    this.update(jobId, { phase: 'read', found: total, done, total });
  }

  /** Every name is read: matching begins, none is matched yet. */
  identifying(jobId: string): void {
    this.onPhase?.(jobId, 'identify');
    this.update(jobId, { phase: 'identify', done: 0 });
  }

  identified(jobId: string, done: number, total: number, current: string): void {
    this.update(jobId, { phase: 'identify', found: total, done, total, current });
  }

  planning(jobId: string): void {
    this.onPhase?.(jobId, 'plan');
    this.update(jobId, { phase: 'plan' });
  }

  finish(jobId: string): void {
    this.states.delete(jobId);
    this.onPhase?.(jobId, 'end');
  }

  /** A transfer begins: `total` files to settle, none yet. */
  startTransfer(executionId: string, total: number, jobId?: string): void {
    this.transfers.set(executionId, { phase: 'files', done: 0, total, current: null });
    if (jobId !== undefined) {
      this.transferJobs.set(executionId, jobId);
    }
    this.changed(this.transferScope(executionId));
  }

  transferred(executionId: string, done: number, current: string): void {
    const state = this.transfers.get(executionId);
    if (state) {
      this.transfers.set(executionId, { ...state, done, current });
      this.changed(this.transferScope(executionId));
    }
  }

  /** The files are settled: the library's rows are being written, `written` of `rows` so far. */
  writing(executionId: string, written: number, rows: number): void {
    const state = this.transfers.get(executionId);
    if (state) {
      this.transfers.set(executionId, {
        phase: 'library',
        done: written,
        total: rows,
        current: null,
      });
      this.changed(this.transferScope(executionId));
    }
  }

  /** A transfer's files may land in any library, so only its job is named. */
  private transferScope(executionId: string): EventScope | undefined {
    const jobId = this.transferJobs.get(executionId);
    return jobId === undefined ? undefined : { jobIds: [jobId] };
  }

  finishTransfer(executionId: string): void {
    this.transfers.delete(executionId);
    this.transferJobs.delete(executionId);
  }

  transferOf(executionId: string): TransferProgress | undefined {
    return this.transfers.get(executionId);
  }

  /** The transfer going on, whichever job it belongs to: the queue runs one task at a time. */
  runningTransfer(): TransferProgress | undefined {
    return this.transfers.values().next().value;
  }

  of(jobId: string): ScanProgress | undefined {
    const state = this.states.get(jobId);
    return (
      state && {
        phase: state.phase,
        found: state.found,
        done: state.done,
        total: state.total,
        current: state.current,
        idleSeconds: Math.floor((this.now() - state.movedAt) / 1000),
      }
    );
  }

  /** Every analysis running, by job id (the activity panel lists them). */
  scans(): [string, ScanProgress][] {
    return [...this.states.keys()].flatMap((jobId) => {
      const progress = this.of(jobId);
      return progress ? [[jobId, progress] as [string, ScanProgress]] : [];
    });
  }

  /** Every transfer running, by execution id. */
  runningTransfers(): [string, TransferProgress][] {
    return [...this.transfers];
  }

  /** Stops a pending announcement, for a clean shutdown. */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private update(jobId: string, change: Partial<State>): void {
    const state = this.states.get(jobId);
    if (!state) {
      return;
    }
    Object.assign(state, change, { movedAt: this.now() });
    this.changed({ jobIds: [jobId] });
  }

  /** Leading and trailing: the first change is told at once, the ones after it once per interval. */
  /**
   * Anything else running in the background (a tidy-up, a validation) tells the clients it moved
   * through here, with what it is about when it knows (no scope: everything).
   */
  announce(scope?: EventScope): void {
    this.changed(scope);
  }

  private changed(scope: EventScope | undefined): void {
    if (scope === undefined) {
      this.pending.all = true;
    } else {
      // Every part of a scope is kept: a task that names only its library (a collection change)
      // must still be told, or the page waiting for its end waits for ever.
      for (const id of scope.libraryIds ?? []) {
        this.pending.libraries.add(id);
      }
      for (const id of scope.folderIds ?? []) {
        this.pending.folders.add(id);
      }
      for (const id of scope.jobIds ?? []) {
        this.pending.jobs.add(id);
      }
      for (const id of scope.entryIds ?? []) {
        this.pending.entries.add(id);
      }
    }
    const wait = this.lastNotified + NOTIFY_INTERVAL_MS - this.now();
    if (wait <= 0) {
      // A timer still waiting would find nothing left to tell, and say "everything" for it.
      clearTimeout(this.timer);
      this.timer = undefined;
      this.flush();
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, wait);
    this.timer.unref();
  }

  /** One announcement for the burst: the scopes added up, or everything if any of them was. */
  private flush(): void {
    const { all, libraries, folders, jobs, entries } = this.pending;
    if (
      !all &&
      libraries.size === 0 &&
      folders.size === 0 &&
      jobs.size === 0 &&
      entries.size === 0
    ) {
      return;
    }
    this.pending = emptyPending();
    this.lastNotified = this.now();
    this.notify(
      all
        ? undefined
        : {
            ...(libraries.size > 0 && { libraryIds: [...libraries] }),
            ...(folders.size > 0 && { folderIds: [...folders] }),
            ...(jobs.size > 0 && { jobIds: [...jobs] }),
            ...(entries.size > 0 && { entryIds: [...entries] }),
          },
    );
  }
}
