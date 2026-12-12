<script lang="ts">
  import { onMount } from 'svelte';
  import { describeError } from '@kinoshelf/i18n';
  import { messageOf } from '../lib/errors.js';
  import { t } from '../lib/i18n.svelte.js';
  import type { Library } from '../lib/libraries.js';
  import {
    followRegeneration,
    readRegeneration,
    regenerateSummary,
    type RegenerateTask,
  } from '../lib/nfo-regenerate.js';
  import { api } from '../lib/api.js';
  import ActionDialog from './ActionDialog.svelte';
  import Link from './Link.svelte';

  let { library }: { library: Library } = $props();

  let task = $state<RegenerateTask | undefined>(undefined);
  let failure = $state<unknown>(undefined);
  let starting = $state(false);
  let confirming = $state(false);
  let mounted = true;

  const running = $derived(starting || task?.status === 'running');
  const result = $derived(task?.status === 'done' ? task.result : null);
  const percent = $derived(
    task && task.total > 0 ? Math.round((task.done / task.total) * 100) : null,
  );
  // A real run needs something to write: the last check, or the last run, said what is left.
  const canRun = $derived(!running && !library.scanning);

  /** Follows what the server runs (or ran last) until it ends: the page may be opened mid-run. */
  async function follow(): Promise<void> {
    try {
      task = await followRegeneration(library.id, (current) => {
        if (mounted) {
          task = current;
        }
      });
    } catch (error) {
      failure = error;
    }
  }

  async function start(dryRun: boolean): Promise<void> {
    starting = true;
    failure = undefined;
    try {
      task = await api.post<RegenerateTask>(`/api/libraries/${library.id}/nfo-regenerate`, {
        dryRun,
      });
      starting = false;
      if (task.status === 'running') {
        await follow();
      }
    } catch (error) {
      failure = error;
    } finally {
      starting = false;
    }
  }

  onMount(() => {
    void readRegeneration(library.id)
      .then((latest) => {
        task = latest ?? undefined;
        if (latest?.status === 'running') {
          return follow();
        }
        return undefined;
      })
      .catch((error: unknown) => {
        failure = error;
      });
    return () => {
      mounted = false;
    };
  });
</script>

<article class="card" aria-labelledby={`nfo-${library.id}`}>
  <h3 id={`nfo-${library.id}`}>{library.name}</h3>
  <p class="state" aria-live="polite">
    {#if running && task?.status === 'running'}
      {t('web.nfo-regenerate.running', { done: task.done, total: task.total })}
      {#if task.current}<span class="muted">· {task.current}</span>{/if}
    {:else if result}
      <b>
        {result.dryRun
          ? t('web.nfo-regenerate.checked', { summary: regenerateSummary(result, t) })
          : regenerateSummary(result, t)}
      </b>
      {#if result.batchId}
        <Link href={`/history/${result.batchId}`}>{t('web.nfo-regenerate.history')}</Link>
      {/if}
    {/if}
  </p>
  {#if running}
    {#if percent === null}
      <progress aria-label={t('web.maintenance.action.progress')}></progress>
    {:else}
      <progress max="100" value={percent} aria-label={t('web.maintenance.action.progress')}>
        {percent}%
      </progress>
    {/if}
  {/if}
  {#if failure !== undefined}
    <p class="alert alert-danger" role="alert">{messageOf(t, failure)}</p>
  {:else if task?.status === 'failed' && task.error}
    <p class="alert alert-danger" role="alert">
      {describeError(t, { code: task.error.code, params: task.error.params })}
    </p>
  {/if}
  <div class="foot">
    <button type="button" class="btn" disabled={!canRun} onclick={() => void start(true)}>
      {t('web.nfo-regenerate.check')}
    </button>
    <button
      type="button"
      class="btn"
      disabled={!canRun}
      onclick={() => {
        confirming = true;
      }}
    >
      {t('web.nfo-regenerate.run')}
    </button>
  </div>
</article>

{#if confirming}
  <ActionDialog
    title={t('web.nfo-regenerate.confirm')}
    does={t('web.nfo-regenerate.does', { name: library.name })}
    keeps={t('web.nfo-regenerate.keeps')}
    confirm={t('web.nfo-regenerate.confirm')}
    onclose={() => {
      confirming = false;
    }}
    onconfirm={() => void start(false)}
  />
{/if}

<style>
  article {
    gap: 8px;
  }

  h3 {
    margin: 0;
    font-size: 16px;
  }

  p {
    margin: 0;
  }

  .state {
    min-height: 1.4em;
    font-size: 13.5px;
  }

  progress {
    width: 100%;
    accent-color: var(--accent);
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 16px;
    margin-top: auto;
    padding-top: 4px;
  }
</style>
