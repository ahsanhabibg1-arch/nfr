import 'server-only';
import {
  getHeroArticle,
  getSecondaryHeroStories,
  getLatestArticles,
  getAllDisciplines,
  getPublishedArticlesBySection,
  getPublishedArticlesByIds,
  getPublishedArticlesByFilter,
  hasArticleSourceFilter,
  resolveSubcategoryRef,
  getEvergreenArticles,
  resolveSectionCategoryResult,
  toCardArticle,
  toCardArticles,
  toCardArticlesWithLead,
  type ArticleSourceFilter,
} from '../content';
import { listPublicHubs, listPublicEvents } from '../rodeoContent';
import { getQuickAccessLinks } from './navigationService';
import { PRIMARY_SECTIONS, ROUTES, categoryArchiveSlug } from '../../config/routes';
import { numProp, idListProp, pickedThenAuto, createSelectionContext } from './slotUtils';
import { stringProp, enumProp, MAX_SECTION_ARTICLES } from './slotProps';
import { resolveResponsiveImage } from '../media/responsiveUrls';
import type { Article, Discipline } from '../../types';
import type { QuickAccessLink } from './navTypes';
import { SECTION_LAYOUTS, type SectionEmptyReason, type SectionLayout, type SectionSlot } from './sectionRegistry';
import { selectRenderableSlots } from './slotSelection';
import { SECTION_CATEGORY, DEFAULT_COUNTS, orderPinSlots, planPinReservations, matchesSource } from './articleSlots';
import { log } from '../logger';

/**
 * Homepage data resolver — turns each page-builder slot into the data that slot needs,
 * driven by the slot's own props (article count, hand-picked articles, hero image...).
 *
 * Before this existed the homepage fetched one fixed data set and every section ignored
 * its props, so edits made in the Page Builder never reached the public site.
 */

/**
 * Stage 06-R (R-02) — how a category section may draw on content another
 * section has already taken.
 *
 * `strict` is the default and the pre-existing behaviour, so no stored layout
 * changes meaning when this ships.
 */
export const SELECTION_POLICIES = ['strict', 'smart-fallback', 'independent'] as const;
export type SelectionPolicy = (typeof SELECTION_POLICIES)[number];

/**
 * HOME-02.04 - re-exported from the registry, which is where it is declared.
 * See the note there: this module is `server-only` and the section components
 * are not, so the shared declaration cannot live here.
 */
export { SECTION_LAYOUTS, type SectionLayout } from './sectionRegistry';

/**
 * Why a section ended up with nothing to show (R-02 6.5 / HOME-02.08).
 *
 * An ALIAS of the registry's declaration, not a second copy: the section
 * components cannot import this `server-only` module, and two hand-maintained
 * unions is how `learning` ended up without an empty state.
 */
export type EmptyReason = SectionEmptyReason;

export interface HomeSlotData {
  /** Articles for article-driven sections (latest, plan & watch, entertainment, ...). */
  articles?: Article[];
  /**
   * Set when the section is empty, so the view can tell the visitor the truth.
   * "No articles have been published yet" is false — and damaging — when the
   * articles exist but are shown further up the same page.
   */
  emptyReason?: EmptyReason;
  /** True when Smart Fallback had to re-show content allocated elsewhere. */
  reusedAllocation?: boolean;
  /**
   * HOME-02.04 — how an article-driven section should present its list.
   *
   * Carried in the resolved data rather than read from props in the view, so
   * the same `enumProp` reading governs the renderer, the Builder preview and
   * any test, and they cannot disagree about what a stored value means.
   */
  layout?: SectionLayout;
  /**
   * HOME-02.07 — where this section's "more from" link should point, and what
   * it should be called, given the content source actually configured.
   *
   * Rodeo 101 hardcoded `/competition/` while drawing from every category, so
   * the label named a section the articles were mostly not from. The resolver
   * knows which category (if any) was configured and what it is called, so it
   * supplies both rather than leaving the view to guess.
   */
  sourceLabel?: string;
  sourceHref?: string;
  /** Editorial hero: lead + secondary stories. */
  lead?: Article | null;
  secondary?: Article[];
  /**
   * SPEED-04A — stored derivatives for a Page Builder HERO IMAGE OVERRIDE.
   *
   * THE DEFECT THIS CLOSES, measured on the production homepage. The hero is
   * the reported LCP element, and when an operator overrides its picture from
   * the Media Library the rendered element was:
   *
   *     <img src="/api/media/2026/12/2b145686-….webp"
   *          loading="eager" fetchpriority="high">     <!-- no srcset, no sizes -->
   *
   * 132.6 KiB of 1600px-wide original delivered to a 390px phone, where the
   * stored `__md.webp` is 37.7 KiB of the same picture. React then hoists a
   * `<link rel="preload" as="image">` from that element, so the oversized
   * candidate was not merely downloaded — it was fetched FIRST, at high
   * priority, ahead of everything else on the page.
   *
   * WHY IT WAS MISSING. `EditorialHero` deliberately drops the lead article's
   * DAM `srcSet` when an override is in force — correctly, because the override
   * is a different picture. `mergeResponsive` then falls back to the static
   * manifest, which only covers committed `/assets/images/…` files. An override
   * is an `/api/media/…` URL, so neither source could answer and the element
   * shipped bare.
   *
   * `resolveResponsiveImage` exists for exactly this shape — a bare managed URL
   * with no Prisma relation behind it — and `lib/cms/directoryData.ts` already
   * resolves its own hero override through it. This is that same one line,
   * applied to the one surface that needed it most. Resolved HERE because the
   * resolver is `server-only` and the hero renders inside a client component.
   */
  heroOverride?: { srcSet?: string; width?: number; height?: number };
  disciplines?: Discipline[];
  quickAccessLinks?: QuickAccessLink[];
  hubs?: Awaited<ReturnType<typeof listPublicHubs>>;
  recurringEvents?: Awaited<ReturnType<typeof listPublicEvents>>;
}

export interface ResolvedHomeSlot {
  slot: SectionSlot;
  data: HomeSlotData;
}

/* ── re-export shared helpers for existing external consumers ───── */
export { numProp, idListProp, pickedThenAuto, createSelectionContext } from './slotUtils';

/**
 * The content source an administrator configured on a slot, as stored props.
 *
 * Read through the shared `slotProps` readers so the Builder's own description
 * of the slot and the query that fills it cannot interpret a stored value
 * differently.
 */
function configuredFilter(props: Record<string, unknown>): {
  categoryId: string;
  subcategoryId: string;
  articleTypes: string[];
} {
  return {
    categoryId: stringProp(props, 'categoryId'),
    subcategoryId: stringProp(props, 'subcategoryId'),
    articleTypes: idListProp(props, 'articleTypes'),
  };
}

/** What a resolved source can do, once its configuration has been checked. */
interface ResolvedSource {
  /** False when explicit configuration points at something that no longer exists. */
  ok: boolean;
  /** The filter to query with. Only meaningful when `ok`. */
  filter: ArticleSourceFilter;
  /** Whether any explicit narrowing is in force. */
  explicit: boolean;
  /** "More from X" label and destination for this source (HOME-02.07). */
  label?: string;
  href?: string;
}

/**
 * Resolve a slot's content source ONCE per slot.
 *
 * Two things happen here that used to happen inside the article query, once per
 * call: the category ladder (`resolveSectionCategoryResult`) and the
 * subcategory existence check. A category section could call
 * `getPublishedArticlesBySection` up to three times in a single resolve — the
 * unique pass, the Smart-Fallback borrow and the "is anything eligible at all?"
 * probe — and each one re-ran the ladder, which is up to five queries. Hoisting
 * it means the ladder runs once per slot however many passes follow.
 *
 * FAIL-SAFE, in both directions, exactly as FC-01 established for `categoryId`:
 * explicit configuration that resolves wins, and explicit configuration that
 * does NOT resolve empties the section and reports `invalid-source`. It never
 * falls back to a wider pool, because silently publishing unrelated articles
 * under a heading an editor narrowed on purpose is the worse failure.
 */
async function resolveSource(slot: SectionSlot): Promise<ResolvedSource> {
  const t = slot.sectionType;
  const cfg = configuredFilter(slot.props);
  const sectionKey = SECTION_CATEGORY[t];

  let categoryId: string | null = null;
  let label: string | undefined;
  let href: string | undefined;

  if (sectionKey) {
    // A category section always has a category: its own, by the legacy token,
    // unless the Builder stored a stable id.
    const ref = { categoryId: cfg.categoryId, token: PRIMARY_SECTIONS[sectionKey].categoryKey };
    const r = await resolveSectionCategoryResult(ref);
    if (!r.ok) return { ok: false, filter: {}, explicit: true };
    categoryId = r.category.id;
    label = PRIMARY_SECTIONS[sectionKey].name;
    href = PRIMARY_SECTIONS[sectionKey].path;
  } else if (cfg.categoryId) {
    // A generic feed (Rodeo 101) that an editor has pointed at one category.
    const r = await resolveSectionCategoryResult({ categoryId: cfg.categoryId });
    if (!r.ok) return { ok: false, filter: {}, explicit: true };
    categoryId = r.category.id;
    label = r.category.name;
    href = ROUTES.CATEGORY(categoryArchiveSlug(r.category.name));
  }

  let subcategoryId: string | null = null;
  if (cfg.subcategoryId) {
    const sub = await resolveSubcategoryRef(cfg.subcategoryId);
    if (!sub.ok) return { ok: false, filter: {}, explicit: true };
    /**
     * A subcategory belonging to a DIFFERENT category is a broken
     * configuration, not a narrower one. The composite foreign key in the
     * schema means no article can satisfy both, so the query would return
     * nothing and the section would report "no eligible content" — which is
     * true but useless. `invalid-source` tells the editor to reselect.
     */
    if (categoryId && sub.subcategory.categoryId !== categoryId) {
      return { ok: false, filter: {}, explicit: true };
    }
    subcategoryId = sub.subcategory.id;
    label = sub.subcategory.name;
    href = ROUTES.SUBCATEGORY(sub.subcategory.slug);
  }

  const filter: ArticleSourceFilter = { categoryId, subcategoryId, articleTypes: cfg.articleTypes };
  return { ok: true, filter, explicit: hasArticleSourceFilter(filter), label, href };
}

/**
 * Resolve data for every visible slot. Shared datasets (disciplines, hubs, quick links)
 * are fetched once and only when a slot that needs them is on the page.
 */
export async function resolveHomepageSlots(slots: SectionSlot[]): Promise<ResolvedHomeSlot[]> {
  // Stage 07 Task A: the ONE authoritative selection (lib/cms/slotSelection.ts).
  // Applied here so no content query is issued for a hidden slot and the
  // deduplication context claims articles in render order. `PageRenderer`
  // applies the same function as the final authority; it is idempotent.
  const visible = selectRenderableSlots(slots);
  const has = (type: string) => visible.some((s) => s.sectionType === type);

  const [disciplines, quickAccessLinks, hubs, recurringEvents] = await Promise.all([
    has('competition') ? getAllDisciplines() : Promise.resolve([] as Discipline[]),
    has('quick-access') ? getQuickAccessLinks() : Promise.resolve([] as QuickAccessLink[]),
    has('more-rodeo') ? listPublicHubs() : Promise.resolve([]),
    has('more-rodeo') ? listPublicEvents() : Promise.resolve([]),
  ]);

  /**
   * One selection context for the whole page (Stage 05 — fixes KD-01).
   *
   * Previously a one-way `shownInHero` array was passed to `latest-coverage`
   * alone and never extended, so the category sections and `learning` could not
   * deduplicate against the hero or against each other. The live homepage
   * rendered one article three times and five others twice.
   */
  const ctx = createSelectionContext();
  const out: ResolvedHomeSlot[] = [];

  /**
   * HOME-02.02 — THE EDITORIAL RESERVATION PASS.
   *
   * The problem it fixes is specific and was proved on the live site. Claims in
   * the selection context are first-come, and automatic fill excluded only what
   * had already been CLAIMED. So a feed resolving earlier — the hero, or
   * `latest-coverage` — could take an article that a later section had
   * explicitly pinned, and `pickedThenAuto` then dropped that pin as
   * "already shown". An editor's manual decision was overridden by an automatic
   * one, and nothing anywhere said so.
   *
   * The pass is bounded: ONE batched query for every pin on the page, before
   * any section resolves. It does not change what any section is allowed to
   * show; it only stops automatic fill from consuming what an editor has
   * explicitly asked for somewhere else.
   *
   * PRIORITY. Reservation follows the project's existing priority rule rather
   * than inventing one: the editorial hero first (Stage 05 already gave the
   * lead that privilege "regardless of where an admin has placed it"), then the
   * administrator's own configured section order. First reservation wins, which
   * is the same rule claiming already used, so the two cannot disagree.
   *
   * CONFLICTS are reported, never resolved silently. When the same article is
   * pinned in two sections the earlier section keeps it and the later one falls
   * through to automatic fill; the conflict is logged here and surfaced in the
   * Page Builder by `lib/cms/selectionDiagnostics.ts`, which runs the same rule
   * over the draft so the editor sees it before publishing.
   *
   * HIDDEN SLOTS RESERVE NOTHING: this iterates `visible`.
   */
  const heroSlot = visible.find((s) => s.sectionType === 'editorial-hero');
  const reservationOrder = orderPinSlots(visible);

  const allPinIds = [...new Set(reservationOrder.flatMap((s) => idListProp(s.props, 'featuredIds')))];
  // ONE query for the whole page's pins, whatever the slot count. Published-only,
  // so an unpublished or deleted reference simply is not here and cannot be
  // reserved — which is also what makes `isResolvable` below exact.
  const pinnedArticles = allPinIds.length > 0 ? await getPublishedArticlesByIds(allPinIds) : [];
  const pinnedById = new Map(pinnedArticles.map((a) => [a.id, a]));

  // The rule itself lives in `./articleSlots`, so the Page Builder's warning
  // panel and this resolver cannot reach different conclusions about the same
  // layout. See that module's header.
  const plan = planPinReservations(reservationOrder, (id) => pinnedById.has(id));
  for (const [slotId, ids] of plan.perSlot) ctx.reserve(slotId, ids);

  if (plan.unresolved.length > 0 || plan.conflicts.length > 0 || plan.ignored.length > 0) {
    log.warn('homepage layout contains article selections that cannot be honoured', {
      unresolved: plan.unresolved.map((p) => `${p.sectionType}#${p.slotId}: ${p.ids.join(',')}`),
      conflicts: plan.conflicts.map((c) => `${c.articleId} kept by ${c.keptBy}, also pinned by ${c.requestedBy}`),
      ignoredBeyondCount: plan.ignored.map((p) => `${p.sectionType}#${p.slotId}: ${p.ids.join(',')}`),
    });
  }

  /**
   * The hero resolves first and claims first, regardless of where an admin has
   * placed it. The lead story is the page's headline act: if it also qualifies
   * for a category feed, the hero keeps it and the feed moves on. Resolving it
   * ahead of the loop is what makes that priority deterministic.
   */
  let heroData: HomeSlotData | null = null;
  if (heroSlot) {
    const heroPins = idListProp(heroSlot.props, 'featuredIds')
      .map((id) => pinnedById.get(id))
      .filter((a): a is Article => Boolean(a));
    const pickedLead = heroPins[0];
    /**
     * HOME-02.02 — the hero's AUTOMATIC fallback now respects reservations.
     *
     * This is the path the live site is on: its three stored pins resolve to
     * nothing, so `getHeroArticle()` ran with no exclusions and took the newest
     * article on the site — which was also the article the Plan & Watch section
     * had been configured around. An unresolvable pin must not be able to
     * consume another section's reserved content as a side effect.
     */
    const lead = pickedLead ?? (await getHeroArticle(ctx.excludedFor(heroSlot.id)));
    const secondaryCount = numProp(heroSlot.props, 'secondaryCount', 2, 0, 4);

    /**
     * THE ADMINISTRATOR'S CHOSEN SECONDARY STORIES, in the order they pinned.
     *
     * The hero used to read `featuredIds[0]` and throw the rest away, so the
     * secondary row was always "whatever the query returned" and no amount of
     * picking in the Page Builder could change it. Pins 2..n are now the
     * secondary cards, which makes the hero behave like every other article
     * block on the site: pinned first, in order, and the remaining slots fill
     * automatically.
     *
     * Filtered against the lead so pinning the same article twice — or pinning
     * as a secondary the story that automatic selection then chose as the lead
     * — cannot print it in both places.
     */
    const pickedSecondary = heroPins
      .slice(1)
      .filter((a) => a.id !== lead?.id)
      .slice(0, secondaryCount);

    const secondary = [...pickedSecondary];

    /**
     * Only the REMAINING slots are filled automatically, and the chosen ones
     * are excluded from that fill so it cannot duplicate them.
     */
    const stillNeeded = secondaryCount - secondary.length;
    if (stillNeeded > 0) {
      const taken = [
        ...ctx.excludedFor(heroSlot.id), lead?.id, ...secondary.map((a) => a.id),
      ].filter(Boolean) as string[];
      const auto = await getSecondaryHeroStories(stillNeeded, lead?.id, taken);
      secondary.push(...auto.filter((a) => !secondary.some((s) => s.id === a.id)));
    }
    if (secondary.length < secondaryCount) {
      const more = await getLatestArticles(
        secondaryCount - secondary.length,
        [...ctx.excludedFor(heroSlot.id), lead?.id, ...secondary.map((a) => a.id)].filter(Boolean) as string[],
      );
      secondary.push(...more);
    }
    // Guard against the hero itself repeating its lead among the secondaries.
    const uniqueSecondary = secondary.filter((a) => a.id !== lead?.id);
    ctx.claim([lead?.id, ...uniqueSecondary.map((a) => a.id)]);

    /**
     * SPEED-04A — the override's own derivatives. See `heroOverride` above.
     *
     * One batched, `cache`-memoised lookup, and ONLY when an override is
     * actually configured: a homepage using the lead article's own hero adds no
     * query at all. A hand-typed or external URL resolves to nothing and the
     * hero renders exactly as it does today.
     */
    const overrideUrl = stringProp(heroSlot.props, 'heroImageUrl');
    const heroOverride = overrideUrl ? await resolveResponsiveImage(overrideUrl) : undefined;

    heroData = { lead, secondary: uniqueSecondary, heroOverride };
  }

  /**
   * Stage 06 (UI-02) — slots RESOLVE by specificity, and RENDER in the admin's
   * order. Those are two different orders, and conflating them starved the
   * category sections.
   *
   * Claims are first-come (see `createSelectionContext`), and the loop used to
   * claim in page order. `latest-coverage` sits above the category sections on
   * the homepage and draws from EVERY category, so it took the newest articles
   * site-wide and the category sections below it resolved against whatever
   * happened to be left. A section whose articles were simply the most recent
   * ones on the site could be emptied by a generic feed that had no particular
   * need for them.
   *
   * Specificity order fixes that without weakening deduplication:
   *   1. the editorial hero (resolved above — the lead is the page's headline
   *      act and keeps that privilege wherever an admin places it),
   *   2. category-scoped sections, which can ONLY be filled from their own
   *      category,
   *   3. generic feeds (`latest-coverage`, `learning`), which can be filled
   *      from anything and so should take what is left, not take first.
   *
   * Nothing about relevance, limits, manual picks or ordering changes, and no
   * article can still appear twice. `out` is rebuilt in `visible` order below,
   * so the rendered page is exactly the layout the admin configured.
   *
   * HOME-02.02 adds the reservation pass ABOVE this, which is what makes the
   * ordering safe for manual picks: specificity still decides who fills first,
   * but it can no longer decide who keeps an article an editor pinned.
   */
  /**
   * Stage 09 (PERF) — drop the article BODY before it crosses into the client.
   *
   * MEASURED: the homepage HTML was 238 KB, of which 165 KB (69%) was React's
   * serialized flight payload, and inside it sat the full `structuredBody` and
   * `content` prose of all 16 articles — complete articles shipped to the
   * browser so that cards could show a title, a deck and a thumbnail.
   *
   * `components/blocks/registry.tsx` is a CLIENT component, so everything in
   * `HomeSlotData` is serialized across that boundary. No card reads the body
   * (verified across every section component), so emptying those two arrays
   * here removes the payload without changing a single rendered pixel or any
   * component's props.
   *
   * It is applied at this ONE choke point, immediately before the data is
   * handed over, so no caller has to remember to do it. Article DETAIL pages
   * are unaffected: they render the body from their own query, not from here.
   */
  const CARD_SAFE = toCardArticle;
  const cardSafe = (list: Article[] | undefined) => (list ? toCardArticles(list) : list);

  /**
   * Slots that opt back in to a BOUNDED opening of the body.
   *
   * `latest-coverage` asked for it first: its featured card is stretched to the
   * height of the card column beside it, and that height is editorial — it
   * follows however many articles the Builder selected. `deck` and `excerpt`
   * together run about five lines, several short of a five-card column, and the
   * remainder showed as a blank band under the byline. No clamp can close it: a
   * clamp limits text, it cannot produce any.
   *
   * So these slots keep `CARD_LEAD_MAX_CHARS` of running text and nothing more.
   * The ceiling is what preserves the fix above: the body that mattered was the
   * UNBOUNDED one — sixteen complete articles, 165 KB of flight payload — and a
   * bounded opening costs single-digit kilobytes against it. `structuredBody`
   * stays stripped here as everywhere; it is the larger field and nothing on a
   * card reads it.
   *
   * HOME-02.04 adds `plan-and-watch`, and only because it now renders the SAME
   * featured card through the same shared component: it inherits the identical
   * blank-band geometry, so it needs the identical remedy. It is added by slot
   * type rather than by layout mode because the cost is bounded either way and
   * a per-mode rule would mean the payload changed shape when an editor
   * toggled a select — harder to reason about than a constant.
   *
   * Every other slot is untouched and still ships no body at all. The lead is
   * applied to the whole list rather than only the first article because the
   * block's category tabs re-pick the featured story on the client, so any of
   * them can become the card that needs the text.
   */
  const SLOTS_WITH_BODY_LEAD: ReadonlySet<SectionSlot['sectionType']> = new Set([
    'latest-coverage',
    'plan-and-watch',
  ]);
  const cardSafeForSlot = (slot: SectionSlot, list: Article[] | undefined) => {
    if (!list) return list;
    return SLOTS_WITH_BODY_LEAD.has(slot.sectionType) ? toCardArticlesWithLead(list) : toCardArticles(list);
  };

  const resolved = new Map<SectionSlot, HomeSlotData>();

  const resolveArticleSlot = async (slot: SectionSlot): Promise<void> => {
    const t = slot.sectionType;
    const count = numProp(slot.props, 'articleCount', DEFAULT_COUNTS[t] ?? 4, 0, MAX_SECTION_ARTICLES);
    const data: HomeSlotData = {};
    data.layout = enumProp(slot.props, 'layout', SECTION_LAYOUTS, 'grid');

    if (t === 'latest-coverage') {
      data.articles = await pickedThenAuto(
        slot.props, count, (need, ex) => getLatestArticles(need, ex), ctx, slot.id, pinnedArticles,
      );
      resolved.set(slot, data);
      return;
    }

    /**
     * Everything else article-driven — the three category sections and
     * `learning` — now shares ONE path.
     *
     * They were two separate branches: a category branch with a selection
     * policy, a fallback and honest empty reasons, and a one-line `learning`
     * branch with none of those. That asymmetry is most of HOME-01's findings
     * H05, H06 and H08, and keeping two branches is what let it drift in the
     * first place. The source is what differs between them, and
     * `resolveSource` is where that difference now lives.
     */
    const src = await resolveSource(slot);
    data.sourceLabel = src.label;
    data.sourceHref = src.href;

    if (!src.ok) {
      data.articles = [];
      data.emptyReason = 'invalid-source';
      resolved.set(slot, data);
      return;
    }

    /**
     * `learning` with no explicit filter keeps its historical source: the
     * site-wide evergreen article types. That is what makes the new controls
     * safe to add to a live layout — an untouched Rodeo 101 block behaves
     * exactly as it did, and the global `ArticleType.evergreen` flags are
     * neither read differently nor changed.
     */
    const useEvergreen = t === 'learning' && !src.explicit;
    const fetchEligible = (need: number, ex: string[]) =>
      useEvergreen ? getEvergreenArticles(need, ex) : getPublishedArticlesByFilter(src.filter, { limit: need, excludeIds: ex });

    /**
     * HOME-03.03 — hand-picked articles are held to the SAME content source as
     * automatic fill.
     *
     * `useEvergreen` is the one case with no filter to check against: Rodeo 101
     * left on automatic draws from the site-wide evergreen types, and the
     * article-type registry is not expressible as a per-slot filter. There,
     * every published pin stays eligible — the pre-existing behaviour.
     */
    const pinGate = src.explicit && !useEvergreen
      ? (a: Article) => matchesSource(a, src.filter)
      : undefined;

    const policy = enumProp(slot.props, 'selectionPolicy', SELECTION_POLICIES, 'strict');

    if (policy === 'independent') {
      /**
       * Section Independent — resolve from this section's own eligible
       * articles, ignoring what other sections took, and DO NOT claim. Not
       * claiming is the point: a section that permits cross-section reuse has
       * no business starving the sections after it. Within-section
       * deduplication is still mandatory, and `pickedThenAuto` enforces it
       * even with no context.
       */
      data.articles = await pickedThenAuto(slot.props, count, fetchEligible, undefined, undefined, pinnedArticles, pinGate);
    } else {
      const unique = await pickedThenAuto(slot.props, count, fetchEligible, ctx, slot.id, pinnedArticles, pinGate);
      data.articles = unique;

      if (policy === 'smart-fallback' && unique.length === 0) {
        /**
         * Smart Fallback — unique content first, reuse only to avoid a
         * MISLEADING empty state.
         *
         * This runs only when the unique pass returned nothing at all, which
         * is the starvation case: on the live homepage the editorial hero's
         * lead plus two secondaries were all three eligible Events & Shopping
         * articles, so the section below rendered "no articles published yet"
         * while three published articles sat on the same page.
         *
         * It borrows the minimum — `fallbackMinimum`, default 1 — never more
         * than the configured count, never from outside this section's own
         * configured source, and never the same article twice. The borrowed
         * articles are deliberately NOT claimed: they already belong to the
         * slot that took them first, and claiming again would move the
         * starvation to the next section rather than remove it.
         */
        const want = Math.min(numProp(slot.props, 'fallbackMinimum', 1, 1, 4), count);
        if (want > 0) {
          const borrowed = await fetchEligible(want, []);
          const seen = new Set<string>();
          data.articles = borrowed.filter((a) => !seen.has(a.id) && seen.add(a.id)).slice(0, want);
          data.reusedAllocation = data.articles.length > 0;
        }
      }
    }

    /**
     * R-02 §6.5 / FC-01 / HOME-02.08 — tell the section WHY it is empty, so it
     * cannot claim "nothing published" when the truth is "all of it is
     * elsewhere", and so a broken configuration is never mistaken for an empty
     * category.
     *
     * `learning` is included now, with one deliberate restriction: it reports a
     * reason only when an editor has actually configured it (explicit filters
     * or pins). Left on automatic it keeps hiding itself when the evergreen
     * pool runs dry, which is the current public behaviour of an optional
     * module and not something to change as a side effect.
     */
    if ((data.articles?.length ?? 0) === 0) {
      const diagnosable = t !== 'learning' || src.explicit || idListProp(slot.props, 'featuredIds').length > 0;
      if (diagnosable) {
        if (count === 0) data.emptyReason = 'limited-by-configuration';
        else {
          const anyEligible = await fetchEligible(1, []);
          if (anyEligible.length === 0) data.emptyReason = 'no-eligible-content';
          else if (idListProp(slot.props, 'featuredIds').length > 0 && !src.explicit) data.emptyReason = 'selection-unavailable';
          else data.emptyReason = 'allocated-elsewhere';
        }
      }
    }
    resolved.set(slot, data);
  };

  const isCategorySlot = (s: SectionSlot) => Boolean(SECTION_CATEGORY[s.sectionType]);
  const isGenericFeed = (s: SectionSlot) => s.sectionType === 'latest-coverage' || s.sectionType === 'learning';

  // Pass 1 — the narrow feeds claim before the broad ones. Sequential, because
  // each claim must be visible to the next slot's exclude list.
  for (const slot of visible.filter(isCategorySlot)) await resolveArticleSlot(slot);
  // Pass 2 — generic feeds fill from whatever remains.
  for (const slot of visible.filter(isGenericFeed)) await resolveArticleSlot(slot);

  for (const slot of visible) {
    const t = slot.sectionType;
    let data: HomeSlotData = resolved.get(slot) ?? {};

    if (t === 'editorial-hero') data = heroData ?? {};
    else if (t === 'competition') data.disciplines = disciplines;
    else if (t === 'quick-access') data.quickAccessLinks = quickAccessLinks;
    else if (t === 'more-rodeo') { data.hubs = hubs; data.recurringEvents = recurringEvents; }

    // Everything below this line is serialized into the client payload.
    out.push({
      slot,
      data: {
        ...data,
        ...(data.articles ? { articles: cardSafeForSlot(slot, data.articles) } : {}),
        ...(data.lead ? { lead: CARD_SAFE(data.lead) } : {}),
        ...(data.secondary ? { secondary: cardSafe(data.secondary) } : {}),
      },
    });
  }
  return out;
}
