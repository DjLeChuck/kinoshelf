import { DOOMED_SUFFIX, REPLACED_DIRECTORY } from '../types/plan.js';
import type {
  BatchFilter,
  BatchType,
  FileIdentity,
  Journal,
  JournalBatch,
  JournalEntry,
  MadeFile,
} from '../types/journal.js';

/** Journal kept in memory: for tests and throw-away runs. */
/** A video that made way for a better one: its batch is a transfer, not a tidy-up. */
const isReplacedVideo = (entry: JournalEntry): boolean =>
  entry.kind === 'removed' &&
  (entry.backup.includes(REPLACED_DIRECTORY) || entry.backup.endsWith(DOOMED_SUFFIX));

export class MemoryJournal implements Journal {
  private readonly entries: { entry: JournalEntry; undone: boolean }[] = [];

  record(entry: JournalEntry): void {
    this.entries.push({ entry, undone: false });
  }

  lastBatchId(): string | null {
    return this.entries.findLast((e) => !e.undone)?.entry.batchId ?? null;
  }

  isUndone(batchId: string): boolean {
    const batch = this.entries.filter((e) => e.entry.batchId === batchId);
    return batch.length > 0 && batch.every((e) => e.undone);
  }

  entriesOf(batchId: string): readonly JournalEntry[] {
    return this.entries.filter((e) => e.entry.batchId === batchId).map((e) => e.entry);
  }

  markUndone(batchId: string, entryIds?: readonly string[]): void {
    for (const stored of this.entries) {
      if (stored.entry.batchId === batchId && (!entryIds || entryIds.includes(stored.entry.id))) {
        stored.undone = true;
      }
    }
  }

  undoneEntryIds(batchId: string): ReadonlySet<string> {
    return new Set(
      this.entries.filter((e) => e.entry.batchId === batchId && e.undone).map((e) => e.entry.id),
    );
  }

  madeFileIdentity(path: string): FileIdentity | undefined {
    return this.entries.findLast(
      (e) =>
        !e.undone &&
        e.entry.kind !== 'transfer' &&
        e.entry.kind !== 'removed' &&
        e.entry.destination === path,
    )?.entry.identity;
  }

  madeFilesUnder(root: string): readonly MadeFile[] {
    const prefix = root.endsWith('/') ? root : `${root}/`;
    const latest = new Map<string, FileIdentity | undefined>();
    for (const { entry, undone } of this.entries) {
      if (
        !undone &&
        (entry.kind === 'generated' || entry.kind === 'downloaded' || entry.kind === 'replaced') &&
        entry.destination.startsWith(prefix)
      ) {
        latest.set(entry.destination, entry.identity);
      }
    }
    const files: MadeFile[] = [];
    for (const [path, identity] of latest) {
      if (identity) {
        files.push({ path, identity });
      }
    }
    return files;
  }

  madeFileSource(path: string): string | undefined {
    return this.entries.findLast(
      (e) =>
        !e.undone &&
        (e.entry.kind === 'downloaded' || e.entry.kind === 'replaced') &&
        e.entry.destination === path,
    )?.entry.source;
  }

  hasBatches(): boolean {
    return this.batches().length > 0;
  }

  countBatches(filter?: BatchFilter): number {
    return this.batches(undefined, filter).length;
  }

  batches(limit?: number, filter?: BatchFilter): readonly JournalBatch[] {
    const byBatch = new Map<string, { entry: JournalEntry; undone: boolean; index: number }[]>();
    this.entries.forEach((stored, index) => {
      const { batchId } = stored.entry;
      byBatch.set(batchId, [...(byBatch.get(batchId) ?? []), { ...stored, index }]);
    });
    // Most recent first, by when a batch started, then by its latest operation (as the SQLite
    // journal does).
    const latest = (stored: { index: number }[]): number => stored[stored.length - 1]?.index ?? 0;
    const started = (stored: { entry: JournalEntry }[]): string => stored[0]?.entry.at ?? '';
    return [...byBatch.entries()]
      .sort(([, a], [, b]) => started(b).localeCompare(started(a)) || latest(b) - latest(a))
      .map(([batchId, stored]): JournalBatch => {
        const entries = stored.map((s) => s.entry);
        const isNfo = (e: JournalEntry): boolean => e.destination.toLowerCase().endsWith('.nfo');
        const count = (keep: (e: JournalEntry) => boolean): number => entries.filter(keep).length;
        const replaced = count((e) => e.kind === 'replaced');
        const type: BatchType =
          count(isReplacedVideo) > 0
            ? 'transfer'
            : count((e) => e.kind === 'removed') > 0
              ? 'tidy'
              : count((e) => e.kind === 'transfer') > 0
                ? 'transfer'
                : count((e) => e.kind === 'replaced' && isNfo(e)) > 0
                  ? 'nfo'
                  : replaced > 0
                    ? 'images'
                    : 'metadata';
        return {
          batchId,
          at: stored[0]?.entry.at ?? '',
          operations: stored.length,
          modes: [
            ...new Set(stored.flatMap((s) => (s.entry.kind === 'transfer' ? [s.entry.mode] : []))),
          ],
          undone: stored.every((s) => s.undone),
          type,
          content: {
            transfers: count((e) => e.kind === 'transfer'),
            nfo: count((e) => e.kind === 'generated' || (e.kind === 'replaced' && isNfo(e))),
            images: count((e) => e.kind === 'downloaded' || (e.kind === 'replaced' && !isNfo(e))),
            removed: count((e) => e.kind === 'removed'),
          },
        };
      })
      .filter(
        (batch) =>
          (filter?.type === undefined || batch.type === filter.type) &&
          (filter?.undone === undefined || batch.undone === filter.undone) &&
          (filter?.since === undefined || batch.at >= filter.since) &&
          (filter?.until === undefined || batch.at < filter.until),
      )
      .slice(0, limit);
  }

  batch(batchId: string): JournalBatch | undefined {
    return this.batches().find((batch) => batch.batchId === batchId);
  }
}
