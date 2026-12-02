import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@kinoshelf/core';
import type { LibraryItem, LibraryItemStore } from '../src/library-items.js';
import { SeriesFiles, type SeriesFilesStore } from '../src/series-files.js';
import { makeDir } from './harness.js';

const setup = async () => {
  const root = await makeDir();
  const show = join(root, 'Foundation (2021)');
  await mkdir(join(show, 'Season 01'), { recursive: true });
  const video = join(show, 'Season 01', 'Foundation (2021) - s01e01.mkv');
  await writeFile(video, 'x');
  const item = {
    libraryId: 'shows',
    path: video,
    kind: 'series',
    tmdbId: 93740,
    season: 1,
    state: 'ok',
  } as unknown as LibraryItem;
  const config = {
    libraries: [{ id: 'shows', name: 'Shows', source: root, type: 'series' }],
  } as unknown as Config;
  const replace = vi.fn();
  const onError = vi.fn();
  const files = new SeriesFiles({
    config: () => config,
    items: { all: () => [item] } as unknown as LibraryItemStore,
    store: { replace } as unknown as SeriesFilesStore,
    onError,
  });
  return { show, replace, onError, files };
};

describe('SeriesFiles', () => {
  it('says a file is missing when the disk says it is not there', async () => {
    const { files, replace, onError } = await setup();
    await files.refresh('shows');
    expect(onError).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledOnce();
    const rows = replace.mock.calls[0]?.[1] as { season: number | null; files: { nfo: unknown } }[];
    expect(rows.find((row) => row.season === null)?.files.nfo).toBe(false);
  });

  // A folder that cannot be read says nothing about what is in it (a share failing looks alike).
  it.skipIf(process.getuid?.() === 0)(
    'keeps the rows it had when the disk errors instead of saying the files are missing',
    async () => {
      const { show, files, replace } = await setup();
      await chmod(show, 0o000);
      try {
        await expect(files.refresh('shows')).rejects.toThrow();
        expect(replace).not.toHaveBeenCalled();
      } finally {
        await chmod(show, 0o755);
      }
    },
  );
});
