import { readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MetadataProvider, SeasonInfo, SeriesDetails } from '@kinoshelf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fakeProvider, harness, makeDir, put } from './harness.js';

afterEach(cleanup);

const DUNE = 438631;
const SHOW = { provider: 'tmdb', id: 95396 };

/** What TMDB says today: the tags and the title of the first episode change between two runs. */
const today: { tags: string[]; episodeTitle: string; gate: Promise<void> | undefined } = {
  tags: ['old'],
  episodeTitle: 'Good News About Hell',
  gate: undefined,
};

const SEASON: SeasonInfo = {
  season: 1,
  episodes: [1, 2, 3].map((episode) => ({
    season: 1,
    episode,
    title: episode === 1 ? today.episodeTitle : `Episode ${String(episode)}`,
  })),
};

const details = (): SeriesDetails => ({
  kind: 'series',
  id: SHOW,
  title: 'Severance',
  originalTitle: 'Severance',
  overview: 'Work and life, split.',
  genres: ['Drama'],
  tags: today.tags,
  studios: [],
  countries: [],
  cast: [],
  firstAirDate: '2022-02-18',
  seasons: [{ season: 1, name: 'Season 1' }],
});

const provider: MetadataProvider = {
  ...fakeProvider,
  getMovieDetails: async (id) => {
    await today.gate;
    const found = await fakeProvider.getMovieDetails(id);
    return found && { ...found, tags: today.tags };
  },
  searchSeries: ({ title }) =>
    Promise.resolve(
      title.toLowerCase().startsWith('severance')
        ? [
            {
              kind: 'series',
              id: SHOW,
              title: 'Severance',
              originalTitle: 'Severance',
              alternativeTitles: [],
              year: 2022,
            },
          ]
        : [],
    ),
  getSeriesDetails: () => Promise.resolve(details()),
  getSeason: () =>
    Promise.resolve({
      ...SEASON,
      episodes: SEASON.episodes.map((item) =>
        item.episode === 1 ? { ...item, title: today.episodeTitle } : item,
      ),
    }),
};

interface Regeneration {
  status: string;
  dryRun: boolean;
  result: {
    works: number;
    rewritten: number;
    unchanged: number;
    kept: number;
    missing: number;
    unknown: number;
    batchId: string | null;
  } | null;
  error: { code: string } | null;
}

async function libraries() {
  today.tags = ['old'];
  today.episodeTitle = 'Good News About Hell';
  today.gate = undefined;
  const films = await makeDir();
  const shows = await makeDir();
  // Two versions of one movie, and a show with a file holding two episodes.
  await put(join(films, 'Dune.2021.1080p.mkv'), 'one');
  await put(join(films, 'Dune.2021.2160p.mkv'), 'two');
  await put(join(shows, 'Severance (2022)', 'Season 01', 'Severance (2022) - s01e01.mkv'));
  await put(join(shows, 'Severance (2022)', 'Season 01', 'Severance (2022) - s01e02-e03.mkv'));
  const h = await harness({
    createProvider: () => provider,
    configDir: await makeDir(),
    config: {
      libraries: [
        {
          id: 'films',
          name: 'Films',
          source: films,
          type: 'movie',
          naming: 'no-id',
          metadata: 'nfo',
        },
        {
          id: 'shows',
          name: 'Shows',
          source: shows,
          type: 'series',
          naming: 'no-id',
          metadata: 'nfo',
        },
        { id: 'plain', name: 'Plain', source: await makeDir(), type: 'movie', metadata: 'none' },
      ],
    },
  });
  for (const id of ['films', 'shows']) {
    await h.request('POST', `/api/libraries/${id}/scan`);
    await h.app.jobs.idle();
    const { items } = (await h.request('GET', `/api/libraries/${id}/items`)).json<{
      items: { id: string }[];
    }>();
    await h.select(id, { items: items.map(({ id: item }) => item) });
    await h.app.jobs.idle();
  }
  const run = async (library: string, body: object = {}) => {
    const started = await h.request('POST', `/api/libraries/${library}/nfo-regenerate`, body);
    if (started.statusCode !== 202) {
      return started;
    }
    for (;;) {
      const { regeneration } = (
        await h.request('GET', `/api/libraries/${library}/nfo-regenerate`)
      ).json<{ regeneration: Regeneration }>();
      if (regeneration.status !== 'running') {
        return regeneration;
      }
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  const movieFolder = join(films, 'Dune (2021)');
  return { h, films, shows, run, movieFolder, show: join(shows, 'Severance (2022)') };
}

describe('POST /api/libraries/:id/nfo-regenerate', () => {
  it('writes the NFO of a movie held in several versions again, and the batch can be undone', async () => {
    const { h, run, movieFolder } = await libraries();
    // The versions of a movie share the folder's `movie.nfo`: one file, written once.
    const nfos = [join(movieFolder, 'movie.nfo')];
    const before = await Promise.all(nfos.map((path) => readFile(path, 'utf8')));
    expect(before.join('')).not.toContain('<tag>new</tag>');

    today.tags = ['new'];
    const checked = (await run('films', { dryRun: true })) as Regeneration;
    expect(checked).toMatchObject({ dryRun: true, result: { rewritten: 1, batchId: null } });
    // Nothing was written by the check.
    expect(await readFile(nfos[0] as string, 'utf8')).toBe(before[0]);

    const done = (await run('films')) as Regeneration;
    expect(done.result).toMatchObject({ works: 1, rewritten: 1, kept: 0 });
    expect(await readFile(nfos[0] as string, 'utf8')).toContain('<tag>new</tag>');

    // Nothing more to do the second time.
    expect(((await run('films')) as Regeneration).result).toMatchObject({
      rewritten: 0,
      unchanged: 1,
      batchId: null,
    });

    const undone = await h.undo(done.result?.batchId);
    expect(undone.statusCode).toBeLessThan(300);
    expect(await readFile(nfos[0] as string, 'utf8')).toBe(before[0]);
  });

  it('leaves an NFO that was edited since, and says so', async () => {
    const { run, movieFolder } = await libraries();
    const nfo = join(movieFolder, 'movie.nfo');
    await writeFile(nfo, `${await readFile(nfo, 'utf8')}<!-- by hand -->\n`);
    await utimes(nfo, new Date(), new Date(Date.now() + 5000));

    today.tags = ['new'];
    const checked = (await run('films', { dryRun: true })) as Regeneration;
    expect(checked.result).toMatchObject({ rewritten: 0, kept: 1 });
    const done = (await run('films')) as Regeneration;
    expect(done.result).toMatchObject({ rewritten: 0, kept: 1, batchId: null });
    expect(await readFile(nfo, 'utf8')).toContain('by hand');
  });

  it('writes the show’s NFO and the NFO of each video, a multi-episode file included', async () => {
    const { run, show } = await libraries();
    const season = join(show, 'Season 01');
    const first = join(season, 'Severance (2022) - s01e01.nfo');
    const range = join(season, 'Severance (2022) - s01e02-e03.nfo');
    expect(await readFile(first, 'utf8')).toContain('Good News About Hell');

    today.tags = ['new'];
    today.episodeTitle = 'Renamed';
    const done = (await run('shows')) as Regeneration;
    expect(done.result).toMatchObject({ works: 1, rewritten: 2, kept: 0, unchanged: 1 });
    expect(await readFile(join(show, 'tvshow.nfo'), 'utf8')).toContain('<tag>new</tag>');
    expect(await readFile(first, 'utf8')).toContain('Renamed');
    // The file holding two episodes says nothing new: left as it is, with one block per episode.
    expect((await readFile(range, 'utf8')).match(/<episodedetails>/g)).toHaveLength(2);
  });

  it('can be narrowed to some works', async () => {
    const { run, movieFolder } = await libraries();
    today.tags = ['new'];
    const done = (await run('films', { tmdbIds: [DUNE] })) as Regeneration;
    expect(done.result).toMatchObject({ works: 1, rewritten: 1 });
    expect(await readFile(join(movieFolder, 'movie.nfo'), 'utf8')).toContain('<tag>new</tag>');

    const { h } = await libraries();
    const unknown = await h.request('POST', '/api/libraries/films/nfo-regenerate', {
      tmdbIds: [1],
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('is refused for a library that writes no NFO, and for a second run at once', async () => {
    const { h } = await libraries();
    const plain = await h.request('POST', '/api/libraries/plain/nfo-regenerate', {});
    expect(plain.statusCode).toBe(409);
    expect(plain.json<{ error: { code: string } }>().error.code).toBe('library.no-nfo');

    let release: () => void = () => undefined;
    today.gate = new Promise((done) => {
      release = done;
    });
    const first = await h.request('POST', '/api/libraries/films/nfo-regenerate', {});
    expect(first.statusCode).toBe(202);
    const second = await h.request('POST', '/api/libraries/films/nfo-regenerate', {});
    expect(second.statusCode).toBe(409);
    expect(second.json<{ error: { code: string } }>().error.code).toBe(
      'nfo.regenerate-in-progress',
    );
    release();
  });
});
