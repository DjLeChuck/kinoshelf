import type { Activity, ActivityTask } from './activity.js';
import type { EventBus } from './events.js';

/** At most this often the list is sent: the tasks move as fast as the scans do. */
export const FEED_INTERVAL_MS = 500;

export interface FeedClock {
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

const REAL_CLOCK: FeedClock = {
  now: Date.now,
  setTimeout: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (timer) => {
    clearTimeout(timer as ReturnType<typeof setTimeout>);
  },
};

/**
 * Sends the activity list through the `activity` event, so the panel makes no request. It looks
 * again whenever a task may have moved (`progress`, `jobs`, `history`), sends only when the list
 * differs from the last one sent, at most twice a second (the last change of a burst always goes),
 * and looks once more when a finished task is due to leave the list. A client that connects is
 * told the current list right after `ready`.
 */
export class ActivityFeed {
  private last: string | undefined;
  private lastSent = Number.NEGATIVE_INFINITY;
  private tasks: ActivityTask[] = [];
  private wait: unknown;
  private expiry: unknown;
  private readonly off: () => void;

  constructor(
    private readonly activity: Activity,
    private readonly bus: EventBus,
    private readonly clock: FeedClock = REAL_CLOCK,
  ) {
    this.off = bus.subscribe((topic) => {
      if (topic === 'progress' || topic === 'jobs' || topic === 'history') {
        this.request();
      }
    });
    bus.opening(() => [['activity', { tasks: this.activity.list() }]]);
  }

  close(): void {
    this.off();
    this.clock.clearTimeout(this.wait);
    this.clock.clearTimeout(this.expiry);
    this.wait = undefined;
    this.expiry = undefined;
  }

  /**
   * The list is read at every event, even when nothing is sent: a task is only known to have run
   * if someone looked while it did, and a short one is over before the next time that may send.
   */
  private request(): void {
    const changed = this.observe();
    if (!changed) {
      return;
    }
    const left = this.lastSent + FEED_INTERVAL_MS - this.clock.now();
    if (left <= 0) {
      this.send();
    } else {
      this.wait ??= this.clock.setTimeout(() => {
        this.wait = undefined;
        this.observe();
        this.send();
      }, left);
    }
  }

  /** Reads the list; true when it is not the one last sent. Plans the look at the next expiry. */
  private observe(): boolean {
    this.tasks = this.activity.list();
    this.clock.clearTimeout(this.expiry);
    this.expiry = undefined;
    const due = this.activity.nextExpiry();
    if (due !== undefined) {
      this.expiry = this.clock.setTimeout(
        () => {
          this.expiry = undefined;
          this.request();
        },
        Math.max(0, due - this.clock.now()),
      );
    }
    return JSON.stringify(this.tasks) !== this.last;
  }

  private send(): void {
    const text = JSON.stringify(this.tasks);
    if (text === this.last) {
      return;
    }
    this.last = text;
    this.lastSent = this.clock.now();
    this.bus.emitWith('activity', { tasks: this.tasks });
  }
}
