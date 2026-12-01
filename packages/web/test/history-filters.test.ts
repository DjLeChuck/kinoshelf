import { describe, expect, it } from 'vitest';
import type { Activity } from '../src/lib/history.js';
import {
  activeFilters,
  contentParts,
  dayKey,
  dayOf,
  filtersFromQuery,
  filtersToParams,
  groupByDay,
  historyQuery,
} from '../src/lib/history-filters.js';

const line = (id: string, at: string): Activity => ({
  id,
  kind: 'batch',
  at,
  status: 'done',
  path: null,
  operations: 1,
  failed: 0,
  modes: [],
  error: null,
  routine: false,
  type: 'transfer',
  content: null,
});

const none = filtersFromQuery(new URLSearchParams());

describe('history filters in the address', () => {
  it('reads what it knows and drops the rest', () => {
    const filters = filtersFromQuery(
      new URLSearchParams('type=nfo&status=undone&from=2026-11-01&to=2026-02-31&all=true'),
    );
    expect(filters).toEqual({
      type: 'nfo',
      status: 'undone',
      from: '2026-11-01',
      to: undefined,
      all: true,
    });
    expect(filtersFromQuery(new URLSearchParams('type=nope&status=running'))).toEqual(none);
    expect(none.all).toBe(false);
  });

  it('only accepts a real day', () => {
    expect(dayOf('2026-11-30')).toBe('2026-11-30');
    expect(dayOf('2026-11-31')).toBeUndefined();
    expect(dayOf('1/11/2026')).toBeUndefined();
    expect(dayOf(null)).toBeUndefined();
  });

  it('writes a change as parameters, a default being no parameter', () => {
    expect(filtersToParams({ type: undefined, all: false })).toEqual({
      type: undefined,
      all: undefined,
    });
    expect(filtersToParams({ status: 'failed', all: true })).toEqual({
      status: 'failed',
      all: 'true',
    });
    expect(filtersToParams({})).toEqual({});
  });

  it('counts the filters that narrow, not the view of the analyses', () => {
    expect(activeFilters({ ...none, all: true })).toBe(0);
    expect(activeFilters({ ...none, type: 'tidy', from: '2026-11-01' })).toBe(2);
  });
});

describe('historyQuery', () => {
  it('asks only for what is set', () => {
    expect(historyQuery(none, 50, 0)).toBe('limit=50&offset=0&all=false');
  });

  it('turns the days into the instants of the local midnights, the last day included', () => {
    const params = new URLSearchParams(
      historyQuery(
        { ...none, type: 'tidy', status: 'done', from: '2026-11-01', to: '2026-11-30' },
        20,
        40,
      ),
    );
    expect(params.get('type')).toBe('tidy');
    expect(params.get('status')).toBe('done');
    expect(params.get('offset')).toBe('40');
    expect(params.get('since')).toBe(new Date(2026, 10, 1).toISOString());
    expect(params.get('until')).toBe(new Date(2026, 11, 1).toISOString());
  });
});

describe('groupByDay', () => {
  it('groups consecutive lines of one local day', () => {
    const noon = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();
    const groups = groupByDay([
      line('a', noon(3, 18)),
      line('b', noon(3, 9)),
      line('c', noon(1, 12)),
    ]);
    expect(groups.map((group) => [group.day, group.lines.map((l) => l.id)])).toEqual([
      ['2026-11-03', ['a', 'b']],
      ['2026-11-01', ['c']],
    ]);
    expect(groupByDay([])).toEqual([]);
  });

  it('reads the day in the local zone, not in UTC', () => {
    const late = new Date(2026, 10, 3, 23, 59);
    expect(dayKey(late.toISOString())).toBe('2026-11-03');
    expect(dayKey('not a date')).toBe('not a date');
  });
});

describe('contentParts', () => {
  it('lists what a batch holds, in a fixed order', () => {
    expect(contentParts({ transfers: 0, nfo: 3, images: 2, removed: 0 })).toEqual([
      { key: 'nfo', count: 3 },
      { key: 'images', count: 2 },
    ]);
    expect(contentParts(null)).toEqual([]);
  });
});
