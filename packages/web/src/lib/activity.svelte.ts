import { ordered, tasksOf, type ActivityTask } from './activity.js';

let tasks = $state<ActivityTask[]>([]);
let dismissed = $state<ReadonlySet<string>>(new Set());

/**
 * What the server does in the background, as the `activity` event says it: the server sends the
 * whole list when it changes, right after `ready` and when a finished task is due to leave it, so
 * the panel makes no request and keeps no timer. A task closed by hand stays closed until it runs
 * again.
 */
export const activity = {
  get tasks(): ActivityTask[] {
    return ordered(tasks.filter((task) => !dismissed.has(task.id)));
  },
  /** The data of an `activity` event; anything else is not a list and changes nothing. */
  receive(data: unknown): void {
    const next = tasksOf(data);
    if (!next) {
      return;
    }
    tasks = next;
    const running = new Set(tasks.filter(({ status }) => status === 'running').map(({ id }) => id));
    if ([...dismissed].some((id) => running.has(id))) {
      dismissed = new Set([...dismissed].filter((id) => !running.has(id)));
    }
  },
  dismiss(id: string): void {
    dismissed = new Set([...dismissed, id]);
  },
  /** Sign-out: nothing of this session stays. */
  clear(): void {
    tasks = [];
    dismissed = new Set();
  },
};
