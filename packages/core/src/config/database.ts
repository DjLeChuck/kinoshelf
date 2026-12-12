import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { Database } from '../sqlite/database.js';
import { DATABASE_FILE, ensureConfigDirectory, restrictAccess } from './config.js';

/** How long a writer waits for the other process (CLI or server) before SQLITE_BUSY. */
const BUSY_TIMEOUT_MS = 5000;

/**
 * Opens the single SQLite file of the config directory, shared by the CLI, the server and the
 * TMDB cache. WAL lets readers go on while one process writes, and `synchronous = NORMAL` syncs
 * at checkpoints instead of on every commit: a scan of a large library makes tens of thousands
 * of small transactions, each a disk flush otherwise. In WAL mode NORMAL never corrupts the
 * file; a power cut may only lose the last commits.
 */
export async function openConfigDatabase(configDir: string): Promise<Database> {
  await ensureConfigDirectory(configDir);
  const path = join(configDir, DATABASE_FILE);
  const database = new Database(path);
  // The file first, so the `-wal` and `-shm` SQLite makes next take its rights; the ones a
  // previous version left are closed too.
  restrictAccess(path);
  tuned(database);
  restrictAccess(`${path}-wal`);
  restrictAccess(`${path}-shm`);
  return database;
}

/**
 * Opens the config directory's database **without writing anything**: no folder made, no file
 * created, no WAL mode, no migration. `undefined` when there is no database yet. In a folder that
 * cannot be written the database is read as a file at rest (`immutable`). It serves the
 * commands that only simulate, on a config folder that may be read-only; it throws when the file
 * cannot be read at all, and the caller decides what to do then.
 */
export async function openConfigDatabaseReadOnly(configDir: string): Promise<Database | undefined> {
  const path = join(configDir, DATABASE_FILE);
  try {
    await access(path, constants.R_OK);
  } catch {
    return undefined;
  }
  const reading = new Database(path, { readOnly: true });
  try {
    // A first read tells whether it works: a database in WAL mode needs its `-shm` file, which a
    // folder nobody can write cannot hold.
    reading.prepare('SELECT count(*) FROM sqlite_master').get();
    return reading;
  } catch {
    reading.close();
  }
  // Then the file as it is, with no `-wal` or `-shm`: only safe when nothing else writes it, which
  // a folder nobody can write suggests (a server writing through another mount could be missed).
  const uri = `file:${path.replace(/[%?#]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}?immutable=1`;
  return new Database(uri, { readOnly: true });
}

function tuned(database: Database): Database {
  database.pragma('journal_mode = WAL');
  database.pragma('synchronous = NORMAL');
  database.pragma(`busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
  return database;
}
