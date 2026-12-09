/** What an event says it is about (the server's `EventScope`); no field at all means everything. */
interface Scope {
  readonly libraryIds?: readonly string[];
  readonly jobIds?: readonly string[];
  readonly entryIds?: readonly string[];
}

/** What a view shows: the library, job or entry whose changes it follows. */
export interface Interest {
  readonly libraryId?: string;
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
  const { libraryIds, jobIds, entryIds } = scope;
  if (!libraryIds && !jobIds && !entryIds) {
    return true;
  }
  return (
    (mine.libraryId !== undefined && (libraryIds?.includes(mine.libraryId) ?? false)) ||
    (mine.jobId !== undefined && (jobIds?.includes(mine.jobId) ?? false)) ||
    (mine.entryId !== undefined && (entryIds?.includes(mine.entryId) ?? false))
  );
}
