import { chmod, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_FILE, openConfigDatabase } from '../src/index.js';
import { cleanup, makeDir } from './workspace.js';

afterEach(cleanup);

describe('openConfigDatabase', () => {
  it('opens the shared file in WAL mode, synced at checkpoints, patient with the other process', async () => {
    const dir = join(await makeDir(), 'config');
    const database = await openConfigDatabase(dir);
    try {
      expect(database.name).toBe(join(dir, DATABASE_FILE));
      expect(database.pragma('journal_mode', { simple: true })).toBe('wal');
      // 1 is NORMAL (2 would be FULL, the default).
      expect(database.pragma('synchronous', { simple: true })).toBe(1);
      expect(database.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      database.close();
    }
  });

  const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

  it('keeps the database, its WAL files and a new config folder to the owner', async () => {
    const dir = join(await makeDir(), 'config');
    const database = await openConfigDatabase(dir);
    try {
      database.exec('CREATE TABLE t (a)');
      const path = join(dir, DATABASE_FILE);
      expect(await modeOf(dir)).toBe(0o700);
      expect(await modeOf(path)).toBe(0o600);
      expect(await modeOf(`${path}-wal`)).toBe(0o600);
      expect(await modeOf(`${path}-shm`)).toBe(0o600);
    } finally {
      database.close();
    }
  });

  it('closes the file an earlier version left readable, and leaves an existing folder as it is', async () => {
    const dir = await makeDir();
    await chmod(dir, 0o755);
    const path = join(dir, DATABASE_FILE);
    await writeFile(path, '', { mode: 0o644 });
    await chmod(path, 0o644);
    (await openConfigDatabase(dir)).close();
    expect(await modeOf(path)).toBe(0o600);
    expect(await modeOf(dir)).toBe(0o755);
  });
});
