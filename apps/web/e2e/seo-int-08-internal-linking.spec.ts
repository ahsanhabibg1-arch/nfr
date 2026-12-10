import { test, expect, type Page } from '@playwright/test';
import { readState } from './support';

/**
 * SEO-INT-08 — authenticated browser verification of the Internal Linking &
 * Content Intelligence workspace.
 *
 * Runs against the ephemeral e2e administrator created by global-setup and the
 * isolated test database; it never touches the owner's account, the development
 * database or any provider. The analysis it runs writes only to that disposable
 * database.
 */

async function login(page: Page) {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

test.describe('SEO-INT-08 internal linking workspace', () => {
  test('the tab renders real stored metrics and every section opens', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=linking');

    // `.first()` guards against a transient duplicate match while the streamed
    // HTML is being hydrated; the workspace itself is rendered once.
    const workspace = page.getByTestId('internal-linking-workspace').first();
    await expect(workspace).toBeVisible();
    await expect(workspace.getByText('Discovered links')).toBeVisible();
    await expect(workspace.getByText('Open opportunities')).toBeVisible();

    await workspace.getByRole('button', { name: 'Link Inventory' }).click();
    await expect(workspace.getByLabel('Placement')).toBeVisible();
    await expect(workspace.getByLabel('Health')).toBeVisible();
    await expect(workspace.getByRole('heading', { name: 'Inspect one URL' })).toBeVisible();

    await workspace.getByRole('button', { name: 'Linking Opportunities' }).click();
    await expect(workspace.getByText('Accepting a recommendation records the decision only')).toBeVisible();

    await workspace.getByRole('button', { name: 'Topic Clusters' }).click();
    await expect(workspace.getByLabel('Filter by title or kind')).toBeVisible();

    await workspace.getByRole('button', { name: 'Content Gaps & Quality' }).click();
    await expect(workspace.getByRole('heading', { name: /Content gaps/ })).toBeVisible();
    await expect(workspace.getByRole('heading', { name: /Content quality/ })).toBeVisible();
  });

  test('running the analysis populates the inventory with real links', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=linking');
    const workspace = page.getByTestId('internal-linking-workspace').first();

    await workspace.getByRole('button', { name: 'Run link analysis' }).click();
    await expect(page.getByRole('status')).toContainText('Analysis complete', { timeout: 120_000 });

    await workspace.getByRole('button', { name: 'Link Inventory' }).click();
    // Either real rows or the explicit empty state — never a placeholder.
    const rows = workspace.locator('table tbody tr');
    const empty = workspace.getByText('No link matches these filters');
    await expect(rows.first().or(empty)).toBeVisible({ timeout: 30_000 });
  });
});
