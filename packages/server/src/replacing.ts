import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  compareForReplacement,
  REPLACED_DIRECTORY,
  type LibraryConfig,
  type ReplaceTraits,
  type Replacement,
} from '@kinoshelf/core';
import type { Entry } from './entries.js';
import { resolutionOfItem, type LibraryItem } from './library-items.js';
import type { Prober, Probe } from './probe.js';

/** What the planner is told of the file an arrival takes the place of. */
export type Replacing = Omit<Replacement, 'sidecars'>;

/** Whether a library's file holds exactly the episodes of the arrival (a movie: always). */
const sameCoverage = (entry: Entry, item: LibraryItem): boolean => {
  if (entry.parsed.kind !== 'episode') {
    return true;
  }
  const { episodes } = entry.parsed;
  return (
    item.episode === Math.min(...episodes) &&
    (item.episodeEnd ?? item.episode) === Math.max(...episodes)
  );
};

const traitsOf = (
  probe: Probe | undefined,
  size: number,
  named: string | undefined,
): ReplaceTraits => {
  const read = probe && !probe.unreadable ? probe : undefined;
  const resolution = read?.picture ?? named;
  return {
    size,
    ...(resolution !== undefined && { resolution }),
    ...(read && { hdr: read.hdr }),
    ...(read?.video != null && { codec: read.video }),
  };
};

export interface ReplacingInput {
  readonly entry: Entry;
  readonly library: LibraryConfig;
  /** The library's files of the work (of the episodes, for a show), as its last scan saw them. */
  readonly files: readonly LibraryItem[];
  readonly prober: Prober;
}

/**
 * The file of `library` that `entry` takes the place of, or `undefined`: the library replaces
 * nothing, holds no single file of exactly this work, or the arrival is not better by its criteria.
 */
export async function replacingFor({
  entry,
  library,
  files,
  prober,
}: ReplacingInput): Promise<Replacing | undefined> {
  const rules = library.replace;
  const [existing, ...others] = files;
  // One file against one file: with versions, which one should go is the owner's to say.
  if (!rules || !existing || others.length > 0 || !sameCoverage(entry, existing)) {
    return undefined;
  }
  const [there, arrival] = await Promise.all([
    stat(existing.path).catch(() => undefined),
    stat(entry.path).catch(() => undefined),
  ]);
  if (!there || !arrival || existing.path === entry.path) {
    return undefined;
  }
  if ((there.dev === arrival.dev && there.ino === arrival.ino) || there.size === arrival.size) {
    return undefined;
  }
  const probe = (
    path: string,
    info: { size: number; mtimeMs: number },
  ): Promise<Probe | undefined> =>
    // Without ffprobe the criteria it feeds cannot be read, and leave the file to a human.
    prober(path, info).catch(() => undefined);
  const [mine, theirs] = await Promise.all([
    probe(entry.path, arrival),
    probe(existing.path, there),
  ]);
  const verdict = compareForReplacement(
    traitsOf(mine, arrival.size, entry.parsed.screenSize),
    traitsOf(theirs, there.size, resolutionOfItem(existing) ?? undefined),
    rules.criteria,
  );
  return verdict === 'better'
    ? {
        path: existing.path,
        size: there.size,
        mtimeMs: there.mtimeMs,
        keptIn: rules.keep === false ? null : join(library.source, REPLACED_DIRECTORY),
      }
    : undefined;
}
