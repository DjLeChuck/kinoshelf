import { monitorEventLoopDelay } from 'node:perf_hooks';

/** The sampling period: a delay is the time a timer set to this late, so it cannot see less. */
export const LOOP_RESOLUTION_MS = 10;
/** A phase that held the loop this long is a warning (the interface freezes visibly). */
export const LOOP_WARN_MS = 200;

/** What the loop did during one phase of a job. */
export interface PhaseDelay {
  readonly phase: string;
  /** When it began, as `Date.now()`: a stall seen elsewhere can be placed in it. */
  readonly at: number;
  /** How long the phase lasted. */
  readonly ms: number;
  /** The longest stretch the loop was held, over the sampling period. */
  readonly maxMs: number;
  readonly p99Ms: number;
}

const toMs = (nanoseconds: number): number =>
  Math.max(0, Math.round(nanoseconds / 1e6 - LOOP_RESOLUTION_MS));

/**
 * Tells how long a job held the event loop, phase by phase (`monitorEventLoopDelay`): a request
 * waits behind whatever the loop is busy with, so a phase that never lets go shows as a page that
 * stalls during a scan. One job at a time (the analysis lane), and the figures are the whole
 * process's: a transfer running beside it counts too, which is what a client feels.
 */
export class LoopMonitor {
  private histogram: ReturnType<typeof monitorEventLoopDelay> | undefined;
  private job: string | undefined;
  private phase = '';
  private startedAt = 0;
  private startedWall = 0;
  private readonly phases: PhaseDelay[] = [];

  constructor(
    /** Gets the report, once, when the job is over. */
    private readonly report: (job: string, phases: readonly PhaseDelay[]) => void,
    private readonly now: () => number = performance.now.bind(performance),
  ) {}

  /** The job being measured, if any. */
  get current(): string | undefined {
    return this.job;
  }

  /** The job begins, in its first phase. */
  begin(job: string, phase: string): void {
    this.end();
    this.job = job;
    this.histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    this.histogram.enable();
    this.phase = phase;
    this.startedAt = this.now();
    this.startedWall = Date.now();
  }

  /** The job enters another phase; the same phase twice is one. */
  enter(job: string, phase: string): void {
    if (this.job !== job || this.phase === phase) {
      return;
    }
    this.close();
    this.phase = phase;
  }

  /** The job is over: the report goes out. */
  end(job?: string): void {
    if (this.job === undefined || (job !== undefined && this.job !== job)) {
      return;
    }
    this.close();
    const finished = this.job;
    this.histogram?.disable();
    this.histogram = undefined;
    this.job = undefined;
    this.report(finished, this.phases.splice(0));
  }

  /** Closes the phase in progress: its figures are kept and the histogram starts again. */
  private close(): void {
    const histogram = this.histogram;
    if (!histogram) {
      return;
    }
    const at = this.now();
    const lasted = Math.round(at - this.startedAt);
    if (histogram.count > 0) {
      this.phases.push({
        phase: this.phase,
        at: this.startedWall,
        ms: lasted,
        maxMs: toMs(histogram.max),
        p99Ms: toMs(histogram.percentile(99)),
      });
    } else if (lasted > 2 * LOOP_RESOLUTION_MS) {
      // Not one timer fired in a phase that long: the loop never got to its timers, so it was held
      // for the whole of it (a chain of promises that settle at once starves them).
      this.phases.push({
        phase: this.phase,
        at: this.startedWall,
        ms: lasted,
        maxMs: lasted,
        p99Ms: lasted,
      });
    }
    histogram.reset();
    this.startedAt = at;
    this.startedWall = Date.now();
  }
}
