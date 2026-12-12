import { createTranslator } from '@kinoshelf/i18n';
import { describe, expect, it } from 'vitest';
import { regenerateSummary, type RegenerateResult } from './nfo-regenerate.js';

const t = createTranslator('en');
const none: RegenerateResult = {
  works: 3,
  dryRun: false,
  rewritten: 0,
  unchanged: 0,
  kept: 0,
  missing: 0,
  unknown: 0,
  batchId: null,
};

describe('regenerateSummary', () => {
  it('says what was done, and what a check would do', () => {
    expect(regenerateSummary({ ...none, rewritten: 2, unchanged: 5, kept: 1 }, t)).toBe(
      '2 NFO rewritten · 5 already up to date · 1 left as it is',
    );
    expect(regenerateSummary({ ...none, dryRun: true, rewritten: 1 }, t)).toBe(
      '1 NFO would be rewritten',
    );
  });

  it('says so when there is nothing to tell', () => {
    expect(regenerateSummary(none, t)).toMatch(/Nothing/);
  });

  it('counts the works TMDB no longer knows', () => {
    expect(regenerateSummary({ ...none, unknown: 2 }, t)).toBe('2 works unknown to TMDB');
  });
});
