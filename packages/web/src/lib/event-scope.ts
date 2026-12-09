/** What an event says it is about (the server's `EventScope`); no field at all means everything. */
interface Scope {
  readonly libraryIds?: readonly string[];
  readonly folderIds?: readonly string[];
  readonly jobIds?: readonly string[];
  readonly entryIds?: readonly string[];
}

/** What a view shows: the library, job or entry whose changes it follows. */
export interface Interest {
  readonly libraryId?: string;
  /** An arrival folder. */
  readonly folderId?: string;
  readonly jobId?: string;
  readonly entryId?: string;
}

/**
 * Whether an event is worth a read for a view. An event that names nothing concerns everything
 * (an emitter that does not know its scope says so by saying nothing); one that names something
 * concerns only the views that show one of the things it names.
 */
export function concerns(data: unknown, mine: Interest): boolean {
  const scope = (typeof data === 'object' && data !== null ? data : {}) as Scope;
  const { libraryIds, folderIds, jobIds, entryIds } = scope;
  if (!libraryIds && !folderIds && !jobIds && !entryIds) {
    return true;
  }
  return (
    (mine.libraryId !== undefined && (libraryIds?.includes(mine.libraryId) ?? false)) ||
    (mine.folderId !== undefined && (folderIds?.includes(mine.folderId) ?? false)) ||
    (mine.jobId !== undefined && (jobIds?.includes(mine.jobId) ?? false)) ||
    (mine.entryId !== undefined && (entryIds?.includes(mine.entryId) ?? false))
  );
}

/**
 * Whether an event can change what waits in Arrivals: one that names no scope, or an arrival
 * folder. A scan of a library organized in place names that library alone, and its files never
 * wait in Arrivals (what it sets aside there is told by an event of its own).
 */
export function affectsArrivals(data: unknown): boolean {
  const scope = (typeof data === 'object' && data !== null ? data : {}) as Scope;
  const { libraryIds, folderIds, jobIds, entryIds } = scope;
  return (!libraryIds && !folderIds && !jobIds && !entryIds) || folderIds !== undefined;
}
