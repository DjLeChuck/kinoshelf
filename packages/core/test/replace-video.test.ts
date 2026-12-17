import { lstat, readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildProfile,
  createPlan,
  executePlan,
  MemoryJournal,
  REPLACED_DIRECTORY,
  undoBatch,
} from '../src/index.js';
import { movie } from './fake-provider.js';
import { cleanup, counter, makeDir, parsedMovie, put } from './workspace.js';

afterEach(cleanup);

const profile = buildProfile({ naming: 'no-id', metadata: 'none' });
const dune = movie(438631, 'Dune', 2021);

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

async function setup(keep: boolean) {
  const src = await makeDir();
  const root = await makeDir();
  const folder = join(root, 'Dune (2021)');
  const old = await put(join(folder, 'Dune (2021).mkv'), 'old-video');
  const subtitle = await put(join(folder, 'Dune (2021).en.srt'), 'old-subtitle');
  const other = await put(join(folder, 'Dune (2021).Extended.mkv'), 'another-video');
  const theirs = await put(join(folder, 'Dune (2021).Extended.en.srt'), 'another-subtitle');
  const source = await put(join(src, 'Dune.2021.mkv'), 'the-new-video');
  const { size, mtimeMs } = await stat(old);
  const keptIn = keep ? join(root, REPLACED_DIRECTORY) : null;
  const plan = await createPlan(
    [
      {
        parsed: parsedMovie(source),
        candidate: dune,
        replacing: { path: old, size, mtimeMs, keptIn },
      },
    ],
    { profile, destinationRoot: root, mode: 'move', newId: counter('p') },
  );
  const journal = new MemoryJournal();
  const backupDir = await makeDir();
  const run = () => executePlan(plan, { journal, backupDir, batchId: 'b', newId: counter('x') });
  return { root, folder, old, subtitle, other, theirs, source, plan, journal, run };
}

describe('replacing a video', () => {
  it('puts the old video aside in its library, takes its place, and undoes it', async () => {
    const h = await setup(true);
    expect(h.plan.items[0]?.replaces?.sidecars).toEqual([h.subtitle]);
    await h.run();
    expect(await readFile(h.old, 'utf8')).toBe('the-new-video');
    expect(await exists(h.subtitle)).toBe(false);
    expect(await readFile(h.theirs, 'utf8')).toBe('another-subtitle');
    const kept = (await readdir(join(h.root, REPLACED_DIRECTORY))).filter(
      (n) => !n.startsWith('.'),
    );
    expect(await readFile(join(h.root, REPLACED_DIRECTORY, '.plexignore'), 'utf8')).toBe('*\n');
    expect(await readdir(join(h.root, REPLACED_DIRECTORY))).toEqual(
      expect.arrayContaining(['.ignore', '.plexignore', '.nomedia']),
    );
    expect(kept).toHaveLength(1);
    expect(h.journal.batches()[0]?.type).toBe('transfer');

    await undoBatch(h.journal, 'b');
    expect(await readFile(h.old, 'utf8')).toBe('old-video');
    expect(await readFile(h.subtitle, 'utf8')).toBe('old-subtitle');
    expect(await readFile(h.source, 'utf8')).toBe('the-new-video');
  });

  it('deletes the old video when it is not kept, and an undo says it cannot bring it back', async () => {
    const h = await setup(false);
    await h.run();
    expect(await readFile(h.old, 'utf8')).toBe('the-new-video');
    expect(await exists(join(h.root, REPLACED_DIRECTORY))).toBe(false);
    expect((await readdir(h.folder)).filter((n) => n.startsWith('.'))).toEqual([]);

    const undone = await undoBatch(h.journal, 'b');
    expect(undone?.entries.map((e) => e.error?.code)).toContain('undo.replaced-deleted');
    expect(await exists(h.old)).toBe(false);
    expect(await readFile(h.subtitle, 'utf8')).toBe('old-subtitle');
  });

  it.each([true, false])(
    'leaves a video that changed since it was judged (kept: %s)',
    async (keep) => {
      const h = await setup(keep);
      await writeFile(h.old, 'edited since the plan');
      const result = await h.run();
      expect(result.items[0]?.results[0]?.error?.code).toBe('replace.changed');
      expect(await readFile(h.old, 'utf8')).toBe('edited since the plan');
      expect(await exists(h.source)).toBe(true);
      expect(await exists(h.subtitle)).toBe(true);
    },
  );

  it('moves nothing aside when the arrival is gone', async () => {
    const h = await setup(false);
    const { rm } = await import('node:fs/promises');
    await rm(h.source);
    await h.run();
    expect(await readFile(h.old, 'utf8')).toBe('old-video');
    expect(h.journal.hasBatches()).toBe(false);
  });
});
