<script lang="ts">
  import { onDestroy } from 'svelte';
  import { api } from '../lib/api.js';
  import { messageOf } from '../lib/errors.js';
  import { onTopicsGated } from '../lib/events.svelte.js';
  import { t } from '../lib/i18n.svelte.js';
  import { libraryApi, type Library } from '../lib/libraries.js';
  import type { TidyRequest, TidyTask } from '../lib/maintenance.js';
  import type { Settings } from '../lib/settings.js';
  import { resource } from '../lib/resource.svelte.js';
  import MaintenanceActions from './MaintenanceActions.svelte';
  import MaintenanceLibrary from './MaintenanceLibrary.svelte';
  import MaintenanceNfo from './MaintenanceNfo.svelte';

  // Only the libraries organized in place: an arrival folder is never tidied.
  const loaded = resource(() => libraryApi.list(), ['settings', 'ready']);
  const libraries = $derived((loaded.value ?? []).filter(({ type }) => type != null));

  // A library writes metadata by its own choice, else the global one, else NFO and artwork.
  const settings = resource(() => api.get<Settings>('/api/settings'), ['settings', 'ready']);
  const writesMetadata = (library: Library): boolean =>
    (library.metadata ?? settings.value?.processing.metadata ?? 'nfo') !== 'none';

  // One task per library, in the server's memory: a page opened after the click (or in another tab)
  // finds the bar of a task still running, and the report of one that ended.
  const tasks = resource(
    () => api.get<{ tasks: TidyTask[] }>('/api/maintenance/tidy'),
    ['ready', 'history'],
  );
  const taskOf = (id: string): TidyTask | undefined =>
    tasks.value?.tasks.find(({ library }) => library === id);

  // Between a click and the first answer: the task may end, and announce it, before the answer comes back.
  let starting = $state(0);
  const watching = $derived(
    starting > 0 || (tasks.value?.tasks.some(({ status }) => status === 'running') ?? false),
  );

  // Only while a task goes on, so the scans' events do not make the page ask.
  const stopProgress = onTopicsGated(['progress'], () => (watching ? tasks.reload() : undefined));
  onDestroy(stopProgress);

  async function start(request: TidyRequest): Promise<void> {
    starting++;
    try {
      await api.post<TidyTask>('/api/maintenance/tidy', request);
      await tasks.reload();
    } finally {
      starting--;
    }
  }
</script>

<div class="maintenance">
  <p class="muted intro">{t('web.maintenance.page.intro')}</p>

  <MaintenanceActions />

  <section class="block" aria-labelledby="maintenance-nfo">
    <h2 id="maintenance-nfo">{t('web.nfo-regenerate.title')}</h2>
    <p class="muted intro">
      {t('web.nfo-regenerate.intro')}
      {t('web.nfo-regenerate.library.intro')}
    </p>
    {#if loaded.value !== undefined}
      {@const writing = libraries.filter((library) => writesMetadata(library))}
      {#if writing.length === 0}
        <p class="muted">{t('web.nfo-regenerate.none')}</p>
      {:else}
        <div class="nfo">
          {#each writing as library (library.id)}
            <MaintenanceNfo {library} />
          {/each}
        </div>
      {/if}
    {/if}
  </section>

  <section class="block" aria-labelledby="maintenance-tidy">
    <h2 id="maintenance-tidy">{t('web.maintenance.tidy.title')}</h2>
    <p class="muted intro">{t('web.maintenance.intro')}</p>

    {#if loaded.failure}
      <p class="alert alert-danger" role="alert">{messageOf(t, loaded.failure)}</p>
    {/if}
    {#if tasks.failure}
      <p class="alert alert-danger" role="alert">{messageOf(t, tasks.failure)}</p>
    {/if}

    {#if loaded.value === undefined && !loaded.failure}
      <p class="muted" role="status">{t('web.loading')}</p>
    {:else if libraries.length === 0}
      <p class="muted">{t('web.maintenance.none')}</p>
    {:else}
      {#each libraries as library (library.id)}
        <MaintenanceLibrary
          {library}
          writesMetadata={writesMetadata(library)}
          task={taskOf(library.id)}
          onstart={start}
        />
      {/each}
    {/if}
  </section>
</div>

<style>
  .maintenance {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  p {
    margin: 0;
  }

  .block {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  h2 {
    margin: 0;
    font-size: 18px;
  }

  .intro {
    max-width: 70ch;
  }

  .nfo {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }
</style>
