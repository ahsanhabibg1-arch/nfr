import { describe, it, expect } from 'vitest';
import { CMS_MODULES, visibleModuleIds, buildPermissionMatrix } from '../lib/auth/permissions';
import { ROLE_PERMISSIONS, ALL_ROLES } from '../lib/auth/rbac';

/**
 * Batch 09 — permission registry + sidebar consistency (§8/§17/§18), no DB.
 */
describe('Batch 09 — permission registry', () => {
  it('every module view permission is a real, enforced permission', () => {
    const allPerms = new Set(Object.values(ROLE_PERMISSIONS).flat());
    for (const m of CMS_MODULES) expect(allPerms.has(m.view), `${m.id}:${m.view}`).toBe(true);
  });

  it('registers the complete CMS module inventory', () => {
    expect(CMS_MODULES.map((m) => m.id)).toEqual([
      'overview', 'articles', 'rodeo-coverage', 'venues', 'competitors', 'competition', 'editorial-organization', 'comments', 'readers', 'media', 'sources',
      // SEO-INT-01A — `landing-seo` joins the inventory. The Landing SEO & FAQ
      // manager existed and was permission-guarded but was absent from this
      // registry, so it never appeared in the sidebar and was reachable only
      // from a button on the Rodeo Coverage page.
      'seo', 'landing-seo', 'redirects', 'website', 'analytics', 'monetization', 'team', 'info-pages', 'settings',
    ]);
  });

  it('sidebar visibility matches the enforced permissions per role', () => {
    const sa = visibleModuleIds(['super_admin']);
    expect(sa).toContain('team');
    expect(sa).toContain('settings');
    expect(sa).toContain('comments');
    expect(sa).toContain('readers');
    expect(sa).toContain('info-pages');
    expect(sa).toContain('landing-seo'); // SEO-INT-01A
    expect(sa.length).toBe(20);

    const admin = visibleModuleIds(['administrator']);
    expect(admin).toContain('team');
    expect(admin).toContain('readers'); // reader administration is Admin/Super Admin
    expect(admin).toContain('redirects');
    expect(admin).not.toContain('settings'); // system.config is Super Admin only

    for (const role of ['editor', 'author', 'seo_manager'] as const) {
      const vis = visibleModuleIds([role]);
      expect(vis, role).not.toContain('team');
      expect(vis, role).not.toContain('settings');
      expect(vis, role).not.toContain('readers'); // reader admin is not an editor/author capability
      expect(vis, role).toContain('overview');
    }
    // Editors moderate comments but cannot administer reader accounts.
    expect(visibleModuleIds(['editor'])).toContain('comments');
    expect(visibleModuleIds(['seo_manager'])).toContain('redirects');
    /*
      SEO-INT-01A — the SEO Manager now sees the landing SEO editor, which is
      the whole point of the permission change: the role is built for this work
      and previously could not open the only screen that does it.

      An Editor does NOT get the sidebar link (it is gated on `seo.config`) but
      still reaches the manager contextually from Rodeo Coverage and the
      taxonomy tables, and the page's own guard still admits `taxonomy.manage`.
      Hiding a link has never been the security boundary here.
    */
    expect(visibleModuleIds(['seo_manager'])).toContain('landing-seo');
    expect(visibleModuleIds(['editor'])).not.toContain('landing-seo');
    expect(visibleModuleIds(['reader'])).toEqual([]); // readers see no CMS modules at all
  });

  it('the permission matrix is generated from the enforced source of truth', () => {
    const matrix = buildPermissionMatrix();
    for (const g of matrix) {
      for (const row of g.rows) {
        for (const r of ALL_ROLES) {
          expect(row.roles[r]).toBe(ROLE_PERMISSIONS[r].includes(row.key));
        }
      }
    }
  });
});
