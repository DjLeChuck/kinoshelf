<script lang="ts">
  import { tick } from 'svelte';
  import { describeError } from '@kinoshelf/i18n';
  import { api } from '../lib/api.js';
  import { copyText } from '../lib/clipboard.js';
  import { messageOf } from '../lib/errors.js';
  import { formatDate } from '../lib/history.js';
  import { locale, t } from '../lib/i18n.svelte.js';
  import { router } from '../lib/router.svelte.js';
  import { withParams } from '../lib/routes.js';
  import { FormError, isHttpUrl, type Settings } from '../lib/settings.js';
  import {
    ssoConfigured,
    ssoDirty,
    ssoErrorOf,
    ssoForm,
    ssoPatch,
    ssoStartUrl,
  } from '../lib/sso.js';
  import SettingsSection from './SettingsSection.svelte';

  let { settings, save }: { settings: Settings; save: (patch: object) => Promise<void> } = $props();

  const sso = $derived(settings.oidc);
  // Everything comes from the KINOSHELF_OIDC_* variables: read-only, like the API key's.
  const fromEnv = $derived(sso.source === 'env');
  const configured = $derived(ssoConfigured(sso));

  // Read once: the page replaces nothing under a form being edited.
  /* svelte-ignore state_referenced_locally */
  let form = $state(ssoForm(settings.oidc));
  const dirty = $derived(!fromEnv && ssoDirty(form, sso));
  /** What the form is about to call the button: the label typed, else the host name. */
  const label = $derived(sso.buttonLabel ?? t('web.settings.sso.provider'));

  // The provider's redirection comes back here, with what became of the link in the address: told
  // once, then the address is cleaned (its `#sso` kept) so a reload does not tell it again.
  const returned = router.query.get('sso') === 'linked';
  const returnedError = ssoErrorOf(router.query.get('sso-error'), router.query.get('sso-detail'));
  let notice = $state<{ ok: boolean; text: string } | undefined>(
    returned
      ? { ok: true, text: t('web.settings.sso.linked') }
      : returnedError
        ? { ok: false, text: describeError(t, returnedError) }
        : undefined,
  );
  if (returned || returnedError) {
    router.navigate(
      `${router.path}${withParams(`?${router.query.toString()}`, {
        sso: undefined,
        'sso-error': undefined,
        'sso-detail': undefined,
      })}${router.hash}`,
      { replace: true, scroll: false },
    );
  }

  // The page scrolls to the section's top (`#sso`), the notice being at its foot: bring it into view once,
  // after that scroll (a macrotask: the page's own runs in a microtask).
  let noticeElement = $state<HTMLElement | undefined>(undefined);
  let shown = false;
  $effect(() => {
    if (!noticeElement || shown || !(returned || returnedError)) {
      return;
    }
    shown = true;
    const element = noticeElement;
    void tick().then(() =>
      setTimeout(() => {
        element.scrollIntoView({ block: 'center' });
      }, 0),
    );
  });

  async function submit(): Promise<void> {
    notice = undefined;
    verdict = undefined;
    if (form.enabled) {
      if (!isHttpUrl(form.issuer.trim())) {
        throw new FormError(t('web.settings.invalid.url'));
      }
      if (!configured && form.clientSecret.trim() === '') {
        throw new FormError(t('web.settings.sso.secret.required'));
      }
    }
    await save(ssoPatch(form));
    // What was typed is saved: the next save keeps it unless a new one is typed.
    form = { ...ssoForm(settings.oidc), clientSecret: '' };
  }

  let testing = $state(false);
  let verdict = $state<{ ok: boolean; text: string } | undefined>(undefined);

  async function test(): Promise<void> {
    testing = true;
    verdict = undefined;
    try {
      const { issuer } = await api.post<{ issuer: string }>('/api/auth/oidc/test');
      verdict = { ok: true, text: t('web.settings.sso.test.ok', { issuer }) };
    } catch (error) {
      verdict = { ok: false, text: messageOf(t, error) };
    } finally {
      testing = false;
    }
  }

  let copied = $state(false);
  async function copy(): Promise<void> {
    // When even the fallback fails, the address stays selectable and can be copied by hand.
    copied = await copyText(sso.redirectUri);
  }

  let confirming = $state(false);
  let unlinking = $state(false);
  async function unlink(): Promise<void> {
    unlinking = true;
    notice = undefined;
    try {
      await api.delete('/api/auth/oidc/identity');
      // An empty patch changes nothing and brings back the settings, the link included.
      await save({});
      confirming = false;
    } catch (error) {
      notice = { ok: false, text: messageOf(t, error) };
    } finally {
      unlinking = false;
    }
  }
</script>

<SettingsSection title={t('web.settings.sso.title')} onsubmit={submit} hideSave={fromEnv}>
  <p class="muted">{t('web.settings.sso.hint')}</p>
  {#if fromEnv}
    <p class="muted" role="status">{t('web.settings.sso.env')}</p>
  {:else}
    <label class="check">
      <input type="checkbox" bind:checked={form.enabled} />
      {t('web.settings.sso.enabled')}
    </label>
  {/if}

  {#if fromEnv || form.enabled}
    <div class="field">
      <label for="sso-issuer">{t('web.settings.sso.issuer')}</label>
      <input
        id="sso-issuer"
        class="input mono"
        type="url"
        required
        placeholder="https://id.example.com"
        disabled={fromEnv}
        bind:value={form.issuer}
        aria-describedby="sso-issuer-hint"
      />
      <span id="sso-issuer-hint" class="muted hint">{t('web.settings.sso.issuer.hint')}</span>
    </div>

    <div class="field">
      <label for="sso-client">{t('web.settings.sso.client')}</label>
      <input
        id="sso-client"
        class="input mono"
        required
        autocomplete="off"
        disabled={fromEnv}
        bind:value={form.clientId}
      />
    </div>

    {#if !fromEnv}
      <div class="field">
        <label for="sso-secret">{t('web.settings.sso.secret')}</label>
        <input
          id="sso-secret"
          class="input mono"
          type="password"
          autocomplete="off"
          bind:value={form.clientSecret}
        />
        {#if sso.secretConfigured}
          <span class="muted hint">{t('web.settings.sso.secret.set')}</span>
        {/if}
      </div>
    {/if}

    <div class="field">
      <label for="sso-scopes">{t('web.settings.sso.scopes')}</label>
      <input
        id="sso-scopes"
        class="input mono"
        autocomplete="off"
        placeholder="openid profile email"
        disabled={fromEnv}
        bind:value={form.scopes}
        aria-describedby="sso-scopes-hint"
      />
      <span id="sso-scopes-hint" class="muted hint">{t('web.settings.sso.scopes.hint')}</span>
    </div>

    <div class="field">
      <label for="sso-claim">{t('web.settings.sso.claim')}</label>
      <input
        id="sso-claim"
        class="input mono"
        autocomplete="off"
        placeholder="preferred_username"
        disabled={fromEnv}
        bind:value={form.usernameClaim}
        aria-describedby="sso-claim-hint"
      />
      <span id="sso-claim-hint" class="muted hint">{t('web.settings.sso.claim.hint')}</span>
    </div>

    <div class="field">
      <label for="sso-label">{t('web.settings.sso.label')}</label>
      <input
        id="sso-label"
        class="input"
        autocomplete="off"
        disabled={fromEnv}
        bind:value={form.buttonLabel}
        aria-describedby="sso-label-hint"
      />
      <span id="sso-label-hint" class="muted hint">{t('web.settings.sso.label.hint')}</span>
    </div>

    <div class="field">
      <label for="sso-redirect">{t('web.settings.sso.redirect')}</label>
      <div class="inline">
        <input
          id="sso-redirect"
          class="input mono"
          readonly
          value={sso.redirectUri}
          onfocus={(e) => {
            e.currentTarget.select();
          }}
          aria-describedby="sso-redirect-hint"
        />
        <button type="button" class="btn" onclick={() => void copy()}>
          {copied ? t('web.settings.access.copied') : t('web.settings.access.copy')}
        </button>
      </div>
      <span id="sso-redirect-hint" class="muted hint">{t('web.settings.sso.redirect.hint')}</span>
    </div>

    {#if verdict}
      <p class={verdict.ok ? 'ok' : 'alert alert-danger'} role={verdict.ok ? 'status' : 'alert'}>
        {verdict.text}
      </p>
    {/if}

    {#if configured}
      <div class="account" id="sso-link">
        <h3>{t('web.settings.sso.link.title')}</h3>
        {#if dirty}
          <p class="muted hint">{t('web.settings.sso.unsaved')}</p>
        {:else if sso.identity}
          <p>
            {t('web.settings.sso.link.done', {
              value: sso.identity.value,
              date: formatDate(sso.identity.linkedAt, locale.value),
            })}
          </p>
          {#if confirming}
            <p class="alert alert-danger" role="alert">
              {t('web.settings.sso.unlink.warning', { value: sso.identity.value })}
            </p>
            <div class="buttons">
              <button
                type="button"
                class="btn btn-primary"
                disabled={unlinking}
                onclick={() => void unlink()}
              >
                {t('web.settings.sso.unlink.confirm')}
              </button>
              <button
                type="button"
                class="btn"
                disabled={unlinking}
                onclick={() => {
                  confirming = false;
                }}
              >
                {t('web.settings.sso.unlink.cancel')}
              </button>
            </div>
          {:else}
            <div class="buttons">
              <button
                type="button"
                class="btn"
                onclick={() => {
                  confirming = true;
                }}
              >
                {t('web.settings.sso.unlink')}
              </button>
            </div>
          {/if}
        {:else}
          <p class="muted">{t('web.settings.sso.link.none', { label })}</p>
          <div class="buttons">
            <a class="btn btn-primary" href={ssoStartUrl('link', '/settings')}>
              {t('web.settings.sso.link', { label })}
            </a>
          </div>
        {/if}
        {#if notice}
          <p
            bind:this={noticeElement}
            class={notice.ok ? 'ok' : 'alert alert-danger'}
            role={notice.ok ? 'status' : 'alert'}
          >
            {notice.text}
          </p>
        {/if}
      </div>
    {/if}
  {/if}

  {#snippet actions()}
    {#if configured}
      <button type="button" class="btn" disabled={testing || dirty} onclick={() => void test()}>
        {testing ? t('web.settings.sso.testing') : t('web.settings.sso.test')}
      </button>
    {/if}
  {/snippet}
</SettingsSection>

<style>
  .inline {
    display: flex;
    gap: 8px;
  }

  .inline .input {
    flex: 1;
    min-width: 0;
  }

  .account {
    display: grid;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }

  h3 {
    font-size: 14px;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
</style>
