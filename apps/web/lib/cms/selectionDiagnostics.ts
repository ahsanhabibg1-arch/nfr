import 'server-only';
import { getArticleRefStatuses, type ArticleRefStatus } from '../content';
import { selectRenderableSlots } from './slotSelection';
import { orderPinSlots, planPinReservations, reservableCount } from './articleSlots';
import { idListProp, stringProp } from './slotProps';
import { matchesSource, type SourceCheckable, type SourceFilterLike } from './articleSlots';
import { prisma } from '../db';
import type { SectionSlot } from './sectionRegistry';
import { getKnownSectionTypes, getPageFamily } from './sectionRegistry';

/**
 * HOME-02.01 / HOME-02.02 — what a layout's hand-picked articles will actually
 * do, reported for the person who can fix it.
 *
 * THE DEFECT THIS ANSWERS
 *
 * HOME-01 found three ids stored on the live homepage's editorial hero —
 * `hero-sec-01`, `hero-sec-02`, `art-06` — that match no article. The renderer
 * handled them correctly and invisibly: `getPublishedArticlesByIds` drops an id
 * it cannot resolve, so the hero fell back to the newest article on the site.
 * The Page Builder handled them invisibly too, because its selected-article
 * card falls back to `id.slice(0, 12) + '…'` when resolution fails. So an
 * administrator looking straight at the control saw three truncated strings and
 * no indication that nothing was pinned at all.
 *
 * Nothing about those three values is encoded here. "Invalid" means only "no
 * `Article` row has this id", which is a question about the database, not about
 * the shape of a string — so this check keeps working for every future bad
 * reference and would still have found these three before they were stored.
 *
 * It reports; it never repairs. Rewriting a stored layout on an editor's behalf
 * is how a placeholder becomes a published editorial decision nobody made.
 */

export type SelectionIssueKind =
  /** The id matches no article at all. */
  | 'missing'
  /** The article exists but is not published, so it can never render. */
  | 'unpublished'
  /** Pinned here, but an earlier section reserved it first. */
  | 'conflict'
  /** Resolvable and uncontested, but beyond what this block's count can show. */
  | 'beyond-count'
  /**
   * HOME-03.03 — published and uncontested, but outside the content source this
   * block is configured for.
   *
   * The resolver drops such a pin so a streaming shelf cannot be filled with a
   * travel guide. That drop must never be silent, which is what this reports.
   */
  | 'incompatible-source';

export interface SelectionIssue {
  kind: SelectionIssueKind;
  /** The slot the issue belongs to. */
  slotId: string;
  sectionType: string;
  /** The block's registry label, so a message can name it the way the editor sees it. */
  blockLabel: string;
  articleId: string;
  /** Known for an article that exists, whatever its workflow status. */
  articleTitle?: string;
  workflowStatus?: string;
  /** For `conflict`: the slot that keeps the article. */
  keptBySlotId?: string;
  keptByBlockLabel?: string;
  /** One sentence an editor can act on. */
  message: string;
}

export interface SelectionReport {
  issues: SelectionIssue[];
  /** Issues that stop a publish: a reference that can never render. */
  blocking: SelectionIssue[];
  /** Resolved details for every pinned id, for the picker's status badges. */
  statuses: ArticleRefStatus[];
}

const BLOCKING: ReadonlySet<SelectionIssueKind> = new Set<SelectionIssueKind>(['missing', 'unpublished']);

/**
 * Analyse one layout's article selections.
 *
 * ONE database query, for every pinned id on the page at once. A per-slot or
 * per-id lookup would be an N+1 over a surface that allows 50 references per
 * block, and this runs on every open of the properties panel.
 */
export async function analyzeLayoutSelections(
  pageKey: string,
  slots: readonly SectionSlot[],
): Promise<SelectionReport> {
  /**
   * Hidden slots are excluded, by the same authority the renderer uses.
   *
   * A hidden block reserves nothing and renders nothing, so a stale pin inside
   * one is not a defect and must not block a publish. `selectRenderableSlots`
   * is the single visibility-and-order contract (Stage 07), so "what the editor
   * is warned about" and "what the page does" are decided by one function.
   */
  const visible = selectRenderableSlots(slots);
  const order = orderPinSlots(visible);

  const allIds = [...new Set(order.flatMap((s) => idListProp(s.props, 'featuredIds')))];
  if (allIds.length === 0) return { issues: [], blocking: [], statuses: [] };

  const statuses = await getArticleRefStatuses(allIds);
  const byId = new Map(statuses.map((st) => [st.id, st]));
  const resolvable = (id: string) => byId.get(id)?.state === 'published';

  /**
   * The taxonomy facts the source check needs, for every pinned id at once.
   *
   * ONE query beside the status lookup, selecting three columns — not the
   * articles themselves. A per-pin lookup would be an N+1 over a panel that
   * reruns on every edit.
   */
  const facts = await prisma.article.findMany({
    where: { id: { in: allIds } },
    select: { id: true, categoryId: true, subcategoryId: true, articleType: true },
  });
  const articleFacts = new Map<string, SourceCheckable>(
    facts.map((f) => [f.id, {
      categoryId: f.categoryId,
      subcategoryRef: f.subcategoryId ? { id: f.subcategoryId } : null,
      articleType: f.articleType,
    }]),
  );

  const plan = planPinReservations(order, resolvable);

  const defs = getKnownSectionTypes(getPageFamily(pageKey));
  const labelFor = (sectionType: string) => defs.get(sectionType)?.label ?? sectionType;
  const slotById = new Map(order.map((s) => [s.id, s]));
  const labelForSlot = (slotId: string) => labelFor(slotById.get(slotId)?.sectionType ?? '');

  const issues: SelectionIssue[] = [];

  for (const entry of plan.unresolved) {
    for (const id of entry.ids) {
      const st = byId.get(id);
      const kind: SelectionIssueKind = st?.state === 'unpublished' ? 'unpublished' : 'missing';
      issues.push({
        kind,
        slotId: entry.slotId,
        sectionType: entry.sectionType,
        blockLabel: labelFor(entry.sectionType),
        articleId: id,
        articleTitle: st?.title,
        workflowStatus: st?.workflowStatus,
        message:
          kind === 'unpublished'
            ? `"${st?.title ?? id}" is ${(st?.workflowStatus ?? 'not published').toLowerCase()}, so it cannot appear on the public page. Publish it, or remove it from this block.`
            : `No article exists with the reference "${id}". Remove it and pick a published article.`,
      });
    }
  }

  for (const c of plan.conflicts) {
    const st = byId.get(c.articleId);
    const slot = slotById.get(c.requestedBy);
    issues.push({
      kind: 'conflict',
      slotId: c.requestedBy,
      sectionType: slot?.sectionType ?? '',
      blockLabel: labelForSlot(c.requestedBy),
      articleId: c.articleId,
      articleTitle: st?.title,
      keptBySlotId: c.keptBy,
      keptByBlockLabel: labelForSlot(c.keptBy),
      message:
        `"${st?.title ?? c.articleId}" is pinned in two blocks. "${labelForSlot(c.keptBy)}" has priority and keeps it; ` +
        `this block will fill that position automatically instead. Remove the duplicate pin to decide deliberately.`,
    });
  }

  /**
   * HOME-03.03 — pins that do not belong to the block's configured source.
   *
   * Checked with `matchesSource`, the SAME predicate the resolver uses to drop
   * them, so the Builder cannot approve a pin the page then discards.
   *
   * Only slots with an explicit filter are examined: an unconfigured section
   * has no source to be incompatible with, and reporting one would be noise.
   */
  for (const slot of order) {
    const filter = configuredSourceOf(slot);
    if (!filter) continue;
    for (const id of idListProp(slot.props, 'featuredIds')) {
      if (!resolvable(id)) continue;
      const article = articleFacts.get(id);
      if (!article || matchesSource(article, filter)) continue;
      issues.push({
        kind: 'incompatible-source',
        slotId: slot.id,
        sectionType: slot.sectionType,
        blockLabel: labelFor(slot.sectionType),
        articleId: id,
        articleTitle: byId.get(id)?.title,
        message:
          `"${byId.get(id)?.title ?? id}" does not match this block's content source ` +
          `(${describeSource(filter)}), so it will not appear here. Change the filters, or pin an article from that source.`,
      });
    }
  }

  for (const entry of plan.ignored) {
    const slot = slotById.get(entry.slotId);
    const capacity = slot ? reservableCount(slot) : 0;
    for (const id of entry.ids) {
      const st = byId.get(id);
      issues.push({
        kind: 'beyond-count',
        slotId: entry.slotId,
        sectionType: entry.sectionType,
        blockLabel: labelFor(entry.sectionType),
        articleId: id,
        articleTitle: st?.title,
        message:
          entry.sectionType === 'editorial-hero'
            ? `"${st?.title ?? id}" is pinned but this hero shows ${capacity} ${capacity === 1 ? 'article' : 'articles'} (the lead plus its secondary cards), so it will not appear. Raise "Secondary stories", or remove the pin.`
            : `"${st?.title ?? id}" is pinned but this block shows only ${capacity} ${capacity === 1 ? 'article' : 'articles'}, so it will not appear. Raise the article count, or remove the pin.`,
      });
    }
  }

  return { issues, blocking: issues.filter((i) => BLOCKING.has(i.kind)), statuses };
}

/**
 * One line per blocking issue, for a validation error message.
 *
 * Each line names the BLOCK and the REFERENCE, which is requirement 8 of
 * HOME-02.01: an error an editor cannot locate is an error they cannot fix.
 */
export function describeBlockingSelections(report: SelectionReport): string {
  return report.blocking
    .map((i) => `${i.blockLabel}: ${i.message}`)
    .join(' ');
}

/**
 * The content source a slot has EXPLICITLY configured, or null when it has none.
 *
 * Read with the same `slotProps` readers the resolver uses. `categoryId` alone
 * is deliberately NOT treated as explicit for a category section: that section
 * always has a category, so every pin from it would match and the check would
 * be pure cost. What narrows a section is a subcategory or an article type.
 */
function configuredSourceOf(slot: { props: Record<string, unknown> }): SourceFilterLike | null {
  const subcategoryId = stringProp(slot.props, 'subcategoryId');
  const articleTypes = idListProp(slot.props, 'articleTypes');
  if (!subcategoryId && articleTypes.length === 0) return null;
  return {
    categoryId: stringProp(slot.props, 'categoryId') || null,
    subcategoryId: subcategoryId || null,
    articleTypes,
  };
}

/** The configured source in words, for a message an editor can act on. */
function describeSource(f: SourceFilterLike): string {
  const parts: string[] = [];
  if (f.subcategoryId) parts.push('the selected subcategory');
  if ((f.articleTypes ?? []).length > 0) {
    parts.push(`article type ${(f.articleTypes ?? []).map((t) => `"${t}"`).join(' or ')}`);
  }
  return parts.join(' and ') || 'the configured filters';
}
