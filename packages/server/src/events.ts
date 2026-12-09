import type { FastifyInstance } from 'fastify';
import { ApiError } from './api-error.js';

/**
 * What an event carries depends on what it says (the whole rule is in AGENTS.md, "Events"):
 * - a small state the same for every client travels whole (`activity`), and the client makes no call;
 * - a list or a view that each client shapes for itself only says that it changed, with its
 *   scope when the emitter knows it (`EventScope`: libraries, arrival folders, jobs, entries; none
 *   means everything, and the format is described in the OpenAPI document), and a client refetches
 *   the REST shape, which stays the one source of truth: a payload there would duplicate the
 *   shapes and drift from them, and a missed event costs one refetch;
 * - a frequent event is limited at the source (twice a second), scopes added up.
 */
export type EventTopic =
  | 'jobs'
  | 'progress'
  | 'arrivals'
  | 'history'
  | 'settings'
  | 'logs'
  | 'tmdb'
  | 'health'
  | 'activity';

/**
 * What a signal is about, when the emitter knows. A view reloads only when its own library, job
 * or entry is named; an event with no scope concerns everything, so it reloads as it always did.
 */
export interface EventScope {
  readonly libraryIds?: readonly string[];
  /**
   * Arrival folders: what waits in them changed. Apart from `libraryIds` because the two are read
   * by different pages (a library's list ignores an arrival folder, and the arrival counter a
   * scan of a library), and what an arrival folder sends lands in libraries that are not named.
   */
  readonly folderIds?: readonly string[];
  readonly jobIds?: readonly string[];
  readonly entryIds?: readonly string[];
}

/** `data` is what the event carries, `undefined` for a signal alone (written `{}`). */
export type EventListener = (topic: EventTopic, data?: unknown) => void;

/** Events a client is sent right after `ready`, whatever happened before it connected. */
export type OpeningEvents = () => [EventTopic, unknown][];

/** In-process fan-out from the places that write to the clients that watch. */
export class EventBus {
  private readonly listeners = new Set<EventListener>();
  private readonly openings: OpeningEvents[] = [];

  /** Declares a state a new client must be told at once, which no event may ever repeat for it. */
  opening(events: OpeningEvents): void {
    this.openings.push(events);
  }

  /** What a stream sends after `ready`. */
  opened(): [EventTopic, unknown][] {
    return this.openings.flatMap((events) => events());
  }

  /** A signal with its scope (`undefined`: everything). Scopes gathered in one burst are added up by the emitter. */
  emitIn(scope: EventScope | undefined, ...topics: EventTopic[]): void {
    for (const topic of topics) {
      this.emitWith(topic, scope);
    }
  }

  /** An event that carries data. */
  emitWith(topic: EventTopic, data: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(topic, data);
    }
  }

  emit(...topics: EventTopic[]): void {
    for (const listener of [...this.listeners]) {
      for (const topic of topics) {
        listener(topic);
      }
    }
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** A comment line keeps proxies from closing an idle stream (they often cut at 30 to 60 s). */
const HEARTBEAT_MS = 20_000;

/**
 * Open streams at most: far more than the tabs of a household, few enough that a script opening
 * streams in a loop cannot exhaust the server's sockets and memory.
 */
const MAX_STREAMS = 64;

/**
 * `GET /api/events`: Server-Sent Events. The browser reconnects by itself, and refetches on each
 * `open`, so nothing missed while disconnected is lost.
 */
export function registerEventRoutes(
  api: FastifyInstance,
  bus: EventBus,
  heartbeatMs = HEARTBEAT_MS,
): () => void {
  const open = new Set<() => void>();
  api.get(
    '/api/events',
    {
      schema: {
        summary: 'Stream of changes (Server-Sent Events)',
        description:
          'Server-Sent Events. A `ready` event opens the stream, then `activity` with the current state. ' +
          'Each event is named after what changed: `jobs` (a job queued, started or ended), `progress` (where a running analysis, transfer or background task is), ' +
          '`arrivals` (what waits in Arrivals), `history`, `settings`, `logs` (lines written), `tmdb` (TMDB counts written), `health` (the number of errors changed) and `activity`. ' +
          '`data` is always a JSON object. ' +
          '**A list or a view** (every event but `activity`) says only that it changed: refetch the matching REST list. Its `data` is its scope when the emitter knows it, ' +
          'any of `libraryIds` (libraries organized in place), `folderIds` (arrival folders), `jobIds` and `entryIds`. A view needs to refetch only when the scope names what it shows. ' +
          '`{}`, no field at all, means everything: refetch. A transfer of an arrival folder, or of a path sent by hand, names no library, since its files land in others. ' +
          '**`activity`** is a small state the same for every client, so it carries it whole: `{ "tasks": [...] }`, the shape of `GET /api/activity`. It is sent when the list changes and right after `ready`; a finished task leaves it by an `activity` the server sends by itself, so a client keeps no timer. ' +
          '**Limits:** `progress`, `activity` and `logs` are sent at most twice a second, the scopes gathered meanwhile added up (one that names nothing makes the whole of them mean everything), ' +
          'and the last state of a burst is always sent; `tmdb` every few seconds at most. A comment line every 20 seconds keeps the connection open. At most 64 streams at once (503 `events.too-many`). ' +
          'The browser reconnects by itself, after which a client refetches what it shows.',
        response: {
          200: { type: 'string', description: 'text/event-stream' },
          503: { description: '`events.too-many` while 64 streams are open' },
        },
      },
    },
    (request, reply) => {
      if (open.size >= MAX_STREAMS) {
        // The web asks again later on its own (see `Stream`).
        throw new ApiError(503, 'events.too-many');
      }
      void reply.hijack();
      const { raw } = reply;
      raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        // nginx buffers responses by default, which would hold every event back.
        'x-accel-buffering': 'no',
      });
      raw.write('retry: 3000\nevent: ready\ndata: {}\n\n');

      const send = (topic: EventTopic, data?: unknown): void => {
        raw.write(`event: ${topic}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
      };
      for (const [topic, data] of bus.opened()) {
        send(topic, data);
      }
      const unsubscribe = bus.subscribe(send);
      const timer = setInterval(() => raw.write(': keep-alive\n\n'), heartbeatMs);
      const close = (): void => {
        clearInterval(timer);
        unsubscribe();
        open.delete(close);
        if (!raw.writableEnded) {
          raw.end();
        }
      };
      open.add(close);
      request.raw.on('close', close);
    },
  );

  // An open stream would keep the server from closing: the caller ends them in a `preClose` hook
  // (`onClose` only runs once the connections are gone).
  return () => {
    for (const close of [...open]) {
      close();
    }
  };
}
