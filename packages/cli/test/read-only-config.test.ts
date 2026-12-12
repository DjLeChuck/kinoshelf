import { chmod, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, harness, makeDir, put } from './helpers.js';

afterEach(cleanup);

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** A source holding one film, and a destination to organize it into. */
async function library() {
  const src = await makeDir();
  const dest = await makeDir();
  await put(join(src, 'Casablanca.1942.mkv'), 'film');
  return { src, dest };
}

/** Runs `work` with the config folder unwritable, as on a read-only mount. */
async function readOnly(configDir: string, work: () => Promise<void>): Promise<void> {
  await chmod(configDir, 0o500);
  try {
    await work();
  } finally {
    await chmod(configDir, 0o700);
  }
}

describe('simulations on a config folder that cannot be written', () => {
  it('scan and process without --apply still work, say so, and create no database', async () => {
    const { src, dest } = await library();
    const h = await harness();
    await readOnly(h.configDir, async () => {
      expect(await h.cli('scan', src, '--dest', dest)).toBe(0);
      expect(h.out.join('\n')).toContain('Casablanca (1942)');
      expect(h.err.join('\n')).toContain('Nothing can be written in');
      h.out.length = 0;
      expect(await h.cli('process', src, '--dest', dest)).toBe(0);
      expect(h.out.join('\n')).toContain('Dry run');
    });
    expect(await exists(join(h.configDir, 'kinoshelf.sqlite'))).toBe(false);
  });

  it('keep using the database, and say nothing, when it can be opened', async () => {
    const { src, dest } = await library();
    const h = await harness();
    expect(await h.cli('scan', src, '--dest', dest)).toBe(0);
    expect(h.err.join('\n')).not.toContain('Nothing can be written');
    expect(await exists(join(h.configDir, 'kinoshelf.sqlite'))).toBe(true);
  });

  it('process --apply still fails on a config folder that cannot be written', async () => {
    const { src, dest } = await library();
    const h = await harness();
    await readOnly(h.configDir, async () => {
      expect(await h.cli('process', src, '--dest', dest, '--apply')).not.toBe(0);
    });
    expect(await exists(join(dest, 'Casablanca (1942) {tmdb-289}'))).toBe(false);
  });

  it('undo without --apply finds nothing to undo when there is no database', async () => {
    const h = await harness();
    await readOnly(h.configDir, async () => {
      expect(await h.cli('undo')).toBe(0);
      expect(h.out.join('\n')).toContain('Nothing to undo.');
    });
    expect(await exists(join(h.configDir, 'kinoshelf.sqlite'))).toBe(false);
  });

  it('undo without --apply reads the journal an earlier run left', async () => {
    const { src, dest } = await library();
    const h = await harness();
    expect(await h.cli('process', src, '--dest', dest, '--apply')).toBe(0);
    h.out.length = 0;
    await readOnly(h.configDir, async () => {
      expect(await h.cli('undo')).toBe(0);
    });
    const text = h.out.join('\n');
    expect(text).not.toContain('Nothing to undo.');
    expect(text).toContain('Casablanca');
  });
});
