import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refetchGate } from '../src/lib/refetch-gate.js';

/** A read that ends when the test says so. */
function slowRead(): { read: () => Promise<void>; calls: () => number; end: () => Promise<void> } {
  let calls = 0;
  let release: (() => void) | undefined;
  return {
    read: () => {
      calls += 1;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    calls: () => calls,
    end: async () => {
      release?.();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe('refetchGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads twice in all for ten events during a slow read', async () => {
    const slow = slowRead();
    const gate = refetchGate(slow.read, 150);
    gate.now();
    for (let index = 0; index < 10; index++) {
      gate.trigger();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(slow.calls()).toBe(1);

    await slow.end();
    await vi.advanceTimersByTimeAsync(150);
    expect(slow.calls()).toBe(2);
    await slow.end();
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow.calls()).toBe(2);
  });

  it('counts a burst of events as one read', async () => {
    const read = vi.fn(() => Promise.resolve());
    const gate = refetchGate(read, 150);
    gate.trigger();
    gate.trigger();
    gate.trigger();
    await vi.advanceTimersByTimeAsync(150);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps reading after a read failed', async () => {
    const read = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(undefined);
    const gate = refetchGate(read, 150);
    gate.now();
    await vi.advanceTimersByTimeAsync(0);
    gate.trigger();
    await vi.advanceTimersByTimeAsync(150);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('cancels what was planned, and the read owed behind the one under way', async () => {
    const slow = slowRead();
    const gate = refetchGate(slow.read, 150);
    gate.now();
    gate.trigger();
    gate.cancel();
    await slow.end();
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow.calls()).toBe(1);

    const read = vi.fn(() => Promise.resolve());
    const other = refetchGate(read, 150);
    other.trigger();
    other.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).not.toHaveBeenCalled();
  });
});
