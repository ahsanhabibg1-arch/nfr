/**
 * HOME-02.02 — the ONE implementation of "which article does which slot get to
 * keep", shared by the renderer and the CMS.
 *
 * WHY THIS MODULE EXISTS
 *
 * The reservation rule has to be applied in two places that cannot import each
 * other's code path:
 *
 *   - `lib/cms/homepageData.ts` applies it while RESOLVING a published layout,
 *     to stop automatic fill from consuming an article another section pinned;
 *   - `lib/cms/selectionDiagnostics.ts` applies it to a DRAFT layout, so the
 *     Page Builder can tell an editor which pin will not be honoured before
 *     they publish it.
 *
 * If those two disagreed, the Builder would promise one outcome and the page
 * would render another — which is precisely the class of divergence this
 * project has spent several stages removing (the hand-written visibility filter
 * in five files, the compiled-in evergreen list beside the managed one, the
 * Builder's content-source panel beside the resolver's readers). So the rule
 * lives here, once, as pure functions over stored props.
 *
 * NO `server-only` MARKER, deliberately: the diagnostics action and any future
 * client-side preview can read the same rule. Nothing here touches the
 * database — resolvability is supplied by the caller as a predicate.
 */

import { numProp, idListProp, MAX_SECTION_ARTICLES } from './slotProps';

/** Homepage category sections and the `PRIMARY_SECTIONS` key each draws from. */
export const SECTION_CATEGORY: Record<string, string> = {
  'plan-and-watch': 'plan-watch',
  entertainment: 'entertainment',
  'events-shopping': 'events-shopping',
};

/** The count each article feed falls back to when its slot stores none. */
export const DEFAULT_COUNTS: Record<string, number> = {
  'latest-coverage': 6,
  'plan-and-watch': 4,
  entertainment: 3,
  'events-shopping': 3,
  learning: 4,
};

/** Slot types that draw on the shared article pool and can therefore hold pins. */
export const ARTICLE_SLOT_TYPES: ReadonlySet<string> = new Set([
  'editorial-hero',
  'latest-coverage',
  'learning',
  ...Object.keys(SECTION_CATEGORY),
]);

/** The minimum a slot needs to take part in the rule. */
export interface PinnableSlot {
  id: string;
  sectionType: string;
  props: Record<string, unknown>;
}

/**
 * How many of a slot's pins can actually REACH the page.
 *
 * It matters because a reservation withholds an article from every other
 * section, so reserving a pin the slot will not render would starve a sibling
 * for nothing.
 *
 * The editorial hero counts its LEAD plus its secondary cards.
 *
 * It used to return 1, because the resolver read `featuredIds[0]` as the lead
 * and discarded the rest — so an administrator could pin three articles, watch
 * two of them silently become "ignored beyond count", and have no way at all to
 * choose which stories appeared in the secondary row. That was the defect; the
 * hero now honours `featuredIds[1..]` as its secondary picks, so capacity is
 * the lead plus however many secondary cards the slot is configured to show.
 *
 * `secondaryCount` is read with the SAME bounds the resolver and the registry
 * use (0–4, default 2), so the number of pins that may be reserved can never
 * exceed the number of cards that can be drawn.
 */
export function reservableCount(slot: PinnableSlot): number {
  if (slot.sectionType === 'editorial-hero') {
    return 1 + numProp(slot.props, 'secondaryCount', 2, 0, 4);
  }
  return numProp(slot.props, 'articleCount', DEFAULT_COUNTS[slot.sectionType] ?? 4, 0, MAX_SECTION_ARTICLES);
}

/**
 * The order slots are allowed to reserve in.
 *
 * It follows the project's EXISTING priority rather than inventing one:
 *
 *   1. the editorial hero, which Stage 05 already gave first claim on the lead
 *      story "regardless of where an admin has placed it";
 *   2. then the administrator's own configured section order, as given.
 *
 * The caller passes slots already filtered to the visible ones and sorted by
 * `order` (that is `selectRenderableSlots`), so "configured order" needs no
 * second interpretation here. A hidden slot is absent and therefore reserves
 * nothing.
 */
export function orderPinSlots<T extends PinnableSlot>(visibleInOrder: readonly T[]): T[] {
  const pinnable = visibleInOrder.filter((s) => ARTICLE_SLOT_TYPES.has(s.sectionType));
  const hero = pinnable.find((s) => s.sectionType === 'editorial-hero');
  return hero ? [hero, ...pinnable.filter((s) => s !== hero)] : pinnable;
}

export interface PinConflict {
  articleId: string;
  /** The slot that reserved it first and keeps it. */
  keptBy: string;
  /** A later slot that pinned the same article and will fall back to automatic. */
  requestedBy: string;
}

export interface PinIssue {
  slotId: string;
  sectionType: string;
  ids: string[];
}

export interface PinPlan {
  /** articleId -> the slot holding the reservation. */
  reservations: Map<string, string>;
  /** slotId -> the pins it keeps, in the editor's order. */
  perSlot: Map<string, string[]>;
  /** Pins that resolve to no publicly renderable article. */
  unresolved: PinIssue[];
  /** The same article pinned in more than one slot. */
  conflicts: PinConflict[];
  /** Resolvable pins beyond what the slot's count can render. */
  ignored: PinIssue[];
}

/**
 * Work out every reservation, conflict and dead pin for one layout.
 *
 * FIRST RESERVATION WINS, which is the same rule the selection context already
 * used for claims, so the two cannot disagree. A conflict is RECORDED and the
 * later slot falls through to automatic fill; it is never resolved by silently
 * dropping the earlier slot's pin, and never by showing the article twice.
 *
 * `isResolvable` answers "is this id a publicly renderable article?". The
 * caller supplies it — the renderer from the batch of pins it already fetched,
 * the diagnostics module from a status lookup — so this function stays pure and
 * has no opinion about what makes an id valid. Nothing here matches an id
 * against a pattern or special-cases a value, which is what keeps the check
 * useful beyond the particular placeholder ids that prompted it.
 */
export function planPinReservations(
  slotsInPriorityOrder: readonly PinnableSlot[],
  isResolvable: (id: string) => boolean,
): PinPlan {
  const reservations = new Map<string, string>();
  const perSlot = new Map<string, string[]>();
  const unresolved: PinIssue[] = [];
  const conflicts: PinConflict[] = [];
  const ignored: PinIssue[] = [];

  for (const slot of slotsInPriorityOrder) {
    const ids = idListProp(slot.props, 'featuredIds');
    if (ids.length === 0) continue;

    const bad = ids.filter((id) => !isResolvable(id));
    if (bad.length > 0) unresolved.push({ slotId: slot.id, sectionType: slot.sectionType, ids: bad });

    const capacity = reservableCount(slot);
    const mine: string[] = [];
    const overflow: string[] = [];

    for (const id of ids) {
      if (!isResolvable(id)) continue;
      const owner = reservations.get(id);
      if (owner && owner !== slot.id) {
        conflicts.push({ articleId: id, keptBy: owner, requestedBy: slot.id });
        continue;
      }
      if (mine.length >= capacity) {
        overflow.push(id);
        continue;
      }
      mine.push(id);
      reservations.set(id, slot.id);
    }

    perSlot.set(slot.id, mine);
    if (overflow.length > 0) ignored.push({ slotId: slot.id, sectionType: slot.sectionType, ids: overflow });
  }

  return { reservations, perSlot, unresolved, conflicts, ignored };
}

/* ── Content-source eligibility (HOME-03.03) ────────────────────── */

/** The fields of an article that a content-source filter is checked against. */
export interface SourceCheckable {
  categoryId?: string;
  subcategoryRef?: { id: string } | null;
  articleType?: string;
}

/** A resolved content source, as `resolveSource` produces it. */
export interface SourceFilterLike {
  categoryId?: string | null;
  subcategoryId?: string | null;
  articleTypes?: readonly string[];
}

/**
 * HOME-03.03 — whether an article belongs to a configured content source.
 *
 * ONE predicate, used by BOTH the resolver (to drop an ineligible pin) and the
 * Page Builder's diagnostics (to warn about it). If those two disagreed, the
 * Builder would approve a pin the page then discarded — which is the class of
 * divergence this project has repeatedly removed.
 *
 * Matching is by STABLE IDENTIFIER, never by display name or slug: HOME-01
 * found a homepage section emptied by exactly such a name-keyed lookup.
 *
 * An EMPTY filter matches everything. That is the unconfigured case and it must
 * stay permissive, otherwise adding the predicate would silently start dropping
 * pins on every section that has no source configured.
 */
export function matchesSource(article: SourceCheckable, filter: SourceFilterLike): boolean {
  const categoryId = (filter.categoryId ?? '').trim();
  if (categoryId && article.categoryId !== categoryId) return false;

  const subcategoryId = (filter.subcategoryId ?? '').trim();
  if (subcategoryId && article.subcategoryRef?.id !== subcategoryId) return false;

  const types = (filter.articleTypes ?? []).map((t) => t.trim()).filter(Boolean);
  if (types.length > 0 && !types.includes(article.articleType ?? '')) return false;

  return true;
}
