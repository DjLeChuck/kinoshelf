export type * from './types/media.js';
export type * from './types/parser.js';
export type * from './types/provider.js';
export type * from './types/details.js';
export type * from './types/matching.js';
export type * from './types/profile.js';
export type * from './types/operation.js';
export type * from './types/plan.js';
export type * from './types/journal.js';
export { BATCH_TYPES } from './types/journal.js';
export type * from './types/errors.js';
export { ERROR_CODES, type ErrorCode } from './error-codes.js';
export { errnoCode, KinoshelfError, throwIfCancelled } from './errors.js';
export { packageVersion } from './version.js';
export { effectiveCollection, withCollection, type CollectionOverride } from './collections.js';
export { loadProfileFile, parseProfile } from './profiles/loader.js';
export {
  buildProfile,
  DEFAULT_PROFILE_CHOICE,
  METADATAS,
  NAMINGS,
  type Metadata,
  type Naming,
  type ProfileChoice,
} from './profiles/build.js';
export {
  checkNaming,
  CUSTOM_NAME_FIELDS,
  NAME_KINDS,
  namingProblem,
  type CustomNames,
  type NamingExample,
  type NamingPreview,
  type NamingReport,
  type NamingWarning,
} from './profiles/naming.js';
export {
  parseTemplate,
  renderProfileTemplate,
  renderTemplate,
  type ParsedTemplate,
  type RenderContext,
  type TemplateValue,
  type TemplateVariables,
} from './profiles/template.js';
export { GuessitParser, type GuessitParserOptions } from './parsing/guessit-parser.js';
export { DEFAULT_THRESHOLD, type MatchingConfig, type ScoreWeights } from './matching/config.js';
export { Matcher } from './matching/matcher.js';
export type { EpisodeAcceptance } from './matching/score.js';
export { titleSimilarity } from './matching/title-similarity.js';
export {
  companionKindOf,
  companionsWritten,
  expectedNfoPaths,
  nfoCoverage,
  seriesNfoName,
  episodeThumbName,
  showFileNames,
  type CompanionKind,
  type NfoCoverage,
} from './planning/companions.js';
export {
  createPlan,
  selectItems,
  type PlanInput,
  type FileTraits,
  type PlannerOptions,
  hasVersionSibling,
} from './planning/planner.js';
export {
  findSubtitles,
  type ExternalSubtitle,
  type LeftBehind,
  type Sidecar,
} from './planning/sidecars.js';
export { pictureSize, versionLabel, versionLabels } from './planning/version.js';
export { DOOMED_SUFFIX, REPLACED_DIRECTORY, type Replacement } from './types/plan.js';
export {
  compareForReplacement,
  HDR_RANKING,
  PREFERABLE_CODECS,
  type PreferableCodec,
  type ReplaceCriterion,
  type ReplaceTraits,
  type ReplaceVerdict,
} from './planning/replacement.js';
export { executePlan, type ExecuteOptions } from './execution/executor.js';
export { madeByUs } from './execution/prune.js';
export { fetchImage, type ImageFetcher } from './execution/download.js';
export { replaceImage, type ReplaceImageOptions } from './execution/replace.js';
export {
  rewriteNfo,
  type RewriteNfoOptions,
  type RewriteNfoResult,
} from './execution/rewrite-nfo.js';
export { MemoryJournal } from './journal/memory-journal.js';
export { SqliteJournal } from './journal/sqlite-journal.js';
export { undoBatch, undoLastBatch, type UndoEntryResult, type UndoResult } from './journal/undo.js';
export {
  discoverVideos,
  isSample,
  tooSmall,
  VIDEO_EXTENSIONS,
  type DiscoveredFile,
  type SkippedVideo,
} from './pipeline/discover.js';
export {
  MetadataLoader,
  type LoadedMetadata,
  type MetadataLoaderOptions,
} from './pipeline/metadata.js';
export {
  analyze,
  classifyItem,
  mapLimited,
  type Analysis,
  type AnalysisEntry,
  type AnalyzeOptions,
  type Classification,
} from './pipeline/analyze.js';
export { clusterRelease, isTitledEpisode, voteRelease } from './pipeline/release.js';
export {
  configDirectory,
  DATABASE_FILE,
  editConfig,
  ensureConfigDirectory,
  PRIVATE_DIRECTORY,
  PRIVATE_FILE,
  restrictAccess,
  loadConfig,
  type Config,
  type ConfigEdit,
  type LibraryConfig,
  type NotifyConfig,
  type WatchConfig,
} from './config/config.js';
export { openConfigDatabase, openConfigDatabaseReadOnly } from './config/database.js';
export {
  destinationRoots,
  libraryId,
  libraryProfile,
  libraryOverrides,
  watchedFolders,
} from './config/libraries.js';
export {
  metadataLanguageFor,
  resolveSettings,
  type Settings,
  type SettingsContext,
  type SettingsOverrides,
} from './config/settings.js';
export {
  cleanupStaleTemporaryFiles,
  type CleanupOptions,
  type StaleFile,
} from './maintenance/stale-temporary.js';
export {
  tidyForeignFiles,
  type ForeignSkipReason,
  type TidiedForeignFile,
  type TidyForeignOptions,
  type TidyForeignResult,
} from './maintenance/tidy-foreign.js';
export {
  tidyMetadataFiles,
  type MetadataSkipReason,
  type TidiedMetadataFile,
  type TidyMetadataOptions,
  type TidyMetadataResult,
} from './maintenance/tidy-metadata.js';
export {
  tidySubtitles,
  type SubtitleSkipReason,
  type TidiedSubtitle,
  type TidySubtitlesOptions,
  type TidySubtitlesResult,
} from './maintenance/tidy-subtitles.js';
export {
  removeOrphanFolders,
  twinKey,
  type OrphanSkipReason,
  type TidiedFolder,
  type TidyOrphansOptions,
  type TidyOrphansResult,
} from './maintenance/tidy-orphans.js';
export {
  tidyReport,
  type ForeignFile,
  type ForeignKind,
  type OrphanFolder,
  type TidyLibrary,
  type TidyReport,
} from './maintenance/tidy-report.js';
export { applyMigrations } from './journal/migrations.js';
export {
  renderMovieNfo,
  renderSeriesNfo,
  renderEpisodeNfo,
  addImdbRating,
  imdbIdOf,
  type NfoOptions,
} from './nfo/nfo.js';
export { Database, Statement, type RunResult, type Transaction } from './sqlite/database.js';
export { BodyTooLargeError, readBounded } from './bounded-body.js';
