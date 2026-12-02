import { expect, test } from '@playwright/test';
import { signIn } from './helpers.js';

test('explains a button in a tip that opens on focus and closes on Escape', async ({ page }) => {
  await signIn(page);
  await page.goto('/arrivals');

  const button = page.getByRole('button', { name: 'Analyse everything again' });
  await expect(page.getByRole('tooltip')).toBeHidden();

  await button.focus();
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('every file of the arrival folders is analysed again');
  // The button is tied to its help for a screen reader.
  await expect(button).toHaveAccessibleDescription(/analysed again/);

  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
});

test('has no "?" for a mouse or a keyboard', async ({ page }) => {
  await signIn(page);
  await page.goto('/arrivals');

  await expect(page.getByRole('button', { name: 'Show the help for this button' })).toHaveCount(0);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('a "?" opens the tip on a tap and closes it on a second tap or a tap elsewhere', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto('/arrivals');

    const help = page.getByRole('button', { name: 'Show the help for this button' }).first();
    const tip = page.getByRole('tooltip');
    await expect(tip).toBeHidden();

    await help.tap();
    await expect(tip).toBeVisible();
    await expect(help).toHaveAttribute('aria-expanded', 'true');

    await help.tap();
    await expect(tip).toBeHidden();

    await help.tap();
    await expect(tip).toBeVisible();
    await page.getByRole('heading').first().tap();
    await expect(tip).toBeHidden();
  });
});
