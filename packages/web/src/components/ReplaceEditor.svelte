<script lang="ts">
  import { t } from '../lib/i18n.svelte.js';
  import {
    CRITERIA,
    newCriterion,
    PREFERENCES,
    type CriterionKind,
    type ReplaceForm,
  } from '../lib/libraries.js';

  let { replace = $bindable() }: { replace: ReplaceForm } = $props();

  const unused = $derived(
    CRITERIA.filter((by) => !replace.criteria.some((criterion) => criterion.by === by)),
  );

  function move(index: number, step: -1 | 1): void {
    const next = [...replace.criteria];
    const [taken] = next.splice(index, 1);
    if (taken) {
      next.splice(index + step, 0, taken);
      replace.criteria = next;
    }
  }

  function add(by: CriterionKind): void {
    replace.criteria = [...replace.criteria, newCriterion(by)];
  }
</script>

<label class="check">
  <input type="checkbox" bind:checked={replace.enabled} />
  {t('web.libraries.replace.enable')}
</label>
<span class="muted hint">{t('web.libraries.replace.hint')}</span>

{#if replace.enabled}
  <ol class="criteria" aria-label={t('web.libraries.replace')}>
    {#each replace.criteria as criterion, index (criterion.by)}
      {@const name = t(`web.libraries.replace.by.${criterion.by}`)}
      <li>
        <span class="row">
          <span class="name">{name}</span>
          <!-- Kept when there is nothing to choose, so the buttons of every row line up. -->
          <span class="choice" class:none={criterion.by !== 'codec' && criterion.by !== 'size'}>
            {#if criterion.by === 'codec' || criterion.by === 'size'}
              <select class="input" aria-label={name} bind:value={criterion.prefer}>
                {#each PREFERENCES[criterion.by] as choice (choice)}
                  <option value={choice}>{t(`web.libraries.replace.prefer.${choice}`)}</option>
                {/each}
              </select>
            {/if}
          </span>
          <span class="actions">
            <button
              type="button"
              class="btn"
              disabled={index === 0}
              aria-label={t('web.libraries.replace.up', { name })}
              onclick={() => {
                move(index, -1);
              }}
            >
              ↑
            </button>
            <button
              type="button"
              class="btn"
              disabled={index === replace.criteria.length - 1}
              aria-label={t('web.libraries.replace.down', { name })}
              onclick={() => {
                move(index, 1);
              }}
            >
              ↓
            </button>
            <button
              type="button"
              class="btn"
              aria-label={t('web.libraries.replace.remove', { name })}
              onclick={() => {
                replace.criteria = replace.criteria.filter((one) => one !== criterion);
              }}
            >
              ×
            </button>
          </span>
        </span>
        {#if criterion.by === 'hdr' || criterion.by === 'codec'}
          <span class="muted hint help">{t(`web.libraries.replace.help.${criterion.by}`)}</span>
        {/if}
      </li>
    {/each}
  </ol>
  {#if unused.length > 0}
    <div class="add">
      {#each unused as by (by)}
        <button
          type="button"
          class="btn"
          onclick={() => {
            add(by);
          }}
        >
          + {t(`web.libraries.replace.by.${by}`)}
        </button>
      {/each}
    </div>
  {/if}

  {#if replace.criteria.length > 0 && replace.criteria[0]?.by !== 'resolution'}
    <p class="alert alert-warn" role="note">{t('web.libraries.replace.resolution.warning')}</p>
  {/if}

  <label class="check">
    <input type="checkbox" bind:checked={replace.keep} />
    {t('web.libraries.replace.keep')}
  </label>
  {#if replace.keep}
    <span class="muted hint">{t('web.libraries.replace.keep.hint')}</span>
  {:else}
    <p class="alert alert-danger" role="alert">{t('web.libraries.replace.delete.warning')}</p>
  {/if}
{/if}

<style>
  .criteria {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding-left: 20px;
  }

  /* One inline box, so the list's number sits on the baseline of the criterion's name. */
  .row {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .name {
    display: inline-block;
    min-width: 140px;
  }

  .choice {
    display: inline-block;
    width: 180px;
  }

  select.input {
    width: 100%;
  }

  .help {
    display: block;
    margin-top: 4px;
  }

  .actions {
    display: inline-flex;
    gap: 4px;
  }

  .actions .btn {
    min-width: 44px;
  }

  @media (max-width: 520px) {
    .name {
      width: 100%;
    }

    .choice.none {
      display: none;
    }
  }

  .add {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
