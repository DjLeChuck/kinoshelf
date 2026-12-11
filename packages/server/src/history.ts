import type {
  BatchContent,
  BatchFilter,
  BatchType,
  Journal,
  JournalBatch,
  TransferMode,
} from '@kinoshelf/core';
import type { StoredError } from './entries.js';
import type { Execution, ExecutionStore } from './executions.js';
import type { Job, JobStatus, JobStore } from './jobs.js';

/**
 * `done`: something was transferred; `undone`: it was reverted; `failed`: the execution moved
 * nothing (a hardlink across file systems, a destination that exists), so the journal has no
 * trace of it and there is nothing to undo.
 */
export type BatchStatus = 'done' | 'undone' | 'failed';

export interface BatchOrigin {
  readonly jobId: string;
  /** What was submitted, as given to `POST /api/jobs`. */
  readonly path: string;
}

export interface BatchSummary {
  readonly id: string;
  readonly at: string;
  /** `queued`/`running` while its transfer is not over: the journal already holds what went through. */
  readonly status: BatchStatus | 'queued' | 'running';
  readonly operations: number;
  readonly modes: readonly TransferMode[];
  /** Files that did not go through in a batch that did transfer others. */
  readonly failed: number;
  /** `null` for a batch made by the CLI, which shares the journal but not the job queue. */
  readonly origin: BatchOrigin | null;
  /** The error shared by the failed files, when the whole batch failed. */
  readonly error: StoredError | null;
  /** What the batch mostly did; `null` for one that failed before writing anything. */
  readonly type: BatchType | null;
  /** What it holds, by sort of operation; `null` as `type` is. */
  readonly content: BatchContent | null;
}

export interface BatchOperation {
  readonly source: string;
  readonly destination: string | null;
  readonly mode: TransferMode;
  readonly status: 'done' | 'undone' | 'failed';
  readonly error: StoredError | null;
}

export interface BatchExtra {
  /**
   * `generated` is an NFO written by Kinoshelf, `downloaded` an image, `replaced` an image chosen by
   * the user over another, `removed` a file a tidy-up set aside (kept, and put back by an undo).
   */
  readonly kind: 'generated' | 'downloaded' | 'replaced' | 'removed';
  readonly destination: string;
}

export interface BatchDetail extends BatchSummary {
  readonly items: readonly BatchOperation[];
  readonly extras: readonly BatchExtra[];
}

/** One line of the history: a batch, or a job that has none (one that is still waiting or that failed). */
export interface Activity {
  /** The batch id for a batch, the job id for a job: the two never collide (UUIDs). */
  readonly id: string;
  readonly kind: 'batch' | 'job';
  readonly at: string;
  readonly status: BatchStatus | JobStatus;
  /** What was submitted; `null` for a batch made by the CLI. */
  readonly path: string | null;
  readonly operations: number;
  readonly failed: number;
  readonly modes: readonly TransferMode[];
  readonly error: StoredError | null;
  /**
   * A job that finished and moved nothing: an analysis whose files wait in Arrivals or sit in an
   * organized library. It stays in the database and in `all`, but a default view leaves it out.
   */
  readonly routine: boolean;
  /** A batch's `type`, `analysis` for a job; `null` for a batch that failed before writing. */
  readonly type: ActivityType | null;
  /** A batch's `content`, for a line that says what it did; `null` for a job. */
  readonly content: BatchContent | null;
}

/** A batch's type, or `analysis` for a job (a line that is no batch). */
export type ActivityType = BatchType | 'analysis';

/** Which lines of the history a read keeps. */
export interface ActivityFilter {
  readonly type?: ActivityType;
  readonly status?: Activity['status'];
  /** From this instant on (ISO 8601, included). */
  readonly since?: string;
  /** Up to this instant (ISO 8601, excluded). */
  readonly until?: string;
}

/** What a history read looks up per line, fetched once per request instead of once per line. */
interface Lookups {
  /** The latest execution of each batch, by batch id. */
  readonly executions: ReadonlyMap<string, Execution>;
  /** A batch's origin: asked job by job, only for the lines that are listed. */
  readonly job: (id: string) => Job | undefined;
  readonly mode: (id: string) => TransferMode | undefined;
}

export class History {
  constructor(
    private readonly journal: Journal,
    private readonly executions: ExecutionStore,
    private readonly jobs: JobStore,
  ) {}

  /** Whether anything was ever transferred or tried, from the server or the CLI. */
  hasBatch(): boolean {
    // An execution that moved nothing has a job, which the caller counts already.
    return this.journal.hasBatches();
  }

  /**
   * Batches and jobs in one list, the most recent first. A job that has a batch is not listed on
   * its own (its batch is its line, and says where it came from); `all` keeps the jobs that
   * finished without moving anything, which a default view hides.
   */
  activity(options: { limit: number; offset: number } & ActivityFilter): {
    total: number;
    items: Activity[];
  } {
    const withBatch = this.executions.withBatch();
    // Only the jobs listed on their own are read here; a batch's job is looked up when its line is made.
    const jobs = this.jobs.forHistory(options.type === 'analysis');
    const lookups: Lookups = {
      // Newest first, so the first one seen for a batch is its latest.
      executions: withBatch.reduce((byBatch, execution) => {
        if (execution.batchId !== null && !byBatch.has(execution.batchId)) {
          byBatch.set(execution.batchId, execution);
        }
        return byBatch;
      }, new Map<string, Execution>()),
      job: (id) => this.jobs.get(id),
      mode: (id) => this.jobs.settings(id)?.mode,
    };
    const batched = new Set(withBatch.filter(isFinished).map((execution) => execution.jobId));
    const executed = this.executions.jobsWithExecution();
    const unfinished = this.executions.unfinished();
    // A line of the page is one of the newest of its own kind: only that many batches are read.
    const wanted = options.offset + options.limit;
    // What the journal can narrow down by itself is asked of it, so the page still reads only its
    // own batches. A status it does not hold (a batch that failed before writing, a job) is not
    // among its batches at all, and one it holds but may override (running) is only in the newest.
    // Analyses are jobs, which the journal does not hold: it is not asked at all.
    const readsJournal = options.type !== 'analysis';
    const journalFilter: BatchFilter = {
      ...(options.type !== undefined && options.type !== 'analysis' && { type: options.type }),
      ...(options.since !== undefined && { since: options.since }),
      ...(options.until !== undefined && { until: options.until }),
      ...((options.status === 'done' || options.status === 'undone') && {
        undone: options.status === 'undone',
      }),
    };
    const journaled = readsJournal ? this.journal.batches(wanted, journalFilter) : [];
    const lines = [
      ...this.batches(lookups, journaled).map((batch): Activity => ({
        id: batch.id,
        kind: 'batch',
        at: batch.at,
        status: batch.status,
        path: batch.origin?.path ?? null,
        operations: batch.operations,
        failed: batch.failed,
        modes: batch.modes,
        error: batch.error,
        routine: false,
        type: batch.type,
        content: batch.content,
      })),
      ...jobs
        .filter(({ job }) => !batched.has(job.id))
        .map(({ job, mode }): Activity => {
          return {
            id: job.id,
            kind: 'job',
            at: job.finishedAt ?? job.createdAt,
            // A job whose analysis is done but whose transfer is not is still at work.
            status: unfinished.get(job.id) ?? job.status,
            path: job.path,
            operations: 0,
            failed: 0,
            modes: mode ? [mode] : [],
            error: job.error,
            routine: job.status === 'done' && !executed.has(job.id),
            type: 'analysis',
            content: null,
          };
        }),
    ]
      // The default view leaves out the analyses that moved nothing; asking for analyses lists them.
      .filter((line) => options.type === 'analysis' || !line.routine)
      .filter((line) => keeps(line, options))
      .sort((a, b) => b.at.localeCompare(a.at));
    // Batches left unread would all be listed (none is routine), so they only add to the count,
    // unless the status asked for is one a finished batch never has.
    const unread =
      readsJournal &&
      (options.status === undefined || options.status === 'done' || options.status === 'undone')
        ? this.journal.countBatches(journalFilter) - journaled.length
        : 0;
    return {
      total: lines.length + unread,
      items: lines.slice(options.offset, options.offset + options.limit),
    };
  }

  private batches(lookups: Lookups, journaled: readonly JournalBatch[]): BatchSummary[] {
    // A finished execution whose batch the journal does not hold: it failed before writing.
    const failed = [...lookups.executions.values()].filter(
      (execution) =>
        isFinished(execution) &&
        execution.batchId !== null &&
        this.journal.batch(execution.batchId) === undefined,
    );
    return [
      ...journaled.map((batch) =>
        this.summarize(batch, lookups.executions.get(batch.batchId), lookups),
      ),
      ...failed.map((execution) => this.summarizeFailed(execution, lookups)),
    ];
  }

  get(id: string): BatchDetail | undefined {
    const batch = this.journal.batch(id);
    const execution = this.executions.ofBatch(id);
    if (!batch && !(execution && isFinished(execution))) {
      return undefined;
    }
    const job = execution && this.jobs.get(execution.jobId);
    const mode = execution && this.jobs.settings(execution.jobId)?.mode;
    const lookups: Lookups = {
      executions: new Map(execution ? [[id, execution]] : []),
      job: (jobId) => (job?.id === jobId ? job : undefined),
      mode: (jobId) => (job?.id === jobId ? mode : undefined),
    };
    const summary = batch
      ? this.summarize(batch, execution, lookups)
      : this.summarizeFailed(execution as Execution, lookups);
    const journaled = this.journal.entriesOf(id);
    const failures = (execution?.failures ?? []).map((failure): BatchOperation => ({
      source: failure.path,
      destination: failure.destination,
      mode: mode ?? summary.modes[0] ?? 'copy',
      status: 'failed',
      error: failure.error,
    }));
    return {
      ...summary,
      items: [
        // Only the transfers: an NFO or an image is not a file the user sent and has no mode.
        ...journaled.flatMap((entry): BatchOperation[] =>
          entry.kind === 'transfer'
            ? [
                {
                  source: entry.source,
                  destination: entry.destination,
                  mode: entry.mode,
                  status: summary.status === 'undone' ? 'undone' : 'done',
                  error: null,
                },
              ]
            : [],
        ),
        ...failures,
      ],
      extras: journaled.flatMap((entry): BatchExtra[] =>
        entry.kind === 'transfer' ? [] : [{ kind: entry.kind, destination: entry.destination }],
      ),
    };
  }

  private summarize(
    batch: JournalBatch,
    execution: Execution | undefined,
    lookups: Lookups,
  ): BatchSummary {
    return {
      id: batch.batchId,
      at: batch.at,
      status: unfinishedStatus(execution) ?? (batch.undone ? 'undone' : 'done'),
      operations: batch.operations,
      modes: batch.modes,
      failed: execution?.summary?.failed ?? 0,
      origin: originOf(execution, lookups),
      error: null,
      type: batch.type,
      content: batch.content,
    };
  }

  private summarizeFailed(execution: Execution, lookups: Lookups): BatchSummary {
    const mode = lookups.mode(execution.jobId);
    return {
      id: execution.batchId ?? execution.id,
      at: execution.finishedAt ?? execution.createdAt,
      status: 'failed',
      operations: 0,
      modes: mode ? [mode] : [],
      failed: execution.summary?.failed ?? execution.failures.length,
      origin: originOf(execution, lookups),
      error: execution.error ?? execution.failures[0]?.error ?? null,
      type: null,
      content: null,
    };
  }
}

/**
 * Whether a line passes the filter. A job is no batch, so it has no type and a type leaves it out;
 * the journal has already narrowed its own batches, the rest (jobs, failed executions, a status the
 * journal overrides) is judged here.
 */
function keeps(line: Activity, filter: ActivityFilter): boolean {
  return (
    (filter.type === undefined || line.type === filter.type) &&
    (filter.status === undefined || line.status === filter.status) &&
    (filter.since === undefined || line.at >= filter.since) &&
    (filter.until === undefined || line.at < filter.until)
  );
}

/** `queued` or `running` while the transfer is not over, so a line never says "done" too soon. */
const unfinishedStatus = (execution: Execution | undefined): 'queued' | 'running' | undefined =>
  execution?.status === 'queued' || execution?.status === 'running' ? execution.status : undefined;

const isFinished = (execution: Execution): boolean =>
  execution.status === 'done' || execution.status === 'failed';

function originOf(execution: Execution | undefined, lookups: Lookups): BatchOrigin | null {
  const job = execution && lookups.job(execution.jobId);
  return job ? { jobId: job.id, path: job.path } : null;
}
