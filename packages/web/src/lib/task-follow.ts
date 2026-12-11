import { onTopics } from './events.svelte.js';

/**
 * Reads a background task until it is no longer running, and hands each state it finds while it
 * runs to `onUpdate`. The listener is set before the first read, and an event that comes while a
 * read is under way is remembered: none can slip between a read and the wait for the next. A
 * dropped stream announces itself again (`ready`) when it reconnects. `read` answers `null` when
 * the server holds no task (yet).
 */
export async function untilEnded<Task extends { readonly status: string }>(
  read: () => Promise<Task | null>,
  onUpdate?: (task: Task) => void,
): Promise<Task> {
  let wake: (() => void) | undefined;
  let moved = false;
  // A function, so the compiler does not take the flag for always false: the listener sets it.
  const hasMoved = (): boolean => moved;
  // eslint-disable-next-line no-restricted-syntax -- only wakes this loop, which reads one at a time
  const stop = onTopics(['progress', 'ready'], () => {
    moved = true;
    wake?.();
  });
  try {
    for (;;) {
      moved = false;
      const task = await read();
      if (task && task.status !== 'running') {
        return task;
      }
      if (task) {
        onUpdate?.(task);
      }
      if (!hasMoved()) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    }
  } finally {
    stop();
  }
}
