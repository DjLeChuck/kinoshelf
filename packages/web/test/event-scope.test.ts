import { describe, expect, it } from 'vitest';
import { concerns } from '../src/lib/event-scope.js';

describe('concerns', () => {
  it('reads an event that names nothing as being about everything', () => {
    expect(concerns({}, { libraryId: 'a' })).toBe(true);
    expect(concerns(undefined, { libraryId: 'a' })).toBe(true);
    expect(concerns({ tasks: [] }, { jobId: 'j' })).toBe(true);
  });

  it('concerns a view only when it names what the view shows', () => {
    const scope = { libraryIds: ['a'], jobIds: ['j1'] };
    expect(concerns(scope, { libraryId: 'a' })).toBe(true);
    expect(concerns(scope, { jobId: 'j1' })).toBe(true);
    expect(concerns(scope, { libraryId: 'b' })).toBe(false);
    expect(concerns(scope, { libraryId: 'b', jobId: 'j2' })).toBe(false);
    expect(concerns(scope, {})).toBe(false);
  });
});
