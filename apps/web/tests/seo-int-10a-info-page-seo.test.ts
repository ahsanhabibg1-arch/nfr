import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../lib/cms/guard';

/**
 * SEO-INT-10A (FINAL-SEO-RELEASE-01 §1) — info-page SEO through `seo.config`.
 *
 * THE OWNER DECISION, NOW CLOSED. About, Editorial Policy and the legal pages
 * carry the site's most consequential indexing preferences, and they were
 * reachable only through `system.config`, which is Super Admin only — so the
 * people responsible for search could not set them at all.
 *
 * WHY THE PERMISSION CHANGE ALONE WOULD HAVE BEEN A BUG. These pages render
 * from `publishedSnapshot.seo`, and so does the sitemap. A save writes the live
 * `EntitySeo` row, which `publishInfoPage` re-reads at the moment it snapshots,
 * so the value is KEPT — but it reaches the public page at the next publish,
 * not at the save. Opening the editor while the UI still said "saving applies
 * them to the public page immediately" would have produced a silent
 * saved-but-not-live trap. So the grant is paired with an honest publication
 * note, and the URL Inventory's BULK "apply policy" path stays closed, because
 * it reports its results as applied.
 */

const infoPage = { id: 'ip-1', slug: 'about', title: 'About', status: 'PUBLISHED', archivedAt: null as Date | null, publishedSnapshot: null as unknown };

const db = {
  infoPage: {
    findUniqueOrThrow: vi.fn(async () => infoPage),
    findUnique: vi.fn(async () => infoPage),
  },
  entitySeo: { findUnique: vi.fn(async () => null) },
  entityFaq: { findMany: vi.fn(async () => []) },
};

vi.mock('../lib/db', () => ({ prisma: db }));

const { applyLiveEntitySeoPolicy } = await import('../lib/cms/entitySeoService');
const { getLandingDetail } = await import('../lib/cms/landingAdminService');

const seoManager: Actor = { id: 'seo-manager', roles: ['seo_manager'] };

beforeEach(() => {
  infoPage.archivedAt = null;
  infoPage.publishedSnapshot = null;
});

describe('SEO-INT-10A info-page SEO delegation', () => {
  it('refuses the bulk live-write path with its own reason, not a permission error', async () => {
    // The refusal must name the editor to use, or the operator is at a dead end
    // with a page they are now allowed to manage.
    await expect(
      applyLiveEntitySeoPolicy(seoManager, 'INFO_PAGE', 'ip-1', null, 'NOINDEX', 'NOFOLLOW'),
    ).rejects.toThrow(/Page Manager, then publish/i);
    // ...and it is refused before anything is read or written.
    expect(db.infoPage.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('keeps AUTHOR on its own distinct refusal', async () => {
    await expect(
      applyLiveEntitySeoPolicy(seoManager, 'AUTHOR', 'a-1', null, 'INDEX', 'FOLLOW'),
    ).rejects.toThrow(/existing editor/i);
  });

  it('tells the SEO manager the value goes public at the next publish', async () => {
    infoPage.publishedSnapshot = { title: 'About', body: '<p>About us.</p>', seo: { indexPolicy: 'INDEX' } };
    const detail = await getLandingDetail(seoManager, 'INFO_PAGE', 'ip-1');
    expect(detail.canEdit).toBe(true);
    expect(detail.policyContext?.publicationNote).toMatch(/next publish/i);
    expect(detail.policyContext?.publicationNote).toMatch(/sitemap/i);
  });

  it('says so differently when the page has never been published', async () => {
    infoPage.publishedSnapshot = null;
    const detail = await getLandingDetail(seoManager, 'INFO_PAGE', 'ip-1');
    expect(detail.policyContext?.publicationNote).toMatch(/published for the first time/i);
  });

  it('warns that nothing saved on an archived page is public', async () => {
    infoPage.archivedAt = new Date('2026-01-01T00:00:00.000Z');
    const detail = await getLandingDetail(seoManager, 'INFO_PAGE', 'ip-1');
    expect(detail.policyContext?.publicationNote).toMatch(/archived/i);
    expect(detail.policyContext?.protection).toBe('archived');
  });
});
