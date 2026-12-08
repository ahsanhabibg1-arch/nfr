'use server';

import { revalidatePath } from 'next/cache';
import { notifySeoPeer } from '@/lib/cms/seoCache';
import { requireActor, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as pl from '@/lib/cms/pageLayoutService';
import type { SectionSlot } from '@/lib/cms/sectionRegistry';
import { prisma } from '@/lib/db';
import { ADMIN_LAYOUT_PATH, publishedPathsFor } from '@/lib/cms/layoutCachePaths';
import { z } from 'zod';
import { analyzeLayoutSelections, type SelectionReport } from '@/lib/cms/selectionDiagnostics';

/**
 * The shape `analyzeSelectionsAction` accepts from the editor.
 *
 * Deliberately PERMISSIVE about props, and deliberately strict about the four
 * fields the rule reads (`id`, `sectionType`, `visible`, `order`). The panel
 * runs against a layout the editor is still editing, including one that carries
 * legacy or undeclared keys - `pageLayoutService` already warns about those
 * without rejecting them, and a diagnostic endpoint must not be the thing that
 * refuses to look at a layout that needs diagnosing.
 */
const SelectionSlotSchema = z.object({
  id: z.string().min(1).max(200),
  sectionType: z.string().min(1).max(100),
  visible: z.boolean(),
  order: z.number(),
  props: z.record(z.string(), z.unknown()).default({}),
});

/**
 * SCOPED CACHE INVALIDATION (Stage 08 Task D, owner decision D-08).
 *
 * The previous helper was:
 *
 *     const rev = () => { revalidatePath('/admin/website/'); revalidatePath('/', 'layout'); };
 *
 * and EVERY action called it, including `saveDraftAction`. `revalidatePath('/',
 * 'layout')` invalidates the root layout and therefore the whole public site,
 * so saving an unpublished draft for one page key flushed every public page —
 * including the published version of the page being drafted.
 *
 * Two tiers now, per D-08 option (a):
 *
 *   `revalidateDraft()`   — the admin route only. A draft write changes no
 *                           published artefact, and the staff preview is
 *                           dynamically rendered because it reads draftMode(),
 *                           so there is nothing public to invalidate.
 *   `revalidatePublish()` — the admin route plus exactly the paths that page
 *                           key publishes to, from the authoritative map in
 *                           lib/cms/layoutCachePaths.ts.
 *
 * Which tier each action uses is decided by what it WRITES, not by what it is
 * called: `resetDraftAction`, `restoreDefaultsAction`, `restoreRevisionAction`,
 * `schedulePublishAction` and `cancelScheduleAction` all write draft or
 * schedule columns only, so all five are draft-tier.
 */
const revalidateDraft = () => {
  revalidatePath(ADMIN_LAYOUT_PATH);
};

const revalidatePublish = (pageKey: string) => {
  revalidatePath(ADMIN_LAYOUT_PATH);
  for (const target of publishedPathsFor(pageKey)) {
    revalidatePath(target.path, target.type);
  }
};

export async function saveDraftAction(
  pageKey: string,
  sections: SectionSlot[],
  /**
   * The `PageLayout.version` the editor loaded (Stage 08 Task B, KD-09).
   *
   * REQUIRED, and with no `'unchecked'` escape — unlike the service, which
   * allows that opt-out for scripts and tests. This is the interactive path, so
   * a save arriving without the version the operator actually loaded is the
   * exact condition that used to overwrite another editor's work in silence.
   */
  expectedVersion: number,
): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.saveDraft(a, { pageKey, sections, expectedVersion });
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export async function publishLayoutAction(pageKey: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.publishLayout(a, pageKey);
    revalidatePublish(pageKey);
    if (pageKey === 'homepage' || pageKey.startsWith('section:')) revalidatePath('/sitemap.xml');
    await notifySeoPeer();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export async function resetDraftAction(pageKey: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.resetDraftToPublished(a, pageKey);
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export async function restoreDefaultsAction(pageKey: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.restoreDefaults(a, pageKey);
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export interface FeaturedPickerItem {
  id: string; title: string; slug: string; type: string;
  imageUrl?: string; publishedAt?: string; excerpt?: string;
  /**
   * HOME-02.01 - the reference's publication state, for the picker's badge.
   *
   * `resolveArticleDetailsAction` deliberately looks up articles in ANY
   * workflow status, because the editor has to be able to SEE a pin pointing at
   * an unpublished article in order to remove it. Returning the state alongside
   * is what stops that lookup from quietly implying the pin is fine.
   *
   * Absent on a candidate from `listFeaturedCandidatesAction`, which only ever
   * offers published articles.
   */
  state?: 'published' | 'unpublished' | 'missing';
  workflowStatus?: string;
}

export async function listFeaturedCandidatesAction(
  q: string, entityType: string,
): Promise<{ ok: true; items: FeaturedPickerItem[] } | { ok: false; error: string }> {
  try {
    await requireActor('system.config');
    const items: FeaturedPickerItem[] = [];
    if (entityType === 'article' || !entityType) {
      const articles = await prisma.article.findMany({
        where: {
          workflowStatus: 'PUBLISHED',
          ...(q ? { title: { contains: q, mode: 'insensitive' as const } } : {}),
        },
        select: { id: true, title: true, slug: true, heroImageUrl: true, publishedAt: true, excerpt: true },
        orderBy: { publishedAt: 'desc' },
        take: 20,
      });
      items.push(...articles.map((a) => ({
        id: a.id, title: a.title, slug: a.slug, type: 'article',
        imageUrl: a.heroImageUrl ?? undefined,
        publishedAt: a.publishedAt?.toISOString(),
        excerpt: a.excerpt?.slice(0, 80),
        /**
         * HOME-02.01 requirement 4 - the candidate list is published-only, and
         * now says so rather than leaving the editor to infer it. The `where`
         * above already enforces it; this is the same fact, carried to the UI.
         */
        state: 'published' as const,
      })));
    }
    if (entityType === 'rodeo-hub' || !entityType) {
      const hubs = await prisma.rodeoHub.findMany({
        where: q ? { title: { contains: q, mode: 'insensitive' as const } } : {},
        select: { id: true, title: true, slug: true },
        orderBy: { title: 'asc' },
        take: 10,
      });
      items.push(...hubs.map((h) => ({ id: h.id, title: h.title, slug: h.slug, type: 'rodeo-hub' })));
    }
    return { ok: true, items };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }; }
}

export async function resolveArticleDetailsAction(
  ids: string[],
): Promise<{ ok: true; items: FeaturedPickerItem[] } | { ok: false; error: string }> {
  try {
    await requireActor('system.config');
    if (!ids.length || ids.length > 50) return { ok: true, items: [] };
    const articles = await prisma.article.findMany({
      where: { id: { in: ids } },
      select: { id: true, title: true, slug: true, heroImageUrl: true, publishedAt: true, excerpt: true, workflowStatus: true },
    });
    const map = new Map(articles.map((a) => [a.id, a]));
    /**
     * HOME-02.01 requirements 1, 2 and 7 - EVERY requested id comes back, with
     * what it actually is.
     *
     * It used to `.filter((id) => map.has(id))`, so an id matching no article
     * simply vanished from the response and the editor's card fell back to
     * showing a truncated version of the id itself. That is how three
     * placeholder references sat on the live homepage looking like data.
     *
     * A `missing` entry is what lets the panel render "no such article - remove
     * it", which is the repair workflow. An article in any other workflow
     * status is returned too, titled, and marked `unpublished`: an editor
     * cannot remove a pin they cannot see.
     */
    const items: FeaturedPickerItem[] = ids.map((id) => {
      const a = map.get(id);
      if (!a) return { id, title: '', slug: '', type: 'article', state: 'missing' as const };
      return {
        id: a.id, title: a.title, slug: a.slug, type: 'article',
        imageUrl: a.heroImageUrl ?? undefined,
        publishedAt: a.publishedAt?.toISOString(),
        excerpt: a.excerpt?.slice(0, 80),
        state: a.workflowStatus === 'PUBLISHED' ? ('published' as const) : ('unpublished' as const),
        workflowStatus: a.workflowStatus,
      };
    });
    return { ok: true, items };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }; }
}

export async function schedulePublishAction(pageKey: string, scheduledAt: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const date = new Date(scheduledAt);
    if (isNaN(date.getTime())) return { ok: false, code: 'validation', error: 'Invalid date.' };
    const layout = await pl.schedulePublish(a, pageKey, date);
    // Draft tier: scheduling writes the scheduled columns, nothing published.
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export async function cancelScheduleAction(pageKey: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.cancelSchedule(a, pageKey);
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export interface RevisionRow {
  id: string;
  revisionNo: number;
  actorName: string;
  summary: string;
  createdAt: string;
}

export async function listRevisionsAction(pageKey: string): Promise<ActionResult<{ revisions: RevisionRow[]; total: number }>> {
  try {
    const a = await requireActor('system.config');
    const { revisions, total } = await pl.listRevisions(a, pageKey);
    return {
      ok: true,
      revisions: revisions.map((r) => ({
        id: r.id,
        revisionNo: r.revisionNo,
        actorName: r.actorName,
        summary: r.summary,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
    };
  } catch (e) { return toActionError(e) as ActionResult<{ revisions: RevisionRow[]; total: number }>; }
}

export async function restoreRevisionAction(pageKey: string, revisionId: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    const layout = await pl.restoreRevision(a, pageKey, revisionId);
    /**
     * Draft tier, and this is the important one for Task D requirement 4:
     * restoring a revision writes `draftSections` only, so it must NOT publish
     * anything. Using the publish tier here would have made a restore appear
     * on the live site.
     */
    revalidateDraft();
    return { ok: true, version: layout.version };
  } catch (e) { return toActionError(e); }
}

export async function getDraftPreviewSections(pageKey: string): Promise<{ ok: true; sections: SectionSlot[] } | { ok: false; error: string }> {
  try {
    await requireActor('system.config');
    const layout = await prisma.pageLayout.findUnique({ where: { pageKey } });
    if (!layout) return { ok: false, error: 'No draft found for this page.' };
    return { ok: true, sections: layout.draftSections as unknown as SectionSlot[] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }; }
}

/**
 * HOME-02.01 / HOME-02.02 - the Page Builder's selection warnings.
 *
 * Takes the sections the editor currently has on screen, not the stored draft,
 * so the panel reacts to an unsaved edit: an editor who has just removed a bad
 * pin should see the warning go away before they save, and one who has just
 * created a duplicate should see it appear.
 *
 * Reuses `analyzeLayoutSelections`, which is also what `publishLayout` calls.
 * The warning the editor reads and the rule that stops the publish are
 * therefore the same code, so the panel cannot say "fine" to something the
 * publish will refuse.
 */
export async function analyzeSelectionsAction(
  pageKey: string,
  sections: unknown,
): Promise<{ ok: true; report: SelectionReport } | { ok: false; error: string }> {
  try {
    await requireActor('system.config');
    const parsed = z.array(SelectionSlotSchema).max(50).safeParse(sections);
    if (!parsed.success) return { ok: false, error: 'Invalid sections payload.' };
    const report = await analyzeLayoutSelections(pageKey, parsed.data as SectionSlot[]);
    return { ok: true, report };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }; }
}
