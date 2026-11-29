import { expect, test } from '@playwright/test';
import { readState, testDb } from './support';

/**
 * The nav link URL was free text, so a mistyped path produced a live menu
 * item that 404s and nothing in the form could tell it from a real one.
 * These drive the two things that replaced it: picking an existing page, and
 * creating an Info & Legal page without leaving the link form.
 */
test('a nav link can be pointed at an existing page by picking it', async ({ page }) => {
  const { adminEmail, adminPassword } = readState();

  await page.goto('/admin/login/');
  await page.locator('#email').fill(adminEmail);
  await page.locator('#password').fill(adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);

  await page.goto('/admin/website/');
  await page.getByRole('button', { name: 'Header & Nav' }).click();
  await page.getByRole('button', { name: '+ Add' }).first().click();

  const picker = page.getByLabel('Choose a page');
  await expect(picker).toBeVisible();

  // The picker is grouped, and the primary sections are always present.
  await expect(picker.locator('optgroup[label="Main pages"]')).toHaveCount(1);
  await picker.selectOption('/competition/');

  // Picking fills the URL field, and the form confirms the page is real.
  await expect(page.getByLabel(/^URL/)).toHaveValue('/competition/');
  await expect(page.getByText('Links to a page on this site.')).toBeVisible();

  // A path that is not a page is called out rather than silently accepted.
  await page.getByLabel(/^URL/).fill('/typo-that-does-not-exist/');
  await expect(page.getByText(/Not one of this site/)).toBeVisible();
});

test('a page that does not exist yet can be created from inside the link form', async ({ page }) => {
  const { runId, adminEmail, adminPassword } = readState();
  const db = testDb();
  const slug = `e2e-newpage-${runId}`.toLowerCase().replace(/[^a-z0-9-]/g, '');

  try {
    await page.goto('/admin/login/');
    await page.locator('#email').fill(adminEmail);
    await page.locator('#password').fill(adminPassword);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/admin\/$/);

    await page.goto('/admin/website/');
    await page.getByRole('button', { name: 'Header & Nav' }).click();
    await page.getByRole('button', { name: '+ Add' }).first().click();

    await page.getByRole('button', { name: '+ Create page' }).click();
    await expect(page.getByRole('heading', { name: /Create Info & Legal Page/ })).toBeVisible();

    await page.getByLabel('Slug (URL path)').fill(slug);
    await page.getByLabel('Title', { exact: true }).fill('E2E New Page');
    // The body editor is a rich-text surface, so type into it rather than fill.
    await page.locator('[contenteditable="true"]').first().click();
    await page.keyboard.type('Body text for the new page.');

    await page.getByRole('button', { name: 'Create Draft' }).click();

    // The draft exists…
    await expect.poll(async () => db.infoPage.count({ where: { slug } }), { timeout: 20000 }).toBe(1);
    // …and it is already the URL of the link being written, which is the point.
    await expect(page.getByLabel(/^URL/)).toHaveValue(`/${slug}/`);
  } finally {
    await db.infoPage.deleteMany({ where: { slug } });
    await db.$disconnect();
  }
});
