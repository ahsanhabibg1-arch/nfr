import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LandingEntityType } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import {
  LANDING_TYPES,
  permForEntity,
  canEditEntitySeo,
  SEO_ENTITY_EDIT_PERMISSION,
  SEO_EDIT_DELEGATED_TYPES,
} from '../lib/cms/landingEntities';
import { isSubcategoryArchiveIndexable, SUBCATEGORY_INDEX_THRESHOLD } from '../lib/cms/subcategoryContent';
import {
  hasMeaningfulEditorialContent,
  proseOf,
  editorialTextBlocks,
  MIN_PROSE_WORDS,
  MIN_PROSE_CHARS,
} from '../lib/content/editorialText';
import { CMS_MODULES, visibleModuleIds } from '../lib/auth/permissions';
import { ROLE_PERMISSIONS, type RoleKey } from '../lib/auth/rbac';

/**
 * SEO-INT-01A — regression cover for the four corrections.
 *
 * Pure assertions only, so the suite runs without a database: each defect this
 * mission fixed was a decision made in a pure function, a static list or a
 * route file, and all four are observable without touching Postgres. The
 * DB-backed authorization and mutation paths stay covered by `landing.test.ts`,
 * which these assertions deliberately do not duplicate.
 */

const APP = join(__dirname, '..');
const src = (p: string) => readFileSync(join(APP, p), 'utf8');

const actor = (...roles: RoleKey[]): Actor => ({ id: 'u1', roles });

/* ────────────────────────────────────────────────────────────────────────── *
 * Task A — editor coverage
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task A — Landing SEO editor coverage', () => {
  it('derives the editable set from LANDING_TYPES instead of a second literal', async () => {
    const { LANDING_MANAGER_TYPES } = await import('../lib/cms/landingAdminService');
    // Every landing type is either editable here or explicitly delegated.
    for (const t of LANDING_TYPES) {
      const editable = LANDING_MANAGER_TYPES.includes(t);
      const delegated = SEO_EDIT_DELEGATED_TYPES.has(t);
      expect(editable || delegated, `${t} has no destination`).toBe(true);
      expect(editable && delegated, `${t} is both editable and delegated`).toBe(false);
    }
    expect(LANDING_MANAGER_TYPES.length + SEO_EDIT_DELEGATED_TYPES.size).toBe(LANDING_TYPES.length);
  });

  it('opens the three families the old whitelist dropped', async () => {
    const { LANDING_MANAGER_TYPES } = await import('../lib/cms/landingAdminService');
    expect(LANDING_MANAGER_TYPES).toContain('SUBCATEGORY');
    expect(LANDING_MANAGER_TYPES).toContain('SECTION');
  });

  it('keeps every previously supported family accessible', async () => {
    const { LANDING_MANAGER_TYPES } = await import('../lib/cms/landingAdminService');
    const before: LandingEntityType[] = [
      'RODEO_HUB', 'RODEO_EVENT', 'RODEO_EDITION', 'DISCIPLINE', 'CATEGORY', 'VENUE', 'COMPETITOR',
    ];
    for (const t of before) expect(LANDING_MANAGER_TYPES, `${t} regressed`).toContain(t);
  });

  it('routes AUTHOR to its authoritative editor rather than a second live-write path', async () => {
    const { DELEGATED_SEO_EDITORS, LANDING_MANAGER_TYPES } = await import('../lib/cms/landingAdminService');
    expect(LANDING_MANAGER_TYPES).not.toContain('AUTHOR');
    expect(DELEGATED_SEO_EDITORS.AUTHOR?.path).toBe('/admin/editorial-organization/');
    // SEO-INT-10A moved INFO_PAGE the other way: its SEO is managed here, under
    // `seo.config`, with a notice saying the value goes public at the next
    // publish, while its CONTENT and its draft -> approve -> publish workflow
    // still answer to `system.config`. So it is no longer delegated away, and
    // the Page Manager must list it.
    expect(LANDING_MANAGER_TYPES).toContain('INFO_PAGE');
    expect(DELEGATED_SEO_EDITORS.INFO_PAGE).toBeUndefined();
    // Every delegated type names a destination, or the notice has no link.
    for (const t of SEO_EDIT_DELEGATED_TYPES) {
      expect(DELEGATED_SEO_EDITORS[t]?.path, `${t} is delegated with no destination`).toBeTruthy();
    }
  });

  it('resolves a label and a public URL for SUBCATEGORY and INFO_PAGE in getLandingDetail', () => {
    const s = src('lib/cms/landingAdminService.ts');
    // Both branches must exist; before this mission the generic fallback left
    // `label` as the raw uuid and `publicUrl` as "#".
    expect(s).toMatch(/entityType === 'SUBCATEGORY'/);
    expect(s).toMatch(/entityType === 'INFO_PAGE'/);
    expect(s).toMatch(/ROUTES\.SUBCATEGORY\(s\.slug\)/);
  });

  it('never answers a selection with the empty state, and names the failure', () => {
    const page = src('app/admin/(dashboard)/landing-seo/page.tsx');
    // The old literal whitelist is gone.
    expect(page).not.toMatch(/const TYPES\s*:\s*LandingEntityType\[\]\s*=\s*\[/);
    // Every branch yields a detail or a notice.
    for (const kind of ['unsupported-type', 'missing-id', 'delegated', 'forbidden', 'not-found']) {
      expect(page, `no ${kind} notice`).toContain(kind);
    }
    const view = src('views/admin/AdminLandingSeoPage.tsx');
    expect(view).toContain('landing-seo-notice');
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task C — permissions
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task C — SEO editing permissions', () => {
  const editableType: LandingEntityType = 'SUBCATEGORY';

  it('lets Super Admin edit every family', () => {
    for (const t of LANDING_TYPES) {
      expect(canEditEntitySeo(actor('super_admin'), t), `super_admin denied ${t}`).toBe(true);
    }
  });

  it('lets an SEO Manager edit landing SEO without entity-management rights', () => {
    const a = actor('seo_manager');
    expect(ROLE_PERMISSIONS.seo_manager).toContain(SEO_ENTITY_EDIT_PERMISSION);
    // The role holds neither owning permission — that is the point of D-06.
    expect(ROLE_PERMISSIONS.seo_manager).not.toContain('taxonomy.manage');
    expect(ROLE_PERMISSIONS.seo_manager).not.toContain('rodeo.manage');
    expect(canEditEntitySeo(a, 'SUBCATEGORY')).toBe(true);
    expect(canEditEntitySeo(a, 'SECTION')).toBe(true);
    expect(canEditEntitySeo(a, 'VENUE')).toBe(true);
  });

  it('preserves existing entity-manager access', () => {
    expect(canEditEntitySeo(actor('editor'), 'CATEGORY')).toBe(true);
    expect(canEditEntitySeo(actor('editor'), 'SUBCATEGORY')).toBe(true);
    expect(canEditEntitySeo(actor('administrator'), 'RODEO_HUB')).toBe(true);
  });

  it('refuses a read-only SEO user', () => {
    // Author holds `seo.audit.view` and nothing else SEO-related.
    expect(ROLE_PERMISSIONS.author).toContain('seo.audit.view');
    expect(ROLE_PERMISSIONS.author).not.toContain(SEO_ENTITY_EDIT_PERMISSION);
    for (const t of LANDING_TYPES) {
      expect(canEditEntitySeo(actor('author'), t), `author allowed ${t}`).toBe(false);
    }
    expect(canEditEntitySeo(actor('reader'), editableType)).toBe(false);
    expect(canEditEntitySeo(actor(), editableType)).toBe(false);
  });

  it('does not let SEO editing reach a family with its own publication workflow', () => {
    const a = actor('seo_manager');
    // AUTHOR is edited in the author workspace, where the identity it belongs
    // to is edited; the SEO shortcut must not open a second path to it.
    expect(canEditEntitySeo(a, 'AUTHOR')).toBe(false);
    // INFO_PAGE is the deliberate exception (SEO-INT-10A): its SEO opens to
    // `seo.config`, and nothing else about the page does. The split is asserted
    // in tests/seo-int-10a-info-page-seo.test.ts and the permission matrix in
    // tests/seo-int-10-permissions.test.ts.
    expect(canEditEntitySeo(a, 'INFO_PAGE')).toBe(true);
    expect(canEditEntitySeo(actor('super_admin'), 'INFO_PAGE')).toBe(true);
  });

  it('grants no privilege escalation into unrelated management operations', () => {
    const seoPerms = ROLE_PERMISSIONS.seo_manager;
    for (const forbidden of [
      'taxonomy.manage', 'rodeo.manage', 'article.publish', 'article.approve',
      'user.manage', 'role.assign', 'system.config', 'author.manage',
      'reader.view', 'reader.manage', 'navigation.manage', 'article.delete',
    ] as const) {
      expect(seoPerms, `seo_manager gained ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('leaves the owning-permission map untouched', () => {
    // `permForEntity` still answers "who owns this entity"; the SEO permission
    // is an alternative in `canEditEntitySeo`, not a change to ownership.
    expect(permForEntity('SUBCATEGORY')).toBe('taxonomy.manage');
    expect(permForEntity('CATEGORY')).toBe('taxonomy.manage');
    expect(permForEntity('INFO_PAGE')).toBe('system.config');
    expect(permForEntity('SECTION')).toBe('system.config');
    expect(permForEntity('AUTHOR')).toBe('author.manage');
    expect(permForEntity('VENUE')).toBe('rodeo.manage');
  });

  it('enforces authorization in the service layer, not only the UI', () => {
    // Each mutation entry point calls the shared guard.
    expect(src('lib/cms/entitySeoService.ts')).toMatch(/requireEntityPerm\(actor, entityType\)/);
    expect(src('lib/cms/faqService.ts')).toMatch(/requireEntityPerm\(/);
    // Existence + canonical validation + audit survive.
    const svc = src('lib/cms/entitySeoService.ts');
    expect(svc).toMatch(/assertEntityExists\(entityType, entityId\)/);
    expect(svc).toMatch(/validateCanonicalOverride/);
    expect(svc).toMatch(/audit\(actor\.id, 'entity\.seo\.upsert'/);
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task B — navigation
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task B — navigation', () => {
  it('registers Landing SEO & FAQ as a module with an SEO permission', () => {
    const m = CMS_MODULES.find((x) => x.id === 'landing-seo');
    expect(m).toBeTruthy();
    expect(m!.path).toBe('/admin/landing-seo/');
    expect(m!.view).toBe(SEO_ENTITY_EDIT_PERMISSION);
  });

  it('shows the module to the roles that can use it', () => {
    expect(visibleModuleIds(['super_admin'])).toContain('landing-seo');
    expect(visibleModuleIds(['administrator'])).toContain('landing-seo');
    expect(visibleModuleIds(['seo_manager'])).toContain('landing-seo');
    // Default-deny for a reader.
    expect(visibleModuleIds(['reader'])).not.toContain('landing-seo');
  });

  it('does not create a duplicate SEO Intelligence module', () => {
    expect(CMS_MODULES.filter((m) => m.label === 'SEO Intelligence')).toHaveLength(1);
    expect(CMS_MODULES.filter((m) => m.path === '/admin/landing-seo/')).toHaveLength(1);
  });

  it('keeps the Rodeo Coverage entry point and adds contextual taxonomy links', () => {
    expect(src('views/admin/AdminRodeoCoveragePage.tsx')).toContain('/admin/landing-seo/');
    const org = src('views/admin/AdminEditorialOrgPage.tsx');
    expect(org).toContain('type=SUBCATEGORY');
    expect(org).toContain('type=CATEGORY');
    // And an entry point inside the SEO module itself.
    expect(src('views/admin/AdminSEOPage.tsx')).toContain('ADMIN_LANDING_SEO');
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task D — guide content validation
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task D — meaningful editorial content', () => {
  it('reads the shape Subcategory.guide actually stores', () => {
    expect(editorialTextBlocks(['One paragraph.', 'Another one.'])).toHaveLength(2);
    expect(hasMeaningfulEditorialContent(['Plan your trip to Las Vegas for the rodeo.'])).toBe(true);
  });

  it('reads an object guide and a rich-text document without reporting their structure as prose', () => {
    expect(hasMeaningfulEditorialContent({ introduction: 'Real editorial prose here.' })).toBe(true);
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Written by a person.' }] }],
    };
    expect(hasMeaningfulEditorialContent(doc)).toBe(true);
    // Node type names and attributes are not words.
    const empty = { type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: 'left' }, content: [] }] };
    expect(hasMeaningfulEditorialContent(empty)).toBe(false);
  });

  it('rejects empty, whitespace and absent values', () => {
    for (const v of [null, undefined, '', '   ', '\n\t ', [], [''], ['   '], {}, 0, false]) {
      expect(hasMeaningfulEditorialContent(v), `accepted ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('rejects empty HTML and rich-text structures', () => {
    for (const v of ['<p></p>', '<p>&nbsp;</p>', '<div><br/></div>', ['<p> </p>', '<span></span>'],
      '<!-- a note -->', '<style>p{color:red}</style>', '<script>alert(1)</script>']) {
      expect(hasMeaningfulEditorialContent(v), `accepted ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('rejects formatting-only content', () => {
    for (const v of ['**', '__', '* * *', '---', '###', '> ', '- [ ]', '| --- | --- |', '`` ``',
      '​​', '&nbsp;&nbsp;', ['**', '---']]) {
      expect(hasMeaningfulEditorialContent(v), `accepted ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('rejects known placeholder and template content', () => {
    for (const v of ['TODO', 'TBD', 'tbd.', 'n/a', 'Placeholder', 'placeholder text', 'Coming soon',
      'To be confirmed', 'Lorem ipsum dolor sit amet, consectetur.', 'xxxxx',
      'Add description here', 'Content goes here.', '{{description}}', '<% intro %>',
      ['TODO'], ['  TBD  ']]) {
      expect(hasMeaningfulEditorialContent(v), `accepted ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('does not reject a real paragraph that merely mentions a placeholder word', () => {
    expect(hasMeaningfulEditorialContent(
      'Hotel rates are a placeholder until the venue confirms its rodeo-week pricing.',
    )).toBe(true);
  });

  it('keeps the link and image text an editor wrote and discards the URL', () => {
    expect(proseOf('[authorized streaming options](https://example.com/x)')).toBe('authorized streaming options');
    expect(proseOf('![a rodeo arena at night](/assets/x.jpg)')).toBe('a rodeo arena at night');
    // A link whose anchor text is empty leaves nothing behind.
    expect(hasMeaningfulEditorialContent('[](https://example.com/a-very-long-url-path)')).toBe(false);
  });

  it('strips markdown emphasis without losing the sentence', () => {
    expect(proseOf('**Results and Coronation:** Find verified competition results.'))
      .toBe('Results and Coronation: Find verified competition results.');
  });

  it('sets the floor low enough that a deliberate short intro still qualifies', () => {
    // The floor rejects leftovers, not brevity. Guarded so a later edit cannot
    // quietly turn it into an SEO length rule (owner decision D-04).
    expect(MIN_PROSE_WORDS).toBeLessThanOrEqual(2);
    expect(MIN_PROSE_CHARS).toBeLessThanOrEqual(8);
    expect(hasMeaningfulEditorialContent('Original guide.')).toBe(true);
    expect(hasMeaningfulEditorialContent('a')).toBe(false);
    expect(hasMeaningfulEditorialContent('x')).toBe(false);
    expect(hasMeaningfulEditorialContent('.')).toBe(false);
  });

  it('does not spin on a deeply nested or self-referential value', () => {
    type Nest = { content: Nest[] } | { text: string };
    let v: Nest = { text: 'Deep prose that should not be reached.' };
    for (let i = 0; i < 40; i++) v = { content: [v] };
    expect(() => hasMeaningfulEditorialContent(v)).not.toThrow();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => hasMeaningfulEditorialContent(cyclic)).not.toThrow();
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task D/E — the corrected eligibility rule
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task D — subcategory editorial eligibility', () => {
  const GUIDE = [
    'Traveling to Las Vegas for the National Finals Rodeo involves more than choosing which performances to attend.',
    'Choosing where to stay depends on budget, amenities and transportation access.',
  ];

  it('qualifies one published article plus meaningful guide content', () => {
    expect(isSubcategoryArchiveIndexable({
      archived: false, publishedArticleCount: 1, guide: GUIDE,
    })).toBe(true);
  });

  it('qualifies two published articles plus meaningful guide content', () => {
    expect(isSubcategoryArchiveIndexable({
      archived: false, publishedArticleCount: 2, guide: GUIDE,
    })).toBe(true);
  });

  it('keeps a meaningful intro qualifying', () => {
    expect(isSubcategoryArchiveIndexable({
      archived: false, publishedArticleCount: 1, intro: 'An editor-written introduction to this archive.',
    })).toBe(true);
  });

  it('leaves the article-count rule unchanged', () => {
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: SUBCATEGORY_INDEX_THRESHOLD })).toBe(true);
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 2 })).toBe(false);
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1 })).toBe(false);
    expect(SUBCATEGORY_INDEX_THRESHOLD).toBe(3);
  });

  it('does not qualify empty or placeholder guide content', () => {
    for (const guide of [null, [], [''], ['   '], ['<p></p>'], ['TBD'], ['**'], 'Lorem ipsum dolor sit.']) {
      expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1, guide }),
        `accepted ${JSON.stringify(guide)}`).toBe(false);
    }
  });

  it('keeps an archive with no published articles ineligible however much copy it holds', () => {
    expect(isSubcategoryArchiveIndexable({
      archived: false, publishedArticleCount: 0, guide: GUIDE, intro: 'Plenty of prose here.',
    })).toBe(false);
  });

  it('keeps an archived subcategory ineligible however much copy it holds', () => {
    expect(isSubcategoryArchiveIndexable({
      archived: true, publishedArticleCount: 9, guide: GUIDE, intro: 'Plenty of prose here.',
    })).toBe(false);
  });

  it('does not consult the explicit owner noindex, which is applied on top', async () => {
    const { mergeSeoMeta } = await import('../lib/cms/entitySeoService');
    // Eligibility says yes...
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1, guide: GUIDE })).toBe(true);
    // ...and the stored decision still wins at the merge, most-restrictively.
    const merged = mergeSeoMeta(
      {
        id: 'x', entityType: 'SUBCATEGORY', entityId: 'y', seoTitle: null, metaDescription: null,
        canonicalOverride: null, ogImage: null, ogTitle: null, ogDescription: null,
        noindex: true, indexPolicy: 'NOINDEX', followPolicy: 'AUTO',
        intro: null, updatedById: null, updatedAt: new Date(),
      },
      { title: 't', description: 'd', path: '/x/', derivedNoindex: false, derivedNoindexKeepsFollow: true },
    );
    expect(merged.robots).toEqual({ index: false, follow: true });
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task F/G — consistency and caching
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task F — one eligibility rule, every consumer', () => {
  it('has no second copy of the guide eligibility logic', () => {
    // Only the helper module may decide what counts as editorial content, and
    // only `subcategoryContent` may combine it with the article threshold.
    const callers = ['lib/seo/sitemapEntries.ts', 'app/(public)/[section]/page.tsx'];
    for (const f of callers) {
      expect(src(f), `${f} re-implements the content test`).not.toContain('hasMeaningfulEditorialContent');
    }
    expect(src('lib/seo/sitemapEntries.ts')).toContain('isSubcategoryArchiveIndexable');
  });

  it('passes guide into the rule from both the page loader and the sitemap loader', () => {
    expect(src('lib/cms/subcategoryContent.ts')).toMatch(/guide: row\.guide/);
    const sm = src('lib/seo/sitemapEntries.ts');
    expect(sm).toMatch(/guide: sub\.guide/);
    /**
     * ...and selects the column, or it would always be undefined.
     *
     * Asserted against the SUBCATEGORY query's own select list rather than one
     * exact string: the previous form spelled the whole list out, so adding
     * `name: true` to the query broke a test about `guide` without any change
     * to the behaviour it guards. (Found failing on main during SEO-INT-10 §15.)
     */
    const subcategorySelect = /prisma\.subcategory\.findMany\([^)]*select:\s*\{([^}]*)\}/.exec(sm);
    expect(subcategorySelect, 'the subcategory loader should still select explicit columns').not.toBeNull();
    expect(subcategorySelect![1]).toContain('guide: true');
    expect(subcategorySelect![1]).toContain('archivedAt: true');
  });

  it('keeps the route index and the audit downstream of the same loader', () => {
    // Both are built from loadSitemapCandidates/evaluateSitemap, so neither
    // needs its own copy of the rule.
    expect(src('lib/seo-intel/orchestrator.ts')).toMatch(/loadSitemapCandidates/);
    expect(src('lib/seo-intel/orchestrator.ts')).not.toContain('isSubcategoryArchiveIndexable');
    expect(src('lib/seo/routeIndex.ts')).not.toContain('isSubcategoryArchiveIndexable');
  });
});

describe('SEO-INT-01A Task G — bounded sitemap revalidation', () => {
  it('gives the sitemap route an explicit 300s window', () => {
    expect(src('app/sitemap.ts')).toMatch(/export const revalidate = 300;/);
  });

  it('matches the section landing interval it was aligned to', () => {
    expect(src('app/(public)/[section]/page.tsx')).toMatch(/export const revalidate = 300;/);
  });

  it('keeps immediate local revalidation after an SEO mutation', () => {
    expect(src('app/admin/landing-seo-actions.ts')).toContain('await revalidateSeoCaches()');
    expect(src('lib/cms/seoCache.ts')).toContain("revalidatePath('/sitemap.xml')");
  });

  it('adds no database read to the proxy', () => {
    // The redirect snapshot is cached and only a MATCHED path queries; nothing
    // in this mission may add a query to the common path.
    const proxy = src('proxy.ts');
    expect(proxy).not.toContain('prisma');
    expect(proxy).not.toContain('sitemap');
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * Task H — intentional decisions and protected routes
 * ────────────────────────────────────────────────────────────────────────── */

describe('SEO-INT-01A Task H — preserved protections', () => {
  it('leaves EntitySeo.noindex additive, with no manual INDEX introduced', () => {
    // This mission restores the existing control; it does not add an override.
    const robots = src('lib/seo/robots.ts');
    expect(robots).toMatch(/EDITOR_NOINDEX/);
    expect(robots).not.toMatch(/FORCE_INDEX|MANUAL_INDEX/);
    expect(src('prisma/schema.prisma')).toMatch(/noindex\s+Boolean\s+@default\(false\)/);
  });

  it('keeps info-page SEO reading the published snapshot, not the live row', () => {
    const view = src('views/LegalPageView.tsx');
    expect(view).toMatch(/const seo = live\?\.seo \?\? null;/);
  });

  it('keeps the mandatory route and host protections', () => {
    const proxy = src('proxy.ts');
    expect(proxy).toMatch(/pathname === '\/admin' \|\| pathname\.startsWith\('\/admin\/'\)/);
    expect(proxy).toMatch(/isIndexableHost/);
    expect(proxy).toContain("'X-Robots-Tag', robotsToString(LEGACY_NOINDEX)");
  });

  it('leaves the empty-edition policies untouched', () => {
    for (const f of ['results', 'schedule', 'standings']) {
      /*
        SEO-INT-02 restated this rule WITHOUT weakening it. The pages used to
        pass `noindex: rows.length === 0` to `buildMetadata`, which emitted
        `noindex, nofollow`. They now pass
        `protection: rows.length === 0 ? 'empty-placeholder' : null` to the
        unified resolver, which emits the SAME `noindex, nofollow` — and, being
        a MANDATORY protection rather than an editorial restriction, it cannot
        be lifted by an owner INDEX preference either. So the regex accepts the
        new expression as well; what it must keep refusing is a page with no
        empty-coverage rule at all.
      */
      const text = src(`app/(public)/rodeo-events/[slug]/[edition]/${f}/page.tsx`);
      expect(text).toMatch(
        /noindex: \w+\.length === 0|protection: \w+\.length === 0 \? 'empty-placeholder' : null/,
      );
    }
  });
});
