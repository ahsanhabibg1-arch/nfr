import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../lib/cms/guard';
import { roleHasPermission } from '../lib/auth/rbac';
import {
  LANDING_TYPES, SEO_EDIT_DELEGATED_TYPES, SEO_ENTITY_EDIT_PERMISSION,
  canEditEntitySeo, permForEntity, requireEntityPerm,
} from '../lib/cms/landingEntities';
import { canUseLandingManager } from '../lib/cms/landingAdminService';

/**
 * SEO-INT-10 §11 — the outstanding SEO permission question, settled by test.
 *
 * THE QUESTION: can the holder of the SEO configuration permission manage
 * Homepage and Coverage SEO, and SECTION/SUBCATEGORY FAQs, WITHOUT also
 * receiving system, taxonomy or rodeo management rights?
 *
 * THE ANSWER, asserted below: yes. `permForEntity` still answers "who owns this
 * entity" (a subcategory is taxonomy, coverage is rodeo), and `seo.config` is
 * an ALTERNATIVE route that reaches exactly two tables — EntitySeo and
 * EntityFaq — and nothing else. AUTHOR is deliberately excluded, because an
 * author identity answers to `author.manage` and has its own editor.
 *
 * SEO-INT-10A closed the one outstanding owner decision: INFO_PAGE SEO is now
 * reachable through `seo.config` too, so an SEO manager (and an Administrator)
 * can set the search metadata of About, Editorial Policy and the legal pages —
 * while every CONTENT and WORKFLOW operation on those pages (draft, submit,
 * approve, publish, unpublish, archive, delete, revision restore) still
 * requires `system.config`, which is Super Admin only. The tests below assert
 * both halves: the SEO route opened, and nothing else opened with it.
 */

const seoManager: Actor = { id: 'seo-manager', roles: ['seo_manager'] };
const administrator: Actor = { id: 'admin', roles: ['administrator'] };
const superAdmin: Actor = { id: 'owner', roles: ['super_admin'] };
const editor: Actor = { id: 'editor', roles: ['editor'] };
const author: Actor = { id: 'author', roles: ['author'] };
const reader: Actor = { id: 'reader', roles: ['reader'] };

/** Families the SEO permission is expected to reach. */
const SEO_REACHABLE = LANDING_TYPES.filter((t) => !SEO_EDIT_DELEGATED_TYPES.has(t));

describe('SEO-INT-10 SEO configuration permission scope', () => {
  it('is the SEO configuration permission, not the read-only view permission', () => {
    expect(SEO_ENTITY_EDIT_PERMISSION).toBe('seo.config');
    // Keying editing off the VIEW permission would let any author rewrite every
    // landing page's search metadata.
    expect(roleHasPermission(author.roles, 'seo.audit.view')).toBe(true);
    expect(roleHasPermission(author.roles, 'seo.config')).toBe(false);
  });

  it('lets the SEO manager edit Homepage and Coverage SEO', () => {
    expect(canEditEntitySeo(seoManager, 'HOMEPAGE')).toBe(true);
    expect(canEditEntitySeo(seoManager, 'COVERAGE_PAGE')).toBe(true);
    // ...even though those families are OWNED by permissions the role lacks.
    expect(permForEntity('HOMEPAGE')).toBe('system.config');
    expect(permForEntity('COVERAGE_PAGE')).toBe('rodeo.manage');
    expect(roleHasPermission(seoManager.roles, 'system.config')).toBe(false);
    expect(roleHasPermission(seoManager.roles, 'rodeo.manage')).toBe(false);
  });

  it('lets the SEO manager edit SECTION and SUBCATEGORY SEO and FAQs', () => {
    for (const type of ['SECTION', 'SUBCATEGORY'] as const) {
      expect(canEditEntitySeo(seoManager, type)).toBe(true);
      expect(() => requireEntityPerm(seoManager, type)).not.toThrow();
    }
    expect(permForEntity('SUBCATEGORY')).toBe('taxonomy.manage');
    expect(roleHasPermission(seoManager.roles, 'taxonomy.manage')).toBe(false);
  });

  it('grants NO unrelated administrative privilege along the way', () => {
    for (const permission of [
      'system.config', 'taxonomy.manage', 'rodeo.manage', 'author.manage',
      'article.publish', 'article.delete', 'user.manage', 'role.assign',
      'media.upload', 'media.delete', 'redirect.manage',
    ] as const) {
      expect(roleHasPermission(seoManager.roles, permission)).toBe(false);
    }
  });

  it('opens About, Editorial Policy and the legal pages to the SEO permission', () => {
    // SEO-INT-10A. These pages carry the site's most consequential indexing
    // preferences, and withholding them behind a Super-Admin-only permission
    // meant nobody responsible for search could set them at all.
    expect(SEO_EDIT_DELEGATED_TYPES.has('INFO_PAGE')).toBe(false);
    expect(canEditEntitySeo(seoManager, 'INFO_PAGE')).toBe(true);
    expect(() => requireEntityPerm(seoManager, 'INFO_PAGE')).not.toThrow();
    expect(canEditEntitySeo(administrator, 'INFO_PAGE')).toBe(true);
    expect(canEditEntitySeo(superAdmin, 'INFO_PAGE')).toBe(true);
    // The family is still OWNED by `system.config`; `seo.config` is the
    // alternative route, exactly as it is for Homepage and Coverage.
    expect(permForEntity('INFO_PAGE')).toBe('system.config');
    expect(roleHasPermission(seoManager.roles, 'system.config')).toBe(false);
    expect(roleHasPermission(administrator.roles, 'system.config')).toBe(false);
  });

  it('does not open info-page CONTENT, publishing or revisions with it', () => {
    // The SEO route must not become a back door into the legal pages' text or
    // their draft → approve → publish workflow. Every one of those operations
    // calls `need(actor, 'system.config')`, which neither role holds, so the
    // permission check above is the whole of what SEO-INT-10A granted.
    const src = readFileSync(new URL('../lib/cms/infoPageService.ts', import.meta.url), 'utf8');
    for (const fn of [
      'saveInfoPageDraft', 'submitForReview', 'approveInfoPage', 'publishInfoPage',
      'revertToDraft', 'unpublishInfoPage', 'archiveInfoPage', 'restoreInfoPage',
      'deleteInfoPage', 'listInfoPageRevisions', 'restoreInfoPageRevision',
    ]) {
      const body = src.slice(src.indexOf(`export async function ${fn}(`));
      expect(body.slice(0, 400), fn).toContain("need(actor, 'system.config')");
    }
    expect(roleHasPermission(seoManager.roles, 'system.config')).toBe(false);
    expect(roleHasPermission(administrator.roles, 'system.config')).toBe(false);
  });

  it('leaves the Administrator every SEO family, info pages included', () => {
    expect(roleHasPermission(administrator.roles, 'seo.config')).toBe(true);
    for (const type of ['HOMEPAGE', 'COVERAGE_PAGE', 'SECTION', 'SUBCATEGORY', 'INFO_PAGE'] as const) {
      expect(canEditEntitySeo(administrator, type), type).toBe(true);
    }
  });

  it('keeps an author identity answerable to the permission that governs it', () => {
    expect(SEO_EDIT_DELEGATED_TYPES.has('AUTHOR')).toBe(true);
    expect(canEditEntitySeo(seoManager, 'AUTHOR')).toBe(false);
    expect(permForEntity('AUTHOR')).toBe('author.manage');
    expect(canEditEntitySeo(editor, 'AUTHOR')).toBe(true);
  });

  it('reaches every non-delegated landing family consistently', () => {
    for (const type of SEO_REACHABLE) {
      expect(canEditEntitySeo(seoManager, type)).toBe(true);
    }
    // The delegated set is exactly AUTHOR after SEO-INT-10A: anything else
    // appearing here would be a silent scope change.
    expect([...SEO_EDIT_DELEGATED_TYPES].sort()).toEqual(['AUTHOR']);
  });

  it('opens the landing manager for the SEO manager and closes it for a reader', () => {
    expect(canUseLandingManager(seoManager)).toBe(true);
    expect(canUseLandingManager(reader)).toBe(false);
    expect(canUseLandingManager(author)).toBe(false);
  });

  it('refuses every landing family to a reader', () => {
    for (const type of LANDING_TYPES) {
      expect(canEditEntitySeo(reader, type)).toBe(false);
      expect(() => requireEntityPerm(reader, type)).toThrow(/Not permitted/i);
    }
  });

  it('keeps the monitoring permissions inside the same existing set', () => {
    // SEO-INT-09/10 introduced no new permission. The SEO manager can see and
    // configure monitoring; an editor can run a site job but not configure.
    expect(roleHasPermission(seoManager.roles, 'seo.audit.view')).toBe(true);
    expect(roleHasPermission(seoManager.roles, 'seo.config')).toBe(true);
    expect(roleHasPermission(seoManager.roles, 'search.config')).toBe(true);
    expect(roleHasPermission(editor.roles, 'seo.audit.run')).toBe(true);
    expect(roleHasPermission(editor.roles, 'seo.config')).toBe(false);
    expect(roleHasPermission(editor.roles, 'search.config')).toBe(false);
  });
});
