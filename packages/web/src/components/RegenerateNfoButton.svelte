<script lang="ts">
  import { messageOf } from '../lib/errors.js';
  import { t } from '../lib/i18n.svelte.js';
  import { regenerate, regenerateSummary, type RegenerateResult } from '../lib/nfo-regenerate.js';
  import Link from './Link.svelte';
  import Tip from './Tip.svelte';

  let {
    libraryId,
    tmdbId,
  }: {
    libraryId: string;
    tmdbId: number;
  } = $props();

  let busy = $state(false);
  let failure = $state<unknown>(undefined);
  let outcome = $state<RegenerateResult | undefined>(undefined);

  async function run(): Promise<void> {
    busy = true;
    failure = undefined;
    outcome = undefined;
    try {
      outcome = await regenerate(libraryId, { tmdbIds: [tmdbId] });
    } catch (error) {
      failure = error;
    } finally {
      busy = false;
    }
  }
</script>

<Tip help text={t('web.nfo-regenerate.hint')}>
  {#snippet children(describedby)}
    <button
      type="button"
      class="btn"
      disabled={busy}
      aria-describedby={describedby}
      onclick={() => void run()}
    >
      {t('web.nfo-regenerate.button')}
    </button>
  {/snippet}
</Tip>
{#if failure !== undefined}
  <span class="alert alert-danger" role="alert">{messageOf(t, failure)}</span>
{:else if outcome}
  <span class="muted" role="status">
    {regenerateSummary(outcome, t)}
    {#if outcome.batchId}<Link href={`/history/${outcome.batchId}`}>
        {t('web.nfo-regenerate.history')}
      </Link>{/if}
  </span>
{/if}
