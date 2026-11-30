import { expect, test } from '@playwright/test';
import { readState } from './support';

const ATTR = 'data-nfr-theme';
const themeOf = (page: import('@playwright/test').Page) =>
  page.evaluate((a) => document.documentElement.getAttribute(a), ATTR);

/**
 * TH-01 — the two things only a browser can show: that the theme survives a
 * reload without a flash, and that the CMS and the public site do not share a
 * preference.
 *
 * The public control is the TH-02 bull; the sun/moon button these originally
 * drove was removed from the masthead, because two controls for one setting
 * in the same bar is one too many.
 */
test('the public theme switches, persists, and leaves the charcoal bands alone', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => themeOf(page)).toBe('light');

  const band = async () => page.evaluate(() => {
    const h = document.querySelector('header');
    return h ? getComputedStyle(h).backgroundColor : null;
  });
  const lightBand = await band();

  await page.locator('button.nfr-bull:visible').first().click();
  await expect.poll(() => themeOf(page)).toBe('dark');
  // The masthead is identity, not a light surface awaiting inversion.
  expect(await band()).toBe(lightBand);

  await page.reload();
  await expect.poll(() => themeOf(page)).toBe('dark');
});

test('the CMS keeps its own theme, and the public site keeps its own', async ({ page }) => {
  const { adminEmail, adminPassword } = readState();

  // Public: dark.
  await page.goto('/');
  await page.locator('button.nfr-bull:visible').first().click();
  await expect.poll(() => themeOf(page)).toBe('dark');

  await page.goto('/admin/login/');
  await page.locator('#email').fill(adminEmail);
  await page.locator('#password').fill(adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);

  // The CMS has its own preference and has not inherited the public one.
  await expect.poll(() => themeOf(page)).toBe('light');

  const selector = page.getByRole('radiogroup', { name: 'Interface theme' });
  await expect(selector).toBeVisible();
  await selector.getByRole('radio', { name: 'Dark' }).check();
  await expect.poll(() => themeOf(page)).toBe('dark');

  await page.reload();
  await expect.poll(() => themeOf(page)).toBe('dark');

  const stored = await page.evaluate(() => ({
    pub: localStorage.getItem('nfr-theme-public'),
    adm: localStorage.getItem('nfr-theme-admin'),
  }));
  expect(stored).toEqual({ pub: 'dark', adm: 'dark' });

  // Back on the public site, its own preference still governs.
  await selector.getByRole('radio', { name: 'Light' }).check();
  await expect.poll(() => themeOf(page)).toBe('light');
  await page.goto('/');
  await expect.poll(() => themeOf(page)).toBe('dark');
});
