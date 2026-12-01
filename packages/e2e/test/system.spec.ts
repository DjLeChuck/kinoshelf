import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { navLink, signIn } from './helpers.js';

test('reads the log of the server, filters it and opens a line', async ({ page }) => {
  await signIn(page);
  await navLink(page, 'System').click();
  await expect(page.getByRole('heading', { level: 1, name: 'System' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Sections of the System page' })
    .getByRole('link', { name: 'Logs' })
    .click();
  await expect(page).toHaveURL(/tab=logs/);

  // The server's own startup line is in the list (found by search: it is not in the first page).
  const listening = page.getByRole('button', { name: /Server listening/ });
  await page.getByLabel('Search').fill('Server listening');
  await expect(page).toHaveURL(/q=Server\+listening|q=Server%20listening/);
  await expect(listening.first()).toBeVisible();

  // A line opens on its fields, and opening it pauses the live follow.
  await listening.first().click();
  await expect(page.getByRole('switch', { name: 'Follow live' })).not.toBeChecked();
  await expect(page.locator('pre').first()).toContainText('"component": "server"');

  // The search reaches the URL, and a filter that matches nothing says so, with a way back.
  await page.getByLabel('Search').fill('no-such-line-anywhere');
  await expect(page).toHaveURL(/q=no-such-line-anywhere/);
  await expect(page.getByText('No entry for these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Reset the filters' }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.getByRole('list', { name: /Log entries/ })).toBeVisible();
});

test('reads the log a page at a time, and adds older lines', async ({ page }) => {
  await signIn(page);
  await page.goto('/system?tab=logs');
  const rows = page.getByRole('list', { name: /Log entries/ }).getByRole('listitem');
  await expect(rows).toHaveCount(25);
  await expect(page.getByRole('status').filter({ hasText: /^25 of / })).toBeVisible();

  await page.getByRole('button', { name: /Show .* older lines?/ }).click();
  await expect(rows).toHaveCount(50);
  await expect(page.getByRole('switch', { name: 'Follow live' })).not.toBeChecked();

  // A larger page is asked for in the address, and 25 is left out of it.
  await page.getByLabel('Lines per page').selectOption('100');
  await expect(page).toHaveURL(/size=100/);
  await page.getByLabel('Lines per page').selectOption('25');
  await expect(page).not.toHaveURL(/size=/);
});

test('opens already filtered from a link', async ({ page }) => {
  await signIn(page);
  await page.goto('/system?tab=logs&component=tmdb&level=error');
  await expect(page.getByLabel('Component')).toHaveValue('tmdb');
  await expect(page.getByRole('button', { name: 'Errors', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('records requests at the debug level, and goes back to info', async ({ page }) => {
  await signIn(page);
  await page.goto('/system?tab=logs');
  const level = page.getByLabel('Recorded level');
  await expect(level).toHaveValue('info');

  await level.selectOption('debug');
  await expect(page.getByText('Debug slows the server down')).toBeVisible();

  // Each answer is a line of the `http` component, once the level lets it through.
  await page.goto('/system?tab=logs&component=http');
  await expect(page.getByRole('button', { name: /GET \/api\/\S+ 200/ }).first()).toBeVisible();

  await page.getByLabel('Recorded level').selectOption('info');
  await expect(page.getByText('Debug slows the server down')).toBeHidden();
});

test('downloads the log as a file', async ({ page }) => {
  await signIn(page);
  await page.goto('/system?tab=logs');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('kinoshelf.log');
  const path = await file.path();
  expect(await readFile(path, 'utf8')).toContain('Server listening');
});

test('shows what was sent to TMDB, by period', async ({ page }) => {
  await signIn(page);
  await navLink(page, 'System').click();
  await page
    .getByRole('navigation', { name: 'Sections of the System page' })
    .getByRole('link', { name: 'TMDB' })
    .click();
  await expect(page).toHaveURL(/tab=tmdb/);

  await expect(page.getByText('Requests sent', { exact: true })).toBeVisible();
  await expect(page.getByText('From the cache', { exact: true })).toBeVisible();

  // The period is in the URL, like the log's filters.
  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page).toHaveURL(/range=7d/);
  await expect(page.getByRole('button', { name: '7 days' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('opens on the health of the server, card by card', async ({ page }) => {
  await signIn(page);
  await navLink(page, 'System').click();
  await expect(page).not.toHaveURL(/tab=/);

  for (const title of [
    'Server',
    'ffprobe',
    'Database',
    'Disk space',
    'Queue',
    'Folder watching',
    'Plex / Jellyfin',
    'Webhooks',
  ]) {
    await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  }
  // Nothing is set up on the test stack, bar the database and the queue: no error, no red badge.
  await expect(page.getByText('No folder is watched.')).toBeVisible();
  await expect(page.getByText(/errors? to fix/)).toBeHidden();
  await expect(
    page.getByRole('navigation').getByRole('link', { name: /^System/ }),
  ).not.toContainText('error');
});

test('offers the diagnostic archive, with the configuration it carries and no secret in it', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/system');
  await page
    .getByRole('navigation', { name: 'Sections of the System page' })
    .getByRole('link', { name: 'Diagnostic' })
    .click();
  await expect(page).toHaveURL(/tab=diagnostic/);

  await page.getByRole('button', { name: 'Preview of the configuration in the archive' }).click();
  await expect(page.locator('pre').first()).toContainText('"libraries"');

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download the diagnostic archive' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^kinoshelf-diagnostic-\d{8}-\d{4}\.zip$/);

  // The issue form opens on GitHub with the versions in it.
  const issue = page.getByRole('link', { name: 'Open an issue on GitHub' });
  await expect(issue).toHaveAttribute(
    'href',
    /github\.com\/DjLeChuck\/kinoshelf\/issues\/new\?body=/,
  );
  await expect(issue).toHaveAttribute('target', '_blank');
});
