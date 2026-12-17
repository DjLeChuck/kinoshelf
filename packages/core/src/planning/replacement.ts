/**
 * Whether a file that arrives should take the place of the one a library holds, by the criteria
 * the owner listed for that library, the first that tells them apart deciding.
 */

/** Strongest first: what the `hdr` criterion ranks by; SDR comes after them all. */
export const HDR_RANKING = ['dolby-vision', 'hdr10-plus', 'hdr10', 'hlg'] as const;

/** Video codecs a library may prefer, as ffprobe names them. */
export const PREFERABLE_CODECS = ['av1', 'hevc', 'h264'] as const;
export type PreferableCodec = (typeof PREFERABLE_CODECS)[number];

export type ReplaceCriterion =
  | { readonly by: 'resolution' }
  | { readonly by: 'hdr' }
  /** The preferred codec beats any other; two others tell nothing apart. */
  | { readonly by: 'codec'; readonly prefer: PreferableCodec }
  | { readonly by: 'size'; readonly prefer: 'larger' | 'smaller' };

/** What the criteria read of a file; an absent field could not be read. */
export interface ReplaceTraits {
  /** `2160p`, `1080i`, `4K`. */
  readonly resolution?: string;
  /** `null` is SDR, which is known. */
  readonly hdr?: string | null;
  readonly codec?: string;
  readonly size?: number;
}

/**
 * - `better`: the arrival takes the place.
 * - `worse`: the file in the library is kept.
 * - `undecided`: every criterion ties, or one that had to decide could not be read. Both `worse`
 *   and `undecided` are a human's to settle.
 */
export type ReplaceVerdict = 'better' | 'worse' | 'undecided';

const linesOf = (resolution: string | undefined): number | undefined => {
  if (resolution === undefined) {
    return undefined;
  }
  if (/^(4k|uhd)$/i.test(resolution)) {
    return 2160;
  }
  const lines = /^(\d{3,4})[pi]$/i.exec(resolution)?.[1];
  return lines === undefined ? undefined : Number(lines);
};

const hdrRank = (hdr: string | null | undefined): number | undefined => {
  if (hdr === undefined) {
    return undefined;
  }
  if (hdr === null) {
    return 0;
  }
  const index = (HDR_RANKING as readonly string[]).indexOf(hdr);
  return index === -1 ? undefined : HDR_RANKING.length - index;
};

/** What a criterion scores a file, higher being better; `undefined` when it cannot be read. */
const scoreOf = (criterion: ReplaceCriterion, traits: ReplaceTraits): number | undefined => {
  switch (criterion.by) {
    case 'resolution':
      return linesOf(traits.resolution);
    case 'hdr':
      return hdrRank(traits.hdr);
    case 'codec':
      return traits.codec === undefined ? undefined : traits.codec === criterion.prefer ? 1 : 0;
    case 'size':
      return traits.size === undefined
        ? undefined
        : criterion.prefer === 'larger'
          ? traits.size
          : -traits.size;
  }
};

export function compareForReplacement(
  arrival: ReplaceTraits,
  existing: ReplaceTraits,
  criteria: readonly ReplaceCriterion[],
): ReplaceVerdict {
  for (const criterion of criteria) {
    const mine = scoreOf(criterion, arrival);
    const theirs = scoreOf(criterion, existing);
    // A criterion that cannot be judged stops here: going on would let a lesser one decide what
    // this one might have refused.
    if (mine === undefined || theirs === undefined) {
      return 'undecided';
    }
    if (mine !== theirs) {
      return mine > theirs ? 'better' : 'worse';
    }
  }
  return 'undecided';
}
