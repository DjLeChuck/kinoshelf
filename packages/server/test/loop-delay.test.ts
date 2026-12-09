import { describe, expect, it } from 'vitest';
import { LoopMonitor, type PhaseDelay } from '../src/loop-delay.js';

const hold = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Busy on purpose: this is what holds the loop.
  }
};
const turn = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('LoopMonitor', () => {
  it('attributes a held loop to the phase that held it, and reports once at the end', async () => {
    const reports: { job: string; phases: readonly PhaseDelay[] }[] = [];
    const monitor = new LoopMonitor((job, phases) => reports.push({ job, phases }));
    monitor.begin('j', 'read');
    await turn(40);
    hold(150);
    await turn(40);
    monitor.enter('j', 'plan');
    // The same phase twice is one; another job's call is ignored.
    monitor.enter('j', 'plan');
    monitor.enter('other', 'x');
    await turn(60);
    monitor.end('other');
    expect(reports).toHaveLength(0);
    monitor.end('j');
    expect(reports).toHaveLength(1);
    const [read, plan] = reports[0]?.phases ?? [];
    expect(read?.phase).toBe('read');
    expect(read?.maxMs).toBeGreaterThan(100);
    expect(plan?.phase).toBe('plan');
    expect(plan?.maxMs).toBeLessThan(60);
    expect(monitor.current).toBeUndefined();
  });

  it('counts a phase in which no timer ever fired as held for all of it', () => {
    const reports: (readonly PhaseDelay[])[] = [];
    const monitor = new LoopMonitor((_job, phases) => reports.push(phases));
    monitor.begin('j', 'identify');
    hold(80);
    monitor.end('j');
    expect(reports[0]?.[0]).toMatchObject({ phase: 'identify' });
    expect(reports[0]?.[0]?.maxMs).toBeGreaterThanOrEqual(70);
  });

  it('starts over when another job begins before the first one ended', () => {
    const jobs: string[] = [];
    const monitor = new LoopMonitor((job) => jobs.push(job));
    monitor.begin('a', 'read');
    monitor.begin('b', 'read');
    expect(jobs).toEqual(['a']);
    expect(monitor.current).toBe('b');
    monitor.end();
    expect(jobs).toEqual(['a', 'b']);
  });
});
