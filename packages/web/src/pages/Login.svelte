<script lang="ts">
  import FirstKey from '../components/FirstKey.svelte';
  import Logo from '../components/Logo.svelte';
  import { ApiError } from '../lib/api.js';
  import { messageOf } from '../lib/errors.js';
  import { t } from '../lib/i18n.svelte.js';
  import { describeError } from '@kinoshelf/i18n';
  import { router } from '../lib/router.svelte.js';
  import { session } from '../lib/session.svelte.js';
  import { ssoErrorOf, ssoStartUrl } from '../lib/sso.js';

  let apiKey = $state('');
  let failure = $state<unknown>(undefined);
  let busy = $state(false);
  // A sign-in through the provider that was refused comes back here with its code in the address:
  // told once, then the address is cleaned so a reload does not tell it again.
  const returned = ssoErrorOf(router.query.get('signin-error'), router.query.get('signin-detail'));
  let ssoFailure = $state(returned === undefined ? undefined : describeError(t, returned));
  if (router.query.has('signin-error')) {
    router.setQuery({ 'signin-error': undefined, 'signin-detail': undefined });
  }
  /** Back to the page the user was on, once signed in. */
  const here = $derived(
    `${router.path}${router.query.size > 0 ? `?${router.query.toString()}` : ''}`,
  );

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    busy = true;
    failure = undefined;
    try {
      await session.signIn(apiKey.trim());
    } catch (error) {
      failure = error;
    } finally {
      busy = false;
    }
  }
</script>

<main>
  {#if session.setup}
    <FirstKey />
  {:else}
    <form class="card" onsubmit={submit}>
      <Logo height={32} />
      <div>
        <h1>{t('web.login.title')}</h1>
        <p class="muted">{t('web.login.intro')}</p>
      </div>

      {#if session.sso}
        <a class="btn btn-primary sso" href={ssoStartUrl('signin', here)}>
          {t('web.login.sso', { label: session.sso.label })}
        </a>
        {#if ssoFailure}
          <p class="alert alert-danger" role="alert">{ssoFailure}</p>
        {/if}
        <p class="muted or"><span>{t('web.login.or')}</span></p>
      {:else if ssoFailure}
        <p class="alert alert-danger" role="alert">{ssoFailure}</p>
      {/if}

      <div class="field">
        <label for="api-key">{t('web.login.key')}</label>
        <!-- A password field: the key is a secret, and a password manager can fill it. -->
        <input
          id="api-key"
          class="input mono"
          type="password"
          autocomplete="current-password"
          required
          bind:value={apiKey}
          aria-invalid={failure ? 'true' : undefined}
          aria-describedby={failure ? 'login-error' : undefined}
        />
      </div>

      {#if failure}
        <p id="login-error" class="alert alert-danger" role="alert">{messageOf(t, failure)}</p>
      {/if}

      <button type="submit" class="btn btn-primary" disabled={busy || apiKey.trim() === ''}>
        {t('web.login.submit')}
      </button>
      <p class="muted hint">
        {failure instanceof ApiError && failure.code === 'auth.not-configured'
          ? ''
          : t('web.login.hint', { command: session.command })}
      </p>
    </form>
  {/if}
</main>

<style>
  main {
    display: grid;
    place-items: center;
    min-height: 100vh;
    padding: 24px 16px;
  }

  form {
    width: min(100%, 400px);
  }

  h1 {
    font-size: 20px;
    margin-bottom: 4px;
  }

  .sso {
    justify-content: center;
    text-align: center;
  }

  /* A rule with the word on it, to tell the two ways in apart. */
  .or {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0;
    font-size: 13px;
  }

  .or::before,
  .or::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--border);
  }
</style>
