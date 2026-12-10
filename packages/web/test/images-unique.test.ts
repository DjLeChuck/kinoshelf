import { describe, expect, it } from 'vitest';
import { uniqueBy } from '../src/lib/images.js';

describe('uniqueBy', () => {
  it('keeps the first of each key, in order', () => {
    const items = [
      { path: '/a.jpg', language: 'fr' },
      { path: '/b.jpg', language: 'en' },
      { path: '/a.jpg', language: 'en' },
    ];
    expect(uniqueBy(items, (one) => one.path)).toEqual([items[0], items[1]]);
  });

  it('leaves a list with no repeat as it is', () => {
    expect(uniqueBy(['a', 'b'], (one) => one)).toEqual(['a', 'b']);
  });
});
