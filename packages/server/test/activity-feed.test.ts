import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Activity, DONE_KEPT_MS, type ActivityTask } from '../src/activity.js';
import { ActivityFeed, type FeedClock } from '../src/activity-feed.js';
import { EventBus } from '../src/events.js';

const task = (id: string, status: ActivityTask['status'] = 'running'): ActivityTask => ({
  id,
  kind: 'test',
  code: 'test',
  params: {},
  status,
  done: null,
  total: null,
  current: null,
  href: null,
  error: null,
});

function setup() {
  let tasks: ActivityTask[] = [];
  const clock: FeedClock = {
    now: () => Date.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => {
      clearTimeout(timer as ReturnType<typeof setTimeout>);
    },
  };
  const activity = new Activity([{ list: () => tasks }], () => Date.now());
  const bus = new EventBus();
  const sent: ActivityTask[][] = [];
  bus.subscribe((topic, data) => {
    if (topic === 'activity') {
      sent.push((data as { tasks: ActivityTask[] }).tasks);
    }
  });
  const feed = new ActivityFeed(activity, bus, clock);
  return {
    bus,
    sent,
    feed,
    set: (next: ActivityTask[]) => {
      tasks = next;
    },
  };
}

describe('ActivityFeed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the list when it changes, and nothing when two events leave it as it was', async () => {
    const { bus, sent, set } = setup();
    set([task('a')]);
    bus.emit('progress');
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    bus.emit('progress');
    bus.emit('jobs');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(1);
  });

  it('sends at most twice a second, and always the last state of a burst', async () => {
    const { bus, sent, set } = setup();
    for (let index = 0; index < 20; index++) {
      set([{ ...task('a'), done: index }]);
      bus.emit('progress');
      await vi.advanceTimersByTimeAsync(20);
    }
    await vi.advanceTimersByTimeAsync(600);
    expect(sent.length).toBeLessThanOrEqual(3);
    expect(sent.at(-1)?.[0]?.done).toBe(19);
  });

  it('sends a finished task leaving the list with no other event', async () => {
    const { bus, sent, set } = setup();
    set([task('a')]);
    bus.emit('progress');
    set([task('a', 'done')]);
    await vi.advanceTimersByTimeAsync(600);
    bus.emit('jobs');
    expect(sent.at(-1)?.map(({ status }) => status)).toEqual(['done']);
    // Nobody tells the feed that 15 seconds went by: it looks by itself.
    set([]);
    await vi.advanceTimersByTimeAsync(DONE_KEPT_MS + 1000);
    expect(sent.at(-1)).toEqual([]);
  });

  it('tells a client that opens the current list right after ready', () => {
    const { bus, set } = setup();
    set([task('a')]);
    expect(bus.opened()).toEqual([['activity', { tasks: [task('a')] }]]);
  });
});
