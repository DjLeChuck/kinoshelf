import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A signal with no scope means "everything": every page reloads. Forgetting the scope costs
// nothing visible, so nothing would ever fail: this test makes the choice explicit. A new emitter
// of a list topic names what it concerns (`events.emitIn(scope, …)`); when it truly cannot, it is
// added below with the reason, which is what a reviewer reads.

const LIST_TOPICS = ['jobs', 'arrivals', 'history', 'progress'];

/** `file|call`: how many times it may appear, and why it cannot name a scope. */
const UNSCOPED: Record<string, { count: number; why: string }> = {
  "routes.ts|events.emit('jobs')": {
    count: 2,
    why: 'a job of a path sent by hand (no library), and the transfer of a plan, whose files land in libraries nobody can name',
  },
  "routes.ts|events.emit('arrivals')": {
    count: 2,
    why: 'setting aside many files, or those already present in a library: they span several arrival folders',
  },
  "routes.ts|events.emit('history', 'arrivals')": {
    count: 1,
    why: 'an undo takes files back to wherever the batch had put them',
  },
  "app.ts|events.emit('arrivals')": {
    count: 1,
    why: 'the comparison of the waiting arrivals set some aside: they belong to any folder or to none',
  },
  "maintenance-routes.ts|deps.events.emit('history')": {
    count: 1,
    why: 'forgetting the hidden analyses concerns no library',
  },
};

const src = join(import.meta.dirname, '..', 'src');

/** Every `….emit(…)` of a list topic in the server's sources, keyed as `UNSCOPED` is. */
function unscopedCalls(): Map<string, number> {
  const found = new Map<string, number>();
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file === 'events.ts') {
      continue;
    }
    const text = readFileSync(join(src, file), 'utf8');
    for (const match of text.matchAll(/\b((?:\w+\.)*events\.emit)\(([^)]*)\)/g)) {
      const args = (match[2] ?? '').replace(/\s+/g, ' ').trim();
      if (LIST_TOPICS.some((topic) => args.includes(`'${topic}'`))) {
        const key = `${file}|${match[1] ?? ''}(${args})`;
        found.set(key, (found.get(key) ?? 0) + 1);
      }
    }
  }
  return found;
}

describe('events with no scope', () => {
  it('are the ones that cannot name what they concern, each said and justified', () => {
    const found = unscopedCalls();
    const expected = new Map(Object.entries(UNSCOPED).map(([key, { count }]) => [key, count]));
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(expected));
  });
});
