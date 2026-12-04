/**
 * Stage 03 — fixtures and the exemption register for the registry contract test.
 *
 * The contract test derives its coverage from the live registry, so this module
 * supplies only (a) the minimum data each block needs to render non-null, and
 * (b) the explicit, reasoned register of properties that cannot be proven by a
 * component-level sentinel.
 *
 * The register is deliberately rigid in BOTH directions: an unregistered
 * exemption fails the test, and a registered exemption that is no longer needed
 * also fails it. Exemptions therefore cannot silently expand, and cannot linger
 * after the underlying defect is fixed.
 */

import type { Article, Discipline } from '../../types';

/* ── Sentinels ──────────────────────────────────────────────────────── */

export const SENTINEL = 'ZzStage03Sentinel';
export const SENTINEL_URL = '/zz-stage03-sentinel-url-';
export const SENTINEL_IMG = '/zz-stage03-sentinel-image.jpg';

/**
 * The value to write for a given prop type, and what to look for in the HTML.
 *
 * URL sentinels carry no trailing slash: `next/link` normalises one away, so
 * `/x/` is emitted as `href="/x"`. Verified while building this suite.
 */
export function sentinelFor(propType: string, key: string): { value: string; expect: string } {
  if (propType === 'url') return { value: `${SENTINEL_URL}${key}`, expect: `${SENTINEL_URL}${key}` };
  if (propType === 'image') return { value: `${SENTINEL_IMG}?k=${key}`, expect: `${SENTINEL_IMG}` };
  return { value: `${SENTINEL}_${key}`, expect: `${SENTINEL}_${key}` };
}

/**
 * `select` props render as a class or inline style rather than as text, so each
 * needs the option to set and the resulting output fragment to look for.
 */
export const SELECT_EXPECTATIONS: Record<string, Record<string, { value: string; expect: string }>> = {
  'rich-text-block': { alignment: { value: 'right', expect: 'text-align:right' } },
  'image-text-block': { imagePosition: { value: 'right', expect: 'flex-row-reverse' } },
  // 'light' is the only option producing bg-stone-100; the gold accent #D4A757
  // already appears in the default render's CTA button, so it cannot discriminate.
  'cta-banner': { bgColor: { value: 'light', expect: 'bg-stone-100' } },
  /*
    MON-02 — the hero's six presentation selects. Each fragment is chosen to be
    ABSENT from the default render, which is what makes the `without` half of
    the sentinel contract meaningful:
      - the content stack is a `flex flex-col`, so `flex-col justify-center` can
        only come from `contentAlign`. A bare `justify-center` would NOT do:
        `CtaButton`'s own base class contains it, so the fragment would be
        present in the default render and the `without` half would be vacuous;
      - the action row is the only `gap-3` flex row, so `gap-3 justify-end`
        identifies `ctaAlign` and nothing else;
      - `grid-cols-1 gap-4` is the stacked layout; the two-column default emits
        `grid-cols-1 sm:grid-cols-2 gap-4`, which does not contain it;
      - `p-3 sm:p-3.5` is compact; normal is `p-4 sm:p-5`;
      - `bg-transparent` is the outline surface; the default is frosted charcoal;
      - `border-t-2` is the top accent; the default is `border-l-2`.
  */
  'editorial-hero': {
    contentAlign: { value: 'center', expect: 'flex-col justify-center' },
    infoPanelLayout: { value: 'stacked', expect: 'grid-cols-1 gap-4' },
    infoPanelSpacing: { value: 'compact', expect: 'p-3 sm:p-3.5' },
    infoPanelSurface: { value: 'outline', expect: 'bg-transparent' },
    infoPanelAccent: { value: 'left', expect: 'border-l-2' },
    /* MON-05 — crimson reaches the DOM as the panel's accent custom property. */
    infoPanelAccentColor: { value: 'crimson', expect: '#B3122B' },
    ctaAlign: { value: 'right', expect: 'gap-3 justify-end' },
    /* MON-06 — the wide row's icon is drawn from the closed catalogue. */
    infoRowIcon: { value: 'ticket', expect: 'M3 7a2 2 0 0 1 2-2h14' },
  },
};

/**
 * MON-02 — expectations for the two ARRAY-valued property types.
 *
 * WHY THEY CANNOT USE `sentinelFor`. That helper writes a STRING and looks for
 * it in the output. `infoItems` and `ctaList` hold objects, and the readers in
 * `lib/cms/heroPanel.ts` correctly discard a string — so the text sentinel
 * would assert that a working control does nothing.
 *
 * Each entry therefore supplies the real value to write and the fragment it
 * must produce. There is NO exemption fallback, for the reason the boolean
 * register gives: an array property governs markup, so a missing entry is an
 * unproven control and the contract fails rather than quietly exempting it.
 */
export const ARRAY_EXPECTATIONS: Record<string, Record<string, { value: unknown; expect: string }>> = {
  'editorial-hero': {
    infoItems: {
      value: [{ label: `${SENTINEL}_infoItems`, value: 'fixture value' }],
      expect: `${SENTINEL}_infoItems`,
    },
    heroActions: {
      value: [{ label: 'Sentinel action', href: `${SENTINEL_URL}heroActions` }],
      expect: `${SENTINEL_URL}heroActions`,
    },
  },
};

/**
 * FIX-02 — expectations for a DEFAULT-ON boolean property.
 *
 * WHY THESE CANNOT USE A SENTINEL. The sentinel contract is "set the property,
 * find the value in the output". A boolean has no value to find: it decides
 * whether a fragment of markup exists. And every boolean FIX-02 added defaults
 * to ON — the filter strip and the archive link have always rendered — so the
 * property's observable effect is markup DISAPPEARING when it is set to false.
 * Asserting `toContain(sentinel)` against that is unsatisfiable, which is how
 * `sentinelFor`'s text fallback silently became the wrong test for a type the
 * registry had never had before.
 *
 * So the assertion is inverted, and in being inverted it proves MORE than the
 * sentinel form does: the fragment must be present when the property is unset
 * (the default is genuinely on, for every layout stored before FIX-02) and
 * absent when it is false (the control genuinely reaches the renderer). A
 * control that did nothing fails the second half; a control that changed the
 * default fails the first.
 *
 * `fragment` must be unique to the markup the property governs. A fragment that
 * also appears elsewhere in the block would pass the presence half on unrelated
 * output, which is the failure mode the `without` check in the select contract
 * exists to prevent.
 */
/**
 * MON-02 added `defaultsOn`.
 *
 * Every FIX-02 boolean defaulted to ON, so the register could assume it. MON-02
 * introduces `infoPanelEnabled`, which defaults to OFF — the new panel must be
 * invisible on every layout stored before it. Asserting the default-on contract
 * against it would demand that an untouched homepage suddenly show a panel.
 *
 * So the direction is declared rather than assumed, and both directions prove
 * the same two things: that the registry's default is what the renderer
 * actually does for a layout stored without the key, and that setting the
 * property reaches the renderer. `defaultsOn` is optional and defaults to
 * `true`, so every pre-MON-02 entry means exactly what it meant.
 */
export const BOOLEAN_EXPECTATIONS: Record<string, Record<string, { fragment: string; defaultsOn?: boolean }>> = {
  // The category tab strip; `scrollbar-none` appears on no other element here.
  'latest-coverage': { showFilters: { fragment: 'scrollbar-none' } },
  // The classification filter row, identified by its own hint text.
  competition: { showFilters: { fragment: 'Click any discipline for rules' } },
  // `HomeArticleFeed`'s archive link, named after each section.
  'plan-and-watch': { showFooterLink: { fragment: 'More from NFR Plan' } },
  entertainment: { showFooterLink: { fragment: 'More from NFR Entertainment' } },
  'events-shopping': { showFooterLink: { fragment: 'More from NFR Events' } },
  'editorial-hero': {
    /*
      MON-02 — the information panel, which defaults OFF. The `data-*` hook is
      on the panel plate and on nothing else in the hero.
    */
    infoPanelEnabled: { fragment: 'data-hero-info-panel', defaultsOn: false },
    // The existing lead-article anchor. Unique: the kicker is configurable and
    // the secondary cards use "Read →".
    showReadMore: { fragment: 'Read Full Article' },
    // The lead article's author. The fixture's secondary cards carry authors 2
    // and 3, so author 1 appears only in the byline this property governs.
    showAuthor: { fragment: 'Fixture Author 1' },
    /* MON-06 — the wide row, which defaults ON so stored rows keep showing. */
    infoRowEnabled: { fragment: 'fixture venue row' },
  },
};

/* ── Minimal entity fixtures ────────────────────────────────────────── */

export function makeArticle(i = 1, overrides: Partial<Article> = {}): Article {
  return {
    id: `fx-article-${i}`,
    slug: `fx-article-${i}`,
    title: `Fixture Article ${i}`,
    deck: `Fixture deck ${i}`,
    content: [`Fixture body ${i}`],
    category: 'competition',
    readTime: '4 min read',
    author: { id: `fx-author-${i}`, name: `Fixture Author ${i}`, slug: `fx-author-${i}`, bio: '', role: 'Staff' },
    publishedAt: '2026-01-0'.concat(String(i)).concat('T00:00:00.000Z'),
    heroImage: `/fx-hero-${i}.jpg`,
    imageCredit: `Fixture credit ${i}`,
    ...overrides,
  } as unknown as Article;
}

export function makeDiscipline(i = 1): Discipline {
  return {
    id: `fx-discipline-${i}`,
    name: `Fixture Discipline ${i}`,
    shortName: `FD${i}`,
    slug: `fx-discipline-${i}`,
    category: 'Roughstock',
    tagline: `Fixture tagline ${i}`,
    summary: `Fixture summary ${i}`,
    scoringBreakdown: [],
    rulesHighlights: [],
    stockProfile: '',
  } as unknown as Discipline;
}

const ARTICLES = [makeArticle(1), makeArticle(2), makeArticle(3)];
const DISCIPLINES = [makeDiscipline(1), makeDiscipline(2)];
const SECTION_META = { name: 'Fixture Section', tagline: 'Fixture tagline', description: 'Fixture description', path: '/fixture/' };

/* ── Per-block render fixtures ──────────────────────────────────────── */

export interface BlockFixture {
  /** Resolver-supplied data the block needs in order to render non-null. */
  data: Record<string, unknown>;
  /**
   * Props that must always be present. Two reasons they are needed:
   *   1. The block short-circuits to null without them (stats-banner, faq-block).
   *   2. The property under test has an UNDECLARED CONDITIONAL DEPENDENCY — it
   *      only takes effect when a partner prop is also set. Verified cases:
   *        - `heroImageAlt` is used only when `heroImageUrl` is set
   *          (components/sections/EditorialHero.tsx:27).
   *        - `ctaUrl` becomes an href only when `ctaText` is non-empty
   *          (e.g. components/sections/PlanAndWatchSection.tsx:23-24).
   *      These props ARE consumed, so they are not exempt — but the Builder
   *      presents them as independent fields, so an admin who sets only one sees
   *      no change. Recorded as a Stage 04 UX item, not a rendering defect.
   */
  baseProps?: Record<string, unknown>;
}

/** stat1-4 Label/Value, so any single one can be overridden with a sentinel. */
const STATS_BASE = Object.fromEntries(
  [1, 2, 3, 4].flatMap((n) => [[`stat${n}Label`, `base label ${n}`], [`stat${n}Value`, `base value ${n}`]]),
);

/** q1-5 / a1-5, so any single one can be overridden with a sentinel. */
const FAQ_BASE = Object.fromEntries(
  [1, 2, 3, 4, 5].flatMap((n) => [[`q${n}`, `base question ${n}`], [`a${n}`, `base answer ${n}`]]),
);

/** Section blocks gate their CTA href on ctaText being present. */
const SECTION_CTA_BASE = { ctaText: 'base cta text' };

export const BLOCK_FIXTURES: Record<string, BlockFixture> = {
  'editorial-hero': {
    data: { lead: ARTICLES[0], secondary: [ARTICLES[1], ARTICLES[2]] },
    /*
      heroImageAlt is only consumed when heroImageUrl is set.

      MON-02 — the panel's own properties are consumed only while the panel is
      ON and has content, so the base render switches it on and gives it one
      item, one venue row and one button. Each per-property case then overrides
      exactly one of those, which is what makes its `without` half meaningful.

      The `toggle` branch DELETES the key under test from this base, so
      `infoPanelEnabled`'s own default-off contract is still tested against a
      genuinely unset property.
    */
    baseProps: {
      heroImageUrl: '/fx-base-hero.jpg',
      infoPanelEnabled: true,
      infoItems: [{ label: 'fixture label', value: 'fixture value' }],
      infoRowValue: 'fixture venue row',
      heroActions: [{ label: 'fixture action', href: '/fx-action/' }],
    },
  },
  'latest-coverage': { data: { articles: ARTICLES }, baseProps: SECTION_CTA_BASE },
  'quick-access': {
    data: { quickAccessLinks: [{ id: 'fx-qa-1', label: 'Fixture Link', description: 'Fixture link description', url: '/fx/' }] },
  },
  'competition': { data: { disciplines: DISCIPLINES } },
  'plan-and-watch': { data: { articles: ARTICLES }, baseProps: SECTION_CTA_BASE },
  'entertainment': { data: { articles: ARTICLES }, baseProps: SECTION_CTA_BASE },
  'events-shopping': { data: { articles: ARTICLES }, baseProps: SECTION_CTA_BASE },
  'learning': { data: { articles: ARTICLES }, baseProps: SECTION_CTA_BASE },
  'more-rodeo': {
    data: {
      hubs: [{ id: 'fx-hub-1', title: 'Fixture Hub', slug: 'fx-hub-1', summary: 'Fixture hub summary' }],
      recurringEvents: [{ id: 'fx-event-1', name: 'Fixture Event', slug: 'fx-event-1', summary: 'Fixture event summary' }],
    },
  },

  'rich-text-block': { data: {}, baseProps: { title: 'base', body: 'base body' } },
  'image-text-block': { data: {}, baseProps: { imageUrl: '/fx-base.jpg', ctaText: 'base cta', ctaUrl: '/fx-base/' } },
  // StatsBanner filters out any label/value pair that is incomplete, so every
  // pair is seeded and the prop under test overrides one half of its own pair.
  'stats-banner': { data: {}, baseProps: STATS_BASE },
  'cta-banner': { data: {}, baseProps: { ctaText: 'base cta', ctaUrl: '/fx-base/' } },
  // FaqBlock filters out incomplete q/a pairs; same approach as stats-banner.
  'faq-block': { data: {}, baseProps: FAQ_BASE },
  'newsletter-signup': { data: {} },

  'landing-hero': { data: { sectionMeta: SECTION_META, totalArticleCount: 3 } },
  'landing-featured': { data: { featuredStory: ARTICLES[0] } },
  'landing-grid': { data: { secondaryStories: ARTICLES, sectionKey: 'fx-section', sectionMeta: SECTION_META } },
  'landing-empty': { data: { sectionMeta: SECTION_META, totalArticleCount: 0 } },
  'landing-competition-disciplines': { data: { disciplines: DISCIPLINES } },

  'detail-related': { data: { relatedArticles: ARTICLES } },
  'detail-cta': { data: { ctaText: 'Fixture detail CTA', ctaUrl: '/fx-detail/' } },
  'directory-cta': { data: { ctaText: 'Fixture directory CTA', ctaUrl: '/fx-directory/' } },

  /**
   * Stage 07 Task F — the directory hero and listing gained renderers, so the
   * registry contract now covers them and they need fixtures.
   *
   * `DirectoryHeroBlock` returns null without a `heroTitle`, because the
   * resolver is what supplies the route's default heading when the operator has
   * left the field empty — a directory must never be headed by a blank <h1>.
   * The fixture therefore seeds one.
   */
  'directory-hero': {
    data: {
      heroTitle: 'Fixture directory heading',
      heroDescription: 'Fixture directory description',
      heroImageUrl: '/fx-directory-hero.jpg',
    },
  },
  /**
   * `directory-grid` renders the listing from route-supplied data, never from
   * slot props. Its one editable prop (`columns`) is a `number`, which the
   * contract treats as resolver-level — so its effect is proven behaviourally
   * in tests/stage07-directory-template.test.ts, which asserts the rendered
   * grid class actually changes with the stored value.
   */
  'directory-grid': {
    data: {
      items: [{ slug: 'fx-1', href: '/fx-1/', title: 'Fixture entry' }],
      total: 1,
      page: 1,
      totalPages: 1,
      entityLabel: 'entry',
      entityLabelPlural: 'entries',
    },
  },
};

/* ── Exemption register ─────────────────────────────────────────────── */

export type ExemptionReason =
  /** The declared block type has no entry in `blockRegistry`, so nothing can render it. */
  | 'NO_RENDERER'
  /** A renderer exists but the property reaches no output. A real defect. */
  | 'INERT'
  /** Consumed by a resolver rather than the component; proven by the causation suite. */
  | 'VIA_RESOLVER'
  /**
   * Correctly has no renderer (Stage 04 Task E). Some registry entries are
   * controls rather than blocks — e.g. `landing-stat-pills` is a visibility
   * toggle the resolver reads and then skips. Separated from NO_RENDERER so a
   * deliberate design choice is not counted as an unrendered defect.
   */
  | 'BY_DESIGN'
  /**
   * The block was retired by an owner decision (Stage 05 D-11). Its definition
   * is kept so a previously stored layout stays valid and editable, but it has
   * no renderer and is absent from the block library — so its properties
   * cannot and should not reach output.
   */
  | 'RETIRED';

export interface Exemption {
  reason: ExemptionReason;
  /** Why this cannot be proven at component level, and where it is proven instead. */
  note: string;
  /** Stage that is expected to remove this exemption, where one is scheduled. */
  resolvedBy?: string;
}

/** key format: `<blockType>.<propKey>`; a bare `<blockType>` covers a type with no props. */
export const EXEMPTIONS: Record<string, Exemption> = {

  // ── Stage 06-R: resolver-level category identity (R-01) ──
  'plan-and-watch.categoryId': { reason: 'BY_DESIGN', note: 'Stage 06-R (R-01). A STABLE category reference, not rendered copy: it names which managed Category the section draws from, so `resolveSectionCategory` can survive an admin renaming the category display name or changing its archive slug. It reaches output only by changing WHICH articles are selected, so a sentinel string cannot appear in the HTML — an unknown id resolves to no category and the section correctly renders its empty state. Behaviour is covered by tests/stage06r-allocation-policy.test.ts instead.' },
  'entertainment.categoryId': { reason: 'BY_DESIGN', note: 'Stage 06-R (R-01). A STABLE category reference, not rendered copy: it names which managed Category the section draws from, so `resolveSectionCategory` can survive an admin renaming the category display name or changing its archive slug. It reaches output only by changing WHICH articles are selected, so a sentinel string cannot appear in the HTML — an unknown id resolves to no category and the section correctly renders its empty state. Behaviour is covered by tests/stage06r-allocation-policy.test.ts instead.' },
  'events-shopping.categoryId': { reason: 'BY_DESIGN', note: 'Stage 06-R (R-01). A STABLE category reference, not rendered copy: it names which managed Category the section draws from, so `resolveSectionCategory` can survive an admin renaming the category display name or changing its archive slug. It reaches output only by changing WHICH articles are selected, so a sentinel string cannot appear in the HTML — an unknown id resolves to no category and the section correctly renders its empty state. Behaviour is covered by tests/stage06r-allocation-policy.test.ts instead.' },

  /**
   * ── HOME-02.05 / HOME-02.06: resolver-level content-source filters ──
   *
   * The same category of property as the three `categoryId` entries above, and
   * exempt for the same reason: each one changes WHICH articles the resolver
   * selects and never produces a rendered string, so no component-level
   * sentinel can appear in the HTML. Setting one to a nonsense value is
   * correctly indistinguishable, at component level, from a section whose
   * query matched nothing.
   *
   * Their behaviour is proven where it actually happens — against a real
   * database, through `resolveHomepageSlots` — in
   * tests/home02-editorial-selection.test.ts.
   */
  'plan-and-watch.subcategoryId': { reason: 'BY_DESIGN', note: 'HOME-02.05. A stable managed Subcategory reference that narrows the automatic fill (e.g. to NFR TV & Streaming for a streaming shelf). It reaches output only by changing which articles are selected; a subcategory that no longer resolves empties the section and reports `invalid-source` rather than widening back to the whole category. Proven in tests/home02-editorial-selection.test.ts.' },
  'plan-and-watch.articleTypes': { reason: 'BY_DESIGN', note: 'HOME-02.05. Managed ArticleType values that narrow the automatic fill (e.g. How to Watch). Stored as a comma-joined list and read by `idListProp`, the resolvers\u2019 own reader. It changes which articles are selected and renders no string of its own; an empty selection deliberately means "do not narrow by type". Proven in tests/home02-editorial-selection.test.ts.' },
  'learning.categoryId': { reason: 'BY_DESIGN', note: 'HOME-02.06. Rodeo 101 previously had NO content control at all — it took whatever the global ArticleType.evergreen flag marked, which is why streaming and performance-times articles appeared under a heading about rules and history. This is a stable managed Category reference that restricts it. Empty preserves the historical evergreen behaviour exactly. Proven in tests/home02-editorial-selection.test.ts.' },
  'learning.subcategoryId': { reason: 'BY_DESIGN', note: 'HOME-02.06. As learning.categoryId, one level narrower. Resolver-level: it selects articles rather than rendering text, and a deleted subcategory empties the section with `invalid-source` instead of silently widening. Proven in tests/home02-editorial-selection.test.ts.' },
  'learning.articleTypes': { reason: 'BY_DESIGN', note: 'HOME-02.06. The educational article types this module should show (e.g. Rules & Format, History, Records & Past Winners), chosen per section instead of by changing the site-wide ArticleType.evergreen flags that the article editor and the structured-data path also read. None selected keeps the evergreen source, so a stored layout is unaffected. Proven in tests/home02-editorial-selection.test.ts.' },
  /**
   * HOME-02.04: the layout switch. A `select`, so it is already exempt by
   * prop type, and registered anyway because its exemption has a different
   * cause from the other selects and is worth stating: it changes the
   * ARRANGEMENT of the cards, not any string in them, so a sentinel value
   * cannot appear in the HTML. What it does IS asserted structurally — the
   * featured/sidebar column spans and the featured article\u2019s absence from the
   * sidebar — in tests/home02-featured-sidebar.test.ts.
   */
  'plan-and-watch.layout': { reason: 'BY_DESIGN', note: 'HOME-02.04. Selects the presentation (equal card grid, or featured article plus related sidebar). It changes the arrangement of the cards rather than any rendered string, so a component-level sentinel cannot appear in the HTML. Asserted structurally in tests/home02-featured-sidebar.test.ts, including that `grid` remains the behaviour for a layout that stores no value.' },

  // ── NO_RENDERER: 6 declared types absent from blockRegistry ──
  // ── RETIRED: newsletter-signup, owner decision D-11 (Stage 05) ──
  'newsletter-signup': { reason: 'RETIRED', note: 'Retired by owner decision D-11. The block rendered a styled email form whose input was readOnly and whose button had no handler — it collected nothing, but promised a subscription the site cannot deliver. Removed from blockRegistry so a legacy slot renders nothing; the definition is kept marked `retired` so a stored layout stays valid and editable. No subscription backend was created.' },

  'landing-stat-pills': { reason: 'BY_DESIGN', note: 'Resolved in Stage 04 Task E: this is a visibility toggle, not a block. resolveSectionLandingSlots derives pillsVisible from its presence/visibility then skips it, and the pills render inside the hero from live article counts. Correctly has no renderer. The inert defaultProps.pills[] array was removed.' },
  /**
   * STAGE 07 RESOLVED FOUR OF THESE EIGHT NO_RENDERER ENTRIES.
   *
   * The three detail markers were RETIRED under owner decision D-02, approved as
   * Option B ("confirmed for removal rather than promotion"). They keep a
   * definition so a stored layout containing one stays saveable - production has
   * never been inspected - so the exemption stays, now recorded as retirement
   * rather than as an open gap awaiting Stage 07.
   */
  'detail-body': { reason: 'NO_RENDERER', note: 'RETIRED in Stage 07 under owner decision D-02. Declared with empty editableProps and empty defaultProps; the article body belongs to the CMS record. Definition retained so a stored layout containing it stays saveable; physical deletion deferred pending a production inventory.', resolvedBy: 'Stage 07 - retired (D-02)' },
  'detail-hero.heroImageUrl': { reason: 'NO_RENDERER', note: 'RETIRED in Stage 07 under owner decision D-02. The entity hero is rendered by the template from the CMS record, so this prop never had an effect. Definition retained for stored-layout safety.', resolvedBy: 'Stage 07 - retired (D-02)' },
  'detail-hero.showImage': { reason: 'NO_RENDERER', note: 'RETIRED in Stage 07 under owner decision D-02. Also a type mismatch: declared `text`, defaults to boolean true. Definition retained for stored-layout safety.', resolvedBy: 'Stage 07 - retired (D-02)' },
  'detail-faq.title': { reason: 'NO_RENDERER', note: 'RETIRED in Stage 07 under owner decision D-02 and superseded by the shared `faq-block`, which Task D added to the detail family and which renders real question/answer pairs. Definition retained for stored-layout safety.', resolvedBy: 'Stage 07 - retired (D-02)' },

  // ── INERT: none remaining. Stage 04 Task D fixed all three former entries.
  //   landing-hero.heroImageUrl  — now proven by the contract suite
  //   landing-grid.articleCount  — now proven by the contract suite
  //   detail-related.title       — now wired, but via the resolver, so it moved
  //                                to VIA_RESOLVER below rather than being
  //                                provable by a component-level slot sentinel

  // ── VIA_RESOLVER: consumed through resolver data, proven by the causation suite ──
  'detail-related.title': { reason: 'VIA_RESOLVER', note: 'Stage 04 Task D wired this: detailTemplateData now passes slot.props.title into data.title, and DetailRelatedBlock forwards it to RelatedArticles. Consumed via resolver data rather than slot props, so it is proven in stage04-property-fixes.test.ts rather than by a component-level slot sentinel.' },
  'detail-cta.ctaText': { reason: 'VIA_RESOLVER', note: 'DetailCtaBlock reads data.ctaText, which the resolver copies from slot props. Proven end-to-end in stage03-draft-publish-causation.test.ts.' },
  'detail-cta.ctaUrl': { reason: 'VIA_RESOLVER', note: 'As detail-cta.ctaText.' },
  'directory-cta.ctaText': { reason: 'VIA_RESOLVER', note: 'DirectoryCtaBlock reads data.ctaText, copied by resolveDirectorySlots. Proven in stage03-draft-publish-causation.test.ts.' },
  /**
   * Stage 07 Task F: these three moved from NO_RENDERER to VIA_RESOLVER. The
   * block now renders them, but it reads them from the resolver's `data` rather
   * than from slot props directly, because the resolver is where the route's
   * default heading is applied when the operator leaves the field empty. Their
   * effect is proven end-to-end in tests/stage07-directory-template.test.ts.
   */
  'directory-hero.title': { reason: 'VIA_RESOLVER', note: 'DirectoryHeroBlock renders data.heroTitle, which resolveDirectorySlots copies from slot.props.title (falling back to the route default when empty). Proven in stage07-directory-template.test.ts.' },
  'directory-hero.description': { reason: 'VIA_RESOLVER', note: 'As directory-hero.title, via data.heroDescription.' },
  'directory-hero.heroImageUrl': { reason: 'VIA_RESOLVER', note: 'Resolved into data.heroImageUrl and rendered by DirectoryHeroBlock. Before Stage 07 it was resolved and then dropped, which is the defect Task F closed.' },
  'directory-cta.ctaUrl': { reason: 'VIA_RESOLVER', note: 'As directory-cta.ctaText.' },
  'detail-related.articleCount': { reason: 'VIA_RESOLVER', note: 'Read by detailTemplateData to size the related-articles query. Note it is currently UNCLAMPED (Number(..)||3), a defect tracked for Stage 04.' },
};

/**
 * Prop types whose effect is produced by a resolver, not by the component, so a
 * component-level sentinel cannot prove them. These are covered by the causation
 * suite instead and are exempt by type rather than needing a register entry each.
 */
export const RESOLVER_LEVEL_PROP_TYPES = new Set(['featured', 'number', 'multiselect']);
