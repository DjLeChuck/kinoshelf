import type { Database, EpisodeAcceptance } from '@kinoshelf/core';

/** `episode` of a row that covers the whole season. */
const WHOLE_SEASON = -1;

/** One episode, or a whole season when `episode` is `null`, of a series. */
export interface EpisodeAck {
  readonly tmdbId: number;
  readonly season: number;
  readonly episode: number | null;
}

/**
 * The episodes the owner accepted although TMDB does not list them (`episode_acks`): a numbering
 * of its own, a season it lacks. The matcher counts them as existing, so a rescan no longer sends
 * them back to review. Per series: the same series arriving by another folder is covered.
 */
export class EpisodeAcks {
  constructor(private readonly database: Database) {}

  /** Records them, the ones already there staying as they are. */
  accept(acks: readonly EpisodeAck[]): void {
    if (acks.length === 0) {
      return;
    }
    const at = new Date().toISOString();
    const insert = this.database.prepare(
      'INSERT OR IGNORE INTO episode_acks (tmdb_id, season, episode, at) VALUES (?, ?, ?, ?)',
    );
    this.database.transaction(() => {
      for (const { tmdbId, season, episode } of acks) {
        insert.run(tmdbId, season, episode ?? WHOLE_SEASON, at);
      }
    })();
  }

  /**
   * What is accepted now, read once for a whole analysis: the table is small and the matcher
   * asks for each file and each candidate, so no query is made per question.
   */
  acceptance(): EpisodeAcceptance {
    const rows = this.database
      .prepare<[], { tmdb_id: number; season: number; episode: number }>(
        'SELECT tmdb_id, season, episode FROM episode_acks',
      )
      .all();
    const accepted = new Set(rows.map((row) => `${row.tmdb_id}:${row.season}:${row.episode}`));
    return ({ provider, id }, season, episode) =>
      provider === 'tmdb' &&
      (accepted.has(`${id}:${season}:${episode}`) ||
        accepted.has(`${id}:${season}:${WHOLE_SEASON}`));
  }
}
