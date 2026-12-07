import { requireUser } from '@/lib/auth/currentUser';
import { roleHasPermission } from '@/lib/auth/rbac';
import { listNavItems } from '@/lib/cms/navigationService';
import { listPageLayouts } from '@/lib/cms/pageLayoutService';
import {
  HOMEPAGE_SECTIONS, SECTION_LANDING_SECTIONS, DETAIL_TEMPLATE_SECTIONS, DIRECTORY_SECTIONS,
  ADMIN_VISIBLE_PAGE_KEYS, PAGE_KEY_LABELS, ensureSlotIds,
} from '@/lib/cms/sectionRegistry';
import { listAnnouncements } from '@/lib/cms/announcementService';
import { listGlobalBlocks } from '@/lib/cms/globalBlockService';
import { listSiteConfigs } from '@/lib/cms/siteConfigService';
import { listLinkTargets } from '@/lib/cms/linkTargets';
import { listCategories, listSubcategories } from '@/lib/cms/taxonomyService';
import { listArticleTypes } from '@/lib/cms/articleTypeService';
import type { PropDef, SelectOption } from '@/lib/cms/sectionRegistry';
import { AdminWebsitePage } from '@/views/admin/AdminWebsitePage';

/**
 * HOME-02.05 / HOME-02.06 - fill a property's `options` from managed data.
 *
 * The registry declares WHERE a taxonomy selector's choices come from
 * (`PropDef.optionsSource`) and never what they are. Resolving them here, in a
 * server component that already runs on every open of this page, is what keeps
 * the editor's choices in step with the Category, Subcategory and ArticleType
 * tables without a release — and is why there is no compiled-in list of article
 * type names or subcategory slugs anywhere in this feature.
 *
 * A subcategory's label carries its parent category, because subcategory names
 * are not unique across sections and "NFR Events" alone would be ambiguous in a
 * flat list.
 *
 * `articleTypes` offers EVERY non-archived type, selectable or not. `selectable`
 * governs whether a type may be applied to a NEW article; an existing article
 * can still store a type that is no longer offered, and a filter that could not
 * name that type would be unable to include articles that are published under
 * it.
 */
const withManagedOptions = (
  props: readonly PropDef[],
  sources: Record<string, SelectOption[]>,
): PropDef[] =>
  props.map((p) => (p.optionsSource ? { ...p, options: sources[p.optionsSource] ?? [] } : p));

const toReg = (defs: typeof HOMEPAGE_SECTIONS, sources: Record<string, SelectOption[]>) =>
  defs.map((s) => ({
    type: s.type,
    label: s.label,
    description: s.description,
    category: s.category,
    icon: s.icon,
    required: s.required,
    maxInstances: s.maxInstances,
    duplicatable: s.duplicatable,
    /**
     * Stage 06: `retired` was NOT passed through, so the editor received the
     * raw family array with no way to tell a retired block from a live one and
     * listed the retired newsletter block in "Add a Block". The server-level
     * `getAvailableBlockTypes` filter was never in this path. See the comment
     * on `addableBlocks` in AdminPageLayoutEditor.
     */
    retired: s.retired,
    /**
     * Stage 07 additions. Each one exists because the editor computes something
     * the SERVER also computes, and the two must not diverge:
     *
     *  - `familyLimits`  the editor shows "2/2" and disables Add at the cap. It
     *                    was reading `maxInstances` only, so a per-family cap
     *                    (Stage 04 Task B) was displayed wrong and enforced only
     *                    on save. Stage 07 adds per-family caps to the detail
     *                    and directory families, which made that material.
     *  - `excludeFromDefaultsIn`  the tree builds its own copy of the DEFAULT
     *                    layout while the canvas renders the server's. Without
     *                    this field the tree would list four appendage blocks
     *                    the page does not actually have — and Stage 06 proved
     *                    that a tree/canvas mismatch silently breaks
     *                    click-to-select.
     *  - `systemContent` the inspector tells the operator what a block's content
     *                    comes from; the directory listing's comes from the
     *                    database, not its props.
     *  - `retiredBy`     two different owner decisions now retire blocks, and
     *                    the notice should say which.
     */
    familyLimits: s.familyLimits,
    excludeFromDefaultsIn: s.excludeFromDefaultsIn,
    systemContent: s.systemContent,
    retiredBy: s.retiredBy,
    /**
     * Where a block's content is edited when it is not edited in the panel —
     * Quick Access's links, More Rodeo's hubs, Competition's disciplines.
     *
     * Added to this list for the same reason `retired` and `familyLimits`
     * were, and the reason is worth stating plainly: this function is a
     * hand-written field-by-field copy, so declaring a field on `SectionDef`
     * does NOT deliver it to the editor. Every omission here looks exactly
     * like a feature that was never built.
     */
    managedAt: s.managedAt,
    defaultProps: s.defaultProps,
    editableProps: withManagedOptions(s.editableProps, sources),
  }));

export default async function Page() {
  const user = await requireUser();
  const [items, layouts, announcements, globalBlocks, siteConfigs, linkTargets, categories, subcategories, articleTypes] =
    await Promise.all([
      listNavItems(),
      listPageLayouts(),
      listAnnouncements(),
      listGlobalBlocks(),
      listSiteConfigs(),
      // What the nav link picker offers instead of a free-text path.
      listLinkTargets(),
      // HOME-02.05 / .06 — what the taxonomy selectors offer. Three reads, in
      // the same existing parallel batch, so the page costs no extra round trip.
      listCategories(),
      listSubcategories({ lifecycle: 'active' }),
      listArticleTypes({ lifecycle: 'active' }),
    ]);

  const optionSources: Record<string, SelectOption[]> = {
    categories: categories.map((c) => ({ value: c.id, label: c.name })),
    subcategories: subcategories.map((sc) => ({ value: sc.id, label: `${sc.categoryName} \u2192 ${sc.name}` })),
    articleTypes: articleTypes.map((t) => ({ value: t.value, label: t.label })),
  };
  const canNav = roleHasPermission(user.roles, 'navigation.manage');
  const canLayout = roleHasPermission(user.roles, 'system.config');

  const layoutRows = layouts.map((l) => ({
    pageKey: l.pageKey,
    draftSections: ensureSlotIds(l.draftSections as unknown as { id: string; sectionType: string; visible: boolean; order: number; props: Record<string, unknown> }[]),
    publishedAt: l.publishedAt?.toISOString() ?? null,
    scheduledAt: l.scheduledAt?.toISOString() ?? null,
    /**
     * Stage 08 Task B (KD-09): the optimistic-concurrency token.
     *
     * Without this field the editor could not send the version it loaded, so a
     * stale save silently overwrote whatever another operator had stored. The
     * editor now returns it on every save and the service compares it in the
     * same statement that writes.
     */
    version: l.version,
  }));

  const registries = {
    homepage: toReg(HOMEPAGE_SECTIONS, optionSources),
    'section-landing': toReg(SECTION_LANDING_SECTIONS, optionSources),
    'detail-template': toReg(DETAIL_TEMPLATE_SECTIONS, optionSources),
    'directory': toReg(DIRECTORY_SECTIONS, optionSources),
  };

  const knownPageKeys = ADMIN_VISIBLE_PAGE_KEYS.map((k) => ({ key: k, label: PAGE_KEY_LABELS[k] ?? k }));

  return (
    <AdminWebsitePage
      items={items}
      canNav={canNav}
      layouts={layoutRows}
      registries={registries}
      canLayout={canLayout}
      knownPageKeys={knownPageKeys}
      announcements={announcements}
      globalBlocks={globalBlocks}
      siteConfigs={siteConfigs}
      linkTargets={linkTargets}
    />
  );
}
