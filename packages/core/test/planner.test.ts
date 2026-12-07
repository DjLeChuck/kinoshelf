import { link, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPlan,
  executePlan,
  buildProfile,
  MemoryJournal,
  parseProfile,
  selectItems,
  type PlanInput,
  type PlanItem,
  type PlannerOptions,
  type MovieDetails,
  type ParsedMedia,
  type Profile,
  type SeriesDetails,
  undoLastBatch,
} from '../src/index.js';
import { movie, series } from './fake-provider.js';
import {
  cleanup,
  counter,
  crossDeviceAvailable,
  makeDir,
  parsedEpisode,
  parsedMovie,
  put,
  SHM,
} from './workspace.js';

const plex = buildProfile({ naming: 'with-id', metadata: 'none' });
const dune = movie(438631, 'Dune', 2021);
const bear = series(136315, 'The Bear', 2022);

afterEach(cleanup);

async function plan(
  inputs: PlanInput[],
  lib: string,
  extra: { mode?: 'copy' | 'hardlink' | 'move'; profile?: Profile } = {},
) {
  return createPlan(inputs, {
    profile: extra.profile ?? plex,
    destinationRoot: lib,
    mode: extra.mode ?? 'copy',
    newId: counter(),
    now: () => new Date('2026-10-28T12:00:00Z'),
  });
}

const destinationOf = (item: PlanItem | undefined): string | undefined => {
  const main = item?.operations[0];
  return main && 'destination' in main ? main.destination : undefined;
};

describe('createPlan: names', () => {
  it('leaves room under the byte limit for sidecar suffixes on a very long title', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Long.2021.mkv'), 'v');
    await put(join(src, 'Long.2021.en.forced.srt'), 's');
    const title = '劇場版'.repeat(30); // 270 bytes, past the limit on its own

    const result = await plan(
      [{ parsed: parsedMovie(source), candidate: movie(1, title, 2021) }],
      lib,
    );
    const names = (result.items[0]?.operations ?? []).map((o) =>
      'destination' in o ? (o.destination.split('/').pop() ?? '') : '',
    );
    expect(names.some((n) => n.endsWith('.en.forced.srt'))).toBe(true);
    for (const name of names) {
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
    }

    const batch = await executePlan(result, { journal: new MemoryJournal() });
    expect(batch.items[0]?.results.map((r) => r.status)).toEqual(['done', 'done']);
  });

  it('plans a movie into its own folder, with sidecars following', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.2160p.mkv'));
    await put(join(src, 'Dune.2021.2160p.srt'));
    await put(join(src, 'Dune.2021.2160p.en.srt'));
    await put(join(src, 'Dune.2021.2160p.nfo'));
    await put(join(src, 'Other.2020.srt'));

    const result = await plan([{ parsed: parsedMovie(source), candidate: dune }], lib);
    const [item] = result.items;
    const folder = join(lib, 'Dune (2021) {tmdb-438631}');
    const stem = join(folder, 'Dune (2021) {tmdb-438631}');

    expect(item?.status).toBe('ready');
    expect(item?.operations).toEqual([
      { type: 'transfer', mode: 'copy', role: 'main', source, destination: `${stem}.mkv` },
      {
        type: 'transfer',
        mode: 'copy',
        role: 'sidecar',
        source: join(src, 'Dune.2021.2160p.en.srt'),
        destination: `${stem}.en.srt`,
      },
      {
        type: 'transfer',
        mode: 'copy',
        role: 'sidecar',
        source: join(src, 'Dune.2021.2160p.nfo'),
        destination: `${stem}.nfo`,
      },
      {
        type: 'transfer',
        mode: 'copy',
        role: 'sidecar',
        source: join(src, 'Dune.2021.2160p.srt'),
        destination: `${stem}.srt`,
      },
    ]);
  });

  it('takes the subtitles of a Subs folder, and says which ones it left and why', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.2160p.mkv'));
    const french = await put(join(src, 'Subs', '2_French.srt'));
    const unknown = await put(join(src, 'Subs', 'Dune.srt'));
    const again = await put(join(src, 'Subs', '3_French.srt'));

    const result = await plan([{ parsed: parsedMovie(source), candidate: dune }], lib);
    const [item] = result.items;
    const stem = join(lib, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}');

    expect(item?.operations).toContainEqual({
      type: 'transfer',
      mode: 'copy',
      role: 'sidecar',
      source: french,
      destination: `${stem}.fr.srt`,
    });
    expect(item?.leftBehind).toEqual([
      { path: again, reason: 'language-taken' },
      { path: unknown, reason: 'language-unknown' },
    ]);
    const batch = await executePlan(result, { journal: new MemoryJournal(), dryRun: true });
    expect(batch.items[0]?.leftBehind).toEqual(item?.leftBehind);
  });

  it('records plan metadata', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const result = await plan([{ parsed: parsedMovie(source), candidate: dune }], lib, {
      mode: 'hardlink',
    });
    expect(result).toMatchObject({
      id: 'id-2',
      createdAt: '2026-10-28T12:00:00.000Z',
      profileId: 'with-id.none',
      destinationRoot: lib,
      mode: 'hardlink',
    });
    expect(result.items[0]?.id).toBe('id-1');
    expect(result.items[0]?.externalId).toEqual({ provider: 'tmdb', id: 438631 });
  });

  it('plans an episode under series and season folders', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'The.Bear.S03E04.mkv'));
    const result = await plan([{ parsed: parsedEpisode(source, 3, [4]), candidate: bear }], lib);
    expect(destinationOf(result.items[0])).toBe(
      join(lib, 'The Bear (2022) {tmdb-136315}', 'Season 03', 'The Bear (2022) - s03e04.mkv'),
    );
  });

  it('names a double episode with its first and last number, and specials Season 00', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const double = await put(join(src, 'a.avi'));
    const special = await put(join(src, 'b.avi'));
    const result = await plan(
      [
        { parsed: parsedEpisode(double, 2, [1, 2, 3]), candidate: bear },
        { parsed: parsedEpisode(special, 0, [13]), candidate: bear },
      ],
      lib,
    );
    expect(destinationOf(result.items[0])).toMatch(
      /Season 02[\\/]The Bear \(2022\) - s02e01-e03\.avi$/,
    );
    expect(destinationOf(result.items[1])).toMatch(
      /Season 00[\\/]The Bear \(2022\) - s00e13\.avi$/,
    );
  });

  it('lowercases the extension', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'FILM.MKV'));
    const result = await plan([{ parsed: parsedMovie(source), candidate: dune }], lib);
    expect(destinationOf(result.items[0])).toMatch(/\.mkv$/);
  });

  it('cleans forbidden characters from titles', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const result = await plan(
      [{ parsed: parsedMovie(source), candidate: movie(1, 'Mission: Impossible?', 1996) }],
      lib,
    );
    expect(destinationOf(result.items[0])).toContain('Mission - Impossible (1996) {tmdb-1}');
  });
});

describe('createPlan: a custom naming', () => {
  const custom = parseProfile(`
id: custom
episodeRangeSeparator: '-e'
templates:
  movieFolder: '{title} ({year}) [imdbid-{imdb}] [tmdbid-{tmdb}]'
  movieFile: '{title} ({year}) {screenSize} {source} [imdbid-{imdb}] [tmdbid-{tmdb}]'
  seriesFolder: '{title} ({year})'
  seasonFolder: 'Season {season:02}'
  episodeFile: '{title} - s{season:02}e{episode:02} {screenSize}'
filesystem: { forbidden: windows, replacement: '', maxSegmentBytes: 255 }
`);
  const details = {
    kind: 'movie',
    id: dune.id,
    imdbId: 'tt1160419',
    title: 'Dune',
    originalTitle: 'Dune',
    genres: [],
    tags: [],
    studios: [],
    countries: [],
    cast: [],
    directors: [],
    writers: [],
  } satisfies MovieDetails;

  it('writes the ids and what the name says of the video, and leaves out what is missing', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.2160p.BluRay.mkv'));
    const parsed = { ...parsedMovie(source), screenSize: '2160p', source: 'Blu-ray' };

    const full = await plan([{ parsed, candidate: dune, details }], lib, { profile: custom });
    const folder = 'Dune (2021) [imdbid-tt1160419] [tmdbid-438631]';
    expect(destinationOf(full.items[0])).toBe(
      join(lib, folder, 'Dune (2021) 2160p Blu-ray [imdbid-tt1160419] [tmdbid-438631].mkv'),
    );

    // No IMDb id, no source: the groups and their separators go, no double space is left.
    const bare = await plan(
      [{ parsed: { ...parsedMovie(source), screenSize: '2160p' }, candidate: dune }],
      lib,
      {
        profile: custom,
      },
    );
    expect(destinationOf(bare.items[0])).toBe(
      join(lib, 'Dune (2021) [tmdbid-438631]', 'Dune (2021) 2160p [tmdbid-438631].mkv'),
    );
  });
});

describe('createPlan: a custom name is kept as written', () => {
  const sized = buildProfile({
    naming: 'no-id',
    metadata: 'none',
    names: { movieFolder: '{title} ({year})', movieFile: '{title} ({year}) {screenSize}' },
  });
  const namesOf = (result: Awaited<ReturnType<typeof plan>>): (string | undefined)[] =>
    result.items.map((item) => destinationOf(item)?.split('/').slice(-1)[0]);

  it('tells files apart only by what the name writes', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const a = await put(join(src, 'a.mkv'), 'a');
    const b = await put(join(src, 'b.mkv'), 'bb');
    const result = await plan(
      [
        { parsed: { ...parsedMovie(a), screenSize: '2160p' }, candidate: dune },
        { parsed: { ...parsedMovie(b), screenSize: '1080p' }, candidate: dune },
      ],
      lib,
      { profile: sized },
    );
    expect(namesOf(result)).toEqual(['Dune (2021) 2160p.mkv', 'Dune (2021) 1080p.mkv']);
  });

  it('holds back two files the name does not tell apart, instead of adding the source or group', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const a = await put(join(src, 'a.mkv'), 'a');
    const b = await put(join(src, 'b.mkv'), 'bb');
    const result = await plan(
      [
        { parsed: { ...parsedMovie(a), screenSize: '2160p', source: 'Blu-ray' }, candidate: dune },
        { parsed: { ...parsedMovie(b), screenSize: '2160p', source: 'Web' }, candidate: dune },
      ],
      lib,
      { profile: sized },
    );
    expect(result.items.map((item) => item.status)).toEqual(['conflict', 'conflict']);
    expect(result.items.flatMap((item) => item.conflicts.map((c) => c.reason))).toEqual([
      'duplicate-destination',
      'duplicate-destination',
    ]);
  });

  it('holds back a file whose name is taken, even with another size on disk', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const a = await put(join(src, 'a.mkv'), 'a');
    await put(join(lib, 'Dune (2021)', 'Dune (2021).mkv'), 'bb');
    const custom = buildProfile({
      naming: 'no-id',
      metadata: 'none',
      names: { movieFolder: '{title} ({year})', movieFile: '{title} ({year})' },
    });
    const result = await plan([{ parsed: parsedMovie(a), candidate: dune }], lib, {
      profile: custom,
    });
    expect(result.items[0]?.conflicts[0]?.reason).toBe('destination-exists');
  });

  it('keeps the labels of the default naming', () => {
    expect(buildProfile({ naming: 'no-id', metadata: 'none' }).templates.movieVersion).toBe(
      ' - {version}',
    );
    expect(sized.templates.movieVersion).toBeUndefined();
    // Only the movies are customised: the episodes keep theirs.
    expect(sized.templates.episodeVersion).toBe(' - {version}');
  });
});

describe('createPlan: names that use what the file holds', () => {
  const streams = buildProfile({
    naming: 'no-id',
    metadata: 'none',
    names: {
      movieFolder: '{title} ({year})',
      movieFile: '{title} ({year}) {screenSize} {audioCodec} [{hdr}]',
    },
  });
  const wanted = async (traitsOf: PlannerOptions['traitsOf'], profile = streams) => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.mkv'));
    const result = await createPlan(
      [{ parsed: { ...parsedMovie(source), screenSize: '2160p' }, candidate: dune }],
      {
        profile,
        destinationRoot: lib,
        mode: 'copy',
        newId: counter(),
        ...(traitsOf && { traitsOf }),
      },
    );
    return { item: result.items[0], lib };
  };

  it('writes what the file says, and leaves out what it has not', async () => {
    const full = await wanted(() => Promise.resolve({ audioCodec: 'EAC3', hdr: 'HDR10' }));
    expect(destinationOf(full.item)).toBe(
      join(full.lib, 'Dune (2021)', 'Dune (2021) 2160p EAC3 [HDR10].mkv'),
    );
    const sdr = await wanted(() => Promise.resolve({ audioCodec: 'AC3' }));
    expect(destinationOf(sdr.item)).toBe(join(sdr.lib, 'Dune (2021)', 'Dune (2021) 2160p AC3.mkv'));
  });

  it('holds a file back when it could not be read, rather than naming it without', async () => {
    for (const traitsOf of [() => Promise.resolve(undefined), undefined]) {
      const { item } = await wanted(traitsOf);
      expect(item?.status).toBe('conflict');
      expect(item?.conflicts[0]).toMatchObject({
        reason: 'unresolvable-name',
        detail: { code: 'plan.probe-unavailable' },
      });
    }
  });

  it('never reads a file for a name that does not use the streams', async () => {
    let reads = 0;
    const plain = buildProfile({ naming: 'no-id', metadata: 'none' });
    const { item } = await wanted(() => {
      reads += 1;
      return Promise.resolve({});
    }, plain);
    expect(item?.status).toBe('ready');
    expect(reads).toBe(0);
  });
});

describe('createPlan: {screenSize} for a name the file does not give', () => {
  const sized = buildProfile({
    naming: 'no-id',
    metadata: 'none',
    names: {
      movieFolder: '{title} ({year})',
      movieFile: '{title} ({year}) [{screenSize}]',
    },
  });
  const run = async (
    sizeOf: PlannerOptions['sizeOf'],
    screenSize?: string,
  ): Promise<{ item: PlanItem | undefined; lib: string }> => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.mkv'));
    const result = await createPlan(
      [
        {
          parsed: { ...parsedMovie(source), ...(screenSize && { screenSize }) },
          candidate: dune,
        },
      ],
      {
        profile: sized,
        destinationRoot: lib,
        mode: 'copy',
        newId: counter(),
        ...(sizeOf && { sizeOf }),
      },
    );
    return { item: result.items[0], lib };
  };

  it("falls back on the picture's size", async () => {
    const { item, lib } = await run(() => Promise.resolve('1080p'));
    expect(destinationOf(item)).toBe(join(lib, 'Dune (2021)', 'Dune (2021) [1080p].mkv'));
  });

  it('prefers the size the name gives, without reading the file', async () => {
    let reads = 0;
    const { item, lib } = await run(() => {
      reads += 1;
      return Promise.resolve('1080p');
    }, '2160p');
    expect(destinationOf(item)).toBe(join(lib, 'Dune (2021)', 'Dune (2021) [2160p].mkv'));
    expect(reads).toBe(0);
  });

  it('leaves it out when the reading is off or the file cannot be read', async () => {
    for (const sizeOf of [undefined, () => Promise.resolve(undefined)]) {
      const { item, lib } = await run(sizeOf);
      expect(destinationOf(item)).toBe(join(lib, 'Dune (2021)', 'Dune (2021).mkv'));
    }
  });
});

describe('createPlan: a folder named after the video', () => {
  const perVersion = buildProfile({
    naming: 'no-id',
    metadata: 'none',
    names: {
      movieFolder: '{title} ({year}) - {screenSize} {hdr}',
      movieFile: '{title} ({year}) - {screenSize} {hdr}',
    },
  });

  it('makes one folder per version, and reads the file for what only it tells', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const a = await put(join(src, 'a.mkv'), 'a');
    const b = await put(join(src, 'b.mkv'), 'bb');
    const traits: Record<string, { hdr?: string }> = { [a]: { hdr: 'HDR10' }, [b]: {} };
    const result = await createPlan(
      [
        { parsed: { ...parsedMovie(a), screenSize: '2160p' }, candidate: dune },
        { parsed: { ...parsedMovie(b), screenSize: '1080p' }, candidate: dune },
      ],
      {
        profile: perVersion,
        destinationRoot: lib,
        mode: 'copy',
        newId: counter(),
        traitsOf: (path) => Promise.resolve(traits[path]),
      },
    );
    expect(result.items.map((item) => destinationOf(item))).toEqual([
      join(lib, 'Dune (2021) - 2160p HDR10', 'Dune (2021) - 2160p HDR10.mkv'),
      join(lib, 'Dune (2021) - 1080p', 'Dune (2021) - 1080p.mkv'),
    ]);
  });

  it('reads the file when only the folder uses what it tells', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const a = await put(join(src, 'a.mkv'), 'a');
    const onlyFolder = buildProfile({
      naming: 'no-id',
      metadata: 'none',
      names: { movieFolder: '{title} [{hdr}]', movieFile: '{title}' },
    });
    const result = await createPlan([{ parsed: parsedMovie(a), candidate: dune }], {
      profile: onlyFolder,
      destinationRoot: lib,
      mode: 'copy',
      newId: counter(),
    });
    expect(result.items[0]?.conflicts[0]).toMatchObject({
      reason: 'unresolvable-name',
      detail: { code: 'plan.probe-unavailable' },
    });
  });
});

describe('createPlan: separate libraries', () => {
  it('sends movies and series to their own roots', async () => {
    const src = await makeDir();
    const [movies, shows] = [await makeDir(), await makeDir()];
    const film = await put(join(src, 'Dune.2021.mkv'));
    const episode = await put(join(src, 'The.Bear.S03E04.mkv'));

    const result = await createPlan(
      [
        { parsed: parsedMovie(film), candidate: dune },
        { parsed: parsedEpisode(episode, 3, [4]), candidate: bear },
      ],
      {
        profile: plex,
        destinationRoot: { movie: movies, series: shows },
        mode: 'copy',
      },
    );

    expect(
      destinationOf(result.items[0]?.status === 'ready' ? result.items[0] : undefined),
    ).toMatch(new RegExp(`^${movies}/Dune \\(2021\\)`));
    expect(destinationOf(result.items[1])).toMatch(new RegExp(`^${shows}/The Bear \\(2022\\)`));
    expect(result.destinationRoot).toEqual({ movie: movies, series: shows });
  });
});

describe('createPlan: a kind with no library', () => {
  it('holds back a series when only movies have a root, and the other way round', async () => {
    const src = await makeDir();
    const movies = await makeDir();
    const film = await put(join(src, 'Dune.2021.mkv'));
    const episode = await put(join(src, 'The.Bear.S03E04.mkv'));
    const inputs = [
      { parsed: parsedMovie(film), candidate: dune },
      { parsed: parsedEpisode(episode, 3, [4]), candidate: bear },
    ];

    const result = await createPlan(inputs, {
      profile: plex,
      destinationRoot: { movie: movies },
      mode: 'copy',
    });
    expect(result.items[0]?.status).toBe('ready');
    expect(result.items[1]).toMatchObject({
      status: 'conflict',
      conflicts: [{ reason: 'unresolvable-name', detail: { code: 'plan.no-series-library' } }],
    });
    expect(result.destinationRoot).toEqual({ movie: movies });

    const shows = await makeDir();
    const other = await createPlan(inputs, {
      profile: plex,
      destinationRoot: { series: shows },
      mode: 'copy',
    });
    expect(other.items[0]).toMatchObject({
      conflicts: [{ detail: { code: 'plan.no-movie-library' } }],
    });
    expect(other.items[1]?.status).toBe('ready');
  });
});

describe('createPlan: state of the disk', () => {
  it('holds back a file whose destination already exists', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'), 'new');
    const existing = await put(
      join(lib, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}.mkv'),
      'old',
    );
    const [item] = (await plan([{ parsed: parsedMovie(source), candidate: dune }], lib)).items;
    expect(item).toMatchObject({
      status: 'conflict',
      operations: [],
      conflicts: [{ reason: 'destination-exists', path: existing }],
    });
  });

  it('reports a file already at its target as in-place, not as a conflict', async () => {
    const lib = await makeDir();
    const source = await put(
      join(lib, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}.mkv'),
    );
    const [item] = (await plan([{ parsed: parsedMovie(source), candidate: dune }], lib)).items;
    expect(item).toMatchObject({ status: 'in-place', operations: [], conflicts: [] });
  });

  it('reports a hardlink already made as in-place', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const target = join(lib, 'Dune (2021) {tmdb-438631}');
    await put(join(target, '.keep'));
    await link(source, join(target, 'Dune (2021) {tmdb-438631}.mkv'));
    const [item] = (await plan([{ parsed: parsedMovie(source), candidate: dune }], lib)).items;
    expect(item?.status).toBe('in-place');
  });

  it('holds back every file of a batch that targets the same destination', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const [a, b, c] = [
      await put(join(src, 'Dune.1080p.mkv')),
      await put(join(src, 'Dune.2160p.mkv')),
      await put(join(src, 'Other.mkv')),
    ];
    const result = await plan(
      [
        { parsed: parsedMovie(a), candidate: dune },
        { parsed: parsedMovie(b), candidate: dune },
        { parsed: parsedMovie(c), candidate: movie(2, 'Other', 2020) },
      ],
      lib,
    );
    expect(result.items.map((i) => i.status)).toEqual(['conflict', 'conflict', 'ready']);
    expect(result.items[0]?.conflicts[0]?.reason).toBe('duplicate-destination');
  });

  it('treats destinations differing only by case as the same', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const [a, b] = [await put(join(src, 'a.mkv')), await put(join(src, 'b.mkv'))];
    const result = await plan(
      [
        { parsed: parsedMovie(a), candidate: movie(1, 'dune', 2021) },
        { parsed: parsedMovie(b), candidate: movie(1, 'DUNE', 2021) },
      ],
      lib,
    );
    expect(result.items.map((i) => i.status)).toEqual(['conflict', 'conflict']);
  });

  it('is deterministic and writes nothing', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    await plan([{ parsed: parsedMovie(source), candidate: dune }], lib);
    const { readdir } = await import('node:fs/promises');
    expect(await readdir(lib)).toEqual([]);
  });
});

describe('createPlan: hardlink and devices', () => {
  it('plans a hardlink on the same filesystem', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const [item] = (
      await plan([{ parsed: parsedMovie(source), candidate: dune }], lib, { mode: 'hardlink' })
    ).items;
    expect(item?.status).toBe('ready');
  });

  it.skipIf(!crossDeviceAvailable)(
    'refuses a hardlink across filesystems, with no fallback',
    async () => {
      const [src, lib] = [await makeDir(), await makeDir(SHM)];
      const source = await put(join(src, 'a.mkv'));
      const [item] = (
        await plan([{ parsed: parsedMovie(source), candidate: dune }], lib, { mode: 'hardlink' })
      ).items;
      expect(item).toMatchObject({
        status: 'conflict',
        operations: [],
        conflicts: [{ reason: 'hardlink-cross-device' }],
      });
    },
  );

  it.skipIf(!crossDeviceAvailable)('still allows copy and move across filesystems', async () => {
    const [src, lib] = [await makeDir(), await makeDir(SHM)];
    const source = await put(join(src, 'a.mkv'));
    for (const mode of ['copy', 'move'] as const) {
      const [item] = (await plan([{ parsed: parsedMovie(source), candidate: dune }], lib, { mode }))
        .items;
      expect(item?.status).toBe('ready');
    }
  });
});

describe('createPlan: names that cannot be built', () => {
  it('holds back a movie without a year, naming the missing variable', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const undated: ParsedMedia = { path: source, kind: 'movie', title: 'Dune', episodes: [] };
    const [item] = (await plan([{ parsed: undated, candidate: movie(9, 'Dune') }], lib)).items;
    expect(item).toMatchObject({
      status: 'conflict',
      conflicts: [
        {
          reason: 'unresolvable-name',
          path: source,
          detail: { code: 'template.missing-variable', params: { variable: 'year' } },
        },
      ],
    });
  });

  it('names a movie the provider gives no year for with the year of its file', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const [item] = (
      await plan([{ parsed: parsedMovie(source, 2024), candidate: movie(9, 'Dune') }], lib)
    ).items;
    expect(item?.status).toBe('ready');
    expect(destinationOf(item)).toContain('Dune (2024)');
  });

  it('names a movie with its original title when the provider gives no translated one', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const untranslated = { ...movie(9, '', 2021), originalTitle: 'Dune' };
    const [item] = (await plan([{ parsed: parsedMovie(source), candidate: untranslated }], lib))
      .items;
    expect(item?.status).toBe('ready');
    expect(destinationOf(item)).toContain('Dune (2021)');
  });

  it('holds back a series match that has no episode numbers', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const [item] = (await plan([{ parsed: parsedEpisode(source, 1, []), candidate: bear }], lib))
      .items;
    expect(item?.conflicts[0]?.detail?.code).toBe('plan.episode-numbers-missing');
  });

  it('refuses a title that would escape the destination (dots only: nothing left of it)', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));
    const posix = parseProfile(`
id: raw
episodeRangeSeparator: '-e'
templates:
  movieFolder: '{title}'
  movieFile: '{title}'
  seriesFolder: '{title}'
  seasonFolder: 'S{season:02}'
  episodeFile: '{title}'
filesystem: { forbidden: posix, replacement: '', maxSegmentBytes: 255 }
`);
    const [item] = (
      await plan([{ parsed: parsedMovie(source), candidate: movie(1, '..', 2021) }], lib, {
        profile: posix,
      })
    ).items;
    expect(item?.status).toBe('conflict');
    expect(item?.conflicts[0]?.detail?.code).toBe('template.empty-segment');
  });
});

const kodi = (extra = '') =>
  parseProfile(`
id: kodi
episodeRangeSeparator: '-e'
templates:
  movieFolder: '{title} ({year})'
  movieFile: '{title} ({year})'
  seriesFolder: '{title} ({year})'
  seasonFolder: 'Season {season:02}'
  episodeFile: '{title} - s{season:02}e{episode:02}'
nfo: { format: kodi, movie: movie.nfo, episode: '{file}.nfo', series: tvshow.nfo }
artwork:
  - { kind: poster, name: poster.jpg }
  - { kind: fanart, name: fanart.jpg }
  - { kind: season-poster, name: 'season{season:02}-poster.jpg' }
filesystem: { forbidden: posix, replacement: '', maxSegmentBytes: 255 }
${extra}`);

const duneDetails: MovieDetails = {
  kind: 'movie',
  id: { provider: 'tmdb', id: 438631 },
  title: 'Dune',
  originalTitle: 'Dune',
  genres: ['Science Fiction'],
  tags: [],
  studios: [],
  countries: [],
  cast: [],
  directors: [],
  writers: [],
  posterPath: '/poster.jpg',
  backdropPath: '/backdrop.jpg',
};

const bearDetails: SeriesDetails = {
  kind: 'series',
  id: { provider: 'tmdb', id: 136315 },
  title: 'The Bear',
  originalTitle: 'The Bear',
  genres: [],
  tags: [],
  studios: [],
  countries: [],
  cast: [],
  posterPath: '/show.jpg',
  backdropPath: '/show-bg.jpg',
  seasons: [
    { season: 1, posterPath: '/s1.jpg' },
    { season: 2, posterPath: '/s2.jpg' },
  ],
};

const imageUrl = (path: string, size: string): string => `https://img.test/${size}${path}`;

const companions = (item: PlanItem | undefined) =>
  (item?.operations ?? []).filter((operation) => operation.type !== 'transfer');

describe('createPlan: NFO and artwork', () => {
  const planWith = (inputs: PlanInput[], lib: string, profile = kodi()) =>
    createPlan(inputs, {
      profile,
      destinationRoot: lib,
      mode: 'copy',
      imageUrl,
      newId: counter(),
    });

  it('plans a movie NFO and its images next to the video', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));

    const { items } = await planWith(
      [{ parsed: parsedMovie(source), candidate: dune, details: duneDetails }],
      lib,
    );

    const folder = join(lib, 'Dune (2021)');
    expect(items[0]?.status).toBe('ready');
    expect(companions(items[0]).map((op) => [op.type, op.destination])).toEqual([
      ['write-file', join(folder, 'movie.nfo')],
      ['download', join(folder, 'poster.jpg')],
      ['download', join(folder, 'fanart.jpg')],
    ]);
    // The backdrop is worth its full size, the poster is not.
    expect(companions(items[0]).flatMap((op) => (op.type === 'download' ? [op.url] : []))).toEqual([
      'https://img.test/standard/poster.jpg',
      'https://img.test/original/backdrop.jpg',
    ]);
    // The transfer stays first: the duplicate check and the executor read it there.
    expect(items[0]?.operations[0]?.type).toBe('transfer');
  });

  describe('logo', () => {
    const withLogo = (profile: Profile = kodi()): Profile => ({
      ...profile,
      artwork: [...profile.artwork, { kind: 'logo', name: 'logo.png', size: 'original' }],
    });
    const logoOps = (item: PlanItem | undefined) =>
      companions(item).filter((op) => op.destination.endsWith('logo.png'));

    it('downloads a movie’s logo into its folder, at its original size', async () => {
      const [src, lib] = [await makeDir(), await makeDir()];
      const source = await put(join(src, 'Dune.2021.mkv'));
      const details = { ...duneDetails, logoPath: '/dune-logo.png' };

      const { items } = await planWith(
        [{ parsed: parsedMovie(source), candidate: dune, details }],
        lib,
        withLogo(),
      );

      expect(logoOps(items[0]).map((op) => [op.type, op.destination])).toEqual([
        ['download', join(lib, 'Dune (2021)', 'logo.png')],
      ]);
      expect(logoOps(items[0]).map((op) => (op.type === 'download' ? op.url : ''))).toEqual([
        'https://img.test/original/dune-logo.png',
      ]);
    });

    it('writes nothing when the provider has no logo', async () => {
      const [src, lib] = [await makeDir(), await makeDir()];
      const source = await put(join(src, 'Dune.2021.mkv'));

      const { items } = await planWith(
        [{ parsed: parsedMovie(source), candidate: dune, details: duneDetails }],
        lib,
        withLogo(),
      );

      expect(logoOps(items[0])).toEqual([]);
      expect(items[0]?.status).toBe('ready');
    });

    it('says which images the provider has none of, unless the disk already holds them', async () => {
      const [src, lib] = [await makeDir(), await makeDir()];
      const source = await put(join(src, 'Dune.2021.mkv'));
      const input = { parsed: parsedMovie(source), candidate: dune, details: duneDetails };

      const { items } = await planWith([input], lib, withLogo());
      expect(items[0]?.unavailable).toEqual(['logo']);

      // Organized already, with a logo the user added by hand: nothing is missing, nothing is said.
      const inPlace = await put(join(lib, 'Dune (2021)', 'Dune (2021).mkv'));
      await put(join(lib, 'Dune (2021)', 'logo.png'));
      const placed = await planWith(
        [{ parsed: parsedMovie(inPlace), candidate: dune, details: duneDetails }],
        lib,
        withLogo(),
      );
      expect(placed.items[0]?.unavailable).toBeUndefined();

      const withDetails = await planWith(
        [{ ...input, details: { ...duneDetails, logoPath: '/dune-logo.png' } }],
        lib,
        withLogo(),
      );
      expect(withDetails.items[0]?.unavailable).toBeUndefined();
    });

    it('gives a movie written flat no logo, and a show one in its folder, once', async () => {
      const [src, lib] = [await makeDir(), await makeDir()];
      const source = await put(join(src, 'Dune.2021.mkv'));
      const details = { ...duneDetails, logoPath: '/dune-logo.png' };
      const flat = parseProfile(`
id: flat
episodeRangeSeparator: '-e'
templates:
  movieFolder: ''
  movieFile: '{title} ({year})'
  seriesFolder: '{title}'
  seasonFolder: 'S{season:02}'
  episodeFile: '{title}'
nfo: null
artwork:
  - { kind: logo, name: logo.png }
filesystem: { forbidden: posix, replacement: '', maxSegmentBytes: 255 }
`);
      const input = { parsed: parsedMovie(source), candidate: dune, details };
      expect(companions((await planWith([input], lib, flat)).items[0])).toEqual([]);

      const files = await Promise.all(['a', 'b'].map((name) => put(join(src, `${name}.mkv`))));
      const show = { ...bearDetails, logoPath: '/bear-logo.png' };
      const episodes = await planWith(
        [
          { parsed: parsedEpisode(files[0] ?? '', 1, [1]), candidate: bear, details: show },
          { parsed: parsedEpisode(files[1] ?? '', 1, [2]), candidate: bear, details: show },
        ],
        lib,
        withLogo(),
      );
      expect(episodes.items.flatMap((item) => logoOps(item).map((op) => op.destination))).toEqual([
        join(lib, 'The Bear (2022)', 'logo.png'),
      ]);
    });
  });

  it('plans nothing beside a file whose details are unknown, or without an image resolver', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));
    const input = { parsed: parsedMovie(source), candidate: dune };

    const unknown = await planWith([input], lib);
    expect(companions(unknown.items[0])).toEqual([]);
    expect(unknown.items[0]?.status).toBe('ready');

    const noImages = await createPlan([{ ...input, details: duneDetails }], {
      profile: kodi(),
      destinationRoot: lib,
      mode: 'copy',
    });
    expect(companions(noImages.items[0]).map((op) => op.type)).toEqual(['write-file']);
  });

  it('writes the show files once for a batch of episodes, and a season poster once per season', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const files = await Promise.all(['a', 'b', 'c'].map((name) => put(join(src, `${name}.mkv`))));
    const inputs: PlanInput[] = [
      { parsed: parsedEpisode(files[0] ?? '', 1, [1]), candidate: bear, details: bearDetails },
      { parsed: parsedEpisode(files[1] ?? '', 1, [2]), candidate: bear, details: bearDetails },
      { parsed: parsedEpisode(files[2] ?? '', 2, [1]), candidate: bear, details: bearDetails },
    ];

    const { items } = await planWith(inputs, lib);

    const show = join(lib, 'The Bear (2022)');
    const destinations = items.flatMap((item) => companions(item).map((op) => op.destination));
    expect(destinations.filter((d) => d === join(show, 'tvshow.nfo'))).toHaveLength(1);
    expect(destinations.filter((d) => d === join(show, 'poster.jpg'))).toHaveLength(1);
    expect(destinations.filter((d) => d === join(show, 'fanart.jpg'))).toHaveLength(1);
    // A season's poster lies with the show's files, not in the season's folder.
    expect(destinations).toContain(join(show, 'season01-poster.jpg'));
    expect(destinations).toContain(join(show, 'season02-poster.jpg'));
    expect(destinations.filter((d) => d.endsWith('season01-poster.jpg'))).toHaveLength(1);
    // Each episode has its own NFO, named after its video.
    expect(destinations.filter((d) => d.endsWith('.nfo') && !d.endsWith('tvshow.nfo'))).toEqual([
      join(show, 'Season 01', 'The Bear - s01e01.nfo'),
      join(show, 'Season 01', 'The Bear - s01e02.nfo'),
      join(show, 'Season 02', 'The Bear - s02e01.nfo'),
    ]);
    // The first episode carries the show files, the others only their own.
    expect(companions(items[1]).map((op) => op.destination)).toEqual([
      join(show, 'Season 01', 'The Bear - s01e02.nfo'),
    ]);
  });

  it('downloads an episode still beside its video, once per version, never shared', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const files = await Promise.all(['a', 'b'].map((name) => put(join(src, `${name}.mkv`))));
    const base = kodi();
    const profile = {
      ...base,
      artwork: [
        ...base.artwork,
        { kind: 'episode-thumb' as const, name: '{file}.jpg', size: 'original' as const },
      ],
    };
    const { items } = await planWith(
      [
        {
          parsed: parsedEpisode(files[0] ?? '', 1, [1]),
          candidate: bear,
          details: bearDetails,
          episodes: [{ season: 1, episode: 1, stillPath: '/still1.jpg' }],
        },
        {
          // TMDB has no still for this one: nothing is planned, the video is still renamed.
          parsed: parsedEpisode(files[1] ?? '', 1, [2]),
          candidate: bear,
          details: bearDetails,
          episodes: [{ season: 1, episode: 2 }],
        },
      ],
      lib,
      profile,
    );

    const thumbs = items.flatMap((item) =>
      companions(item).filter((op) => op.type === 'download' && op.destination.endsWith('e01.jpg')),
    );
    expect(thumbs).toEqual([
      {
        type: 'download',
        url: 'https://img.test/original/still1.jpg',
        destination: join(lib, 'The Bear (2022)', 'Season 01', 'The Bear - s01e01.jpg'),
      },
    ]);
    expect(
      items
        .flatMap((item) => companions(item).map((op) => op.destination))
        .filter((d) => d.includes('e02.jpg')),
    ).toEqual([]);
  });

  describe('a selection that leaves out the episode carrying the show files', () => {
    async function threeEpisodes() {
      const [src, lib] = [await makeDir(), await makeDir()];
      const files = await Promise.all(['a', 'b', 'c'].map((n) => put(join(src, `${n}.mkv`))));
      const { items } = await planWith(
        [
          { parsed: parsedEpisode(files[0] ?? '', 1, [1]), candidate: bear, details: bearDetails },
          { parsed: parsedEpisode(files[1] ?? '', 1, [2]), candidate: bear, details: bearDetails },
          { parsed: parsedEpisode(files[2] ?? '', 2, [1]), candidate: bear, details: bearDetails },
        ],
        lib,
      );
      const ids = items.map((item) => item.id);
      return { lib, items, show: join(lib, 'The Bear (2022)'), ids };
    }
    const names = (item: PlanItem | undefined) =>
      companions(item).map((op) => op.destination.split('/').slice(-2).join('/'));

    it('marks only the show’s and the seasons’ files as shared', async () => {
      const { items } = await threeEpisodes();
      const shared = items.flatMap((item) => companions(item).filter((op) => op.shared));
      expect(shared.map((op) => op.destination.split('/').at(-1)).sort()).toEqual([
        'fanart.jpg',
        'poster.jpg',
        'season01-poster.jpg',
        'season02-poster.jpg',
        'tvshow.nfo',
      ]);
    });

    it('hands them to a chosen episode under the same folder', async () => {
      const { items, ids } = await threeEpisodes();
      const [second, third] = selectItems(items, new Set([ids[1] ?? '', ids[2] ?? '']));

      expect(names(second)).toEqual([
        'Season 01/The Bear - s01e02.nfo',
        'The Bear (2022)/tvshow.nfo',
        'The Bear (2022)/poster.jpg',
        'The Bear (2022)/fanart.jpg',
        'The Bear (2022)/season01-poster.jpg',
      ]);
      expect(names(third)).toEqual([
        'Season 02/The Bear - s02e01.nfo',
        'The Bear (2022)/season02-poster.jpg',
      ]);
    });

    it('hands a season’s poster to any chosen episode of the show, since it lies in its folder', async () => {
      const { items, ids } = await threeEpisodes();
      const [third] = selectItems(items, new Set([ids[2] ?? '']));
      expect(names(third)).toContain('The Bear (2022)/season01-poster.jpg');
      expect(names(third)).toContain('The Bear (2022)/tvshow.nfo');
    });

    it('changes nothing when the episode carrying them is chosen', async () => {
      const { items, ids } = await threeEpisodes();
      expect(selectItems(items, new Set([ids[0] ?? '', ids[2] ?? '']))).toEqual([
        items[0],
        items[2],
      ]);
    });

    it('writes them when the selection runs', async () => {
      const { items, ids, show } = await threeEpisodes();
      await executePlan(
        {
          id: 'p',
          createdAt: '',
          profileId: 'kodi',
          destinationRoot: show,
          mode: 'copy',
          items: selectItems(items, new Set([ids[1] ?? ''])),
        },
        { journal: new MemoryJournal(), fetchImage: () => Promise.resolve(new Uint8Array([1])) },
      );
      expect((await readdir(show)).sort()).toEqual([
        'Season 01',
        'fanart.jpg',
        'poster.jpg',
        'season01-poster.jpg',
        // Season 2's poster too: it lies in the show's folder, so the chosen episode adopts it.
        'season02-poster.jpg',
        'tvshow.nfo',
      ]);
    });
  });

  it('puts every episode of a double file in its NFO', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'a.mkv'));

    const { items } = await planWith(
      [{ parsed: parsedEpisode(source, 1, [1, 2]), candidate: bear, details: bearDetails }],
      lib,
    );

    const nfo = companions(items[0]).find(
      (op) => op.type === 'write-file' && op.destination.endsWith('e02.nfo'),
    );
    expect(nfo?.type === 'write-file' && nfo.content.match(/<episodedetails>/g)).toHaveLength(2);
  });

  it('leaves an NFO that was already there where it is, and writes its own', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));
    const foreign = await put(join(src, 'Dune.2021.nfo'));
    const profile = {
      ...kodi(),
      nfo: { format: 'kodi' as const, movie: '{file}.nfo', episode: '{file}.nfo' },
    };

    const { items } = await planWith(
      [{ parsed: parsedMovie(source), candidate: dune, details: duneDetails }],
      lib,
      profile,
    );

    const ops = items[0]?.operations ?? [];
    expect(ops.some((op) => op.type === 'transfer' && op.source === foreign)).toBe(false);
    expect(
      ops.filter((op) => op.type === 'write-file' && op.destination.endsWith('.nfo')),
    ).toHaveLength(1);
  });

  it('does not carry a movie’s `<video>.nfo` along when `movie.nfo` is written, but keeps its subtitles', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));
    const foreign = await put(join(src, 'Dune.2021.nfo'));
    const subtitle = await put(join(src, 'Dune.2021.fr.srt'));

    const { items } = await planWith(
      [{ parsed: parsedMovie(source), candidate: dune, details: duneDetails }],
      lib,
    );

    const ops = items[0]?.operations ?? [];
    expect(ops.some((op) => op.type === 'transfer' && op.source === foreign)).toBe(false);
    expect(ops.some((op) => op.type === 'transfer' && op.source === subtitle)).toBe(true);
    expect(ops.some((op) => op.type === 'write-file' && op.destination.endsWith('movie.nfo'))).toBe(
      true,
    );
  });

  it('keeps a movie written flat from sharing a fixed file name', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));
    const flat = (nfoName: string) =>
      parseProfile(`
id: flat
episodeRangeSeparator: '-e'
templates:
  movieFolder: ''
  movieFile: '{title} ({year})'
  seriesFolder: '{title}'
  seasonFolder: 'S{season:02}'
  episodeFile: '{title}'
nfo: { format: kodi, movie: '${nfoName}', episode: '{file}.nfo' }
artwork:
  - { kind: poster, name: poster.jpg }
filesystem: { forbidden: posix, replacement: '', maxSegmentBytes: 255 }
`);
    const input = { parsed: parsedMovie(source), candidate: dune, details: duneDetails };

    expect(companions((await planWith([input], lib, flat('movie.nfo'))).items[0])).toEqual([]);
    expect(
      companions((await planWith([input], lib, flat('{file}.nfo'))).items[0]).map(
        (op) => op.destination,
      ),
    ).toEqual([join(lib, 'Dune (2021).nfo')]);
  });

  it('plans nothing beside an item that is held back', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const source = await put(join(src, 'Dune.2021.mkv'));
    await put(join(lib, 'Dune (2021)', 'Dune (2021).mkv'));

    const { items } = await planWith(
      [{ parsed: parsedMovie(source), candidate: dune, details: duneDetails }],
      lib,
    );

    expect(items[0]?.status).toBe('conflict');
    expect(items[0]?.operations).toEqual([]);
  });
});

describe('createPlan: an organized library that lacks its NFO and images', () => {
  const planIn = (inputs: PlanInput[], lib: string, extra: Partial<PlannerOptions> = {}) =>
    createPlan(inputs, {
      profile: kodi(),
      destinationRoot: lib,
      mode: 'move',
      imageUrl,
      newId: counter(),
      ...extra,
    });

  const organizedDune = async (lib: string) => {
    const source = await put(join(lib, 'Dune (2021)', 'Dune (2021).mkv'));
    return { parsed: parsedMovie(source), candidate: dune, details: duneDetails };
  };

  it('plans only the missing files, with no transfer', async () => {
    const lib = await makeDir();
    const input = await organizedDune(lib);
    await put(join(lib, 'Dune (2021)', 'poster.jpg'));

    const { items } = await planIn([input], lib);

    expect(items[0]?.status).toBe('ready');
    // What is already there is left out, not reported as skipped on every rescan.
    expect(items[0]?.operations.map((op) => [op.type, op.destination])).toEqual([
      ['write-file', join(lib, 'Dune (2021)', 'movie.nfo')],
      ['download', join(lib, 'Dune (2021)', 'fanart.jpg')],
    ]);
  });

  it('stays in place once nothing is missing', async () => {
    const lib = await makeDir();
    const input = await organizedDune(lib);
    await Promise.all(
      ['movie.nfo', 'poster.jpg', 'fanart.jpg'].map((name) => put(join(lib, 'Dune (2021)', name))),
    );

    const { items } = await planIn([input], lib);

    expect(items[0]?.status).toBe('in-place');
    expect(items[0]?.operations).toEqual([]);
  });

  it('plans again, as replacements, the files Kinoshelf wrote when the work was corrected', async () => {
    const lib = await makeDir();
    const input = await organizedDune(lib);
    const nfo = await put(join(lib, 'Dune (2021)', 'movie.nfo'), 'the wrong work');
    const poster = await put(join(lib, 'Dune (2021)', 'poster.jpg'), 'the wrong poster');
    // The fanart is the user's own: never replaced.
    await put(join(lib, 'Dune (2021)', 'fanart.jpg'), 'mine');

    const { items } = await planIn([input], lib, {
      replaces: true,
      madeByUs: (path) => Promise.resolve(path === nfo || path === poster),
    });

    expect(items[0]?.status).toBe('ready');
    expect(items[0]?.operations.map((op) => [op.type, op.destination, 'replace' in op])).toEqual([
      ['write-file', nfo, true],
      ['download', poster, true],
    ]);
  });

  it('leaves what is there alone unless the work was corrected', async () => {
    const lib = await makeDir();
    const input = await organizedDune(lib);
    const nfo = await put(join(lib, 'Dune (2021)', 'movie.nfo'), 'x');

    const { items } = await planIn([input], lib, { madeByUs: () => Promise.resolve(true) });

    expect(items[0]?.operations.map((op) => op.destination)).not.toContain(nfo);
  });

  it('stays in place when nothing is known about the work', async () => {
    const lib = await makeDir();
    const { parsed, candidate } = await organizedDune(lib);
    const input = { parsed, candidate };

    expect((await planIn([input], lib)).items[0]?.status).toBe('in-place');
  });

  it('is not mistaken for a duplicate when episodes of a show all ask for the show files', async () => {
    const lib = await makeDir();
    const show = join(lib, 'The Bear (2022)');
    const files = await Promise.all(
      [1, 2].map((n) => put(join(show, 'Season 01', `The Bear - s01e0${n}.mkv`))),
    );
    // The first episode already has its NFO; the show files are missing for both.
    await put(join(show, 'Season 01', 'The Bear - s01e01.nfo'));
    await Promise.all(
      ['poster.jpg', 'fanart.jpg', 'season01-poster.jpg'].map((name) => put(join(show, name))),
    );

    const { items } = await planIn(
      files.map((file, index) => ({
        parsed: parsedEpisode(file, 1, [index + 1]),
        candidate: bear,
        details: bearDetails,
      })),
      lib,
    );

    expect(items.map((item) => item.status)).toEqual(['ready', 'ready']);
    expect(items[0]?.operations.map((op) => op.destination)).toEqual([join(show, 'tvshow.nfo')]);
    expect(items[1]?.operations.map((op) => op.destination)).toEqual([
      join(show, 'Season 01', 'The Bear - s01e02.nfo'),
    ]);
  });

  it('leaves in place an episode whose only missing file was claimed by an earlier one', async () => {
    const lib = await makeDir();
    const show = join(lib, 'The Bear (2022)');
    const files = await Promise.all(
      [1, 2].map((n) => put(join(show, 'Season 01', `The Bear - s01e0${n}.mkv`))),
    );
    await Promise.all([1, 2].map((n) => put(join(show, 'Season 01', `The Bear - s01e0${n}.nfo`))));
    await Promise.all(['poster.jpg', 'fanart.jpg'].map((name) => put(join(show, name))));
    await put(join(show, 'Season 01', 'poster.jpg'));
    await put(join(show, 'season01-poster.jpg'));

    const { items } = await planIn(
      files.map((file, index) => ({
        parsed: parsedEpisode(file, 1, [index + 1]),
        candidate: bear,
        details: bearDetails,
      })),
      lib,
    );

    expect(items.map((item) => item.status)).toEqual(['ready', 'in-place']);
    expect(items[1]?.operations).toEqual([]);
  });

  it('runs and undoes with the video untouched', async () => {
    const lib = await makeDir();
    const input = await organizedDune(lib);
    const { items, ...rest } = await planIn([input], lib);
    const journal = new MemoryJournal();

    const batch = await executePlan(
      { ...rest, items },
      {
        journal,
        newId: counter('x'),
        fetchImage: () => Promise.resolve(new Uint8Array([1, 2, 3])),
      },
    );

    const folder = join(lib, 'Dune (2021)');
    expect(batch.items[0]?.results.map((result) => result.status)).toEqual([
      'done',
      'done',
      'done',
    ]);
    expect((await readdir(folder)).sort()).toEqual([
      'Dune (2021).mkv',
      'fanart.jpg',
      'movie.nfo',
      'poster.jpg',
    ]);

    await undoLastBatch(journal);
    expect(await readdir(folder)).toEqual(['Dune (2021).mkv']);
  });
});

describe('createPlan: the NFO of a work kept in several versions', () => {
  const nfoProfile = buildProfile({ naming: 'no-id', metadata: 'nfo' });
  const planIn = (inputs: PlanInput[], lib: string, mode: 'copy' | 'move' = 'move') =>
    createPlan(inputs, { profile: nfoProfile, destinationRoot: lib, mode, newId: counter() });
  const season = (lib: string) => join(lib, 'The Bear (2022)', 'Season 01');
  const episode = (version: string) => `The Bear (2022) - s01e01 - ${version}`;

  const writes = (item: PlanItem | undefined) =>
    (item?.operations ?? []).flatMap((op) => (op.type === 'write-file' ? [op] : []));

  // The show's own files (`tvshow.nfo`) are left out: only what belongs to one video counts here.
  const episodeNfo = (item: PlanItem | undefined) =>
    writes(item)
      .map((op) => op.destination)
      .filter((path) => path.includes('Season 01'));

  it('writes only the NFO a version in place lacks, with the content of its sibling', async () => {
    const lib = await makeDir();
    const files = await Promise.all(
      ['1080p', '2160p'].map((version) => put(join(season(lib), `${episode(version)}.mkv`))),
    );
    // Both versions are in place and neither has an NFO: each is given its own, the same text.
    const inputs = files.map((file) => ({
      parsed: parsedEpisode(file, 1, [1]),
      candidate: bear,
      details: bearDetails,
    }));

    const both = (await planIn(inputs, lib)).items;
    const [first, second] = both.map((item) => writes(item).filter((op) => !op.shared));
    expect(first?.map((op) => op.destination)).toEqual([
      join(season(lib), `${episode('1080p')}.nfo`),
    ]);
    expect(second?.map((op) => op.destination)).toEqual([
      join(season(lib), `${episode('2160p')}.nfo`),
    ]);
    expect(first?.[0]?.content).toBe(second?.[0]?.content);

    // One already has its NFO: only the other is planned.
    await put(join(season(lib), `${episode('1080p')}.nfo`));
    const rest = (await planIn(inputs, lib)).items;
    expect(episodeNfo(rest[0])).toEqual([]);
    expect(episodeNfo(rest[1])).toEqual([join(season(lib), `${episode('2160p')}.nfo`)]);
  });

  it('gives a version that arrives its own NFO, as its sibling has', async () => {
    const [src, lib] = [await makeDir(), await makeDir()];
    const present = await put(join(season(lib), `${episode('1080p')}.mkv`));
    await put(join(season(lib), `${episode('1080p')}.nfo`));
    const arriving = await put(join(src, 'The.Bear.S01E01.2160p.WEB.mkv'));

    const { items } = await planIn(
      [present, arriving].map((file) => ({
        // The parser reads the size from the name of the file that arrives.
        parsed: {
          ...parsedEpisode(file, 1, [1]),
          ...(file === arriving && { screenSize: '2160p' }),
        },
        candidate: bear,
        details: bearDetails,
      })),
      lib,
      'copy',
    );

    expect(episodeNfo(items[0])).toEqual([]);
    expect(episodeNfo(items[1])).toEqual([join(season(lib), `${episode('2160p')}.nfo`)]);
  });

  it('plans one movie.nfo for two versions of a movie', async () => {
    const lib = await makeDir();
    const folder = join(lib, 'Dune (2021)');
    const files = await Promise.all(
      ['1080p', '2160p'].map((version) => put(join(folder, `Dune (2021) - ${version}.mkv`))),
    );

    const { items } = await planIn(
      files.map((file) => ({ parsed: parsedMovie(file), candidate: dune, details: duneDetails })),
      lib,
    );

    const destinations = items.flatMap((item) => writes(item).map((op) => op.destination));
    expect(destinations).toEqual([join(folder, 'movie.nfo')]);
  });
});

describe('createPlan: an episode matched again to another show', () => {
  const nfoProfile = buildProfile({ naming: 'no-id', metadata: 'nfo' });
  const foundation = series(93740, 'Foundation', 2021);
  const foundationDetails: SeriesDetails = {
    ...bearDetails,
    id: { provider: 'tmdb', id: 93740 },
    title: 'Foundation',
    originalTitle: 'Foundation',
    seasons: [{ season: 1 }],
  };

  /** The Bear's first episode with the NFO Kinoshelf wrote for it, now claimed by Foundation. */
  async function wronglyNamed() {
    const lib = await makeDir();
    const episode = await put(
      join(lib, 'The Bear (2022)', 'Season 01', 'The Bear (2022) - s01e01.mkv'),
    );
    const old = await put(
      join(lib, 'The Bear (2022)', 'Season 01', 'The Bear (2022) - s01e01.nfo'),
      '<episodedetails>The Bear</episodedetails>',
    );
    const input: PlanInput = {
      parsed: parsedEpisode(episode, 1, [1]),
      candidate: foundation,
      details: foundationDetails,
    };
    return { lib, old, input };
  }
  const plan = (input: PlanInput, lib: string, extra: Partial<PlannerOptions> = {}) =>
    createPlan([input], {
      profile: nfoProfile,
      destinationRoot: lib,
      mode: 'move',
      newId: counter(),
      ...extra,
    });
  const target = (lib: string) =>
    join(lib, 'Foundation (2021)', 'Season 01', 'Foundation (2021) - s01e01.nfo');

  it('writes the new show’s NFO instead of carrying the old one along, when Kinoshelf wrote it', async () => {
    const { lib, old, input } = await wronglyNamed();

    const { items } = await plan(input, lib, { madeByUs: (path) => Promise.resolve(path === old) });

    const ops = items[0]?.operations ?? [];
    expect(ops.filter((op) => op.type === 'transfer' && op.source === old)).toEqual([]);
    expect(
      ops.filter((op) => op.type === 'write-file' && op.destination === target(lib)),
    ).toHaveLength(1);
  });

  it('leaves an NFO somebody else wrote where it is: Kinoshelf writes its own', async () => {
    const { lib, old, input } = await wronglyNamed();

    const { items } = await plan(input, lib, { madeByUs: () => Promise.resolve(false) });

    const ops = items[0]?.operations ?? [];
    expect(ops.filter((op) => op.type === 'transfer' && op.source === old)).toEqual([]);
    expect(
      ops.filter((op) => op.type === 'write-file' && op.destination === target(lib)),
    ).toHaveLength(1);
  });

  it('keeps carrying it when nothing would replace it, so a profile without NFO loses none', async () => {
    const { lib, old, input } = await wronglyNamed();

    const withoutDetails: PlanInput = { parsed: input.parsed, candidate: input.candidate };
    const { items } = await plan(withoutDetails, lib, {
      madeByUs: () => Promise.resolve(true),
    });

    const ops = items[0]?.operations ?? [];
    expect(ops.filter((op) => op.type === 'transfer' && op.source === old)).toHaveLength(1);
  });
});
