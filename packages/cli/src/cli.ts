import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Database, Journal } from '@kinoshelf/core';
import { Command, CommanderError } from 'commander';
import {
  analyze,
  cleanupStaleTemporaryFiles,
  destinationRoots,
  configDirectory,
  discoverVideos,
  executePlan,
  GuessitParser,
  KinoshelfError,
  loadConfig,
  madeByUs,
  openConfigDatabase,
  openConfigDatabaseReadOnly,
  MemoryJournal,
  SqliteJournal,
  removeOrphanFolders,
  tidyForeignFiles,
  tidySubtitles,
  tidyReport,
  undoBatch,
  undoLastBatch,
  type Config,
  type MetadataProvider,
} from '@kinoshelf/core';
import {
  MemoryCache,
  SqliteHttpCache,
  tmdbFromEnv,
  type HttpCache,
} from '@kinoshelf/provider-tmdb';
import { CliError } from './errors.js';
import {
  createTranslator,
  describeError,
  detectLocale,
  formatBytes,
  isLocale,
  type Locale,
  type Translate,
} from '@kinoshelf/i18n';
import {
  analysisToJson,
  cleanupToJson,
  tidyFilesToJson,
  tidyFoldersToJson,
  tidySubtitlesToJson,
  renderTidyFiles,
  renderTidySubtitles,
  tidyToJson,
  renderTidyFolders,
  renderAnalysis,
  renderBatch,
  renderCleanup,
  renderTidy,
  renderUndo,
} from './render.js';
import { resolveSettings, type CommonOptions } from './settings.js';
import { runSubmit } from './submit.js';

export interface Io {
  out(line: string): void;
  err(line: string): void;
  /** Transient progress text; absent when the output is not a terminal. */
  progress?(text: string): void;
}

export interface CliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly io: Io;
  /** Replaces TMDB, for tests. */
  readonly createProvider?: (options: { language: string; cache: HttpCache }) => MetadataProvider;
  /** Replaces the network for `submit`, for tests. */
  readonly fetch?: typeof fetch;
  /** Replaces the clock, so a test can age files without waiting. */
  readonly now?: () => number;
  /** What `--version` prints. */
  readonly version?: string;
  /**
   * Running as the standalone binary, which also starts the server: its commands are listed in the
   * help (they are answered before the CLI is reached, see `packages/sea`).
   */
  readonly standalone?: boolean;
}

interface RunOptions extends CommonOptions {
  readonly json?: boolean;
  readonly apply?: boolean;
}

/** Reads `--name value` / `--name=value` from argv before the real parsing. */
function peekOption(argv: readonly string[], name: string): string | undefined {
  for (const [index, arg] of argv.entries()) {
    if (arg === name) {
      return argv[index + 1];
    }
    if (arg.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1);
    }
  }
  return undefined;
}

interface Context {
  readonly t: Translate;
  readonly locale: Locale;
  readonly config: Config;
  readonly configDir: string;
  readonly deps: CliDeps;
}

async function openDatabase(context: Context): Promise<Database> {
  return openConfigDatabase(context.configDir);
}

/** What a run reads and writes: the database, or memory when a simulation cannot open it. */
interface Storage {
  readonly cache: HttpCache;
  readonly journal: Journal;
  readonly close: () => void;
}

/**
 * The storage of a command that does not write (`scan`, `process` without `--apply`). It uses the
 * database when it can be opened (the TMDB cache is then kept from one run to the next), and
 * otherwise (a config folder that is read-only, or one that cannot be made) keeps both in memory
 * and says so: a simulation must not fail for lack of a place to write.
 */
async function simulationStorage(context: Context): Promise<Storage> {
  let database: Database | undefined;
  try {
    database = await openDatabase(context);
    return {
      cache: new SqliteHttpCache(database),
      journal: new SqliteJournal(database),
      close: () => {
        database?.close();
      },
    };
  } catch {
    database?.close();
    context.deps.io.err(context.t('notice.read-only-config', { path: context.configDir }));
    return { cache: new MemoryCache(), journal: new MemoryJournal(), close: () => undefined };
  }
}

/**
 * The journal an undo that only checks reads: the usual one, else the database opened read-only
 * (a config folder nobody can write), else an empty one when there is no database at all.
 */
async function checkJournal(context: Context): Promise<{ journal: Journal; close: () => void }> {
  try {
    const database = await openDatabase(context);
    return { journal: new SqliteJournal(database), close: () => database.close() };
  } catch {
    // Fall through to the read-only open.
  }
  try {
    const database = await openConfigDatabaseReadOnly(context.configDir);
    if (database) {
      return {
        journal: new SqliteJournal(database, { readOnly: true }),
        close: () => database.close(),
      };
    }
  } catch {
    // Unreadable: nothing can be said to be journaled.
  }
  return { journal: new MemoryJournal(), close: () => undefined };
}

function makeProvider(context: Context, language: string, cache: HttpCache): MetadataProvider {
  if (context.deps.createProvider) {
    return context.deps.createProvider({ language, cache });
  }
  return tmdbFromEnv({
    env: context.deps.env,
    config: context.config,
    configDir: context.configDir,
    language,
    cache,
  });
}

/** `scan` and `process` share everything but the right to write. */
async function runPipeline(
  kind: 'scan' | 'process',
  input: string,
  options: RunOptions,
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const source = resolve(input);
  let isFile: boolean;
  try {
    isFile = (await stat(source)).isFile();
  } catch {
    throw new KinoshelfError('discover.not-found', { path: source });
  }
  const settings = resolveSettings(options, context.config, {
    source,
    sourceIsFile: isFile,
    defaultToSource: kind === 'scan',
    locale: context.locale,
  });

  const writes = kind === 'process' && options.apply === true;
  const storage: Storage = writes
    ? await (async () => {
        const database = await openDatabase(context);
        return {
          cache: new SqliteHttpCache(database),
          journal: new SqliteJournal(database),
          close: () => {
            database.close();
          },
        };
      })()
    : await simulationStorage(context);
  try {
    const provider = makeProvider(context, settings.metadataLanguage, storage.cache);
    const files = await discoverVideos(source, undefined, undefined, {
      onUnreadable: (path) => {
        deps.io.err(t('report.unreadable', { path }));
      },
      onSkipped: ({ displayPath, size, largest }) => {
        deps.io.err(
          t('report.skipped-small', {
            path: displayPath,
            size: formatBytes(size),
            largest: formatBytes(largest),
          }),
        );
      },
    });
    const { journal } = storage;
    const analysis = await analyze(files, {
      parser: new GuessitParser(),
      provider,
      profile: settings.profile,
      destinationRoot: settings.destinations,
      mode: settings.mode,
      ...(settings.threshold !== undefined && { matching: { threshold: settings.threshold } }),
      madeByUs: (path: string) => madeByUs(journal, path),
      ...(deps.io.progress &&
        !options.json && {
          onProgress: (done: number, total: number) => deps.io.progress?.(`${done}/${total}`),
        }),
    }).finally(() => {
      // Cleared on a failure too: the error must not print after a half-written counter.
      deps.io.progress?.('');
    });

    const batch = writes ? await executePlan(analysis.plan, { journal }) : undefined;

    if (options.json) {
      deps.io.out(JSON.stringify(analysisToJson(analysis, batch), null, 2));
      return batch && renderBatch(batch, t).failed > 0 ? 1 : 0;
    }

    const render = { t, profile: settings.profile.id, mode: settings.mode };
    for (const line of renderAnalysis(analysis, render)) {
      deps.io.out(line);
    }
    if (batch) {
      deps.io.out('');
      const { lines, failed } = renderBatch(batch, t);
      lines.forEach((line) => {
        deps.io.out(line);
      });
      return failed > 0 ? 1 : 0;
    }
    if (analysis.entries.length > 0) {
      deps.io.out('');
      deps.io.out(t(kind === 'scan' ? 'notice.scan' : 'notice.dry-run'));
    }
    return 0;
  } finally {
    storage.close();
  }
}

async function runUndo(
  batch: string | undefined,
  options: { apply?: boolean },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const dryRun = options.apply !== true;
  const opened = dryRun
    ? await checkJournal(context)
    : await (async () => {
        const database = await openDatabase(context);
        return { journal: new SqliteJournal(database), close: () => database.close() };
      })();
  try {
    const { journal } = opened;
    if (batch !== undefined) {
      // A named batch is checked up front, so a typo is a usage error and not "nothing to undo".
      if (journal.entriesOf(batch).length === 0) {
        throw new CliError('undo.batch-not-found', { batch });
      }
      if (journal.isUndone(batch)) {
        throw new CliError('undo.batch-already-undone', { batch });
      }
    }
    const result =
      batch === undefined
        ? await undoLastBatch(journal, { dryRun })
        : await undoBatch(journal, batch, { dryRun });
    if (!result) {
      deps.io.out(t('undo.nothing'));
      return 0;
    }
    const { lines, failed } = renderUndo(result, t);
    lines.forEach((line) => {
      deps.io.out(line);
    });
    if (dryRun) {
      deps.io.out(t('undo.dry-run'));
    }
    return failed > 0 ? 1 : 0;
  } finally {
    opened.close();
  }
}

const DEFAULT_CLEANUP_AGE_HOURS = 24;

/** The folders to scan: those given, else the libraries organized in place (never an arrival folder). */
function cleanupRoots(folders: readonly string[], context: Context): string[] {
  if (folders.length > 0) {
    return folders.map((folder) => resolve(folder));
  }
  const configured = destinationRoots(context.config);
  if (configured.length === 0) {
    throw new CliError('cleanup.no-folder', { path: join(context.configDir, 'config.yaml') });
  }
  return [...new Set(configured.map((folder) => resolve(folder)))];
}

async function runCleanup(
  folders: readonly string[],
  options: { olderThan?: string; apply?: boolean; json?: boolean },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const hours =
    options.olderThan === undefined ? DEFAULT_CLEANUP_AGE_HOURS : Number(options.olderThan);
  if (options.olderThan !== undefined && (options.olderThan.trim() === '' || Number.isNaN(hours))) {
    throw new CliError('config.invalid-value', {
      value: options.olderThan,
      option: '--older-than',
    });
  }
  const roots = cleanupRoots(folders, context);
  const dryRun = options.apply !== true;

  const files = await cleanupStaleTemporaryFiles(roots, {
    olderThanHours: hours,
    dryRun,
    ...(deps.now && { now: deps.now }),
  });

  if (options.json) {
    deps.io.out(JSON.stringify(cleanupToJson(roots, hours, dryRun, files), null, 2));
  } else {
    for (const line of renderCleanup(files, { roots, hours, dryRun }, t)) {
      deps.io.out(line);
    }
  }
  return files.some((file) => file.status === 'failed') ? 1 : 0;
}

/**
 * A report on what clutters the libraries organized in place (an arrival folder has no work to
 * tidy); with `--folders`, the folders with no video are taken out, a dry run unless `--apply`.
 */
async function runTidy(
  options: {
    library?: string;
    json?: boolean;
    folders?: boolean;
    files?: boolean;
    subtitles?: boolean;
    withNfo?: boolean;
    apply?: boolean;
  },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const typed = (context.config.libraries ?? []).flatMap((library) =>
    library.type ? [{ id: library.id, type: library.type, source: library.source }] : [],
  );
  if (typed.length === 0) {
    throw new CliError('tidy.no-library', { path: join(context.configDir, 'config.yaml') });
  }
  const chosen =
    options.library === undefined ? typed : typed.filter(({ id }) => id === options.library);
  if (chosen.length === 0) {
    throw new CliError('config.library-unknown', {
      id: options.library ?? '',
      ids: typed.map(({ id }) => id).join(', '),
    });
  }
  if (options.folders || options.files || options.subtitles) {
    // Several can be asked at once: a batch each per library, each undone on its own.
    const codes = [];
    if (options.folders) {
      codes.push(await runTidyFolders(chosen, options, context));
    }
    if (options.files) {
      codes.push(await runTidyFiles(chosen, options, context));
    }
    if (options.subtitles) {
      codes.push(await runTidySubtitles(chosen, options, context));
    }
    return Math.max(...codes);
  }
  const reports = [];
  for (const library of chosen) {
    reports.push(await tidyReport(library));
  }
  if (options.json) {
    deps.io.out(JSON.stringify(tidyToJson(reports), null, 2));
  } else {
    for (const line of renderTidy(reports, t)) {
      deps.io.out(line);
    }
  }
  return 0;
}

async function runTidyFolders(
  libraries: readonly { id: string; type: 'movie' | 'series'; source: string }[],
  options: { json?: boolean; apply?: boolean },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const dryRun = options.apply !== true;
  const backupDir = join(context.configDir, 'replaced');
  // A dry run writes nothing, the config folder included (it may be mounted read-only, and opening
  // the database would apply migrations): the journal is only needed to record what is done.
  const database = dryRun ? undefined : await openDatabase(context);
  try {
    const journal = database ? new SqliteJournal(database) : new MemoryJournal();
    const runs = [];
    for (const library of libraries) {
      const { batchId, folders } = await removeOrphanFolders(library, {
        journal,
        backupDir,
        dryRun,
      });
      runs.push({ library, batchId, folders });
    }
    if (options.json) {
      deps.io.out(JSON.stringify(tidyFoldersToJson(runs, dryRun), null, 2));
      return runs.some((run) => run.folders.some((f) => f.status === 'failed')) ? 1 : 0;
    }
    const { lines, failed } = renderTidyFolders(
      runs,
      new Map(runs.map((run) => [run.library.id, run.batchId])),
      { dryRun, backupDir },
      t,
    );
    lines.forEach((line) => {
      deps.io.out(line);
    });
    return failed > 0 ? 1 : 0;
  } finally {
    database?.close();
  }
}

async function runTidyFiles(
  libraries: readonly { id: string; type: 'movie' | 'series'; source: string }[],
  options: { json?: boolean; apply?: boolean; withNfo?: boolean },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const dryRun = options.apply !== true;
  const backupDir = join(context.configDir, 'replaced');
  // A dry run writes nothing, the config folder included (it may be mounted read-only, and opening
  // the database would apply migrations): the journal is only needed to record what is done.
  const database = dryRun ? undefined : await openDatabase(context);
  try {
    const journal = database ? new SqliteJournal(database) : new MemoryJournal();
    const runs = [];
    // Foreign metadata is a movie library's matter: a series' NFO and images are named after the video by design.
    for (const library of libraries.filter(({ type }) => type === 'movie')) {
      const { batchId, files } = await tidyForeignFiles(library, {
        journal,
        backupDir,
        dryRun,
        includeNfo: options.withNfo === true,
      });
      runs.push({ library, batchId, files });
    }
    if (options.json) {
      deps.io.out(JSON.stringify(tidyFilesToJson(runs, dryRun), null, 2));
      return runs.some((run) => run.files.some((f) => f.status === 'failed')) ? 1 : 0;
    }
    const { lines, failed } = renderTidyFiles(
      runs,
      new Map(runs.map((run) => [run.library.id, run.batchId])),
      { dryRun, backupDir },
      t,
    );
    lines.forEach((line) => {
      deps.io.out(line);
    });
    return failed > 0 ? 1 : 0;
  } finally {
    database?.close();
  }
}

async function runTidySubtitles(
  libraries: readonly { id: string; type: 'movie' | 'series'; source: string }[],
  options: { json?: boolean; apply?: boolean },
  context: Context,
): Promise<number> {
  const { t, deps } = context;
  const dryRun = options.apply !== true;
  // A dry run writes nothing, the config folder included: the journal is only needed to record moves.
  const database = dryRun ? undefined : await openDatabase(context);
  try {
    const journal = database ? new SqliteJournal(database) : new MemoryJournal();
    const runs = [];
    // Movies and series alike: a video already named as the profile wants never went through `analyze`.
    for (const library of libraries) {
      const { batchId, files, left } = await tidySubtitles(library, { journal, dryRun });
      runs.push({ library, batchId, files, left });
    }
    if (options.json) {
      deps.io.out(JSON.stringify(tidySubtitlesToJson(runs, dryRun), null, 2));
      return runs.some((run) => run.files.some((f) => f.status === 'failed')) ? 1 : 0;
    }
    const { lines, failed } = renderTidySubtitles(
      runs,
      new Map(runs.map((run) => [run.library.id, run.batchId])),
      { dryRun },
      t,
    );
    lines.forEach((line) => {
      deps.io.out(line);
    });
    return failed > 0 ? 1 : 0;
  } finally {
    database?.close();
  }
}

function buildProgram(context: Context, exit: { code: number }): Command {
  const { t } = context;
  const program = new Command('kinoshelf')
    .description(t('help.description'))
    .version(context.deps.version ?? '0.0.0', '-V, --version', t('help.opt.version'))
    .option('--lang <fr|en>', t('help.opt.lang'))
    .option('--config-dir <dir>', t('help.opt.config-dir'))
    .exitOverride()
    .configureOutput({
      writeOut: (text) => {
        context.deps.io.out(text.trimEnd());
      },
      writeErr: (text) => {
        context.deps.io.err(text.trimEnd());
      },
    });

  const common = (command: Command): Command =>
    command
      .option('--library <id>', t('help.opt.library'))
      .option('--dest <dir>', t('help.opt.dest'))
      .option('--dest-movies <dir>', t('help.opt.dest-movies'))
      .option('--dest-series <dir>', t('help.opt.dest-series'))
      .option('--naming <naming>', t('help.opt.naming'))
      .option('--metadata <metadata>', t('help.opt.metadata'))
      .option('--mode <mode>', t('help.opt.mode'))
      .option('--threshold <score>', t('help.opt.threshold'))
      .option('--metadata-language <code>', t('help.opt.metadata-language'))
      .option('--json', t('help.opt.json'))
      .exitOverride();

  const act = (task: () => Promise<number>) => async (): Promise<void> => {
    exit.code = await task();
  };

  common(
    program.command('scan').description(t('help.scan')).argument('<source>', t('help.arg.source')),
  ).action((source: string, options: RunOptions) =>
    act(() => runPipeline('scan', source, options, context))(),
  );

  common(
    program
      .command('process')
      .description(t('help.process'))
      .argument('<path>', t('help.arg.path'))
      .option('--apply', t('help.opt.apply')),
  ).action((path: string, options: RunOptions) =>
    act(() => runPipeline('process', path, options, context))(),
  );

  program
    .command('undo')
    .description(t('help.undo'))
    .argument('[batch]', t('help.arg.batch'))
    .option('--apply', t('help.opt.apply'))
    .exitOverride()
    .action((batch: string | undefined, options: { apply?: boolean }) =>
      act(() => runUndo(batch, options, context))(),
    );

  program
    .command('submit')
    .description(t('help.submit'))
    .argument('<path>', t('help.arg.path'))
    .option('--url <url>', t('help.opt.url'))
    .option('--apply', t('help.opt.submit-apply'))
    .option('--json', t('help.opt.json'))
    .exitOverride()
    .action((path: string, options: { url?: string; apply?: boolean; json?: boolean }) =>
      act(() => runSubmit(path, options, context))(),
    );

  program
    .command('cleanup')
    .description(t('help.cleanup'))
    .argument('[folders...]', t('help.arg.folders'))
    .option('--older-than <hours>', t('help.opt.older-than'))
    .option('--apply', t('help.opt.apply'))
    .option('--json', t('help.opt.json'))
    .exitOverride()
    .action((folders: string[], options: { olderThan?: string; apply?: boolean; json?: boolean }) =>
      act(() => runCleanup(folders, options, context))(),
    );

  program
    .command('tidy')
    .description(t('help.tidy'))
    .option('--library <id>', t('help.opt.tidy-library'))
    .option('--folders', t('help.opt.tidy-folders'))
    .option('--files', t('help.opt.tidy-files'))
    .option('--subtitles', t('help.opt.tidy-subtitles'))
    .option('--with-nfo', t('help.opt.tidy-with-nfo'))
    .option('--apply', t('help.opt.apply'))
    .option('--json', t('help.opt.json'))
    .exitOverride()
    .action(
      (options: {
        library?: string;
        json?: boolean;
        folders?: boolean;
        files?: boolean;
        subtitles?: boolean;
        withNfo?: boolean;
        apply?: boolean;
      }) => act(() => runTidy(options, context))(),
    );

  if (context.deps.standalone) {
    program.command('serve').description(t('help.serve'));
    program.command('api-key').description(t('help.api-key'));
    program.command('notify').description(t('help.notify'));
  }

  return program;
}

/**
 * Failures that come from what was typed (a path that does not exist, no
 * destination, an age below the minimum): bad usage, exit 2, like an invalid option.
 */
const USAGE_ERRORS: ReadonlySet<string> = new Set([
  'cleanup.age-too-short',
  'config.destination-required',
  'discover.not-found',
]);

/** Runs the CLI and returns the exit code: 0 ok, 1 an operation or the run failed, 2 bad usage. */
export async function run(argv: readonly string[], deps: CliDeps): Promise<number> {
  const configDir = configDirectory(peekOption(argv, '--config-dir'), deps.env);
  const flagLocale = peekOption(argv, '--lang');

  let config: Config = {};
  let t = createTranslator(detectLocale(flagLocale, undefined, deps.env));
  try {
    config = await loadConfig(configDir);
  } catch (error) {
    if (error instanceof KinoshelfError) {
      deps.io.err(describeError(t, error.info));
      return 1;
    }
    throw error;
  }

  const locale = detectLocale(flagLocale, config.locale, deps.env);
  t = createTranslator(locale);
  if (flagLocale !== undefined && !isLocale(flagLocale)) {
    deps.io.err(
      describeError(
        t,
        new CliError('config.invalid-value', { value: flagLocale, option: '--lang' }),
      ),
    );
    return 2;
  }

  const exit = { code: 0 };
  const program = buildProgram({ t, locale, config, configDir, deps }, exit);
  try {
    await program.parseAsync([...argv], { from: 'user' });
    return exit.code;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    if (error instanceof KinoshelfError) {
      deps.io.err(describeError(t, error.info));
      return USAGE_ERRORS.has(error.info.code) ? 2 : 1;
    }
    if (error instanceof CliError) {
      deps.io.err(describeError(t, error));
      return 2;
    }
    throw error;
  }
}
