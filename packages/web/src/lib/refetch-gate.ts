export interface GateTimers {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

const REAL_TIMERS: GateTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => {
    clearTimeout(timer as ReturnType<typeof setTimeout>);
  },
};

export interface RefetchGate {
  /** Runs `refetch` now (the first read), still counting as the one in flight. */
  readonly now: () => void;
  /** An event came: reads again after `delayMs`, or once the read under way is over. */
  readonly trigger: () => void;
  /** Drops what was planned; a read under way finishes but does not start another. */
  readonly cancel: () => void;
}

/**
 * Turns a burst of events into reads that never overlap: events within `delayMs` count once, and
 * one that comes while a read is under way only notes that another is owed, started `delayMs`
 * after that read ends (once, however many came). A failed read does not block the next one.
 * Without this, a slow answer lets the calls pile up and fill the browser's connections.
 */
export function refetchGate(
  refetch: () => unknown,
  delayMs: number,
  timers: GateTimers = REAL_TIMERS,
): RefetchGate {
  let timer: unknown;
  // An object: the flags change from callbacks, which the compiler's flow analysis does not follow.
  const state = { running: false, owed: false, cancelled: false };

  const clear = (): void => {
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      timer = undefined;
    }
  };
  const schedule = (): void => {
    clear();
    timer = timers.setTimeout(() => {
      timer = undefined;
      void run();
    }, delayMs);
  };
  // Read after the await: the flags changed meanwhile, which the compiler cannot see.
  const again = (): boolean => state.owed && !state.cancelled;
  const run = async (): Promise<void> => {
    if (state.cancelled) {
      return;
    }
    state.running = true;
    state.owed = false;
    try {
      await refetch();
    } catch {
      // The reader reports its own failure; this one only keeps the next read possible.
    } finally {
      state.running = false;
    }
    if (again()) {
      schedule();
    }
  };

  return {
    now: () => {
      clear();
      void run();
    },
    trigger: () => {
      if (state.cancelled) {
        return;
      }
      if (state.running) {
        state.owed = true;
      } else {
        schedule();
      }
    },
    cancel: () => {
      state.cancelled = true;
      state.owed = false;
      clear();
    },
  };
}
