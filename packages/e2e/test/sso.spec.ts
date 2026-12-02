import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers.js';
import {
  AUTH_HEADERS,
  BASE_URL,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_URL,
} from '../support.js';

// One story told in steps, each leaning on the one before: set the provider up, link, sign in,
// be refused, unlink. The label of the button is the provider's host name, none being chosen.
test.describe.configure({ mode: 'serial' });

const LABEL = new URL(OIDC_URL).host;

const section = (page: Page) =>
  page.locator('form', { has: page.getByRole('heading', { name: 'Single sign-on (OIDC)' }) });

const signOut = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
};

test.afterAll(async ({ request }) => {
  // Later specs sign in with the key and find a login page as it always was.
  await request.delete('/api/auth/oidc/identity', { headers: AUTH_HEADERS });
  await request.patch('/api/settings', { headers: AUTH_HEADERS, data: { oidc: null } });
  await request.post(`${OIDC_URL}/__user`, { data: { username: 'vincent' } });
});

test('sets the provider up, tests it and links the account', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings#sso');
  const form = section(page);
  await form.getByLabel('Enable single sign-on').check();
  // What to register at the provider, shown before anything is saved.
  await expect(form.getByLabel('Redirect URI')).toHaveValue(`${BASE_URL}/api/auth/oidc/callback`);
  await form.getByLabel('Issuer URL').fill(OIDC_URL);
  await form.getByLabel('Client ID').fill(OIDC_CLIENT_ID);
  await form.getByLabel('Client secret').fill(OIDC_CLIENT_SECRET);
  // Nothing saved yet, so nothing to test or link.
  await expect(form.getByRole('button', { name: 'Test the configuration' })).toHaveCount(0);
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(form.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(form.getByText('A secret is saved.')).toBeVisible();

  // A change not saved yet: the test would be about something else than the form.
  const test = form.getByRole('button', { name: 'Test the configuration' });
  await form.getByLabel('Scopes').fill('openid email');
  await expect(test).toBeDisabled();
  await expect(form.getByText('Save the changes first')).toBeVisible();
  await form.getByLabel('Scopes').fill('');
  await expect(test).toBeEnabled();

  await test.click();
  await expect(form.getByText(`The provider answers (${OIDC_URL}).`)).toBeVisible();

  // Not linked yet, so nobody could sign in through the provider.
  await expect(form.getByText('Not linked yet.')).toBeVisible();
  await form.getByRole('link', { name: `Link my ${LABEL} account` }).click();

  // The provider approves at once and sends the browser back to the settings.
  await expect(page).toHaveURL(`${BASE_URL}/settings#sso`);
  await expect(form.getByText('Your account is linked.')).toBeVisible();
  await expect(form.getByText(/Linked to vincent since/)).toBeVisible();
});

test('signs in through the provider, lands on the page asked for and can write', async ({
  page,
}) => {
  await signIn(page);
  await signOut(page);

  await page.goto('/history');
  await page.getByRole('link', { name: `Sign in with ${LABEL}` }).click();
  await expect(page).toHaveURL(`${BASE_URL}/history`);
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();

  // The session cookie is Strict, and it was set by a redirect that came from another site: the
  // page's own requests must carry it, writes included.
  const status = await page.evaluate(async () => {
    const response = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'en' }),
    });
    return response.status;
  });
  expect(status).toBe(200);
  await signOut(page);
});

test('sends an identity that is not linked back, without saying why', async ({ page, request }) => {
  await request.post(`${OIDC_URL}/__user`, { data: { username: 'mallory' } });
  await page.goto('/');
  await page.getByRole('link', { name: `Sign in with ${LABEL}` }).click();

  await expect(page.getByRole('alert')).toContainText('could not be completed');
  // Told once: the address is cleaned, so a reload does not say it again.
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await page.reload();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await request.post(`${OIDC_URL}/__user`, { data: { username: 'vincent' } });
});

test('unlinks, and the button goes away', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings#sso');
  const form = section(page);
  await form.getByRole('button', { name: 'Unlink', exact: true }).click();
  await expect(form.getByText(/Unlink vincent\?/)).toBeVisible();
  await form.getByRole('button', { name: 'Yes, unlink' }).click();
  await expect(form.getByText('Not linked yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Sign in with/ })).toHaveCount(0);
});
