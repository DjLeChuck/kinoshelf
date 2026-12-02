<script lang="ts">
  import { t } from '../lib/i18n.svelte.js';

  // Far enough that the header and the filters are out of sight, so a short page never shows it.
  const THRESHOLD = 600;

  let scrolled = $state(false);

  function top(): void {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
  }
</script>

<svelte:window
  onscroll={() => {
    scrolled = window.scrollY > THRESHOLD;
  }}
/>

{#if scrolled}
  <button type="button" class="top btn" onclick={top} aria-label={t('web.back-to-top')}>
    <span aria-hidden="true">↑</span>
    {t('web.back-to-top')}
  </button>
{/if}

<style>
  /* Left, since the activity panel owns the bottom right. */
  .top {
    position: fixed;
    left: 16px;
    bottom: 16px;
    z-index: 20;
    /* Opaque: it floats over the list, and a transparent button lets the text show through. */
    background: var(--surface);
    box-shadow: 0 2px 10px rgb(0 0 0 / 30%);
  }

  /* On a phone the panel takes the whole width: the button rides above its pill instead of under it
     (44 px pill, 8 px gap, 16 px margin, with a little slack). The panel unfolded covers it, which is
     what the person just asked for. */
  @media (max-width: 640px) {
    :global(body:has(.tray)) .top {
      bottom: 76px;
    }
  }

  .top:hover:not(:disabled) {
    background: var(--surface-2);
  }
</style>
