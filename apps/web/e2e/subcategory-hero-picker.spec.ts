import { expect, test } from '@playwright/test';
import { readState, testDb } from './support';

/**
 * The subcategory hero used to be a bare URL box: an editor had to know the
 * path an asset is served from and type it. This pins the chooser that now
 * sits beside it — that it opens the same Media Library picker the Category
 * hero and the article editor use, and that picking an asset writes its URL
 * into the field rather than leaving the editor to copy one.
 */
test('the subcategory hero field opens the media picker and takes the chosen asset', async ({ page }) => {
  const { runId, adminEmail, adminPassword } = readState();
  const prefix = `subhero-${runId}-`;
  const db = testDb();

  try {
    await db.mediaAsset.create({
      data: {
        filename: `${prefix}pick.jpg`,
        storageKey: `${prefix}pick`,
        url: '/assets/images/hero_bull_riding_1793166440262.jpg',
        altText: 'Subcategory hero fixture',
      },
    });

    await page.goto('/admin/login/');
    await page.locator('#email').fill(adminEmail);
    await page.locator('#password').fill(adminPassword);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/admin\/$/);

    await page.goto('/admin/editorial-organization/');
    await page.getByRole('button', { name: /^Subcategories/ }).click();
    await page.getByRole('button', { name: '+ Add Subcategory' }).click();

    const field = page.locator('#sub-image');
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('');

    // The chooser is the point of the change.
    await page.getByRole('button', { name: /choose image/i }).click();
    const tile = page.locator(`button[title^="${prefix}"]`).first();
    await tile.click();
    await page.getByRole("button", { name: "Use this image" }).click();

    // Back on the form, with the asset's URL in the field and a preview beside it.
    await expect(field).toHaveValue(/hero_bull_riding/);
    await expect(page.getByRole('button', { name: /change image/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^remove$/i })).toBeVisible();
  } finally {
    await db.mediaAsset.deleteMany({ where: { filename: { startsWith: prefix } } });
    await db.$disconnect();
  }
});
