import type { Database } from '@kinoshelf/core';
import type { CacheEntry, HttpCache } from './cache.js';

const FLUSH_AT = 200;
const FLUSH_AFTER_MS = 1000;

/**
 * Cache stored in the caller's SQLite database (the single file in `/config`).
 * The table is created on demand: it is disposable data, so it needs no migration history.
 */
export class SqliteHttpCache implements HttpCache {
  /**
   * Answers waiting to be written. A commit is an `fsync` and the driver is synchronous, so one
   * write per answer held the whole server for as long as the disk took to acknowledge each one
   * while a scan fetched thousands (the pages stopped answering). The cache is disposable: an
   * answer lost with the process is asked again, so they are written together, a moment later.
   */
  private readonly pending = new Map<string, { entry: CacheEntry; expiresAt: number }>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS tmdb_http_cache (
      key TEXT PRIMARY KEY NOT NULL,
      status INTEGER NOT NULL,
      body TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tmdb_http_cache_expires ON tmdb_http_cache (expires_at)`);
  }

  get(key: string, now: number): CacheEntry | undefined {
    const waiting = this.pending.get(key);
    if (waiting) {
      return waiting.expiresAt > now ? waiting.entry : undefined;
    }
    const row = this.db
      .prepare<[string], { status: number; body: string; expires_at: number }>(
        'SELECT status, body, expires_at FROM tmdb_http_cache WHERE key = ?',
      )
      .get(key);
    return row && row.expires_at > now ? { status: row.status, body: row.body } : undefined;
  }

  set(key: string, entry: CacheEntry, expiresAt: number): void {
    this.pending.set(key, { entry, expiresAt });
    if (this.pending.size >= FLUSH_AT) {
      this.flush();
    } else {
      this.timer ??= setTimeout(() => {
        this.flush();
      }, FLUSH_AFTER_MS).unref();
    }
  }

  /** Writes what waits, in one transaction. Called by the timer, and before anything reads the table whole. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.pending.size === 0) {
      return;
    }
    const rows = [...this.pending];
    this.pending.clear();
    try {
      const insert = this.db.prepare(
        `INSERT INTO tmdb_http_cache (key, status, body, expires_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET
           status = excluded.status, body = excluded.body, expires_at = excluded.expires_at`,
      );
      this.db.transaction(() => {
        for (const [key, { entry, expiresAt }] of rows) {
          insert.run(key, entry.status, entry.body, expiresAt);
        }
      })();
    } catch {
      // Disposable data (a closed database at exit, a full disk): the answers are asked again.
    }
  }

  /** Deletes expired rows; returns how many were removed. */
  prune(now: number): number {
    this.flush();
    return this.db.prepare('DELETE FROM tmdb_http_cache WHERE expires_at < ?').run(now).changes;
  }

  /** What the cache holds, expired answers included until the next prune. */
  stats(): { entries: number; bytes: number } {
    this.flush();
    const row = this.db
      .prepare<[], { entries: number; bytes: number }>(
        'SELECT COUNT(*) AS entries, COALESCE(SUM(LENGTH(body)), 0) AS bytes FROM tmdb_http_cache',
      )
      .get();
    return { entries: row?.entries ?? 0, bytes: row?.bytes ?? 0 };
  }

  /** Forgets every answer; returns how many were held. */
  clear(): number {
    this.flush();
    return this.db.prepare('DELETE FROM tmdb_http_cache').run().changes;
  }
}
