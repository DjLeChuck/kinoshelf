import { basename, join } from 'node:path';
import type { MetadataProvider, SeriesDetails } from '@kinoshelf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { canNameVersion, ITEM_FILTERS, itemId, SHOW_FILTERS } from '../src/library-items.js';
import { cleanup, fakeProvider, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

interface Coverage {
  resolution: string | null;
  covered: number;
  total: number;
}

/** What the lists say of a work held in several versions. */
describe('a movie held in two versions', () => {
  const FOLDER = 'Dune (2021)';

  async function twoVersions(withNfo: boolean) {
    const root = await makeDir();
    const hd = await put(join(root, FOLDER, `${FOLDER} - 1080p.mkv`), 'hd');
    const uhd = await put(join(root, FOLDER, `${FOLDER} - 2160p.mkv`), 'the bigger one');
    if (withNfo) {
      await put(join(root, FOLDER, 'movie.nfo'), '<movie/>');
    }
    const h = await harness({
      config: {
        libraries: [
          {
            id: 'films',
            name: 'Films',
            source: root,
            type: 'movie',
            naming: 'no-id',
            metadata: 'nfo',
          },
        ],
      },
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    return { h, root, hd, uhd };
  }

  interface Page {
    total: number;
    counts: Record<string, number>;
    items: { versions: { id: string; resolution: string | null; nfo: boolean | null }[] }[];
  }
  const list = async (h: Awaited<ReturnType<typeof twoVersions>>['h'], query = '') =>
    (await h.request('GET', `/api/libraries/films/items${query}`)).json<Page>();

  it('is one entry, however many files, in the list and in every count', async () => {
    const { h } = await twoVersions(true);
    const page = await list(h);
    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.versions).toHaveLength(2);
    expect(page.counts).toMatchObject({ all: 1, 'multi-version': 1, 'missing-nfo': 0 });
    expect((await list(h, '?multi=true')).total).toBe(1);
  });

  it('shares one movie.nfo between its versions: there or not, for both', async () => {
    const { h } = await twoVersions(false);
    const page = await list(h);
    expect(page.items[0]?.versions.map(({ nfo }) => nfo)).toEqual([false, false]);
    // Counted as one movie lacking its NFO, not as two files.
    expect(page.counts['missing-nfo']).toBe(1);
    expect((await list(h, '?state=missing-nfo')).total).toBe(1);
  });

  it('names its one expected NFO on the page of an item, whatever the version asked', async () => {
    const { h, root, hd, uhd } = await twoVersions(true);
    for (const file of [hd, uhd]) {
      const detail = (
        await h.request('GET', `/api/libraries/films/items/${itemId(file)}/files`)
      ).json<{ versions: { resolution: string | null }[] }>();
      expect(detail.versions.map(({ resolution }) => resolution)).toEqual(['2160p', '1080p']);
      const presence = (
        await h.request('GET', `/api/libraries/films/items/${itemId(file)}/presence`)
      ).json<{ nfoFiles: { path: string; present: boolean }[] }>();
      expect(presence.nfoFiles).toEqual([{ path: join(root, FOLDER, 'movie.nfo'), present: true }]);
    }
  });

  it('says, on the page of an item only, which subtitle files lie beside each version', async () => {
    const { h, root, hd, uhd } = await twoVersions(true);
    await put(join(root, FOLDER, `${FOLDER} - 2160p.fr.srt`));
    await put(join(root, FOLDER, `${FOLDER} - 2160p.en.forced.srt`));
    await put(join(root, FOLDER, `${FOLDER} - 2160p.idx`));
    await put(join(root, FOLDER, `${FOLDER} - 2160p.Klingon.srt`));
    // A Subs folder is not beside the video: nothing took it yet.
    await put(join(root, FOLDER, 'Subs', 'German.srt'));

    const detail = (await h.request('GET', `/api/libraries/films/items/${itemId(hd)}/files`)).json<{
      versions: { id: string; subtitles: unknown[] }[];
    }>();
    const bySize = Object.fromEntries(detail.versions.map((v) => [v.id, v.subtitles]));
    expect(bySize[itemId(hd)]).toEqual([]);
    expect(bySize[itemId(uhd)]).toEqual([
      // In the order of the files' names; the `.idx` and `Klingon` files are one unknown language.
      { language: null, forced: false, sdh: false },
      { language: 'en', forced: true, sdh: false },
      { language: 'fr', forced: false, sdh: false },
    ]);
    // The list never reads the disk for it.
    const page = (await h.request('GET', '/api/libraries/films/items')).json<{
      items: { versions: Record<string, unknown>[] }[];
    }>();
    expect(page.items[0]?.versions.every((v) => !('subtitles' in v))).toBe(true);
  });

  it('gives each version what ffprobe read of its file', async () => {
    const { h } = await twoVersions(true);
    await h.app.probes.idle();
    const page = (await h.request('GET', '/api/libraries/films/items')).json<{
      items: { versions: { file: { video: string; hdr: string | null; size: number } | null }[] }[];
    }>();
    const files = page.items[0]?.versions.map(({ file }) => file);
    expect(files?.map((file) => file?.video)).toEqual(['h264', 'h264']);
    // Largest picture first: the 2160p file comes before the 1080p one.
    expect(files?.map((file) => file?.size)).toEqual(['the bigger one'.length, 'hd'.length]);
  });

  it('lists four versions from the largest picture down, not by file name', async () => {
    const root = await makeDir();
    // By name 1080p, 2160p, 480p, 720p: the order of the disk is not the order of the picture.
    for (const size of ['1080p', '2160p', '480p', '720p']) {
      await put(join(root, FOLDER, `${FOLDER} - ${size}.mkv`), size);
    }
    const h = await harness({
      config: {
        libraries: [{ id: 'films', name: 'Films', source: root, type: 'movie', naming: 'no-id' }],
      },
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    const sizes = ['2160p', '1080p', '720p', '480p'];
    const page = await list(h);
    expect(page.items[0]?.versions.map(({ resolution }) => resolution)).toEqual(sizes);
    const detail = (
      await h.request(
        'GET',
        `/api/libraries/films/items/${itemId(join(root, FOLDER, `${FOLDER} - 480p.mkv`))}/files`,
      )
    ).json<{ versions: { resolution: string | null }[] }>();
    expect(detail.versions.map(({ resolution }) => resolution)).toEqual(sizes);
  });

  it('is not multi-version with one file', async () => {
    const root = await makeDir();
    await put(join(root, FOLDER, `${FOLDER}.mkv`));
    const h = await harness({
      config: {
        libraries: [{ id: 'films', name: 'Films', source: root, type: 'movie', naming: 'no-id' }],
      },
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();
    expect((await list(h)).counts).toMatchObject({ all: 1, 'multi-version': 0 });
  });
});

/** A filter's badge and the list it opens must agree, whatever the mix of works and files. */
describe('the counts of a movie library', () => {
  it('equal the total of the list each filter opens', async () => {
    const root = await makeDir();
    await put(join(root, 'Dune (2021)', 'Dune (2021) - 1080p.mkv'), 'hd');
    await put(join(root, 'Dune (2021)', 'Dune (2021) - 2160p.mkv'), 'the bigger one');
    await put(join(root, 'Alien (1979)', 'Alien (1979).mkv'));
    await put(join(root, 'Alien (1979)', 'movie.nfo'), '<movie/>');
    await put(join(root, 'zzz-unknown.mkv'));
    const h = await harness({
      config: {
        libraries: [
          {
            id: 'films',
            name: 'Films',
            source: root,
            type: 'movie',
            naming: 'no-id',
            metadata: 'nfo',
          },
        ],
      },
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();

    const page = async (query: string) =>
      (await h.request('GET', `/api/libraries/films/items${query}`)).json<{
        total: number;
        counts: Record<string, number>;
      }>();
    const { counts } = await page('');
    for (const filter of ITEM_FILTERS) {
      const opens = filter === 'multi-version' ? '?multi=true' : `?state=${filter}`;
      expect(counts[filter], filter).toBe((await page(opens)).total);
    }
    expect(counts.all).toBe((await page('')).total);
    // The mix must exercise something, or the loop proves nothing.
    expect(counts['multi-version']).toBe(1);
  });
});

const SHOW = { provider: 'tmdb', id: 93740 };
const DETAILS: SeriesDetails = {
  kind: 'series',
  id: SHOW,
  title: 'Foundation',
  originalTitle: 'Foundation',
  genres: [],
  tags: [],
  studios: [],
  countries: [],
  cast: [],
  seasons: [{ season: 1 }],
};
const provider = (): MetadataProvider => ({
  ...fakeProvider,
  searchSeries: ({ title }) =>
    Promise.resolve(
      title.toLowerCase().startsWith('foundation')
        ? [
            {
              kind: 'series',
              id: SHOW,
              title: 'Foundation',
              originalTitle: 'Foundation',
              alternativeTitles: [],
              year: 2021,
            },
          ]
        : [],
    ),
  getSeason: (_id, season) =>
    Promise.resolve({
      season,
      episodes: [1, 2, 3].map((episode) => ({
        season,
        episode,
        title: `Episode ${String(episode)}`,
        airDate: '2021-09-24',
      })),
    }),
  getSeriesDetails: () => Promise.resolve(DETAILS),
});

interface ShowRow {
  tmdbId: number;
  episodes: number;
  versions: Coverage[];
  episodesLackingNfo: number;
  nameable: number;
}
interface ShowDetail {
  seasons: {
    season: number;
    versions: Coverage[];
    acknowledged: boolean;
    nfo: { expected: number; present: number };
    episodes: {
      episode: number;
      state: string;
      versions: { path: string; resolution: string | null }[];
      nfo: { expected: number; present: number };
    }[];
  }[];
}

/** Three episodes in 1080p, two of them also in 2160p: the third lacks its 4K. */
async function show(episodes: [number, string][], metadata: 'none' | 'nfo' = 'nfo') {
  const root = await makeDir();
  for (const [number, size] of episodes) {
    await put(join(root, `Foundation.S01E0${String(number)}.${size}.WEB-DL-GRP.mkv`), size);
  }
  const h = await harness({
    config: {
      libraries: [
        {
          id: 'shows',
          name: 'Shows',
          source: root,
          type: 'series',
          naming: 'no-id',
          metadata,
        },
      ],
    },
    createProvider: provider,
  });
  await h.request('POST', '/api/libraries/shows/scan');
  await h.app.jobs.idle();
  return Object.assign(h, { root });
}
type Harness = Awaited<ReturnType<typeof show>>;
const shows = async (h: Harness, query = '') =>
  (await h.request('GET', `/api/libraries/shows/shows${query}`)).json<{
    total: number;
    items: ShowRow[];
  }>();
const counts = async (h: Harness) =>
  (await h.request('GET', '/api/libraries/shows/items')).json<{ counts: Record<string, number> }>()
    .counts;

const FULL: [number, string][] = [
  [1, '1080p'],
  [2, '1080p'],
  [3, '1080p'],
  [1, '2160p'],
  [2, '2160p'],
];

describe('the counts of a series library', () => {
  it('equal the total of the tree each filter opens, shows counted once', async () => {
    const h = await show(FULL, 'nfo');
    const tally = await counts(h);
    // Those files belong to no show: their tabs list a "To validate" node, not shows.
    const looseFiles = ['review', 'unrecognized'];
    for (const filter of SHOW_FILTERS.filter((name) => !looseFiles.includes(name))) {
      expect(tally[filter], filter).toBe((await shows(h, `?state=${filter}`)).total);
    }
    expect(tally['missing-episodes'], 'missing-episodes').toBe(
      (await shows(h, '?missing=true')).total,
    );
    expect(tally['missing-show-files'], 'missing-show-files').toBe(
      (await shows(h, '?incomplete=true')).total,
    );
    expect(tally.all).toBe((await shows(h)).total);
    // One show, whatever its five files: the mix must exercise the versions filters.
    expect(tally.all).toBe(1);
    expect(tally['incomplete-versions']).toBe(1);
  });
});

describe('a series held in two versions', () => {
  it('counts the distinct episodes, and each version against them', async () => {
    const h = await show(FULL);
    const [row] = (await shows(h)).items;
    expect(row).toMatchObject({ episodes: 3 });
    expect(row?.versions).toEqual([
      { resolution: '2160p', covered: 2, total: 3, accepted: false },
      { resolution: '1080p', covered: 3, total: 3, accepted: true },
    ]);
  });

  it('lists an episode once, with a version per file and the NFO each wants', async () => {
    const h = await show(FULL);
    const detail = (await h.request('GET', '/api/libraries/shows/shows/93740')).json<ShowDetail>();
    const [season] = detail.seasons;
    expect(season?.episodes.map((e) => [e.episode, e.state])).toEqual([
      [1, 'present'],
      [2, 'present'],
      [3, 'present'],
    ]);
    expect(season?.episodes.map((e) => e.versions.map((v) => v.resolution))).toEqual([
      ['1080p', '2160p'],
      ['1080p', '2160p'],
      ['1080p'],
    ]);
    // One NFO per version: nothing is written yet.
    expect(season?.episodes.map((e) => e.nfo)).toEqual([
      { expected: 2, present: 0 },
      { expected: 2, present: 0 },
      { expected: 1, present: 0 },
    ]);
    expect(season?.nfo).toEqual({ expected: 5, present: 0 });
    // The season reads the coverage the list gives, version by version.
    expect(season?.versions).toEqual([
      { resolution: '2160p', covered: 2, total: 3, accepted: false },
      { resolution: '1080p', covered: 3, total: 3, accepted: false },
    ]);
  });

  it('lists a show short of one episode in a version under the filters', async () => {
    const h = await show(FULL);
    expect(await counts(h)).toMatchObject({ 'multi-version': 1, 'incomplete-versions': 1 });
    expect((await shows(h, '?state=incomplete-versions')).items.map((s) => s.tmdbId)).toEqual([
      93740,
    ]);
    expect((await shows(h, '?multi=true')).total).toBe(1);
  });

  it('is not incomplete once every version holds every episode', async () => {
    const h = await show([
      [1, '1080p'],
      [2, '1080p'],
      [1, '2160p'],
      [2, '2160p'],
    ]);
    expect(await counts(h)).toMatchObject({ 'multi-version': 1, 'incomplete-versions': 0 });
    expect((await shows(h, '?state=incomplete-versions')).total).toBe(0);
  });

  it('owes nothing for a season released in pieces, no episode having two pictures', async () => {
    const h = await show([
      [1, '1080p'],
      [2, '1080p'],
      [3, '2160p'],
    ]);
    expect(await counts(h)).toMatchObject({ 'multi-version': 0, 'incomplete-versions': 0 });
  });

  describe('accepted as it is', () => {
    const accepted = '/api/libraries/shows/shows/93740/seasons/1/versions/accepted';

    it('leaves the filter until a file of the season changes', async () => {
      const h = await show(FULL);
      expect((await h.request('PUT', accepted)).statusCode).toBe(204);
      expect(await counts(h)).toMatchObject({ 'multi-version': 1, 'incomplete-versions': 0 });
      expect((await shows(h, '?state=incomplete-versions')).total).toBe(0);
      const [row] = (await shows(h)).items;
      expect(row?.versions.map(({ covered, total }) => [covered, total])).toEqual([
        [2, 2],
        [3, 3],
      ]);
      const detail = (
        await h.request('GET', '/api/libraries/shows/shows/93740')
      ).json<ShowDetail>();
      // The season still tells the truth about its files.
      expect(detail.seasons[0]).toMatchObject({
        acknowledged: true,
        versions: [
          { resolution: '2160p', covered: 2, total: 3, accepted: true },
          { resolution: '1080p', covered: 3, total: 3, accepted: true },
        ],
      });
      // A 720p of episode 3 arrives: the season is no longer what was accepted.
      await put(join(h.root, 'Foundation.S01E03.720p.WEB-DL-GRP.mkv'), '720p');
      await h.request('POST', '/api/libraries/shows/scan');
      await h.app.jobs.idle();
      expect(await counts(h)).toMatchObject({ 'incomplete-versions': 1 });
    });

    it('counts again once lifted, and refuses a season with no file', async () => {
      const h = await show(FULL);
      await h.request('PUT', accepted);
      expect((await h.request('DELETE', accepted)).statusCode).toBe(204);
      expect(await counts(h)).toMatchObject({ 'incomplete-versions': 1 });
      expect(
        (await h.request('PUT', '/api/libraries/shows/shows/93740/seasons/4/versions/accepted'))
          .statusCode,
      ).toBe(404);
    });
  });

  it('is neither with a single version', async () => {
    const h = await show([
      [1, '1080p'],
      [2, '1080p'],
    ]);
    expect(await counts(h)).toMatchObject({ 'multi-version': 0, 'incomplete-versions': 0 });
    const [row] = (await shows(h)).items;
    expect(row).toMatchObject({ episodes: 2 });
    expect(row?.versions).toEqual([{ resolution: '1080p', covered: 2, total: 2, accepted: true }]);
  });

  it('counts the episodes with a version lacking its NFO, an episode once', async () => {
    const h = await show(FULL);
    // All five files lack theirs, in three episodes.
    expect((await shows(h)).items[0]?.episodesLackingNfo).toBe(3);
  });

  it('counts the files that could still take their version in the name', async () => {
    const h = await show(FULL);
    // None of the five names ends with ` - <size>` yet.
    expect((await shows(h)).items[0]?.nameable).toBe(5);
  });

  it('expects no NFO when the profile writes none', async () => {
    const h = await show(FULL, 'none');
    const detail = (await h.request('GET', '/api/libraries/shows/shows/93740')).json<ShowDetail>();
    expect(detail.seasons[0]?.nfo).toEqual({ expected: 0, present: 0 });
    expect((await shows(h)).items[0]?.episodesLackingNfo).toBe(0);
  });
});

describe('a release with a Subs folder, in the preview of a rename', () => {
  it('lists the subtitles that go along, and says which stay and why', async () => {
    const root = await makeDir();
    const video = await put(join(root, 'Dune.2021', 'Dune.2021.mkv'), 'video');
    await put(join(root, 'Dune.2021', 'Subs', '2_French.srt'));
    await put(join(root, 'Dune.2021', 'Subs', '3_French.srt'));
    await put(join(root, 'Dune.2021', 'Subs', 'Dune.srt'));
    const h = await harness({
      config: {
        libraries: [{ id: 'films', name: 'Films', source: root, type: 'movie', naming: 'no-id' }],
      },
    });
    await h.request('POST', '/api/libraries/films/scan');
    await h.app.jobs.idle();

    const preview = await h.request('POST', '/api/libraries/films/execute', {
      items: [itemId(video)],
      dryRun: true,
    });
    const report = preview.json<{
      items: {
        results: { role: string | null; destination: string }[];
        leftBehind?: { path: string; reason: string }[];
      }[];
    }>();
    const [item] = report.items;
    expect(
      item?.results.filter((r) => r.role === 'sidecar').map((r) => basename(r.destination)),
    ).toEqual(['Dune (2021).fr.srt']);
    expect(item?.leftBehind).toEqual([
      { path: join(root, 'Dune.2021', 'Subs', '3_French.srt'), reason: 'language-taken' },
      { path: join(root, 'Dune.2021', 'Subs', 'Dune.srt'), reason: 'language-unknown' },
    ]);
  });
});

describe('canNameVersion', () => {
  const file = {
    kind: 'series' as const,
    entryId: 'e1',
    state: 'ok' as const,
    path: '/shows/Foundation/Season 01/Foundation - s01e01.mkv',
    picture: '1080p',
  };

  it('takes a file whose name does not say its size, the size coming from the picture', () => {
    expect(canNameVersion(file)).toBe(true);
  });

  it('leaves a file already named with its size, and one nothing identified', () => {
    expect(canNameVersion({ ...file, path: '/shows/Foundation - s01e01 - 1080p.mkv' })).toBe(false);
    expect(canNameVersion({ ...file, state: 'review' })).toBe(false);
    expect(canNameVersion({ ...file, entryId: null })).toBe(false);
  });
});
