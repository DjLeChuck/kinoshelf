import { randomUUID } from 'node:crypto';
import type {
  Analysis,
  Candidate,
  DestinationRoots,
  ProfileChoice,
  TransferMode,
} from '@kinoshelf/core';
import type { Database } from '@kinoshelf/core';
import type { StoredError, EntryStore } from './entries.js';
import type { ExecutionStore } from './executions.js';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/**
 * What the plan was built with. Kept with the job so a file matched by hand later is planned the
 * same way as the others, whatever `config.yaml` says by then.
 */
export interface PlanSettings {
  /** How the files are named and which metadata files are written. */
  readonly profile: ProfileChoice;
  readonly mode: TransferMode;
  readonly destinationRoot: DestinationRoots;
}

/** A video an analysis left out for its size: its path from the scanned folder, and the sizes compared. */
export interface LeftOutVideo {
  readonly file: string;
  readonly size: number;
  readonly largest: number;
}

/** What is kept of them: a folder of thousands of trailers must not fill a row. */
export const LEFT_OUT_KEPT = 500;

export interface ProcessedJob {
  readonly analysis: Analysis;
  readonly settings: PlanSettings;
  readonly leftOut?: readonly LeftOutVideo[];
}

export interface Job {
  readonly id: string;
  readonly path: string;
  /** The library this job scans (or a release of its watched folder), if any. */
  readonly libraryId: string | null;
  readonly status: JobStatus;
  /** Execute the matched files as soon as the analysis is done. */
  readonly apply: boolean;
  /** A scan of one folder of the library: it replaces the rows under that folder, not all. */
  readonly rescan: boolean;
  /** The work a human chose for the files of a rescan, in place of what the analysis would find. */
  readonly candidate: Candidate | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly error: StoredError | null;
}

interface JobRow {
  id: string;
  path: string;
  library_id: string | null;
  status: JobStatus;
  apply: number;
  rescan: number;
  candidate: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
}

const COLUMNS =
  'id, path, library_id, status, apply, rescan, candidate, created_at, started_at, finished_at, error';

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    path: row.path,
    libraryId: row.library_id,
    status: row.status,
    apply: row.apply === 1,
    rescan: row.rescan === 1,
    candidate: row.candidate === null ? null : (JSON.parse(row.candidate) as Candidate),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error === null ? null : (JSON.parse(row.error) as StoredError),
  };
}

/** Durable job queue in the server's SQLite file; the files of a job live in `EntryStore`. */
export class JobStore {
  constructor(
    private readonly database: Database,
    private readonly entries: EntryStore,
    private readonly executions: ExecutionStore,
  ) {}

  create(
    path: string,
    apply = false,
    libraryId?: string,
    rescan = false,
    candidate?: Candidate,
  ): Job {
    const id = randomUUID();
    this.database
      .prepare(
        "INSERT INTO jobs (id, path, library_id, status, apply, rescan, candidate, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)",
      )
      .run(
        id,
        path,
        libraryId ?? null,
        apply ? 1 : 0,
        rescan ? 1 : 0,
        candidate ? JSON.stringify(candidate) : null,
        new Date().toISOString(),
      );
    return this.require(id);
  }

  get(id: string): Job | undefined {
    const row = this.database
      .prepare<[string], JobRow>(`SELECT ${COLUMNS} FROM jobs WHERE id = ?`)
      .get(id);
    return row && toJob(row);
  }

  /** Newest first. */
  list(limit: number): Job[] {
    return this.database
      .prepare<[number], JobRow>(`SELECT ${COLUMNS} FROM jobs ORDER BY seq DESC LIMIT ?`)
      .all(limit)
      .map(toJob);
  }

  /** Every job, newest first: the history merges them with the batches, so it pages in memory. */
  all(): Job[] {
    return this.database
      .prepare<[], JobRow>(`SELECT ${COLUMNS} FROM jobs ORDER BY seq DESC`)
      .all()
      .map(toJob);
  }

  /** Whether a scan of the library's whole source, or of a folder of it, is queued or running. */
  scanPending(libraryId: string, source: string): boolean {
    return (
      this.database
        .prepare<[string, string], { id: string }>(
          "SELECT id FROM jobs WHERE library_id = ? AND (path = ? OR rescan = 1) AND status IN ('queued', 'running') LIMIT 1",
        )
        .get(libraryId, source) !== undefined
    );
  }

  /**
   * Whether a job exists that is not a scan of one of these libraries (the whole source, or a
   * folder of it). The scan a typed library gets when it is made is nobody's work yet.
   */
  hasJobBesides(scans: readonly { id: string; source: string }[]): boolean {
    const own =
      scans.map(() => '(library_id = ? AND (rescan = 1 OR path = ?))').join(' OR ') || '0';
    // `COALESCE`: a job with no library gives NULL, and NOT NULL is NULL, which would drop it.
    return (
      this.database
        .prepare<unknown[], { found: number }>(
          `SELECT 1 AS found FROM jobs WHERE NOT COALESCE(${own}, 0) LIMIT 1`,
        )
        .get(...scans.flatMap(({ id, source }) => [id, source])) !== undefined
    );
  }

  /**
   * The latest scan of the library, whole or of one folder (not a release its folder submitted),
   * whatever became of it: one still running or failed is what a user comes back to find.
   */
  lastScan(libraryId: string, source: string): Job | undefined {
    const row = this.database
      .prepare<[string, string], JobRow>(
        `SELECT ${COLUMNS} FROM jobs WHERE library_id = ? AND (path = ? OR rescan = 1) ORDER BY seq DESC LIMIT 1`,
      )
      .get(libraryId, source);
    return row && toJob(row);
  }

  /** The transfer mode each job was analyzed with, read in one go for the history. */
  modes(): Map<string, TransferMode> {
    return new Map(
      this.database
        .prepare<[], { id: string; mode: TransferMode | null }>(
          "SELECT id, json_extract(settings, '$.mode') AS mode FROM jobs WHERE settings IS NOT NULL",
        )
        .all()
        .flatMap((row) => (row.mode ? [[row.id, row.mode] as const] : [])),
    );
  }

  /** The videos the analysis of a job left out for their size, in the order they were met. */
  leftOut(id: string): LeftOutVideo[] {
    const row = this.database
      .prepare<[string], { skipped: string | null }>('SELECT skipped FROM jobs WHERE id = ?')
      .get(id);
    return row?.skipped ? (JSON.parse(row.skipped) as LeftOutVideo[]) : [];
  }

  settings(id: string): PlanSettings | undefined {
    const row = this.database
      .prepare<[string], { settings: string | null }>('SELECT settings FROM jobs WHERE id = ?')
      .get(id);
    return row?.settings ? (JSON.parse(row.settings) as PlanSettings) : undefined;
  }

  /** Takes the oldest queued job and marks it running; the queue is served in order. */
  claimNext(accept: (job: Job) => boolean = () => true): Job | undefined {
    return this.database.transaction((): Job | undefined => {
      const row = this.database
        .prepare<[], { id: string }>("SELECT id FROM jobs WHERE status = 'queued' ORDER BY seq")
        .all()
        .find(({ id }) => accept(this.require(id)));
      if (!row) {
        return undefined;
      }
      this.database
        .prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      return this.require(row.id);
    })();
  }

  /**
   * Files and status land together: a crash cannot leave a `done` job without its files. An
   * `apply` job gets its execution in the same transaction, so it cannot be lost either.
   */
  complete(job: Job, processed: ProcessedJob): void {
    this.database.transaction(() => {
      this.entries.insertAll(job.id, processed.analysis.entries);
      this.database
        .prepare(
          "UPDATE jobs SET status = 'done', finished_at = ?, settings = ?, skipped = ? WHERE id = ?",
        )
        .run(
          new Date().toISOString(),
          JSON.stringify(processed.settings),
          processed.leftOut?.length
            ? JSON.stringify(processed.leftOut.slice(0, LEFT_OUT_KEPT))
            : null,
          job.id,
        );
      if (job.apply) {
        this.executions.create(job.id);
      }
    })();
  }

  fail(id: string, error: StoredError): void {
    this.database
      .prepare("UPDATE jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?")
      .run(new Date().toISOString(), JSON.stringify(error), id);
  }

  /**
   * Stops a job that was queued or running, whichever it was: no file is stored, so a library's
   * snapshot stays as it was. Returns false when the job already ended (or does not exist).
   */
  cancel(id: string): boolean {
    return (
      this.database
        .prepare(
          "UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued', 'running')",
        )
        .run(new Date().toISOString(), id).changes > 0
    );
  }

  /** A crash leaves jobs `running`; nothing was written (analysis is read-only), so rerun them. */
  requeueRunning(): void {
    this.database
      .prepare("UPDATE jobs SET status = 'queued', started_at = NULL WHERE status = 'running'")
      .run();
  }

  private require(id: string): Job {
    const job = this.get(id);
    if (!job) {
      throw new Error(`job ${id} vanished`);
    }
    return job;
  }
}
