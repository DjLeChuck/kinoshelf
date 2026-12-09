import { describe, expect, it } from 'vitest';
import { affectsArrivals, concerns } from '../src/lib/event-scope.js';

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

describe('arrival folders', () => {
  it('are named apart from the libraries, and concern the view of that folder only', () => {
    const scope = { jobIds: ['j'], folderIds: ['downloads'] };
    expect(concerns(scope, { folderId: 'downloads' })).toBe(true);
    expect(concerns(scope, { folderId: 'other' })).toBe(false);
    // A library of the same name is not the folder.
    expect(concerns(scope, { libraryId: 'downloads' })).toBe(false);
  });

  it('can change what waits in Arrivals only when they name no scope or a folder', () => {
    expect(affectsArrivals({})).toBe(true);
    expect(affectsArrivals(undefined)).toBe(true);
    expect(affectsArrivals({ jobIds: ['j'], folderIds: ['downloads'] })).toBe(true);
    // A scan of a library organized in place: its files never wait in Arrivals.
    expect(affectsArrivals({ jobIds: ['j'], libraryIds: ['films'] })).toBe(false);
    expect(affectsArrivals({ entryIds: ['e'] })).toBe(false);
  });
});
