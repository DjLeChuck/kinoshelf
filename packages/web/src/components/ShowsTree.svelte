<script lang="ts">
  import { baseName, rescanPath } from '../lib/paths.js';
  import { loadWhenVisible } from '../lib/infinite-scroll.js';
  import { untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { ApiError } from '../lib/api.js';
  import PanelSheet from './PanelSheet.svelte';
  import { messageOf } from '../lib/errors.js';
  import { concerns } from '../lib/event-scope.js';
  import { refetchOn } from '../lib/events.svelte.js';
  import { t } from '../lib/i18n.svelte.js';
  import { imageUrl, workImageUrl, type Settled } from '../lib/arrivals.js';
  import { router } from '../lib/router.svelte.js';
  import { validations } from '../lib/validations.svelte.js';
  import { listOf, listParam } from '../lib/routes.js';
  import {
    FIRST_DIRECTION,
    ariaSortOf,
    nextSort,
    sortToQuery,
    type SortColumn,
  } from '../lib/list-filters.js';
  import SortButton from './SortButton.svelte';
  import {
    PAGE_SIZE,
    canNameVersion,
    episodeLabel,
    groupSettling,
    libraryItems,
    settleKey,
    lacksOnTmdb,
    thumbOf,
    type BulkAction,
    type EpisodeState,
    type ShowEpisode,
    type LibraryItem,
    type Show,
    type ShowFilter,
    type ShowDetail,
  } from '../lib/library-items.js';
  import Chevron from './Chevron.svelte';
  import Presence from './Presence.svelte';
  import CoverageBadges from './CoverageBadges.svelte';
  import EpisodePanel from './EpisodePanel.svelte';
  import NfoTally from './NfoTally.svelte';
  import SlotBadges from './SlotBadges.svelte';
  import { slotsOf } from '../lib/versions.js';
  import ItemPanel from './ItemPanel.svelte';
  import RescanButton from './RescanButton.svelte';
  import RunDialog from './RunDialog.svelte';
  import ShowPanel from './ShowPanel.svelte';
  import SelectionBar from './SelectionBar.svelte';
  import { Ticks } from '../lib/ticks.svelte.js';
  import Tip from './Tip.svelte';

  let {
    libraryId,
    source,
    writes,
    query,
    filter,
    multi,
    sort,
    dir,
    onsettled,
    onshown,
    busy = false,
  }: {
    libraryId: string;
    /** The library's folder: what a scan of one show or season must stay inside. */
    source: string;
    writes: { nfo: boolean; artwork: boolean; logo: boolean; thumb: boolean };
    query: string;
    /** The tab: the shows it keeps, and the files waiting for a person (`review`, `unrecognized`). */
    filter: ShowFilter | undefined;
    /** Only the shows held in several versions, whatever the tab. */
    multi: boolean;
    /** How the shows are ordered; the direction is left out for the column's first one. */
    sort: 'title' | 'year' | 'missing';
    dir: 'asc' | 'desc' | undefined;
    /** How many shows the list holds (the node of files to validate, on its tabs), for the page's "2 of 5". */
    onshown: (count: number | undefined) => void;
    /** A file was settled: what to tell the user, and the library to read again. */
    onsettled: (message: string) => void;
    /** A transfer is going on: nothing new is started until it ends. */
    busy?: boolean;
  } = $props();

  const EPISODE_CHIP: Record<Exclude<EpisodeState, 'present'>, string> = {
    missing: 'chip-warn',
    unaired: 'chip-neutral',
    extra: 'chip-danger',
  };

  type Selection =
    | { readonly kind: 'show'; readonly tmdbId: number }
    | { readonly kind: 'item'; readonly item: LibraryItem }
    | {
        readonly kind: 'episode';
        readonly tmdbId: number;
        readonly episode: ShowEpisode;
        /** The versions of the show, as its season lists them. */
      };

  // The panel sits beside the tree only while the table's narrowest form fits in what it leaves:
  // columns come and go with the profile, so the width is measured, not guessed from the screen.
  let layoutWidth = $state(0);
  let tableEl = $state<HTMLTableElement | undefined>(undefined);
  let stacked = $state(false);
  let panelWidth = $state(340);
  $effect(() => {
    // `columns` and the rows read here make the measure run again when either changes.
    const rows = shows?.items.length ?? 0;
    const columns = [writes.nfo, writes.artwork, writes.logo, writes.thumb].filter(Boolean).length;
    if (!tableEl || layoutWidth === 0) return;
    tableEl.dataset.columns = `${columns}/${rows}`;
    const previous = tableEl.style.width;
    tableEl.style.width = 'min-content';
    const narrowest = tableEl.offsetWidth;
    tableEl.style.width = previous;
    // The panel takes up to 36%, but gives back what the table needs, down to 340px.
    const room = layoutWidth - 16 - narrowest;
    stacked = room < 340;
    // Opening a show's seasons selected its page while the panel was beside the tree; the opening
    // widened the table and the panel is now a sheet over it: let the seasons be seen.
    untrack(() => {
      if (stacked && selectedByToggle && selection?.kind === 'show') {
        selection = undefined;
      }
      if (stacked) selectedByToggle = false;
    });
    panelWidth = Math.min(layoutWidth * 0.36, room);
  });

  let shows = $state<{ total: number; items: readonly Show[] } | undefined>(undefined);
  let settling = $state<readonly LibraryItem[]>([]);
  const settleGroups = $derived(groupSettling(settling));
  /** Groups whose validation went through: they stay locked until the list no longer holds them. */
  let startedKeys = $state<readonly string[]>([]);
  let details = $state<Readonly<Record<number, ShowDetail>>>({});
  /** A show that could not be opened says so in its own row: the rest of the tree stays. */
  let showFailures = $state<Readonly<Record<number, unknown>>>({});
  /** How many validations wait for a person (a release counts once), the server's count. */
  let settleTotal = $state(0);
  // What is open lives in the URL (`?open=<tmdb ids>&seasons=<tmdb id>:<season>,…`): a reload or a
  // shared link opens the same shows.
  const opened = $derived(
    listOf(router.query.get('open'))
      .map(Number)
      .filter((id) => Number.isInteger(id)),
  );
  const seasonsOpen = $derived(listOf(router.query.get('seasons')));
  let settleOpen = $state(false);
  let selection = $state<Selection | undefined>(undefined);
  /** The selected show came from opening its row, not from a click on its page button. */
  let selectedByToggle = false;
  let failure = $state<unknown>(undefined);
  let limit = $state(PAGE_SIZE);
  // Groups of files to validate, one row each: a release of sixteen episodes takes one place.
  let settleLimit = $state(PAGE_SIZE);
  /** The shows ticked to rename or refresh, by TMDB id. */
  let running = $state<
    { mode: 'rename' | 'refresh' | 'version'; items: readonly LibraryItem[] } | undefined
  >(undefined);
  let starting = $state(false);
  let runFailure = $state<unknown>(undefined);

  // Every show can be ticked: one with nothing to rename or refresh may still have versions to name.
  const runnable = $derived(shows?.items ?? []);
  const ticks = new Ticks({
    rows: () => runnable,
    key: (s) => s.tmdbId,
    total: () => shows?.total,
    loaded: () => runnable.length,
    readAll: async () => {
      if (shows !== undefined) {
        limit = shows.total;
        await load(undefined, false);
      }
    },
  });
  const pickedShows = $derived(ticks.picked);
  const toRename = $derived(pickedShows.reduce((sum, s) => sum + s.rename, 0));
  const toRefresh = $derived(pickedShows.reduce((sum, s) => sum + s.refresh, 0));
  const toName = $derived(pickedShows.reduce((sum, s) => sum + s.nameable, 0));

  /** The episodes of the ticked shows that the action takes, read from the library's list. */
  async function start(mode: BulkAction): Promise<void> {
    // The shows ticked when the button was pressed: the list is read for a while, and a box
    // ticked meanwhile is not part of what was asked.
    const wanted = ticks.keys;
    starting = true;
    runFailure = undefined;
    try {
      // `incomplete` has no filter of its own: an episode can be so for a file that is no column of
      // its own (a show's NFO, a season's poster), which no `missing-*` filter would show.
      const page = await libraryItems.page(libraryId, {
        state: mode === 'rename' ? 'rename' : undefined,
        limit: 100_000,
      });
      const found = new Map(
        page.items
          .filter(
            (item) =>
              item.tmdbId !== null &&
              wanted.has(item.tmdbId) &&
              (mode === 'version'
                ? canNameVersion(item)
                : item.state === (mode === 'rename' ? 'rename' : 'incomplete')),
          )
          .map((item) => [item.id, item] as const),
      );
      // Never a click that does nothing: say so when the lists no longer hold what the counts did.
      if (found.size === 0) {
        throw new ApiError(409, 'library.nothing-to-do');
      }
      running = { mode, items: [...found.values()] };
    } catch (error) {
      runFailure = error;
    } finally {
      starting = false;
    }
  }

  /** The series' poster for an episode's sheet: the file when it is there, else what TMDB offers. */
  function showPoster(tmdbId: number): string | undefined {
    const show = shows?.items.find((candidate) => candidate.tmdbId === tmdbId);
    return show?.poster === true
      ? workImageUrl(`/api/libraries/${libraryId}/shows/${String(tmdbId)}`, 'poster', 0)
      : imageUrl('w154', details[tmdbId]?.posterPath);
  }

  const selectedItem = $derived(selection?.kind === 'item' ? selection.item : undefined);

  const chosenShow = $derived.by(() => {
    const chosen = selection;
    return chosen?.kind === 'show'
      ? shows?.items.find((show) => show.tmdbId === chosen.tmdbId)
      : undefined;
  });

  let latest = 0;
  /**
   * `refreshOpen` reads the open shows again too (one request each): what a transfer or an action
   * changed. A page of the list, a search, a filter or a sort changes none of them, so they say no.
   */
  async function load(
    wanted = { query, filter, multi, sort, dir },
    refreshOpen = true,
  ): Promise<void> {
    const ticket = ++latest;
    try {
      // The files that wait for a person are one node at the top, never inside a show: the tabs
      // `review` and `unrecognized` list them alone, and the tab of every show lists both kinds.
      const waiting = (['review', 'unrecognized'] as const).filter(
        (state) => !wanted.multi && (wanted.filter === undefined || wanted.filter === state),
      );
      const answer =
        wanted.filter === 'review' || wanted.filter === 'unrecognized'
          ? { total: 0, items: [] }
          : await libraryItems.shows(libraryId, {
              q: wanted.query,
              missing: wanted.filter === 'missing-episodes',
              incomplete: wanted.filter === 'missing-show-files',
              multi: wanted.multi,
              sort: wanted.sort,
              dir: wanted.dir,
              ...(wanted.filter !== undefined &&
                wanted.filter !== 'missing-episodes' &&
                wanted.filter !== 'missing-show-files' && { state: wanted.filter }),
              limit,
            });
      const pages = await Promise.all(
        waiting.map((state) =>
          libraryItems.page(libraryId, { state, q: wanted.query, limit: settleLimit }),
        ),
      );
      // A show that was open is read again, so the tree follows what a transfer changed.
      const fresh = refreshOpen
        ? await Promise.all(
            opened.map(
              async (id) => [id, await libraryItems.show(libraryId, id).catch(() => null)] as const,
            ),
          )
        : [];
      if (ticket === latest) {
        shows = answer;
        settling = pages.flatMap((page) => page.items);
        const present = new Set(settling.map(settleKey));
        startedKeys = startedKeys.filter((key) => present.has(key));
        settleTotal = pages.reduce((sum, page) => sum + page.groups, 0);
        // The tabs of the files to validate count that node, as their chips do.
        onshown(
          wanted.filter === 'review' || wanted.filter === 'unrecognized'
            ? settleTotal
            : answer.total,
        );
        // Only what is open is kept: a closed show is read again when it opens.
        details = Object.fromEntries(
          Object.entries({
            ...details,
            ...Object.fromEntries(
              fresh.filter((entry): entry is [number, ShowDetail] => entry[1] !== null),
            ),
          }).filter(([id]) => opened.includes(Number(id))),
        ) as Record<number, ShowDetail>;
        failure = undefined;
      }
    } catch (error) {
      if (ticket === latest) {
        failure = error;
      }
    }
  }

  // The parent's search box and filter come through the props: read again when they change.
  // Not on the first run: `refetchOn` below reads it once.
  let mounted = false;
  $effect(() => {
    const wanted = { query, filter, multi, sort, dir };
    untrack(() => {
      if (!mounted) {
        mounted = true;
        return;
      }
      limit = PAGE_SIZE;
      settleLimit = PAGE_SIZE;
      ticks.clear();
      void load(wanted, false);
    });
  });

  refetchOn(
    ['jobs', 'arrivals', 'history', 'settings', 'ready'],
    () => load(),
    150,
    (_topic, data) => concerns(data, { libraryId }),
  );

  /** Folding what holds the episode on display would hide it and leave the panel orphaned. */
  const holdsEpisode = (tmdbId: number, season?: number): boolean =>
    selection?.kind === 'episode' &&
    selection.tmdbId === tmdbId &&
    (season === undefined || selection.episode.season === season);

  async function toggle(show: Show): Promise<void> {
    // From an episode, the show's row goes up to the show's panel and leaves the tree as it is.
    const stay = holdsEpisode(show.tmdbId) && opened.includes(show.tmdbId);
    // Stacked, the page is a sheet over the tree: a row that only opens its seasons must not cover
    // them, so the show's page has a button of its own there.
    if (!stacked) {
      selection = { kind: 'show', tmdbId: show.tmdbId };
      selectedByToggle = true;
    }
    if (stay) {
      return;
    }
    if (opened.includes(show.tmdbId)) {
      router.setQuery({ open: listParam(opened.filter((id) => id !== show.tmdbId)) });
      return;
    }
    router.setQuery({ open: listParam([...opened, show.tmdbId]) });
    showFailures = Object.fromEntries(
      Object.entries(showFailures).filter(([id]) => Number(id) !== show.tmdbId),
    );
    try {
      // Opening a show counts what it lacks, so the badge of the list is right afterwards.
      details = { ...details, [show.tmdbId]: await libraryItems.show(libraryId, show.tmdbId) };
      const counted = details[show.tmdbId]?.missing ?? null;
      if (shows) {
        shows = {
          ...shows,
          items: shows.items.map((s) =>
            s.tmdbId === show.tmdbId ? { ...s, missing: counted } : s,
          ),
        };
      }
    } catch (error) {
      showFailures = { ...showFailures, [show.tmdbId]: error };
    }
  }

  /** Folds every show and season; a page that holds an episode keeps its show, as in `toggle`. */
  function collapseAll(): void {
    const keep = selection?.kind === 'episode' ? selection.tmdbId : undefined;
    router.setQuery({
      open: keep !== undefined && opened.includes(keep) ? listParam([keep]) : undefined,
      seasons: listParam(
        keep === undefined ? [] : seasonsOpen.filter((key) => key.startsWith(`${String(keep)}:`)),
      ),
    });
  }

  const seasonKey = (tmdbId: number, season: number): string => `${tmdbId}:${season}`;
  function toggleSeason(key: string): void {
    const [tmdbId, season] = key.split(':').map(Number);
    if (
      tmdbId !== undefined &&
      season !== undefined &&
      holdsEpisode(tmdbId, season) &&
      seasonsOpen.includes(key)
    ) {
      return;
    }
    router.setQuery({
      seasons: listParam(
        seasonsOpen.includes(key) ? seasonsOpen.filter((k) => k !== key) : [...seasonsOpen, key],
      ),
    });
  }

  /** The sort as the page's URL holds it, for the headers to read and to turn over. */
  const current = $derived({ sort, dir: dir ?? FIRST_DIRECTION[sort] });
  const sortBy = (column: SortColumn): void => {
    router.setQuery(sortToQuery(nextSort(current, column)));
  };

  // On a phone the year and the seasons columns go (as the tick columns do, in CSS): the title and
  // the counts of a show stay. Rows that span the title, year and seasons span the title alone.
  const phone = new MediaQuery('max-width: 640px');
  const lead = $derived(phone.current ? 1 : 3);

  const columns = $derived(
    (phone.current ? 4 : 6) +
      (writes.nfo ? 1 : 0) +
      (writes.artwork ? 2 : 0) +
      (writes.logo ? 1 : 0) +
      (writes.thumb ? 1 : 0),
  );
</script>

{#if failure}
  <p class="alert alert-danger" role="alert">{messageOf(t, failure)}</p>
{:else if shows === undefined}
  <p class="muted" role="status">{t('web.loading')}</p>
{:else if shows.items.length === 0 && settling.length === 0}
  <p class="card muted">{t('web.library.empty')}</p>
{:else}
  {#if runFailure}
    <p class="alert alert-danger" role="alert">{messageOf(t, runFailure)}</p>
  {/if}
  {#if runnable.length > 0}
    <SelectionBar
      checked={ticks.everyPicked}
      indeterminate={ticks.somePicked}
      ontoggle={(all: boolean) => {
        ticks.all(all);
      }}
      everything={ticks.canPickEverything
        ? {
            label: t('web.library.run.everything.shows', { count: shows.total }),
            onclick: () => void ticks.pickEverything(),
          }
        : undefined}
      count={pickedShows.length}
      selected={t('web.library.run.shows', { count: pickedShows.length })}
      disabled={{
        rename: toRename === 0 || starting || busy,
        refresh: toRefresh === 0 || starting || busy,
        version: toName === 0 || starting || busy,
      }}
      onrun={(action: BulkAction) => void start(action)}
    />
  {/if}
  {#if opened.length > 0 || seasonsOpen.length > 0}
    <div class="tree-tools">
      <button type="button" class="link" onclick={collapseAll}>
        {t('web.library.shows.collapseAll')}
      </button>
    </div>
  {/if}
  <div
    class="layout"
    class:stacked
    style:--panel={`${Math.max(340, panelWidth)}px`}
    bind:clientWidth={layoutWidth}
  >
    <div class="table-wrap">
      <table bind:this={tableEl}>
        <thead>
          <tr>
            <th aria-sort={ariaSortOf(current, 'title')}>
              <SortButton
                column="title"
                {current}
                label={t('web.library.col.title')}
                onsort={sortBy}
              />
            </th>
            {#if !phone.current}
              <th aria-sort={ariaSortOf(current, 'year')}>
                <SortButton
                  column="year"
                  {current}
                  label={t('web.library.col.year')}
                  onsort={sortBy}
                />
              </th>
              <th>{t('web.library.col.seasons')}</th>
            {/if}
            <th>{t('web.library.col.episodes')}</th>
            <th>{t('web.library.col.versions')}</th>
            {#if writes.nfo}<th class="mark">NFO</th>{/if}
            {#if writes.artwork}
              <th class="mark">{t('web.library.col.poster')}</th>
              <th class="mark">{t('web.library.col.fanart')}</th>
            {/if}
            {#if writes.logo}<th class="mark">{t('web.library.col.logo')}</th>{/if}
            {#if writes.thumb}<th class="mark">{t('web.library.col.thumb')}</th>{/if}
            <th aria-sort={ariaSortOf(current, 'missing')}>
              <SortButton
                column="missing"
                {current}
                label={t('web.library.col.missing')}
                onsort={sortBy}
              />
            </th>
          </tr>
        </thead>
        <tbody>
          {#if settling.length > 0}
            <tr class="group">
              <td colspan={columns}>
                <button
                  type="button"
                  class="link"
                  aria-expanded={settleOpen}
                  onclick={() => (settleOpen = !settleOpen)}
                >
                  <Chevron open={settleOpen} />
                  {t('web.library.shows.settle')}
                </button>
                <span class="chip chip-warn">{settleTotal}</span>
              </td>
            </tr>
            {#if settleOpen}
              {#each settleGroups as group (group.key)}
                {@const lead = group.items[0]}
                {@const started = startedKeys.includes(group.key)}
                {@const ids = group.items.map((item) => item.entryId)}
                {@const validating = validations.anyRunning(ids)}
                {@const failed = validations.firstFailure(ids)}
                {#if lead}
                  <tr
                    class="child"
                    class:current={selection?.kind === 'item' &&
                      group.items.some((item) => item.id === selectedItem?.id)}
                  >
                    <td colspan={columns}>
                      {#if started}
                        <span class="muted">{baseName(group.name)}</span>
                        <span class="chip chip-neutral">{t('web.library.settle.started')}</span>
                      {:else}
                        <button
                          type="button"
                          class="link"
                          onclick={() => (selection = { kind: 'item', item: lead })}
                        >
                          {baseName(group.name)}
                        </button>
                        <span class="chip {lead.state === 'review' ? 'chip-warn' : 'chip-danger'}">
                          {t(
                            lead.state === 'review'
                              ? 'web.library.state.review'
                              : 'web.library.state.unrecognized',
                          )}
                        </span>
                        {#if validating}<span class="chip chip-neutral">
                            {t('web.queue.validating')}
                          </span>{:else if failed}<span class="chip chip-danger" role="alert">
                            {messageOf(t, failed.error)}
                          </span>{/if}
                        {#if group.detached}<span class="chip chip-neutral">
                            {t('web.arrivals.detached')}
                          </span>{/if}
                        {#if group.files > 1}<span class="muted">
                            {t('web.arrivals.files', { count: group.files })}
                          </span>{/if}
                      {/if}
                    </td>
                  </tr>
                {/if}
              {/each}
              {#if settleTotal > settleGroups.length}
                <tr class="child">
                  <td colspan={columns}>
                    <button
                      type="button"
                      class="btn"
                      use:loadWhenVisible
                      onclick={() => {
                        settleLimit += PAGE_SIZE;
                        void load(undefined, false);
                      }}
                    >
                      {t('web.library.more', {
                        shown: settleGroups.length,
                        total: settleTotal,
                      })}
                    </button>
                  </td>
                </tr>
              {/if}
            {/if}
          {/if}

          {#each shows.items as show (show.tmdbId)}
            {@const isOpen = opened.includes(show.tmdbId)}
            <tr class:current={selection?.kind === 'show' && selection.tmdbId === show.tmdbId}>
              <td>
                <div class="name">
                  <span class="box">
                    <input
                      type="checkbox"
                      aria-label={t('web.library.run.select', { name: show.title ?? '' })}
                      checked={ticks.has(show.tmdbId)}
                      onchange={(event) => {
                        ticks.toggle(show.tmdbId, event.currentTarget.checked);
                      }}
                    />
                  </span>
                  <button
                    type="button"
                    class="link"
                    aria-expanded={isOpen}
                    aria-label={t(isOpen ? 'web.library.shows.close' : 'web.library.shows.open', {
                      title: show.title ?? '',
                    })}
                    onclick={() => void toggle(show)}
                  >
                    <Chevron open={isOpen} />
                    {show.title ?? ''}
                  </button>
                  <!-- Stacked, the page is a sheet over the tree: opening the seasons leaves the tree
                       in view, so the show's page has a button of its own. -->
                  {#if stacked}
                    <button
                      type="button"
                      class="page-btn"
                      aria-label={t('web.library.shows.page', { title: show.title ?? '' })}
                      onclick={() => {
                        selection = { kind: 'show', tmdbId: show.tmdbId };
                        selectedByToggle = false;
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        <circle
                          cx="12"
                          cy="12"
                          r="9.5"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.6"
                        />
                        <circle cx="12" cy="7.9" r="1.2" fill="currentColor" />
                        <path
                          d="M12 11v6"
                          stroke="currentColor"
                          stroke-width="1.8"
                          stroke-linecap="round"
                        />
                      </svg>
                    </button>
                  {/if}
                </div>
              </td>
              {#if !phone.current}
                <td>{show.year ?? ''}</td>
                <td>{show.seasons}</td>
              {/if}
              <td>
                {show.episodes}
                {#if show.versions.length > 1}
                  <span class="muted" aria-hidden="true">×{show.versions.length}</span>
                  <span class="sr-only">
                    , {t('web.library.versions.count', { count: show.versions.length })}
                  </span>
                {/if}
              </td>
              <td><CoverageBadges coverage={show.versions} /></td>
              {#if writes.nfo}
                <td class="mark">
                  <Presence value={show.nfo} />
                  {#if show.episodesLackingNfo > 0}
                    <Tip
                      text={t('web.library.shows.nfo-lacking.hint', {
                        count: show.episodesLackingNfo,
                      })}
                    >
                      {#snippet children(describedby)}
                        <span class="chip chip-warn" aria-describedby={describedby}>
                          {t('web.library.shows.nfo-lacking', {
                            count: show.episodesLackingNfo,
                          })}
                        </span>
                      {/snippet}
                    </Tip>
                  {/if}
                </td>
              {/if}
              {#if writes.artwork}
                <td class="mark">
                  <Presence value={show.poster} unavailable={lacksOnTmdb(show, 'poster')} />
                </td>
                <td class="mark">
                  <Presence value={show.fanart} unavailable={lacksOnTmdb(show, 'fanart')} />
                </td>
              {/if}
              {#if writes.logo}<td class="mark">
                  <Presence value={show.logo} unavailable={lacksOnTmdb(show, 'logo')} />
                </td>{/if}
              {#if writes.thumb}<td class="mark"></td>{/if}
              <td>
                {#if show.missing}
                  <!-- The column's header says what it counts; the tooltip spells it out. -->
                  <Tip text={t('web.library.shows.missing', { count: show.missing })}>
                    {#snippet children(describedby)}
                      <span class="chip chip-warn" aria-describedby={describedby}>
                        {show.missing}
                      </span>
                    {/snippet}
                  </Tip>
                {/if}
              </td>
            </tr>

            {#if isOpen}
              {@const detail = details[show.tmdbId]}
              {@const showFailure = showFailures[show.tmdbId]}
              {#if detail === undefined && showFailure !== undefined}
                <tr class="child">
                  <td colspan={columns}>
                    <span class="alert alert-danger" role="alert">{messageOf(t, showFailure)}</span>
                  </td>
                </tr>
              {:else if detail === undefined}
                <tr class="child"><td colspan={columns} class="muted">{t('web.loading')}</td></tr>
              {:else}
                {#each detail.seasons as season (season.season)}
                  {@const key = seasonKey(show.tmdbId, season.season)}
                  {@const seasonOpen = seasonsOpen.includes(key)}
                  <!-- No file at all: TMDB lists episodes, the disk holds none. -->
                  {@const empty = !season.episodes.some(
                    ({ state }) => state === 'present' || state === 'extra',
                  )}
                  <!-- Versions of one episode are several rows: count the episodes, not the files. -->
                  {@const present = new Set(
                    season.episodes.filter((e) => e.state === 'present').map((e) => e.episode),
                  ).size}
                  {@const listed = new Set(
                    season.episodes.filter((e) => e.state !== 'extra').map((e) => e.episode),
                  ).size}
                  <tr class="child season" class:empty>
                    <td colspan={lead}>
                      <div class="season-head">
                        <button
                          type="button"
                          class="link indent"
                          aria-expanded={seasonOpen}
                          onclick={() => {
                            toggleSeason(key);
                          }}
                        >
                          <Chevron open={seasonOpen} />
                          {season.season === 0
                            ? t('web.library.season.specials')
                            : t('web.library.season', { season: season.season })}
                        </button>
                        <RescanButton
                          compact
                          {libraryId}
                          path={rescanPath(
                            season.episodes.flatMap(({ versions }) =>
                              versions.map((version) => version.path),
                            ),
                            source,
                          )}
                          name={`${show.title ?? ''} · ${season.season === 0 ? t('web.library.season.specials') : t('web.library.season', { season: season.season })}`}
                          ondone={(message: string) => {
                            onsettled(message);
                            void load();
                          }}
                        />
                      </div>
                    </td>
                    <td>
                      {#if listed > 0}
                        <span
                          class="chip {present === 0
                            ? 'chip-neutral'
                            : present === listed
                              ? 'chip-ok'
                              : 'chip-warn'}"
                        >
                          {present}/{listed}
                        </span>
                      {/if}
                    </td>
                    <td>
                      {#if !empty}<CoverageBadges coverage={season.versions} always />{/if}
                    </td>
                    {#if writes.nfo}<td class="mark">
                        <NfoTally tally={season.nfo} always />
                      </td>{/if}
                    {#if writes.artwork}
                      <td class="mark"><Presence value={season.poster} /></td>
                      <td class="mark"></td>
                    {/if}
                    {#if writes.logo}<td class="mark"></td>{/if}
                    {#if writes.thumb}<td class="mark"></td>{/if}
                    <td>
                      {#if season.missing > 0}
                        <Tip text={t('web.library.shows.missing', { count: season.missing })}>
                          {#snippet children(describedby)}
                            <span class="chip chip-warn" aria-describedby={describedby}>
                              {season.missing}
                            </span>
                          {/snippet}
                        </Tip>
                      {/if}
                    </td>
                  </tr>
                  {#if seasonOpen}
                    {#each season.episodes as episode (episode.episode)}
                      {@const item = episode.versions[0]}
                      <tr
                        class="child episode"
                        class:current={selection?.kind === 'episode' &&
                          selection.episode.season === episode.season &&
                          selection.episode.episode === episode.episode}
                      >
                        <td class="indent2" colspan={lead}>
                          {#if item}
                            <button
                              type="button"
                              class="link"
                              onclick={() =>
                                (selection = {
                                  kind: 'episode',
                                  tmdbId: show.tmdbId,
                                  episode,
                                })}
                            >
                              <span class="code">
                                {episodeLabel(episode.season, episode.episode)}
                              </span>
                              {episode.title ?? ''}
                            </button>
                          {:else}
                            <span class="muted row-title">
                              <span class="code">
                                {episodeLabel(episode.season, episode.episode)}
                              </span>
                              {episode.title ?? ''}
                            </span>
                          {/if}
                        </td>
                        <!-- The tag sits in the "Episodes" column. An episode no file holds has nothing after it: the cell takes the rest of the row, so the tag has room. -->
                        <td colspan={item ? 1 : columns - lead}>
                          <!-- In a season no file holds, every episode is missing: the season says it once. -->
                          {#if episode.state !== 'present' && !(empty && episode.state === 'missing')}
                            <span class="chip {EPISODE_CHIP[episode.state]}">
                              {t(`web.library.episode.${episode.state}`)}
                            </span>
                          {/if}
                        </td>
                        {#if item}
                          <td>
                            <SlotBadges slots={slotsOf(season.versions, episode.versions)} />
                          </td>
                          {#if writes.nfo}<td class="mark">
                              <NfoTally tally={episode.nfo} />
                            </td>{/if}
                          {#if writes.artwork}<td class="mark"></td><td class="mark"></td>{/if}
                          {#if writes.logo}<td class="mark"></td>{/if}
                          {#if writes.thumb}<td class="mark">
                              <Presence value={thumbOf(episode.versions)} />
                            </td>{/if}
                          <td></td>
                        {/if}
                      </tr>
                    {/each}
                  {/if}
                {/each}
                {#if !detail.determined}
                  <tr class="child">
                    <td colspan={columns} class="muted">{t('web.library.shows.undetermined')}</td>
                  </tr>
                {/if}
              {/if}
            {/if}
          {/each}
        </tbody>
      </table>
      {#if shows.total > shows.items.length}
        {#key shows.items.length}
          <button
            type="button"
            class="btn"
            use:loadWhenVisible
            onclick={() => {
              limit += PAGE_SIZE;
              void load(undefined, false);
            }}
          >
            {t('web.library.more', { shown: shows.items.length, total: shows.total })}
          </button>
        {/key}
      {/if}
    </div>

    <PanelSheet
      open={selection?.kind === 'item' || selection?.kind === 'episode' || chosenShow !== undefined}
      {stacked}
      onclose={() => {
        selection = undefined;
      }}
    >
      {#if selection?.kind === 'item'}
        {@const chosenItem = selection.item}
        {#key chosenItem.id}
          <ItemPanel
            {libraryId}
            {source}
            item={chosenItem}
            {busy}
            siblings={settleGroups.find((group) => group.key === settleKey(chosenItem))?.files ?? 1}
            ondone={(message: string, settled?: Settled) => {
              // A validation lets the whole group go: lock it until the transfer empties the list.
              // The group is the one validated, as read at the click: by now the list may have
              // dropped it, and the row open is another one.
              // (Set aside, it is not a transfer: the reload drops it from the list.)
              if (settled && !settled.ignored) {
                startedKeys = [...startedKeys, settled.key];
              }
              // Close the panel only if it still shows what was validated.
              if (
                selection?.kind === 'item' &&
                (settled === undefined || settleKey(selection.item) === settled.key)
              ) {
                selection = undefined;
              }
              onsettled(message);
              void load();
            }}
          />
        {/key}
      {:else if selection?.kind === 'episode'}
        {@const chosen = selection}
        {#key `${chosen.episode.season}:${chosen.episode.episode}`}
          <EpisodePanel
            {libraryId}
            tmdbId={chosen.tmdbId}
            showTitle={shows.items.find((show) => show.tmdbId === chosen.tmdbId)?.title ?? ''}
            episode={chosen.episode}
            poster={showPoster(chosen.tmdbId)}
            {busy}
            onimage={(message: string) => {
              // The episode stays selected: only the lists behind it are read again.
              onsettled(message);
              void load();
            }}
          />
        {/key}
      {:else if chosenShow}
        {#key chosenShow.tmdbId}
          <ShowPanel
            {libraryId}
            {source}
            show={chosenShow}
            detail={details[chosenShow.tmdbId]}
            ondone={(message: string) => {
              onsettled(message);
              void load();
            }}
          />
        {/key}
      {:else}
        <p class="muted">{t('web.library.pick')}</p>
      {/if}
    </PanelSheet>
  </div>
{/if}

{#if running && running.items.length > 0}
  <RunDialog
    {libraryId}
    items={running.items}
    mode={running.mode}
    onclose={() => {
      running = undefined;
    }}
    ondone={(message: string) => {
      ticks.clear();
      running = undefined;
      onsettled(message);
    }}
  />
{/if}

<style>
  /* A round icon button: it sits at the end of the title's line and takes no room of a word. */
  .page-btn {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin-left: auto;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .page-btn:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  .name {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* The arrow stays on the first line of a title that wraps, rather than standing alone above it. */
  .name .link,
  .season-head .link {
    display: flex;
    align-items: center;
  }

  /* The title wraps, the button never does: both stay on one line while the cell has room. */
  .season-head {
    display: flex;
    align-items: center;
  }

  .season-head :global(.btn) {
    flex: none;
    white-space: nowrap;
  }

  th:first-child {
    min-width: 200px;
  }

  .box {
    display: inline-flex;
    flex: none;
    width: 16px;
  }

  .tree-tools {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 0.4rem;
  }

  .layout {
    display: grid;
    /* The tree takes what the panel does not need: extra width goes to the columns. */
    grid-template-columns: minmax(0, 1fr) var(--panel, minmax(340px, 36%));
    gap: 16px;
    align-items: start;
  }

  .table-wrap {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th,
  td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }

  th {
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }

  /* The header stays in view while the page scrolls. The wrapper must not scroll on its own (an
     overflow makes it the sticky's reference), hence it only does on a narrow screen, below. A
     shadow draws the line: a border does not follow a sticky cell in a collapsed table. */
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--bg);
    box-shadow: 0 1px 0 var(--border);
  }

  tr.current {
    background: var(--surface-2);
  }

  /* An inset shadow, not a border: a border on a row of a collapsed table is not drawn everywhere. */
  tr.current > :first-child {
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .code {
    color: var(--muted);
  }

  .group td {
    background: var(--surface-2);
  }

  /* A season with no file reads as absent, not as a season like the others. */
  .season.empty .link {
    color: var(--muted);
    font-weight: 400;
  }

  .season.empty {
    opacity: 0.7;
  }

  /* A show's arrow sits after its select box (16px + 8px gap), so the seasons start further in than that. */
  .indent {
    padding-left: 40px;
  }

  /* As tall as the title of an episode that has a file (a 44px button), so the rows read evenly. */
  .row-title {
    display: inline-flex;
    align-items: center;
    /* A flex container drops the space between the code and the title. */
    gap: 0.3em;
    min-height: 44px;
  }

  .indent2 {
    padding-left: 60px;
  }

  p {
    margin: 0;
  }

  .stacked .table-wrap {
    overflow-x: auto;
  }

  .stacked {
    grid-template-columns: 1fr;
  }

  /* On a phone the tick columns go: the panel of the work says the same, and the table then fits. */
  @media (max-width: 640px) {
    .mark {
      display: none;
    }

    th:first-child {
      min-width: 0;
    }

    th,
    td {
      padding: 8px 6px;
    }

    .name {
      gap: 4px;
    }
  }
</style>
