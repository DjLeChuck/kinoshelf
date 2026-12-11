import type { SendOutcome } from './collection-screen.js';
import type { CollectionResult } from './collections.js';
import { failureOf, type MatchFailure } from './matches.js';

/** The latest send of a library's collection images: how far it got, what each collection came to. */
export interface SendTask {
  /** What the task does: sends the images, or first chooses TMDB's for the collections with none. */
  readonly purpose: 'send' | 'adopt';
  status: 'running' | 'done' | 'failed';
  /** Collections settled out of those to send. */
  done: number;
  total: number;
  current: string | null;
  outcomes: SendOutcome[];
  error: MatchFailure | null;
}

/**
 * The sends in flight and the last one of each library, in memory like an undo's. Reaching two
 * media servers for every collection of a library takes a while, so a request only starts it and
 * the page follows the `progress` event. One at a time per library: two would upload the same images twice.
 */
export class SendTasks {
  private readonly tasks = new Map<string, SendTask>();
  /** Background looks for collections a server lacked: no task for the page, but a send is not started beside one. */
  private readonly quietRuns = new Set<string>();

  constructor(private readonly announce: () => void) {}

  of(libraryId: string): SendTask | undefined {
    return this.tasks.get(libraryId);
  }

  /** The latest send of every library, by library id. */
  all(): [string, SendTask][] {
    return [...this.tasks];
  }

  isRunning(libraryId: string): boolean {
    return this.tasks.get(libraryId)?.status === 'running' || this.quietRuns.has(libraryId);
  }

  /** Runs `work` unseen by the page: the result of the owner's last send stays what the page reads. */
  quiet(libraryId: string, work: () => Promise<unknown>, failed: (error: unknown) => void): void {
    this.quietRuns.add(libraryId);
    void work()
      .catch(failed)
      .finally(() => {
        this.quietRuns.delete(libraryId);
        this.announce();
      });
  }

  start(
    libraryId: string,
    work: (
      onProgress: (done: number, total: number, current: string) => void,
    ) => Promise<SendOutcome[]>,
    purpose: SendTask['purpose'] = 'send',
  ): SendTask {
    const task: SendTask = {
      purpose,
      status: 'running',
      done: 0,
      total: 0,
      current: null,
      outcomes: [],
      error: null,
    };
    this.tasks.set(libraryId, task);
    this.announce();
    void work((done, total, current) => {
      Object.assign(task, { done, total, current: current || null });
      this.announce();
    })
      .then((outcomes) => {
        task.outcomes = outcomes;
        task.status = 'done';
      })
      .catch((error: unknown) => {
        task.error = failureOf(error);
        task.status = 'failed';
      })
      .finally(() => {
        task.current = null;
        this.announce();
      });
    return task;
  }
}

/** What a change of collection came to: the NFO counted, and for a rename the key under its new name. */
export type WriteResult = CollectionResult & { readonly key?: string };

/** The latest change of collection of a library (a choice for movies, or a rename): how far it got. */
export interface WriteTask {
  readonly purpose: 'set' | 'rename';
  status: 'running' | 'done' | 'failed';
  /** Steps done out of `total`: each movie is read, then its NFO written. */
  done: number;
  total: number;
  current: string | null;
  result: WriteResult | null;
  error: MatchFailure | null;
}

/**
 * Changing the collection of movies reads each from the provider and writes each NFO again, so a
 * request only starts it and the page follows the `progress` event. One at a time per library, in
 * memory like a send's.
 */
export class WriteTasks {
  private readonly tasks = new Map<string, WriteTask>();

  constructor(private readonly announce: (libraryId: string) => void) {}

  of(libraryId: string): WriteTask | undefined {
    return this.tasks.get(libraryId);
  }

  all(): [string, WriteTask][] {
    return [...this.tasks];
  }

  isRunning(libraryId: string): boolean {
    return this.tasks.get(libraryId)?.status === 'running';
  }

  anyRunning(): boolean {
    return [...this.tasks.values()].some(({ status }) => status === 'running');
  }

  start(
    libraryId: string,
    purpose: WriteTask['purpose'],
    work: (
      onProgress: (done: number, total: number, current: string) => void,
    ) => Promise<WriteResult>,
    ended: (task: WriteTask) => void = () => undefined,
  ): WriteTask {
    const task: WriteTask = {
      purpose,
      status: 'running',
      done: 0,
      total: 0,
      current: null,
      result: null,
      error: null,
    };
    this.tasks.set(libraryId, task);
    this.announce(libraryId);
    void work((done, total, current) => {
      Object.assign(task, { done, total, current: current || null });
      this.announce(libraryId);
    })
      .then((result) => {
        task.result = result;
        task.status = 'done';
      })
      .catch((error: unknown) => {
        task.error = failureOf(error);
        task.status = 'failed';
      })
      .finally(() => {
        task.current = null;
        this.announce(libraryId);
        ended(task);
      });
    return task;
  }
}
