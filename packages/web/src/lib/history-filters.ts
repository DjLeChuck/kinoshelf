import type { Locale } from '@kinoshelf/i18n';
import { oneOf } from './routes.js';
import type { Activity, BatchContent, BatchType } from './history.js';

export const HISTORY_TYPES: readonly BatchType[] = [
  'transfer',
  'metadata',
  'nfo',
  'images',
  'tidy',
];
/** The states a line can be told apart by; a waiting or running one passes, and is never a filter. */
export const HISTORY_STATUSES = ['done', 'undone', 'failed'] as const;
export type HistoryStatus = (typeof HISTORY_STATUSES)[number];

/** The filters of the History, as they live in the address (`?type=&status=&from=&to=&all=`). */
export interface HistoryFilters {
  readonly type: BatchType | undefined;
  readonly status: HistoryStatus | undefined;
  /** A calendar day (`2026-11-01`), in the browser's time zone. */
  readonly from: string | undefined;
  readonly to: string | undefined;
  /** The analyses that moved nothing, which the default view hides. */
  readonly all: boolean;
}

/** A real calendar day, not just a string shaped like one (`2026-02-31`). */
export function dayOf(value: string | null | undefined): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) {
    return undefined;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? (value ?? undefined)
    : undefined;
}

export function filtersFromQuery(query: URLSearchParams): HistoryFilters {
  return {
    type: oneOf(query.get('type'), HISTORY_TYPES),
    status: oneOf(query.get('status'), HISTORY_STATUSES),
    from: dayOf(query.get('from')),
    to: dayOf(query.get('to')),
    all: query.get('all') === 'true',
  };
}

/** What to set in the address for a change of filter; a default leaves the address as it was. */
export function filtersToParams(
  change: Partial<HistoryFilters>,
): Record<string, string | undefined> {
  return {
    ...('type' in change && { type: change.type }),
    ...('status' in change && { status: change.status }),
    ...('from' in change && { from: change.from }),
    ...('to' in change && { to: change.to }),
    ...('all' in change && { all: change.all ? 'true' : undefined }),
  };
}

/** How many filters narrow the list; the analyses shown are a view, not a narrowing. */
export const activeFilters = (filters: HistoryFilters): number =>
  [filters.type, filters.status, filters.from, filters.to].filter((value) => value !== undefined)
    .length;

/** The instant a local day starts, as the API reads it. */
function startOfDay(day: string, shift = 0): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date + shift).toISOString();
}

/**
 * The query of `GET /api/history`. The days are the browser's, so the period starts at the local
 * midnight of `from` and ends at the one after `to` (the end day is part of the period).
 */
export function historyQuery(filters: HistoryFilters, limit: number, offset: number): string {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    all: String(filters.all),
  });
  if (filters.type !== undefined) {
    params.set('type', filters.type);
  }
  if (filters.status !== undefined) {
    params.set('status', filters.status);
  }
  if (filters.from !== undefined) {
    params.set('since', startOfDay(filters.from));
  }
  if (filters.to !== undefined) {
    params.set('until', startOfDay(filters.to, 1));
  }
  return params.toString();
}

/** The local calendar day of an instant (`2026-11-01`); a value that is not a date is its own day. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface DayGroup {
  readonly day: string;
  readonly lines: readonly Activity[];
}

/** Consecutive lines of one local day, in the order given (the API's: newest first). */
export function groupByDay(lines: readonly Activity[]): DayGroup[] {
  const groups: { day: string; lines: Activity[] }[] = [];
  for (const line of lines) {
    const day = dayKey(line.at);
    const last = groups[groups.length - 1];
    if (last?.day === day) {
      last.lines.push(line);
    } else {
      groups.push({ day, lines: [line] });
    }
  }
  return groups;
}

/** A day written in full in the language of the UI. */
export function formatLocalDay(day: string, locale: Locale): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const value = new Date(year, month - 1, date);
  return Number.isNaN(value.getTime())
    ? day
    : new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(value);
}

/** The time of day of an instant, for a line under its day's header. */
export function formatTime(iso: string, locale: Locale): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date);
}

const CONTENT_ORDER = ['transfers', 'nfo', 'images', 'removed'] as const;

/** What a batch holds, in a fixed order and without the sorts it has none of. */
export const contentParts = (
  content: BatchContent | null,
): readonly { readonly key: (typeof CONTENT_ORDER)[number]; readonly count: number }[] =>
  content === null
    ? []
    : CONTENT_ORDER.map((key) => ({ key, count: content[key] })).filter(({ count }) => count > 0);
