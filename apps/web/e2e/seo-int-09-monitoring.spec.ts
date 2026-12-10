import { test, expect, type Page } from '@playwright/test';
import { readState } from './support';

/**
 * SEO-INT-09 — authenticated browser verification of the Monitoring &
 * Automation workspace and the notification drawer.
 *
 * Runs against the ephemeral e2e administrator created by global-setup and the
 * isolated test database; it never touches the owner's account, the development
 * database or any provider. Nothing here enables automation, and the only
 * execution it starts is one site-local job the owner could start by hand.
 */

async function login(page: Page) {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

test.describe('SEO-INT-09 monitoring workspace', () => {
  test('the tab reports the real dormant state and every section opens', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=monitoring');

    const workspace = page.getByTestId('seo-monitoring-workspace').first();
    await expect(workspace).toBeVisible();

    // The honest headline: nothing is scheduled, and the page says so.
    await expect(workspace.getByText('Dormant')).toBeVisible();
    await expect(workspace.getByText(/Automation is .*disabled/)).toBeVisible();
    await expect(workspace.getByText('Jobs scheduled')).toBeVisible();

    await workspace.getByRole('button', { name: 'Jobs & Schedules' }).click();
    // All eleven jobs, each with its own card.
    await expect(workspace.getByTestId('monitor-job-technical-audit')).toBeVisible();
    await expect(workspace.getByTestId('monitor-job-gsc-url-inspection')).toBeVisible();
    await expect(workspace.getByTestId('monitor-job-bing-sitemap-sync')).toBeVisible();
    await expect(workspace.getByTestId('monitor-job-freshness-check')).toBeVisible();
    await expect(workspace.locator('[data-testid^="monitor-job-"]')).toHaveCount(11);

    // A provider job names the configuration it is missing — names, not values.
    const google = workspace.getByTestId('monitor-job-gsc-url-inspection');
    await expect(google.getByText(/Missing configuration|not connected|No verified property/i)).toBeVisible();

    await workspace.getByRole('button', { name: 'Execution History' }).click();
    // Anchored names: a <select>'s accessible name concatenates its options, so
    // a bare substring match is ambiguous across the filter row.
    await expect(workspace.getByLabel(/^Job/)).toBeVisible();
    await expect(workspace.getByLabel(/^Status/)).toBeVisible();

    await workspace.getByRole('button', { name: 'Historical Intelligence' }).click();
    await expect(workspace.getByLabel('Range')).toBeVisible();

    await workspace.getByRole('button', { name: 'Alerts' }).click();
    await expect(workspace.getByText(/Acknowledgement is .*shared/)).toBeVisible();

    await workspace.getByRole('button', { name: 'Retention' }).click();
    await expect(workspace.getByText(/Automatic deletion is/)).toBeVisible();
    await expect(workspace.getByText('Monitoring runs')).toBeVisible();
  });

  test('a schedule edit persists and never switches automation on by itself', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=monitoring');
    const workspace = page.getByTestId('seo-monitoring-workspace').first();

    await workspace.getByRole('button', { name: 'Jobs & Schedules' }).click();
    const card = workspace.getByTestId('monitor-job-freshness-check');
    await card.getByRole('button', { name: 'Schedule settings' }).click();
    const batch = card.getByLabel('Batch size');

    // Pick a value that is genuinely different from the stored one: the field
    // commits only on change, so re-entering the same number is a no-op by
    // design and would make this assertion depend on a previous run.
    const current = await batch.inputValue();
    const next = current === '40' ? '45' : '40';
    await batch.fill(next);
    await batch.blur();
    await expect(page.getByRole('status')).toContainText(`batch size set to ${next}`, { timeout: 30_000 });

    // The change survives a reload, and the global switch is untouched.
    await page.reload();
    await workspace.getByRole('button', { name: 'Jobs & Schedules' }).click();
    await card.getByRole('button', { name: 'Schedule settings' }).click();
    await expect(card.getByLabel('Batch size')).toHaveValue(next);
    await expect(workspace.getByText('Dormant')).toBeVisible();
  });

  test('Run Now executes one real site job and records the outcome', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=monitoring');
    const workspace = page.getByTestId('seo-monitoring-workspace').first();

    await workspace.getByRole('button', { name: 'Jobs & Schedules' }).click();
    await workspace.getByTestId('monitor-run-freshness-check').click();
    // A real outcome word, not a spinner that never resolves.
    await expect(page.getByRole('status')).toContainText(/completed|skipped|failed/i, { timeout: 120_000 });

    await workspace.getByRole('button', { name: 'Execution History' }).click();
    const rows = workspace.locator('table tbody tr');
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    // The detail panel shows the run's own recorded facts.
    await rows.first().getByRole('button', { name: 'Show' }).click();
    await expect(workspace.getByText('Occurrence', { exact: false }).first()).toBeVisible();
  });

  test('a provider job declines safely instead of calling Google', async ({ page }) => {
    await login(page);
    await page.goto('/admin/seo/?tab=monitoring');
    const workspace = page.getByTestId('seo-monitoring-workspace').first();

    await workspace.getByRole('button', { name: 'Jobs & Schedules' }).click();
    await workspace.getByTestId('monitor-run-gsc-url-inspection').click();
    await expect(page.getByRole('status')).toContainText(/skipped/i, { timeout: 60_000 });
  });

  test('the notification drawer reads monitoring alerts and nothing else', async ({ page }) => {
    await login(page);
    await page.goto('/admin/');
    await page.getByRole('button', { name: /Open notifications/ }).click();

    const drawer = page.getByRole('dialog', { name: 'Notifications' });
    await expect(drawer).toBeVisible();
    // Either real alert rows or the honest empty state — never sample messages.
    const list = page.getByTestId('notifications-list');
    const empty = page.getByTestId('notifications-empty');
    await expect(list.or(empty)).toBeVisible({ timeout: 30_000 });

    if (await list.isVisible()) {
      await expect(drawer.getByText(/does not resolve the condition/)).toBeVisible();
      await expect(drawer.getByRole('link', { name: /Open Monitoring/ })).toBeVisible();
    } else {
      await expect(empty).toContainText(/not detected|not available/i);
    }
  });
});
