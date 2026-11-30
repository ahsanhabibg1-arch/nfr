import { expect, test } from '@playwright/test';

const theme = (p: import('@playwright/test').Page) =>
  p.evaluate(() => document.documentElement.getAttribute('data-nfr-theme'));

const switcher = (p: import('@playwright/test').Page) =>
  p.locator('header').getByRole('button', { name: /^Theme:/ });

test('one theme button cycles Light, Dark, System and follows the operating system', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nfr-theme-public'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');

  const control = switcher(page);
  await expect(control).toHaveCount(1);
  await expect(control).toHaveAttribute('aria-label', 'Theme: Light. Switch to Dark.');
  await expect.poll(() => theme(page)).toBe('light');

  await control.click();
  await expect(control).toHaveAttribute('aria-label', 'Theme: Dark. Switch to System.');
  await expect.poll(() => theme(page)).toBe('dark');

  await control.click();
  await expect(control).toHaveAttribute('aria-label', 'Theme: System. Switch to Light.');
  await expect.poll(() => theme(page)).toBe('dark');

  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => theme(page)).toBe('light');

  await control.click();
  await expect(control).toHaveAttribute('aria-label', 'Theme: Light. Switch to Dark.');
  await expect.poll(() => theme(page)).toBe('light');
});

test('the bull stays hidden at desktop and mobile breakpoints', async ({ page }) => {
  for (const width of [393, 1500]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('button.nfr-bull')).toHaveCount(0);
    await expect(switcher(page)).toBeVisible();
    await expect(switcher(page)).toHaveCount(1);
  }
});
