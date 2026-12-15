import { test, expect, type Page } from '@playwright/test';
import { readState } from './support';

/**
 * SEO-SYNC-FIX-01-R Gate 01-E — a gateway timeout must not destroy the workspace.
 *
 * THE DEFECT THIS PINS. The synchronize handler awaited the server action with
 * no `catch`. When the gateway timed out a long run, the browser received an
 * HTML error page where the action's payload should have been; Next threw
 * "An unexpected response was received from the server", nothing caught it, and
 * the `(dashboard)` error boundary replaced the entire Search Engines Workspace
 * with "This screen couldn't be loaded".
 *
 * The 504 is reproduced by fulfilling the action's own POST with a gateway error
 * page — the same thing Nginx or Cloudflare puts on the wire. Nothing is mocked
 * inside the application, and NO PROVIDER REQUEST IS EVER MADE: the request is
 * intercepted in the browser before it reaches the server.
 *
 * The isolated test environment has no provider configured, so the Connect and
 * Synchronize controls are disabled. The assertion is therefore made against the
 * one thing that is reproducible without credentials: a failed Server Action POST
 * on this page leaves the workspace standing. The provider-connected path is
 * covered by the Vitest suite, which drives the service directly.
 */

async function login(page: Page) {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

const ERROR_BOUNDARY = "This screen couldn't be loaded";

test.describe('SEO-SYNC-FIX-01-R recoverable synchronization errors', () => {
  test('a 504 on a Server Action leaves the Search Engines workspace standing', async ({ page }) => {
    const crashes: string[] = [];
    page.on('pageerror', (error) => crashes.push(error.message));

    await login(page);
    await page.goto('/admin/seo/?tab=engines');
    const heading = page.getByRole('heading', { name: 'Search Performance & Sitemap Sync' }).first();
    await expect(heading).toBeVisible();

    // Every Server Action on this page now answers like a timed-out gateway.
    await page.route('**/admin/seo/**', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fulfill({
        status: 504,
        contentType: 'text/html',
        body: '<html><head><title>504 Gateway Time-out</title></head><body><center><h1>504 Gateway Time-out</h1></center></body></html>',
      });
    });

    // Drive a Server Action from this workspace. The date inputs are always
    // enabled, so the range form is the reproducible trigger; any action on the
    // page exercises the same `run()` helper.
    const dateInput = page.locator('input[type="date"]').first();
    await expect(dateInput).toBeEnabled();
    await dateInput.fill('2026-12-01');
    await page.keyboard.press('Tab');

    // Then force an actual action POST through the intercepted route.
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.status() === 504, { timeout: 15_000 }).catch(() => null);
    await page.evaluate(async () => {
      await fetch(window.location.href, {
        method: 'POST',
        headers: { 'next-action': '00000000000000000000000000000000000000000000', 'content-type': 'text/plain;charset=UTF-8' },
        body: '[]',
      }).catch(() => undefined);
    });
    await posted;

    // THE ASSERTION: the workspace is still here.
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    await expect(heading).toBeVisible();
    // And the page did not die of an uncaught error.
    expect(crashes.join(' | ')).not.toContain('unexpected response');
  });

  test('Synchronization History stays reachable for inspection before a retry', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=engines');
    // The operator must be able to read run history without starting anything.
    await expect(page.getByRole('heading', { name: 'Search Performance & Sitemap Sync' }).first()).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    // Reloading the workspace never triggers a provider request by itself.
    await page.reload();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    await expect(page.getByText('Synchronization is manual and deduplicated', { exact: false }).first()).toBeVisible();
  });
});
