import type { ExternalId, ParsedMedia } from '../types/media.js';
import type { ScoreBreakdown, ScoreLimit, ScoredCandidate } from '../types/matching.js';
import type { Candidate, SeasonInfo } from '../types/provider.js';
import type { MatchingConfig } from './config.js';
import { installmentsOf } from './installment.js';
import { candidateTitleSimilarity, titleReadings } from './title-similarity.js';

/** Seasons by candidate key; `null` means the provider has no such season. */
export type SeasonLookup = ReadonlyMap<string, SeasonInfo | null>;

/**
 * Whether the owner accepted an episode of a series the provider does not list (a numbering of
 * its own, a season it lacks): such an episode counts as existing, so it is no longer held back.
 */
export type EpisodeAcceptance = (series: ExternalId, season: number, episode: number) => boolean;

export const candidateKey = (candidate: Candidate): string =>
  `${candidate.kind}:${candidate.id.provider}:${candidate.id.id}`;

/** Gap in years between the file and the candidate; `undefined` when either is unknown. */
function yearGap(parsed: ParsedMedia, candidate: Candidate): number | undefined {
  return parsed.year === undefined || candidate.year === undefined
    ? undefined
    : Math.abs(parsed.year - candidate.year);
}

/** From this gap on, the years are taken as pointing at different works. */
const YEAR_CONTRADICTION_GAP = 3;

// A file's year can be the first release, the local release, or a guess (`Kaamelott (2003)`
// where TMDB says 2005, `Le Bureau des Légendes (2020)` for a 2015 series), so it is never
// worth much alone. A movie still loses everything past two years: its year is often the only
// thing telling same-titled films apart, and nothing else checks it. A series keeps a floor,
// because its season and episode must exist as well, which a wrong series rarely satisfies.
const YEAR_CLOSENESS = {
  movie: [1, 0.7, 0.3, 0],
  series: [1, 0.8, 0.6, 0.3],
} as const;

function yearCloseness(parsed: ParsedMedia, candidate: Candidate): number {
  const gap = yearGap(parsed, candidate);
  if (gap === undefined) {
    return 0.5; // Nothing to compare: neither a confirmation nor a contradiction.
  }
  const table = YEAR_CLOSENESS[candidate.kind];
  return table[Math.min(gap, table.length - 1)] ?? 0;
}

/** True when both years are known and too far apart to be the same work. */
const yearContradicts = (parsed: ParsedMedia, candidate: Candidate): boolean =>
  (yearGap(parsed, candidate) ?? 0) >= YEAR_CONTRADICTION_GAP;

function kindCloseness(parsed: ParsedMedia, candidate: Candidate): number {
  if (parsed.kind === 'unknown') {
    return 0.5;
  }
  return (parsed.kind === 'movie') === (candidate.kind === 'movie') ? 1 : 0;
}

function episodeCloseness(
  parsed: ParsedMedia,
  candidate: Candidate,
  seasons: SeasonLookup,
  accepted: EpisodeAcceptance | undefined,
): number {
  if (parsed.kind === 'unknown') {
    return 0.5;
  }
  if (parsed.kind === 'movie') {
    return candidate.kind === 'movie' ? 1 : 0;
  }
  if (candidate.kind !== 'series' || parsed.season === undefined) {
    return 0;
  }
  const { season: seasonNumber } = parsed;
  // What the owner accepted is as good as what the provider lists, whole seasons it lacks included.
  const isAccepted = (episode: number): boolean =>
    accepted?.(candidate.id, seasonNumber, episode) ?? false;
  const season = seasons.get(candidateKey(candidate));
  if (!season) {
    // Missing season, or not looked up (the candidate was not a serious contender).
    return parsed.episodes.length > 0 && parsed.episodes.every(isAccepted) ? 1 : 0;
  }
  const available = new Set(season.episodes.map((e) => e.episode));
  return parsed.episodes.every((episode) => available.has(episode) || isAccepted(episode)) ? 1 : 0;
}

/** `1` the countries agree, `-1` both are known and differ, `0` nothing to compare. */
function countryAgreement(parsed: ParsedMedia, candidate: Candidate): -1 | 0 | 1 {
  if (parsed.country === undefined || !candidate.countries || candidate.countries.length === 0) {
    return 0;
  }
  return candidate.countries.includes(parsed.country) ? 1 : -1;
}

/**
 * The sequel a movie's file names without a marker, by a small number closing its title
 * (`Dragons 3`). A year (`Blade Runner 2049`) is not one: only one or two digits count, and a
 * title that is nothing but a number (`12`, `300`) has no sequel to name.
 */
function titleNumberOf(parsed: ParsedMedia): number | undefined {
  if (parsed.kind !== 'movie') {
    return undefined;
  }
  const match = /\S\s+(\d{1,2})$/u.exec(parsed.title?.trim() ?? '');
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The small numbers a title spells in digits (`Dragons 3 : Le Monde caché`), apart from years. */
const digitsOf = (title: string): number[] =>
  [...title.matchAll(/(?<![\p{L}\p{N}])(\d{1,2})(?![\p{L}\p{N}])/gu)].map((m) => Number(m[1]));

/**
 * `1` the installments agree, `-1` both name one and they differ, `0` nothing to compare. The file
 * names it with a marker (`Vol.2`, read by the parser) or as the number closing its title; the
 * candidate with a marker (`Part II`, `2ème partie`) or in digits.
 */
function volumeAgreement(parsed: ParsedMedia, candidate: Candidate): -1 | 0 | 1 {
  const wanted = parsed.volume ?? titleNumberOf(parsed);
  if (wanted === undefined) {
    return 0;
  }
  const titles = [candidate.title, candidate.originalTitle, ...candidate.alternativeTitles];
  const named = titles.flatMap(
    parsed.volume === undefined
      ? (title) => [...installmentsOf(title), ...digitsOf(title)]
      : installmentsOf,
  );
  if (named.length === 0) {
    return 0;
  }
  return named.includes(wanted) ? 1 : -1;
}

const knownIdMatches = (parsed: ParsedMedia, candidate: Candidate): boolean =>
  parsed.knownIds?.some(
    (known) => known.provider === candidate.id.provider && known.id === candidate.id.id,
  ) ?? false;

interface Raw {
  readonly candidate: Candidate;
  readonly similarity: number;
  readonly title: number;
  readonly year: number;
  readonly kind: number;
  readonly episodeExists: number;
  readonly country: number;
  readonly volume: number;
  readonly sum: number;
}

/**
 * Scores every candidate (0–100) and returns them best first.
 * Criteria: title similarity, year gap, movie/series consistency, season/episode existence,
 * margin over the runner-up, plus a guarded bonus for an id already present in the names.
 * An episode that does not exist, or an id in the names that the best candidate contradicts,
 * caps the scores just under the threshold.
 */
export function scoreCandidates(
  parsed: ParsedMedia,
  candidates: readonly Candidate[],
  seasons: SeasonLookup,
  config: MatchingConfig,
  accepted?: EpisodeAcceptance,
): ScoredCandidate[] {
  const { weights } = config;
  const readings = titleReadings(parsed);

  const raws: Raw[] = candidates.map((candidate) => {
    const similarity = candidateTitleSimilarity(readings, candidate);
    const agreement = countryAgreement(parsed, candidate);
    const volumes = volumeAgreement(parsed, candidate);
    const parts = {
      title: weights.title * similarity,
      year: weights.year * yearCloseness(parsed, candidate),
      kind: weights.kind * kindCloseness(parsed, candidate),
      episodeExists: weights.episodeExists * episodeCloseness(parsed, candidate, seasons, accepted),
      // Part of the raw sum, so it also widens or narrows the gap with the runner-up.
      country:
        agreement === -1
          ? -config.country.penalty
          : agreement === 1 && similarity >= config.country.minTitleSimilarity
            ? config.country.bonus
            : 0,
      volume:
        volumes === -1
          ? -config.volume.penalty
          : volumes === 1 && similarity >= config.volume.minTitleSimilarity
            ? config.volume.bonus
            : 0,
    };
    return {
      candidate,
      similarity,
      ...parts,
      sum:
        parts.title + parts.year + parts.kind + parts.episodeExists + parts.country + parts.volume,
    };
  });

  // The best rival of a candidate is the best sum, or the second best for the leader itself.
  const sums = raws.map((r) => r.sum);
  const bestSum = Math.max(...sums);
  const leader = sums.indexOf(bestSum);
  const second = Math.max(...sums.filter((_, i) => i !== leader));

  const scored = raws.map((raw, index): ScoredCandidate => {
    const rivalBest = index === leader ? second : bestSum;
    const gap = raws.length === 1 ? Infinity : raw.sum - rivalBest;
    const margin = weights.margin * Math.min(1, Math.max(0, gap / config.marginFullGap));

    // The id only counts when type and season/episode agree, the title is not alien and the
    // year (when both are known) does not contradict it.
    const knownId =
      knownIdMatches(parsed, raw.candidate) &&
      raw.kind > 0 &&
      raw.episodeExists > 0 &&
      raw.similarity >= config.knownId.minTitleSimilarity &&
      !yearContradicts(parsed, raw.candidate)
        ? config.knownId.bonus
        : 0;

    const breakdown: ScoreBreakdown = {
      title: raw.title,
      year: raw.year,
      kind: raw.kind,
      episodeExists: raw.episodeExists,
      margin,
      country: raw.country,
      volume: raw.volume,
      knownId,
    };
    const total = Math.min(100, Math.round(raw.sum + margin + knownId));

    // A season/episode the provider does not know is a red flag (wrong series, or another
    // numbering): however well the title and year agree, a human must look at it.
    const episodeMissing =
      parsed.kind === 'episode' && raw.candidate.kind === 'series' && raw.episodeExists === 0;
    const score = episodeMissing ? Math.min(total, config.threshold - 1) : total;

    // `null` is the provider saying there is no such season; absent is a season nobody asked for.
    const seasonMissing =
      parsed.kind === 'episode' &&
      raw.candidate.kind === 'series' &&
      seasons.get(candidateKey(raw.candidate)) === null;
    const yearOff = yearGap(parsed, raw.candidate);
    const limits: ScoreLimit[] = [
      ...(raw.title < weights.title * 0.9 ? (['title'] as const) : []),
      ...(yearOff !== undefined && yearOff > 0 ? (['year'] as const) : []),
      ...(parsed.kind !== 'unknown' && raw.kind === 0 ? (['kind'] as const) : []),
      ...(raw.country < 0 ? (['country'] as const) : []),
      ...(raw.volume < 0 ? (['volume'] as const) : []),
      ...(margin < weights.margin * 0.67 ? (['runner-up'] as const) : []),
    ];
    return {
      candidate: raw.candidate,
      score,
      breakdown,
      limits,
      ...(seasonMissing && { seasonMissing }),
    };
  });

  const ranked = scored.sort((a, b) => b.score - a.score);

  // The installment and the year name different films (`Part.2` with the year of Part 1): the
  // year is tolerated one off, so the number would win alone, but neither can be trusted over the
  // other and a human must look.
  const lead = ranked[0];
  if (
    lead &&
    lead.breakdown.volume > 0 &&
    (yearGap(parsed, lead.candidate) ?? 0) > 0 &&
    ranked.some((s) => s.breakdown.volume < 0 && yearGap(parsed, s.candidate) === 0)
  ) {
    return capped(ranked, 'installment-year', config.threshold);
  }

  // The names carry an id and the candidate it designates is in the results, yet something
  // else scores higher: the tag and the rest of the name disagree (e.g. `Dune (2021)
  // {tmdb-841}`, where 841 is the 1984 film). Neither can be trusted over the other, so
  // nothing may be decided automatically.
  const top = ranked[0];
  const hinted = ranked.some((s) => knownIdMatches(parsed, s.candidate));
  if (hinted && top && !knownIdMatches(parsed, top.candidate)) {
    return capped(ranked, 'known-id', config.threshold);
  }
  return ranked;
}

/** Every score just under the threshold, the leader saying which rule did it. */
function capped(
  ranked: readonly ScoredCandidate[],
  limit: ScoreLimit,
  threshold: number,
): ScoredCandidate[] {
  return ranked.map((s, index) => ({
    ...s,
    score: Math.min(s.score, threshold - 1),
    ...(index === 0 && { limits: [...(s.limits ?? []), limit] }),
  }));
}
