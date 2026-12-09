import { onDestroy } from 'svelte';
import { session } from './session.svelte.js';
import { refetchGate } from './refetch-gate.js';
import { Stream } from './stream.js';

/** What the server says changed; `ready` fires on each (re)connection, when anything may have. */
export type Topic =
  | 'jobs'
  | 'progress'
  | 'arrivals'
  | 'history'
  | 'settings'
  | 'logs'
  | 'tmdb'
  | 'health'
  | 'activity'
  | 'ready';

const TOPICS: readonly Topic[] = [
  'jobs',
  'progress',
  'arrivals',
  'history',
  'settings',
  'logs',
  'tmdb',
  'health',
  'activity',
  'ready',
];
/** What a listener is given: the event's data, `undefined` for a signal alone. */
type Listener = (data: unknown) => void;
const listeners = new Map<Topic, Set<Listener>>();

function fire(topic: Topic, data: unknown): void {
  for (const listener of listeners.get(topic) ?? []) {
    listener(data);
  }
}

const stream = new Stream({
  open: () => new EventSource('/api/events'),
  check: () => session.check(),
  signedIn: () => session.status === 'signed-in',
  topics: TOPICS,
  fire: (topic, data) => {
    fire(topic as Topic, data);
  },
});

/**
 * One stream for the whole app, opened once signed in and closed on sign-out. `ready` fires on
 * each (re)connection: the views refetch what they missed.
 */
export function connectEvents(): void {
  stream.connect();
}

export function disconnectEvents(): void {
  stream.disconnect();
}

/**
 * Calls `listener` whenever one of `topics` fires, until the returned function is called. Unlike
 * `refetchOn`, it belongs to no component: a validation outlives the panel that started it.
 */
export function onTopics(topics: readonly Topic[], listener: Listener): () => void {
  const sets = topics.map((topic) => {
    const set = listeners.get(topic) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(topic, set);
    return set;
  });
  return () => {
    for (const set of sets) {
      set.delete(listener);
    }
  };
}

/**
 * `onTopics` for a listener that asks the server: same gate as `refetchOn` (a burst counts once,
 * never two reads at once), no first read, and belongs to no component. Call the result to stop.
 */
export function onTopicsGated(
  topics: readonly Topic[],
  read: () => unknown,
  delayMs = 150,
): () => void {
  const gate = refetchGate(read, delayMs);
  const off = onTopics(topics, gate.trigger);
  return () => {
    gate.cancel();
    off();
  };
}

/**
 * Runs `refetch` now and whenever one of `topics` fires, until the component is destroyed. A burst
 * counts once and reads never overlap: an event during a read is answered by one more read after
 * it (see `refetchGate`). `accepts` sorts the events by what they say they are about (see
 * `concerns`): without it every event of `topics` counts. A view calls it once, from its script.
 */
export function refetchOn(
  topics: readonly Topic[],
  refetch: () => unknown,
  delayMs = 150,
  accepts?: (topic: Topic, data: unknown) => boolean,
): void {
  const gate = refetchGate(refetch, delayMs);
  const off = topics.map((topic) => {
    const set = listeners.get(topic) ?? new Set<Listener>();
    // `ready` is never sorted out: after a reconnection anything may have changed.
    const listener: Listener = (data) => {
      if (topic === 'ready' || !accepts || accepts(topic, data)) {
        gate.trigger();
      }
    };
    set.add(listener);
    listeners.set(topic, set);
    return () => set.delete(listener);
  });
  gate.now();
  onDestroy(() => {
    gate.cancel();
    for (const stop of off) {
      stop();
    }
  });
}
