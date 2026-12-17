import { describe, expect, it } from 'vitest';
import { compareForReplacement, type ReplaceCriterion } from '../src/planning/replacement.js';

const resolution: ReplaceCriterion = { by: 'resolution' };
const larger: ReplaceCriterion = { by: 'size', prefer: 'larger' };

describe('compareForReplacement', () => {
  it('lets the first criterion that tells two files apart decide', () => {
    const small4k = { resolution: '2160p', size: 1 };
    const big1080 = { resolution: '1080p', size: 9 };
    expect(compareForReplacement(small4k, big1080, [resolution, larger])).toBe('better');
    expect(compareForReplacement(small4k, big1080, [larger, resolution])).toBe('worse');
  });

  it('goes to the next criterion on a tie, and leaves a tie on all of them to a human', () => {
    const one = { resolution: '4K', size: 2 };
    const other = { resolution: '2160p', size: 1 };
    expect(compareForReplacement(one, other, [resolution, larger])).toBe('better');
    expect(compareForReplacement(one, one, [resolution, larger])).toBe('undecided');
    expect(compareForReplacement(one, other, [])).toBe('undecided');
  });

  it('does not let a lesser criterion decide when a greater one cannot be read', () => {
    expect(
      compareForReplacement({ size: 9 }, { resolution: '720p', size: 1 }, [resolution, larger]),
    ).toBe('undecided');
  });

  it('ranks dynamic ranges with SDR last', () => {
    const hdr: ReplaceCriterion[] = [{ by: 'hdr' }];
    expect(compareForReplacement({ hdr: 'hlg' }, { hdr: null }, hdr)).toBe('better');
    expect(compareForReplacement({ hdr: 'hdr10' }, { hdr: 'dolby-vision' }, hdr)).toBe('worse');
    expect(compareForReplacement({ hdr: null }, {}, hdr)).toBe('undecided');
  });

  it('prefers one codec over any other and a smaller file when asked', () => {
    const hevc: ReplaceCriterion[] = [{ by: 'codec', prefer: 'hevc' }];
    expect(compareForReplacement({ codec: 'hevc' }, { codec: 'av1' }, hevc)).toBe('better');
    expect(compareForReplacement({ codec: 'h264' }, { codec: 'av1' }, hevc)).toBe('undecided');
    const smaller: ReplaceCriterion[] = [{ by: 'size', prefer: 'smaller' }];
    expect(compareForReplacement({ size: 1 }, { size: 2 }, smaller)).toBe('better');
  });
});
