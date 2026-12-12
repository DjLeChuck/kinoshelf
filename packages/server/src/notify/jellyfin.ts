import {
  foldTitle,
  pickCollection,
  type CollectionImage,
  type CollectionImageServer,
  type CollectionImageType,
  type CollectionTarget,
  type FoundCollection,
} from './collection-images.js';
import type { DeliveryResult } from './delivery.js';
import type { HttpRequest } from './formats.js';
import { isInside, mapPath, type PathMapping } from './paths.js';
import {
  MAX_PARTIAL_SCANS,
  type Logger,
  type RefreshReport,
  type RefreshTarget,
  type Send,
} from './plex.js';

export interface JellyfinOptions {
  readonly url: string;
  readonly apiKey: string;
  readonly paths?: readonly PathMapping[] | undefined;
}

export interface JellyfinLibrary {
  readonly name: string;
  /** `movies`, `tvshows`, `music`…; `null` for a library of mixed content. */
  readonly type: string | null;
  readonly locations: readonly string[];
}

const LIBRARIES_TTL_MS = 10 * 60_000;
/** Short: a collection Jellyfin has just made must be found by the send that follows its scan. */
const BOX_SETS_TTL_MS = 10_000;

const JELLYFIN_TYPE = { movie: 'movies', series: 'tvshows' } as const;

/** The libraries of `GET /Library/VirtualFolders`, with their folders. */
export function parseLibraries(json: string): JellyfinLibrary[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.map((item: unknown) => {
    const folder = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    const locations = Array.isArray(folder.Locations) ? (folder.Locations as unknown[]) : [];
    return {
      name: typeof folder.Name === 'string' ? folder.Name : '',
      type: typeof folder.CollectionType === 'string' ? folder.CollectionType : null,
      locations: locations.filter((location): location is string => typeof location === 'string'),
    };
  });
}

/** The `Items` of a Jellyfin answer: their id and name. */
export function parseItems(json: string): { id: string; name: string }[] {
  const parsed: unknown = JSON.parse(json);
  const items = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as {
    Items?: unknown;
  };
  return (Array.isArray(items.Items) ? (items.Items as unknown[]) : []).flatMap((item) => {
    const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    return typeof entry.Id === 'string' && typeof entry.Name === 'string'
      ? [{ id: entry.Id, name: entry.Name }]
      : [];
  });
}

/**
 * Tells Jellyfin which paths were created (`POST /Library/Media/Updated`), which is lighter than a
 * full scan; past a few folders one `POST /Library/Refresh` is cheaper. The key goes in the
 * `Authorization` header: the older `X-Emby-Token` and `api_key` forms are deprecated.
 *
 * Jellyfin answers success for any path, even one that is in no library, so a wrong path mapping
 * would go unnoticed. Each path is therefore checked against the libraries first (of the right
 * type, a movie going to a movie library), and reported when none holds it.
 */
export class JellyfinClient implements CollectionImageServer {
  readonly kind = 'jellyfin';
  private libraries: { at: number; list: JellyfinLibrary[] } | undefined;
  private boxSets: { at: number; list: { id: string; name: string }[] } | undefined;

  constructor(
    private readonly options: JellyfinOptions,
    private readonly send: Send,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** Used by the test endpoint: can Jellyfin be reached, and does it accept the key? */
  check(): Promise<DeliveryResult> {
    return this.send(this.request('GET', '/Library/VirtualFolders'));
  }

  /**
   * A collection is a `BoxSet`, which Jellyfin keeps in a library of its own rather than in the
   * movie library. They are listed once and kept a few seconds (`SearchTerm` is a fuzzy search
   * across the whole server, slow, and a send asks for dozens of collections): the name is then
   * compared here, and two of the same name are told apart by their movies.
   */
  async find(target: CollectionTarget): Promise<FoundCollection> {
    const listed = await this.listBoxSets();
    if ('error' in listed) {
      return { status: 'error', error: listed.error };
    }
    const name = foldTitle(target.name);
    const named = listed.list.filter((item) => foldTitle(item.name) === name);
    if (named.length === 0) {
      this.log.info(
        `Jellyfin: no box set named "${target.name}" (the server has ${String(listed.list.length)})`,
      );
      return { status: 'missing' };
    }
    const candidates = await Promise.all(
      named.map(async ({ id }) => {
        if (named.length === 1) {
          return { id, titles: [] as string[] };
        }
        const children = await this.send(
          this.request('GET', `/Items?${new URLSearchParams({ ParentId: id }).toString()}`),
        );
        return {
          id,
          titles: children.text === undefined ? [] : parseItems(children.text).map((i) => i.name),
        };
      }),
    );
    const id = pickCollection(candidates, target.titles);
    return id === undefined ? { status: 'missing' } : { status: 'found', id };
  }

  /**
   * Jellyfin takes the image as base64 text with the image's own `Content-Type`. A backdrop is
   * *added* to the ones there, so the first one is deleted beforehand: the new one takes its place.
   * A later "replace all images" refresh of the collection's metadata fetches Jellyfin's own again
   * and drops this one: Kinoshelf does not see it, the image is sent again by hand.
   */
  async upload(
    id: string,
    type: CollectionImageType,
    image: CollectionImage,
  ): Promise<DeliveryResult> {
    if (type === 'fanart') {
      // Nothing to delete is an answer too: only the upload's counts.
      await this.send(this.request('DELETE', `/Items/${encodeURIComponent(id)}/Images/Backdrop/0`));
    }
    return this.send({
      upload: true,
      ...this.request(
        'POST',
        `/Items/${encodeURIComponent(id)}/Images/${type === 'poster' ? 'Primary' : 'Backdrop'}`,
        Buffer.from(image.bytes).toString('base64'),
      ),
      headers: {
        Authorization: `MediaBrowser Token="${this.options.apiKey}"`,
        'content-type': image.mime,
      },
    });
  }

  async refresh(targets: readonly RefreshTarget[]): Promise<RefreshReport> {
    const report = { refreshed: 0, skipped: [] as string[], failed: [] as string[] };
    const libraries = await this.listLibraries();
    const paths: string[] = [];
    for (const target of targets) {
      const path = mapPath(target.path, this.options.paths);
      if (path === undefined) {
        this.log.warn(`Jellyfin: no path mapping covers ${target.path}`);
        report.skipped.push(target.path);
      } else if (libraries && !holds(libraries, path, target.kind)) {
        this.log.warn(`Jellyfin: no ${JELLYFIN_TYPE[target.kind]} library holds ${path}`);
        report.skipped.push(target.path);
      } else {
        paths.push(path);
      }
    }
    if (paths.length === 0) {
      return report;
    }

    const whole = paths.length > MAX_PARTIAL_SCANS;
    const result = await this.send(
      whole
        ? this.request('POST', '/Library/Refresh')
        : this.request(
            'POST',
            '/Library/Media/Updated',
            JSON.stringify({ Updates: paths.map((Path) => ({ Path, UpdateType: 'Created' })) }),
          ),
    );
    if (result.ok) {
      report.refreshed = whole ? 1 : paths.length;
    } else {
      report.failed.push(...paths);
      this.libraries = undefined; // the libraries may have changed
      this.log.warn(`Jellyfin: refresh failed (${result.error ?? result.status})`);
    }
    return report;
  }

  private async listBoxSets(): Promise<
    { list: { id: string; name: string }[] } | { error: string }
  > {
    if (this.boxSets && this.now() - this.boxSets.at < BOX_SETS_TTL_MS) {
      return this.boxSets;
    }
    // Only `Id` and `Name` are read: no image, no user data, so a long list stays small.
    const query = new URLSearchParams({
      IncludeItemTypes: 'BoxSet',
      Recursive: 'true',
      EnableImages: 'false',
      EnableUserData: 'false',
    });
    const result = await this.send(this.request('GET', `/Items?${query.toString()}`));
    if (!result.ok || result.text === undefined) {
      return { error: result.error ?? `HTTP ${String(result.status)}` };
    }
    this.boxSets = { at: this.now(), list: parseItems(result.text) };
    return this.boxSets;
  }

  /** `undefined` when they cannot be listed: the paths are then sent unchecked. */
  private async listLibraries(): Promise<JellyfinLibrary[] | undefined> {
    if (this.libraries && this.now() - this.libraries.at < LIBRARIES_TTL_MS) {
      return this.libraries.list;
    }
    const result = await this.send(this.request('GET', '/Library/VirtualFolders'));
    if (!result.ok || result.text === undefined) {
      this.log.warn(
        `Jellyfin: could not list the libraries, paths are sent unchecked (${result.error ?? result.status})`,
      );
      return undefined;
    }
    this.libraries = { at: this.now(), list: parseLibraries(result.text) };
    return this.libraries.list;
  }

  private request(method: HttpRequest['method'], path: string, body?: string): HttpRequest {
    return {
      method,
      url: `${this.options.url.replace(/\/+$/, '')}${path}`,
      headers: {
        Authorization: `MediaBrowser Token="${this.options.apiKey}"`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body }),
    };
  }
}

/** A library of the right type holds the path; one of mixed content takes anything. */
function holds(
  libraries: readonly JellyfinLibrary[],
  path: string,
  kind: RefreshTarget['kind'],
): boolean {
  return libraries.some(
    (library) =>
      (library.type === null || library.type === JELLYFIN_TYPE[kind]) &&
      library.locations.some((location) => isInside(path, location)),
  );
}
