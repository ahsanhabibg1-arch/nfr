import { test, expect, type Page } from '@playwright/test';
import { readState } from './support';

/**
 * SEO-INT-07 — browser verification of the Connection Configuration UX.
 *
 * The isolated test environment deliberately has NO search provider
 * configuration, so this is exactly the state the owner was stuck in: both
 * Connect buttons disabled with no explanation. Read-only; nothing is saved
 * and no provider request is ever issued.
 */

async function login(page: Page) {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

test.describe('SEO-INT-07 search engine configuration', () => {
  test('Settings names every required variable, callback URL and console link', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=settings');
    // `.first()` guards against a transient duplicate match while the streamed
    // HTML is being hydrated; the panel itself is rendered once.
    const panel = page.getByTestId('search-engine-configuration').first();
    await expect(panel).toBeVisible();

    // A group whose variables are all present renders COLLAPSED (`<details
    // open={!item.ready}>`), which is the intended behaviour: a configured
    // dependency should not shout. So open every disclosure before asserting
    // the chips, instead of assuming the environment is unconfigured.
    const groups = panel.locator('details');
    for (let index = 0; index < (await groups.count()); index += 1) {
      const group = groups.nth(index);
      if (!(await group.evaluate((node: HTMLDetailsElement) => node.open))) {
        await group.locator('summary').click();
      }
      await expect(group).toHaveJSProperty('open', true);
    }

    for (const name of [
      'SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION',
      'SEARCH_CREDENTIAL_MASTER_KEYS',
      'SEARCH_OAUTH_BASE_URL',
      'GOOGLE_SEARCH_CONSOLE_CLIENT_ID',
      'GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET',
      'BING_WEBMASTER_CLIENT_ID',
      'BING_WEBMASTER_CLIENT_SECRET',
      'INDEXNOW_KEY',
    ]) {
      await expect(panel.getByText(name, { exact: false }).first()).toBeVisible();
    }

    // Exact redirect-URI paths, and the official provider consoles.
    await expect(panel).toContainText('/api/admin/search-engines/oauth/google/callback');
    await expect(panel).toContainText('/api/admin/search-engines/oauth/bing/callback');
    await expect(panel.locator('a[href^="https://console.cloud.google.com"]')).toHaveCount(1);
    await expect(panel.locator('a[href^="https://www.bing.com/webmasters"]')).toHaveCount(1);
    await expect(panel.locator('a[href^="https://www.indexnow.org"]')).toHaveCount(1);

    // Step-by-step instructions are present, not just a variable list.
    await expect(panel.locator('ol li').first()).toBeVisible();
  });

  test('disabled Connect carries a reason and a Setup link, and gates dependent actions', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=engines');

    const connects = page.getByRole('button', { name: 'Connect' });
    await expect(connects).toHaveCount(2);
    for (let i = 0; i < 2; i += 1) await expect(connects.nth(i)).toBeDisabled();

    // The reason is on screen, and the route to fix it is beside the button.
    await expect(page.getByText('Provider actions are disabled').first()).toBeVisible();
    const setupLinks = page.getByRole('link', { name: /Setup & configuration/i });
    expect(await setupLinks.count()).toBeGreaterThan(0);
    await expect(setupLinks.first()).toHaveAttribute('href', /tab=settings#search-engine-configuration/);

    // Provider-dependent actions cannot be fired while unconfigured.
    await expect(page.getByRole('button', { name: 'Inspect selected URLs' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Synchronize bounded range' })).toBeDisabled();

    // No credential or key material reaches the browser.
    const html = await page.content();
    for (const leak of ['SEARCH_CREDENTIAL_MASTER_KEYS=', 'client_secret']) {
      expect(html).not.toContain(leak);
    }
  });

  test('Overview Not connected links to the connection section', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=overview');
    const notConnected = page.getByRole('link', { name: 'Not connected' });
    expect(await notConnected.count()).toBeGreaterThan(0);
    await expect(notConnected.first()).toHaveAttribute('href', /tab=engines/);
    await notConnected.first().click();
    await expect(page.getByRole('button', { name: 'Connect' }).first()).toBeVisible();
  });
});
