import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryJournal, tidyMetadataFiles, undoBatch } from '../src/index.js';
import { cleanup, makeDir, put } from './workspace.js';

afterEach(cleanup);

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** A library holding Dune with the NFO and the poster Kinoshelf journaled, and a NFO of another tool. */
async function setup() {
  const root = await makeDir();
  const journal = new MemoryJournal();
  const backupDir = join(await makeDir(), 'replaced');
  const folder = join(root, 'Dune (2021)');
  await put(join(folder, 'Dune (2021).mkv'), 'video');
  const made: Record<string, string> = {};
  for (const [name, kind] of [
    ['movie.nfo', 'generated'],
    ['poster.jpg', 'downloaded'],
  ] as const) {
    const path = join(folder, name);
    await put(path, name);
    const { size, mtimeMs } = await stat(path);
    journal.record({
      id: randomUUID(),
      batchId: 'written',
      kind,
      source: kind === 'downloaded' ? 'https://image.example/p.jpg' : '',
      destination: path,
      createdDirectories: [],
      at: new Date().toISOString(),
      identity: { size, mtimeMs },
    });
    made[name] = path;
  }
  await put(join(folder, 'Dune (2021).nfo'), 'another tool');
  return { root, journal, backupDir, folder, made };
}

describe('tidyMetadataFiles', () => {
  it('takes aside what Kinoshelf wrote, nothing else, and undo brings it back', async () => {
    const s = await setup();
    const { batchId, files } = await tidyMetadataFiles(s.root, {
      journal: s.journal,
      backupDir: s.backupDir,
      dryRun: false,
    });

    expect(files.map((f) => [f.status, f.path.slice(s.folder.length + 1)])).toEqual([
      ['removed', 'movie.nfo'],
      ['removed', 'poster.jpg'],
    ]);
    expect(await exists(s.made['movie.nfo'] ?? '')).toBe(false);
    expect(await exists(join(s.folder, 'Dune (2021).nfo'))).toBe(true);
    expect(await exists(join(s.folder, 'Dune (2021).mkv'))).toBe(true);

    await undoBatch(s.journal, batchId ?? '');
    expect(await readFile(s.made['movie.nfo'] ?? '', 'utf8')).toBe('movie.nfo');
  });

  it('only reports on a dry run', async () => {
    const s = await setup();
    const { batchId, files } = await tidyMetadataFiles(s.root, {
      journal: s.journal,
      backupDir: s.backupDir,
      dryRun: true,
    });
    expect(batchId).toBeNull();
    expect(files.map((f) => f.status)).toEqual(['would-remove', 'would-remove']);
    expect(await exists(s.made['poster.jpg'] ?? '')).toBe(true);
  });

  it('keeps a file edited since and says so', async () => {
    const s = await setup();
    await writeFile(s.made['movie.nfo'] ?? '', 'edited by hand, longer');
    await utimes(s.made['poster.jpg'] ?? '', new Date(0), new Date(0));

    const { files } = await tidyMetadataFiles(s.root, {
      journal: s.journal,
      backupDir: s.backupDir,
      dryRun: false,
    });

    expect(files.map((f) => [f.status, f.reason])).toEqual([
      ['skipped', 'changed'],
      ['skipped', 'changed'],
    ]);
    expect(await exists(s.made['movie.nfo'] ?? '')).toBe(true);
  });

  it('reports a file that is gone, and ignores what is outside the root', async () => {
    const s = await setup();
    await writeFile(join(s.folder, 'x'), '');
    const other = await makeDir();
    const { files } = await tidyMetadataFiles(other, {
      journal: s.journal,
      backupDir: s.backupDir,
      dryRun: false,
    });
    expect(files).toEqual([]);

    await (await import('node:fs/promises')).rm(s.made['movie.nfo'] ?? '');
    const again = await tidyMetadataFiles(s.root, {
      journal: s.journal,
      backupDir: s.backupDir,
      dryRun: true,
    });
    expect(again.files.map((f) => [f.status, f.reason])).toEqual([
      ['skipped', 'gone'],
      ['would-remove', undefined],
    ]);
  });
});
