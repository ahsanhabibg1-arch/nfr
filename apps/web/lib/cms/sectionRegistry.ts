/**
 * Section registry — typed catalogue of available page sections (blocks),
 * the JSON shape stored in PageLayout.draftSections / publishedSections,
 * and the block library for the visual page builder.
 */

import {
  SECTION_BACKGROUND_OPTIONS, CONTENT_BACKGROUND_OPTIONS,
  SECTION_SPACING_OPTIONS, CARD_GAP_OPTIONS,
} from './sectionAppearance';
import { MAX_SECTION_ARTICLES } from './slotProps';
import { ROUTES } from '../../config/routes';

/* ── Slot shape stored in DB JSON ───────────────────────────────── */

export interface SectionSlot {
  id: string;
  sectionType: string;
  visible: boolean;
  order: number;
  props: Record<string, unknown>;
}

/* ── Property definitions ───────────────────────────────────────── */

/**
 * MON-02 adds `infoItems` and `ctaList`.
 *
 * WHY TWO NEW TYPES RATHER THAN A JSON TEXTAREA. §10 asks for add, edit,
 * remove and reorder on the information items and for two independently
 * configurable buttons. A textarea holding JSON technically stores that and
 * fails every part of the requirement that matters: an operator cannot reorder
 * two facts by editing punctuation, and a mistyped brace becomes a validation
 * error on a page they were not editing. So each is a declared type with a
 * purpose-built control in `views/admin/PropField.tsx`, a server-side case in
 * `validateOneProp`, and a reader in `components/blocks/blockProps.ts` — the
 * three places every other property type already appears.
 *
 * They are the first ARRAY-valued property types. `SectionSlot.props` is
 * already `Record<string, unknown>` and already stored as JSON, so no storage
 * change is needed; `featured` and `multiselect` have always accepted an array
 * on the API path.
 */
export type PropType = 'text' | 'textarea' | 'richtext' | 'number' | 'boolean' | 'select' | 'multiselect' | 'color' | 'url' | 'image' | 'featured' | 'infoItems' | 'ctaList';

/**
 * HOME-02.05 / HOME-02.06 — where a `select` / `multiselect` gets its options.
 *
 * The options are MANAGED DATA: categories, subcategories and article types all
 * live in tables an administrator edits. Compiling a copy of them into this
 * registry is exactly the defect HOME-01 found in Rodeo 101 (a hardcoded list
 * that had drifted from the data), so the registry declares the SOURCE and the
 * admin page fills `options` from the database on each request.
 *
 * Consequences, both deliberate:
 *  - the compiled-in `options` array stays empty, so `validateOneProp` cannot
 *    reject a legitimate value it has never heard of (its `select` branch skips
 *    membership checking when no options are declared), and
 *  - a renamed or deleted taxon shows up in the editor as soon as it changes,
 *    with no release.
 */
export type PropOptionsSource = 'categories' | 'subcategories' | 'articleTypes';

/**
 * HOME-02.04 - presentation modes an article-driven section supports.
 *
 * It lives in the REGISTRY rather than in the resolver because both sides need
 * it and only one of them may import the other: `lib/cms/homepageData.ts` is
 * `server-only`, and the section components that read the layout are rendered
 * through a client component (`components/blocks/registry.tsx`). The registry
 * carries no `server-only` marker, so it is the one module both can share.
 *
 * `grid` is first, and it is the fallback `enumProp` returns for an absent or
 * unrecognised stored value, which is what makes the new property safe to add
 * to a registry whose layouts are already saved.
 */
/**
 * HOME-02.08 - why an article-driven section ended up with nothing to show.
 *
 * Declared HERE, beside `SECTION_LAYOUTS` and for the same reason: the resolver
 * that produces it is `server-only` and the five section components that
 * consume it are not. Until now the union was written out by hand in the
 * resolver and in four components, and adding a member meant finding all five -
 * which is exactly the drift that left `learning` with no empty state at all.
 */
export type SectionEmptyReason =
  /** Nothing eligible is published for this source. */
  | 'no-eligible-content'
  /** Eligible articles exist but are all shown elsewhere on the page. */
  | 'allocated-elsewhere'
  /** The article count is zero. */
  | 'limited-by-configuration'
  /** An explicitly configured category or subcategory no longer resolves. */
  | 'invalid-source'
  /** The module is pin-driven and none of its picks is currently available. */
  | 'selection-unavailable';

export const SECTION_LAYOUTS = ['grid', 'featured-sidebar'] as const;
export type SectionLayout = (typeof SECTION_LAYOUTS)[number];

export interface SelectOption { value: string; label: string; }

export interface PropDef {
  key: string;
  label: string;
  type: PropType;
  /** Numeric bounds. Enforced server-side by validateProps (Stage 04 Task C). */
  min?: number;
  max?: number;
  options?: SelectOption[];
  /** Fill `options` from managed data at request time. See `PropOptionsSource`. */
  optionsSource?: PropOptionsSource;
  /**
   * Which group of the Properties panel the control appears in.
   *
   * FIX-02 added `data`, `actions` and `visibility`, and the Admin now labels
   * `style` as "Appearance". The KEY `style` was kept rather than renamed
   * because dozens of declarations and two pinned tests already use it, and a
   * rename would have been churn with no editor-visible benefit — the label is
   * what an editor reads.
   *
   * An omitted tab still means Content, so every pre-FIX-02 declaration that
   * left it out is unaffected.
   */
  tab?: 'content' | 'data' | 'actions' | 'layout' | 'style' | 'visibility' | 'advanced' | 'seo';
  helpText?: string;
  /**
   * Keys that must hold a non-empty value before this property has any effect
   * (Stage 04 Task F). Several properties are consumed only in combination —
   * e.g. `heroImageAlt` is used only when `heroImageUrl` is set, and `ctaUrl`
   * becomes an href only when `ctaText` is non-empty. The registry previously
   * advertised them as independent fields, so an admin who set just one saw no
   * change and reasonably concluded the control was broken.
   *
   * This is editor guidance only: an unsatisfied dependency never discards a
   * stored value, and never blocks a save.
   */
  requires?: string[];
}

/* ── Block / section definition ─────────────────────────────────── */

export type BlockCategory = 'hero' | 'content' | 'editorial' | 'rodeo' | 'directory' | 'cta' | 'info' | 'layout' | 'media';

export interface SectionDef {
  type: string;
  label: string;
  description?: string;
  category: BlockCategory;
  icon?: string;
  required?: boolean;
  /** Default instance cap. `familyLimits` overrides it per family. */
  maxInstances?: number;
  /**
   * Per-family instance caps (Stage 04 Task B). `rich-text-block` and
   * `cta-banner` were previously DECLARED TWICE — once per family — with
   * divergent `maxInstances`. `getAvailableBlockTypes` dedupes first-wins, so
   * the homepage caps silently applied on section-landing pages and the
   * stricter declared cap was unreachable. One definition now carries both.
   */
  familyLimits?: Record<string, number>;
  /**
   * Where this block's CONTENT is edited, when that is not the properties
   * panel itself.
   *
   * Several blocks draw their content from elsewhere: Quick Access from the
   * navigation table, More Rodeo from the hub and event directories,
   * Competition from the discipline records. Their panels therefore offer
   * nothing but copy fields, and the only thing pointing at the real editor
   * was a SENTENCE of help text — readable, unclickable, and easy to miss. An
   * administrator looking for "where do I set where these links go?" found a
   * panel with three text boxes and no way onward.
   *
   * A declared destination turns that sentence into a control. `tab` stays on
   * the Site Experience screen and switches in place, which matters because a
   * navigation would discard any unsaved layout edits; `href` is for a
   * destination on another admin page, and the editor warns before leaving
   * with unsaved work. `focus` names the section to scroll to on arrival, so
   * the operator lands on the right list rather than at the top of a long one.
   */
  managedAt?: {
    tab?: string;
    href?: string;
    label: string;
    focus?: string;
  };
  duplicatable?: boolean;
  /**
   * Retired block (Stage 05, owner decision D-11). The definition is kept so a
   * layout stored before retirement stays valid and editable, but the block:
   *
   *   - is NOT offered in the Builder's block library,
   *   - is NOT placed in a family's default layout,
   *   - has NO renderer, so a legacy slot contributes nothing to the page.
   *
   * This is deliberately not a deletion. Removing the definition outright would
   * make `saveDraft` reject any stored layout that still contains the type,
   * locking an admin out of editing a page they never touched — Stage 04 found
   * zero stored layouts in the inspectable databases, but production was not
   * inspected, so the safe assumption is that such a layout may exist.
   */
  retired?: boolean;
  /**
   * The decision or stage that retired the block, for the Admin notice and for
   * the completion record. Added in Stage 07 because two different owner
   * decisions now retire blocks (D-11 the newsletter, D-02 the three inert
   * detail markers) and a single undifferentiated `retired` flag could not tell
   * an operator — or a reviewer — which one applied.
   */
  retiredBy?: string;
  /**
   * Families where the block is offered in the library but NOT seeded into the
   * default layout (Stage 07 Tasks D–F).
   *
   * PER-FAMILY, AND THAT IS THE POINT. A boolean would not do, because
   * `rich-text-block` belongs in the homepage default layout and must NOT
   * appear in the detail-template or directory ones. Stage 04 Task B
   * established that a shared block is ONE object referenced from several family
   * arrays — `tests/stage04-property-fixes.test.ts` asserts that object
   * identity — so a per-family difference cannot be expressed by cloning the
   * definition. Encoding the exception as a list of families keeps the single
   * object intact.
   *
   * Two reasons a block lands here:
   *
   *  - `landing-competition-disciplines` is addable on any section-landing page,
   *    but only Competition has disciplines, so seeding it into all five
   *    defaults would place a block that renders nothing on four pages.
   *  - the four approved detail appendage regions, and the directory
   *    `rich-text-block`, must not change what a live page renders. Three of
   *    them emit a `<section>` even with empty props, so seeding them would have
   *    added visible empty bands to every detail and directory page the moment
   *    Stage 07 shipped.
   *
   * `retired` would also keep a block out of the defaults, but it removes the
   * block from the library too — the opposite of what these tasks need.
   */
  excludeFromDefaultsIn?: string[];
  /**
   * The block's CONTENT comes from authoritative CMS queries, not from its slot
   * props (Stage 07 Task F).
   *
   * `directory-grid` is the case: the Builder owns where the listing sits and
   * nothing else. The entries, their order, the search form, the filters and
   * the pagination are all produced by the route's database query. The flag
   * exists so the Admin can say that plainly instead of presenting a listing
   * block as if its contents were editable here.
   */
  systemContent?: boolean;
  defaultProps: Record<string, unknown>;
  editableProps: PropDef[];
}

/* ── Shared property groups (FIX-02) ───────────────────────────────
 *
 * ONE DECLARATION PER CONTROL, REFERENCED FROM MANY BLOCKS — the pattern Stage
 * 04 Task B established for `rich-text-block` after it was found declared twice
 * with divergent caps. Eight homepage bands needed the same background, spacing
 * and width controls, and eight copies would have drifted the moment one of
 * them gained an option.
 *
 * WHY EVERY SELECT CARRIES AN EMPTY FIRST OPTION. A native `<select>` whose
 * stored value is `''` displays its FIRST option, so a list that began at
 * "Sand" would have shown "Sand" for every layout saved before FIX-02 —
 * including the two bands that are white and the two that are navy. The empty
 * option is the honest representation of "not configured", it is what the
 * renderers resolve to the section's own surface, and it is a declared option
 * so `validateOneProp` accepts it rather than rejecting the default.
 */

const SPACING_OPTIONS: SelectOption[] = [
  { value: '', label: 'Section default' },
  ...SECTION_SPACING_OPTIONS,
];

const WIDTH_OPTIONS: SelectOption[] = [
  { value: '', label: 'Standard (default)' },
  { value: 'narrow', label: 'Narrow' },
  { value: 'wide', label: 'Wide' },
];

const GAP_OPTIONS: SelectOption[] = [
  { value: '', label: 'Default' },
  ...CARD_GAP_OPTIONS,
];

/** Background + spacing, for a band that always paints a surface. */
const BAND_APPEARANCE: PropDef[] = [
  {
    key: 'background', label: 'Background', type: 'select', tab: 'style',
    options: [{ value: '', label: 'Section default' }, ...SECTION_BACKGROUND_OPTIONS],
    helpText: 'The four surfaces the site already uses. Each carries its own text and border colour and works in both light and dark themes.',
  },
  { key: 'spacing', label: 'Vertical spacing', type: 'select', tab: 'style', options: SPACING_OPTIONS },
];

/** Spacing only, for a band whose colours are written for one surface. */
const SPACING_ONLY: PropDef[] = [
  { key: 'spacing', label: 'Vertical spacing', type: 'select', tab: 'style', options: SPACING_OPTIONS },
];

const CONTENT_WIDTH: PropDef = {
  key: 'containerWidth', label: 'Content width', type: 'select', tab: 'layout', options: WIDTH_OPTIONS,
  helpText: 'How wide the content measure is inside the full-width band.',
};

const CARD_GAP: PropDef = {
  key: 'cardGap', label: 'Gap between cards', type: 'select', tab: 'style', options: GAP_OPTIONS,
};

/** The grid/featured switch, for the article-driven bands that support both. */
const LAYOUT_SWITCH: PropDef = {
  key: 'layout', label: 'Layout', type: 'select', tab: 'layout',
  options: [
    { value: 'grid', label: 'Equal card grid (default)' },
    { value: 'featured-sidebar', label: 'Featured article + related sidebar' },
  ],
  helpText: 'Featured + sidebar shows the first article large with the rest in a column beside it, stacking on mobile.',
};

const GRID_COLUMNS: PropDef = {
  key: 'columns', label: 'Grid columns (2–4)', type: 'number', min: 2, max: 4, tab: 'layout',
  helpText: 'Desktop columns in the card grid. Leave empty for this section\'s usual number. Ignored in the Featured + sidebar layout.',
};

const SHOW_FOOTER_LINK: PropDef = {
  key: 'showFooterLink', label: 'Show the "More from …" link', type: 'boolean', tab: 'visibility',
  helpText: 'The archive link below the cards. On by default.',
};

/** The shared appearance set for an in-flow content block (no surface today). */
const CONTENT_APPEARANCE: PropDef[] = [
  {
    key: 'background', label: 'Background', type: 'select', tab: 'style',
    options: CONTENT_BACKGROUND_OPTIONS,
    helpText: 'None keeps the block on the page background, as it is today. Any other value turns it into a full-width band.',
  },
  { key: 'spacing', label: 'Vertical spacing', type: 'select', tab: 'style', options: SPACING_OPTIONS },
  CONTENT_WIDTH,
];

/* ── Helper: generate block instance ID ─────────────────────────── */

let _counter = 0;
export function generateBlockId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  _counter++;
  return `blk_${Date.now()}_${_counter}_${Math.random().toString(36).slice(2, 8)}`;
}

/* ── Shared multi-family blocks (Stage 04 Task B) ───────────────────
 * These two were previously declared TWICE — once in HOMEPAGE_SECTIONS and
 * again in SECTION_LANDING_SECTIONS — with divergent `maxInstances`. Because
 * `getAvailableBlockTypes` dedupes first-wins, the homepage caps silently
 * applied on section-landing pages and the stricter landing caps (3 and 2)
 * were unreachable, so the admin was shown a limit that was not enforced.
 *
 * One authoritative definition each, with the per-family caps preserved
 * exactly as previously declared. Stored layouts are unaffected: the block
 * `type` strings, `defaultProps` and `editableProps` are unchanged.
 */

const SHARED_RICH_TEXT_BLOCK: SectionDef = {
  type: 'rich-text-block',
  label: 'Rich Text Block',
  description: 'Free-form editorial text section with heading',
  category: 'content',
  icon: 'Type',
  duplicatable: true,
  maxInstances: 5,
  // Stage 07: this one object now serves four families. The detail and
  // directory caps are tighter, and both are library-only there so no live page
  // gained a section when Stage 07 shipped.
  familyLimits: { homepage: 5, 'section-landing': 3, 'detail-template': 2, directory: 2 },
  excludeFromDefaultsIn: ['detail-template', 'directory'],
  defaultProps: { title: '', body: '', alignment: 'left', background: 'none', spacing: '', containerWidth: '' },
  editableProps: [
    { key: 'title', label: 'Heading', type: 'text', tab: 'content' },
    { key: 'body', label: 'Body text', type: 'textarea', tab: 'content' },
    { key: 'alignment', label: 'Text alignment', type: 'select', tab: 'style', options: [
      { value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' },
    ] },
    ...CONTENT_APPEARANCE,
  ],
};

const SHARED_CTA_BANNER: SectionDef = {
  type: 'cta-banner',
  label: 'CTA Banner',
  description: 'Full-width call-to-action banner with button',
  category: 'cta',
  icon: 'Megaphone',
  duplicatable: true,
  maxInstances: 3,
  // Stage 07: added to the detail-template family as the approved CTA region.
  familyLimits: { homepage: 3, 'section-landing': 2, 'detail-template': 1 },
  excludeFromDefaultsIn: ['detail-template'],
  defaultProps: { kicker: '', title: '', description: '', ctaText: '', ctaUrl: '', bgColor: 'dark', align: 'center', spacing: '', containerWidth: '' },
  editableProps: [
    { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
    { key: 'title', label: 'Heading', type: 'text', tab: 'content' },
    { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
    { key: 'ctaText', label: 'Button text', type: 'text', tab: 'actions' },
    { key: 'ctaUrl', label: 'Button URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
    /*
      This block keeps its OWN three-way background, which includes a gold
      accent the shared palette does not have, and gains no second `background`
      property. Two background controls on one block is an ambiguity, not a
      feature. See `CtaBanner` in `components/blocks/PremiumBlocks.tsx`.
    */
    { key: 'bgColor', label: 'Background', type: 'select', tab: 'style', options: [
      { value: 'dark', label: 'Dark (brand)' }, { value: 'gold', label: 'Gold accent' }, { value: 'light', label: 'Light' },
    ] },
    { key: 'align', label: 'Content alignment', type: 'select', tab: 'style', options: [
      { value: 'center', label: 'Centred (default)' }, { value: 'left', label: 'Left' },
    ] },
    ...SPACING_ONLY,
    CONTENT_WIDTH,
  ],
};

/* ── Homepage sections ──────────────────────────────────────────── */

/**
 * Shared presentation blocks reused by the detail-template and directory
 * families (Stage 07 Tasks D and F).
 *
 * ONE definition each, referenced from several family arrays — the pattern
 * Stage 04 Task B established after `rich-text-block` and `cta-banner` were
 * found declared twice with divergent caps, where first-wins dedup silently
 * applied the wrong limit. `familyLimits` carries the per-family cap so a
 * stricter limit on one family is actually enforced rather than merely shown.
 *
 * These were previously declared inline inside HOMEPAGE_SECTIONS. Extracting
 * them changes no `type` string, no `defaultProps` and no `editableProps`, so
 * every stored homepage layout is unaffected.
 */
const SHARED_IMAGE_TEXT_BLOCK: SectionDef = {
    excludeFromDefaultsIn: ['detail-template'],
    familyLimits: { 'detail-template': 2 },
    type: 'image-text-block',
    label: 'Image + Text',
    description: 'Side-by-side image and text content block',
    category: 'content',
    icon: 'Image',
    duplicatable: true,
    maxInstances: 5,
    defaultProps: {
      title: '', body: '', imageUrl: '', imageAlt: '', imagePosition: 'left', ctaText: '', ctaUrl: '',
      mediaWidth: 'half', imageRatio: '16/9', verticalAlign: 'center', background: 'none', spacing: '', containerWidth: '',
    },
    editableProps: [
      { key: 'title', label: 'Heading', type: 'text', tab: 'content' },
      { key: 'body', label: 'Body text', type: 'textarea', tab: 'content' },
      { key: 'imageUrl', label: 'Image', type: 'image', tab: 'content' },
      { key: 'imageAlt', label: 'Image alt text', type: 'text', tab: 'seo', requires: ['imageUrl'] },
      { key: 'imagePosition', label: 'Image position', type: 'select', tab: 'layout', options: [
        { value: 'left', label: 'Left' }, { value: 'right', label: 'Right' },
      ] },
      {
        key: 'mediaWidth', label: 'Image / text split', type: 'select', tab: 'layout', requires: ['imageUrl'],
        options: [
          { value: 'half', label: 'Half and half (default)' },
          { value: 'third', label: 'One third image' },
          { value: 'two-thirds', label: 'Two thirds image' },
        ],
        helpText: 'Also sets the image\'s `sizes` hint, so the browser downloads the right size for the box it ends up in.',
      },
      {
        key: 'imageRatio', label: 'Image shape', type: 'select', tab: 'layout', requires: ['imageUrl'],
        options: [
          { value: '16/9', label: 'Widescreen 16:9 (default)' },
          { value: '4/3', label: 'Classic 4:3' },
          { value: '1/1', label: 'Square' },
        ],
      },
      { key: 'verticalAlign', label: 'Vertical alignment', type: 'select', tab: 'layout', options: [
        { value: 'center', label: 'Centred (default)' }, { value: 'top', label: 'Top' },
      ] },
      { key: 'ctaText', label: 'CTA text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'CTA URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      ...CONTENT_APPEARANCE,
    ],
  };

const SHARED_FAQ_BLOCK: SectionDef = {
    excludeFromDefaultsIn: ['detail-template'],
    familyLimits: { 'detail-template': 1 },
    type: 'faq-block',
    label: 'FAQ Section',
    description: 'Expandable questions-and-answers section',
    category: 'info',
    icon: 'HelpCircle',
    duplicatable: true,
    maxInstances: 3,
    defaultProps: {
      title: 'Frequently Asked Questions', q1: '', a1: '', q2: '', a2: '', q3: '', a3: '', q4: '', a4: '', q5: '', a5: '',
      titleAlign: 'center', rowWidth: 'readable', background: 'none', spacing: '', containerWidth: '',
    },
    editableProps: [
      { key: 'title', label: 'Section title', type: 'text', tab: 'content' },
      { key: 'q1', label: 'Question 1', type: 'text', tab: 'content' },
      { key: 'a1', label: 'Answer 1', type: 'textarea', tab: 'content', requires: ['q1'] },
      { key: 'q2', label: 'Question 2', type: 'text', tab: 'content' },
      { key: 'a2', label: 'Answer 2', type: 'textarea', tab: 'content', requires: ['q2'] },
      { key: 'q3', label: 'Question 3', type: 'text', tab: 'content' },
      { key: 'a3', label: 'Answer 3', type: 'textarea', tab: 'content', requires: ['q3'] },
      { key: 'q4', label: 'Question 4', type: 'text', tab: 'content' },
      { key: 'a4', label: 'Answer 4', type: 'textarea', tab: 'content', requires: ['q4'] },
      { key: 'q5', label: 'Question 5', type: 'text', tab: 'content' },
      { key: 'a5', label: 'Answer 5', type: 'textarea', tab: 'content', requires: ['q5'] },
      { key: 'titleAlign', label: 'Title alignment', type: 'select', tab: 'style', options: [
        { value: 'center', label: 'Centred (default)' }, { value: 'left', label: 'Left' },
      ] },
      {
        key: 'rowWidth', label: 'Question column width', type: 'select', tab: 'layout',
        options: [
          { value: 'readable', label: 'Readable measure (default)' },
          { value: 'full', label: 'Full block width' },
        ],
        helpText: 'The rows sit in a narrow centred column by default, which is what keeps long answers readable.',
      },
      ...CONTENT_APPEARANCE,
    ],
  };

const HOMEPAGE_SECTIONS: SectionDef[] = [
  {
    type: 'editorial-hero',
    label: 'Editorial Hero',
    description: 'Full-width hero banner with featured editorial content',
    category: 'hero',
    icon: 'Newspaper',
    required: true,
    maxInstances: 1,
    /*
      MON-02 — the information panel's keys are declared here with OFF /
      EMPTY defaults, so a NEWLY added Editorial Hero is identical to the one on
      the live homepage. A hero stored before MON-02 carries none of these keys
      and every reader resolves an absent key to the same value, which is what
      makes the panel invisible until an operator switches it on.
    */
    defaultProps: {
      secondaryCount: 2, heroImageUrl: '', heroImageAlt: '', kicker: 'Lead Editorial Feature', ctaText: 'Read Full Article', featuredIds: '',
      infoPanelEnabled: false, infoItems: [], infoRowEnabled: true, infoRowIcon: '', infoRowLabel: '', infoRowValue: '', heroActions: [],
      showReadMore: true, showAuthor: true,
      contentAlign: '', infoPanelLayout: '', infoPanelSurface: '', infoPanelAccent: '', infoPanelAccentColor: '', infoPanelSpacing: '', ctaAlign: '',
    },
    editableProps: [
      { key: 'featuredIds', label: 'Lead & secondary articles', type: 'featured', tab: 'content', helpText: 'Each slot is labelled: the first pick is the lead story, the ones after it are Secondary 1, 2, 3… in order. Use the arrows to move an article between slots. A slot left empty fills automatically with the newest article, and the lead falls back to the article marked "Lead hero".' },
      { key: 'heroImageUrl', label: 'Override hero image', type: 'image', tab: 'content', helpText: 'Empty = use the lead article\'s own image.' },
      { key: 'heroImageAlt', label: 'Override image alt text', type: 'text', tab: 'seo', requires: ['heroImageUrl'] },
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'ctaText', label: 'Button text', type: 'text', tab: 'content' },
      { key: 'secondaryCount', label: 'Secondary stories (0–4)', type: 'number', max: 4, tab: 'content', helpText: 'How many cards sit under the hero. Pick them above; any you leave unpicked fill with the newest articles.' },

      /* ── MON-02: information panel ── */
      {
        key: 'infoPanelEnabled', label: 'Show the information panel', type: 'boolean', tab: 'content',
        helpText: 'Off by default. When on, a compact panel of facts and buttons appears below the hero description.',
      },
      {
        key: 'infoItems', label: 'Information items', type: 'infoItems', tab: 'content',
        requires: ['infoPanelEnabled'],
        helpText: 'Up to four short label/value pairs, shown two across on desktop. Reorder with the arrows.',
      },
      {
        key: 'infoRowEnabled', label: 'Show the wide row', type: 'boolean', tab: 'content',
        requires: ['infoPanelEnabled'],
        helpText: 'The full-width line under the two cells — a venue, a broadcaster. Turn it off to hide it without losing the text.',
      },
      {
        key: 'infoRowIcon', label: 'Wide row icon', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Map pin (default)' },
          { value: 'pin', label: 'Map pin' },
          { value: 'calendar', label: 'Calendar' },
          { value: 'clock', label: 'Clock' },
          { value: 'ticket', label: 'Ticket' },
          { value: 'info', label: 'Info' },
          { value: 'play', label: 'Play' },
          { value: 'external', label: 'External link' },
          { value: 'arrow', label: 'Arrow' },
        ],
        requires: ['infoRowEnabled'],
      },
      {
        key: 'infoRowLabel', label: 'Wide row label (optional)', type: 'text', tab: 'content',
        requires: ['infoRowValue'],
        helpText: 'Optional. Shown above the full-width row value, in small caps.',
      },
      {
        key: 'infoRowValue', label: 'Wide row — venue, broadcaster, one wide fact', type: 'text', tab: 'content',
        requires: ['infoPanelEnabled'],
        helpText: 'Optional single row spanning the whole panel, beneath the items — a venue, for example. Leave it empty to omit the row.',
      },

      /* ── MON-02: actions ── */
      {
        key: 'heroActions', label: 'Panel buttons (up to 2)', type: 'ctaList', tab: 'content', max: 2,
        requires: ['infoPanelEnabled'],
        helpText: 'The two buttons under the panel. Each has its own label, destination, colour, style, icon, tab behaviour and link relationship.',
      },
      {
        key: 'showReadMore', label: 'Show the "Read Full Article" button', type: 'boolean', tab: 'content',
        helpText: 'On by default. With it off, the lead headline itself becomes the link to the article, so the story is never unreachable.',
      },
      {
        key: 'showAuthor', label: 'Show the author row', type: 'boolean', tab: 'content',
        helpText: 'On by default.',
      },

      /* ── MON-02: layout ── */
      {
        key: 'contentAlign', label: 'Content vertical alignment', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Automatic (default)' },
          { value: 'top', label: 'Top' },
          { value: 'center', label: 'Center' },
          { value: 'bottom', label: 'Bottom' },
        ],
        helpText: 'Automatic keeps the hero bottom-aligned as it is today, and lifts the stack to the upper area when the information panel is on.',
      },
      {
        key: 'infoPanelLayout', label: 'Panel layout', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Two across, stacking on mobile (default)' },
          { value: 'two-column', label: 'Two across, stacking on mobile' },
          { value: 'stacked', label: 'Always one per row' },
        ],
        requires: ['infoPanelEnabled'],
      },
      {
        key: 'ctaAlign', label: 'Panel button alignment', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Left (default)' },
          { value: 'left', label: 'Left' },
          { value: 'center', label: 'Center' },
          { value: 'right', label: 'Right' },
        ],
        requires: ['infoPanelEnabled'],
      },
      {
        key: 'infoPanelSpacing', label: 'Panel spacing', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Normal (default)' },
          { value: 'compact', label: 'Compact' },
          { value: 'normal', label: 'Normal' },
        ],
        requires: ['infoPanelEnabled'],
      },

      /* ── MON-02: appearance ── */
      {
        key: 'infoPanelSurface', label: 'Panel surface', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Translucent over the image (default)' },
          { value: 'translucent', label: 'Translucent over the image' },
          { value: 'ink', label: 'Solid charcoal' },
          { value: 'outline', label: 'Outline only' },
        ],
        requires: ['infoPanelEnabled'],
        helpText: 'Three approved surfaces. The hero band is always dark, so each is written for a dark backdrop and needs no theme variant.',
      },
      {
        key: 'infoPanelAccent', label: 'Panel accent edge', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Left edge (default)' },
          { value: 'left', label: 'Left edge' },
          { value: 'top', label: 'Top edge' },
          { value: 'none', label: 'No accent' },
        ],
        requires: ['infoPanelEnabled'],
        helpText: 'Where the coloured rule sits. A top edge reads as a broadcast rail across the panel; a left edge reads as a quieter marker.',
      },
      {
        key: 'infoPanelAccentColor', label: 'Panel accent colour', type: 'select', tab: 'content',
        options: [
          { value: '', label: 'Gold (default)' },
          { value: 'gold', label: 'Gold' },
          { value: 'crimson', label: 'Crimson' },
          { value: 'white', label: 'White' },
        ],
        requires: ['infoPanelEnabled'],
        helpText: 'Colours the accent edge, the item labels and the full-width row label together. Three approved brand colours — the panel sits on a photograph, so this is not an open colour well.',
      },
    ],
  },
  {
    type: 'latest-coverage',
    label: 'Latest Coverage',
    description: 'Grid of latest articles with optional featured picks',
    category: 'editorial',
    icon: 'FileText',
    duplicatable: true,
    maxInstances: 3,
    defaultProps: {
      articleCount: 6, kicker: 'Latest', title: 'Latest NFR Coverage', description: '', featuredIds: '', ctaText: '', ctaUrl: '',
      /*
        FIX-02 — `featured-sidebar` and `showFilters: true` are what this block
        has always rendered, declared here so a NEWLY added one is identical to
        the one on the live homepage. A block stored before FIX-02 has neither
        key, and the renderer resolves an absent value to the same two.
      */
      layout: 'featured-sidebar', showFilters: true,
      background: '', spacing: '', containerWidth: '', cardGap: '',
    },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'data' },
      { key: 'featuredIds', label: 'Pinned articles', type: 'featured', tab: 'data', helpText: 'Shown first, in this order. Remaining slots fill with the newest articles.' },
      { key: 'ctaText', label: 'Link text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'Link URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      {
        ...LAYOUT_SWITCH,
        options: [
          { value: 'featured-sidebar', label: 'Featured article + related sidebar (default)' },
          { value: 'grid', label: 'Equal card grid' },
        ],
        helpText: 'This block has always shown the first article large with the rest beside it. The grid draws the same equal card row the other homepage modules use.',
      },
      GRID_COLUMNS,
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      CARD_GAP,
      {
        key: 'showFilters', label: 'Show the category filter tabs', type: 'boolean', tab: 'visibility',
        helpText: 'The tab strip is built from the categories present in this block\'s own articles. Turn it off when the block shows a single category, where the strip offers nothing to choose.',
      },
    ],
  },
  {
    type: 'quick-access',
    label: 'Quick Access',
    description: 'Shortcut links grid for fast navigation. Links are managed in Header & Nav → Homepage — Quick Access.',
    category: 'info',
    icon: 'Zap',
    maxInstances: 1,
    // A tab, not an href: switching in place cannot discard unsaved layout work.
    managedAt: { tab: 'nav', focus: 'quick-access', label: 'Manage these links' },
    defaultProps: { kicker: 'Quick Links', title: 'NFR Quick Access', description: '', spacing: '', containerWidth: '', cardGap: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content', helpText: 'The links shown here are managed in Admin → Header & Nav under "Homepage — Quick Access".' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      /*
        NO BACKGROUND CONTROL here, and that is a decision rather than an
        omission: every colour in this module — `text-white`, `text-stone-300`,
        gold on charcoal cards, `border-white/10` — is written for a dark
        surface. A sand option would have applied cleanly and rendered white
        text on cream. See `QuickAccessProps.appearance`.
      */
      {
        key: 'columns', label: 'Cards per row (3–5)', type: 'number', min: 3, max: 5, tab: 'layout',
        helpText: 'Desktop columns. Five is the existing value; the grid is always one column on mobile and two on small screens.',
      },
      CONTENT_WIDTH,
      ...SPACING_ONLY,
      CARD_GAP,
    ],
  },
  {
    type: 'competition',
    label: 'Competition — The Seven NFR Disciplines',
    description: 'Showcase of the seven NFR competition disciplines',
    category: 'rodeo',
    icon: 'Trophy',
    maxInstances: 1,
    managedAt: { href: ROUTES.ADMIN_RODEO_COVERAGE, label: 'Manage disciplines' },
    defaultProps: { kicker: 'Competition', title: 'The Seven NFR Disciplines', description: '', showFilters: true, background: '', spacing: '', containerWidth: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      {
        key: 'showFilters', label: 'Show the classification filters', type: 'boolean', tab: 'visibility',
        helpText: 'The Roughstock / Timed Events strip, built from the disciplines\' own classifications. Turn it off on a site that has not classified them, where the strip has nothing to filter by.',
      },
    ],
  },
  {
    type: 'plan-and-watch',
    label: 'Plan & Watch',
    description: 'Watch schedule, streaming, and viewing guide',
    category: 'editorial',
    icon: 'Tv',
    defaultProps: { articleCount: 4, kicker: 'Plan & Watch', title: 'NFR Plan & Watch', description: '', ctaText: '', ctaUrl: '', layout: 'grid', showFooterLink: true, background: '', spacing: '', containerWidth: '', cardGap: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      /**
       * HOME-02.04 — the layout switch.
       *
       * `grid` is the stored default AND the value an absent property resolves
       * to, so every layout saved before this shipped renders identically.
       */
      { key: 'layout', label: 'Layout', type: 'select', tab: 'layout', options: [{ value: 'grid', label: 'Equal card grid (default)' }, { value: 'featured-sidebar', label: 'Featured article + related sidebar' }], helpText: 'Featured + sidebar shows the first article large with the rest in a column beside it, stacking on mobile.' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'data', helpText: 'In Featured + sidebar this is the TOTAL: 5 gives one featured article and four in the sidebar.' },
      { key: 'featuredIds', label: 'Pinned articles', type: 'featured', tab: 'data', helpText: 'Shown first, in this order. In Featured + sidebar the FIRST pin becomes the large featured article and never repeats in the sidebar. Remaining slots fill automatically from the content source below.' },
      { key: 'ctaText', label: 'CTA button text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      { key: 'selectionPolicy', label: 'When content is used elsewhere', type: 'select', tab: 'data', options: [{ value: 'strict', label: 'Strict — never repeat an article' }, { value: 'smart-fallback', label: 'Smart fallback — repeat only to avoid an empty section' }, { value: 'independent', label: 'Independent — ignore what other sections used' }], helpText: 'Strict keeps every article on the page unique. Smart fallback re-shows one article only when this section would otherwise be empty.' },
      { key: 'fallbackMinimum', label: 'Fallback minimum cards (1–4)', type: 'number', max: 4, tab: 'data', requires: ['selectionPolicy'], helpText: 'How many articles Smart fallback may re-show. Default 1.' },
      /**
       * HOME-02.05 — the content source, as managed taxonomy.
       *
       * All three NARROW and none widens: leaving them empty is the existing
       * behaviour (this section's own category, any subcategory, any type).
       */
      { key: 'categoryId', label: 'Category', type: 'select', optionsSource: 'categories', tab: 'data', helpText: 'Leave empty to match by section name. Setting it means renaming the category cannot empty this section.' },
      { key: 'subcategoryId', label: 'Subcategory', type: 'select', optionsSource: 'subcategories', tab: 'data', requires: ['categoryId'], helpText: 'Narrows the automatic fill to one subcategory — e.g. NFR TV & Streaming for a streaming shelf. Empty = any subcategory.' },
      { key: 'articleTypes', label: 'Article types', type: 'multiselect', optionsSource: 'articleTypes', tab: 'data', helpText: 'Narrows the automatic fill to these types — e.g. How to Watch. None selected = any type.' },
      { ...GRID_COLUMNS, helpText: 'Desktop columns in the card grid. Leave empty for this section\'s usual four. Ignored in the Featured + sidebar layout.' },
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      CARD_GAP,
      SHOW_FOOTER_LINK,
    ],
  },
  {
    type: 'entertainment',
    label: 'Entertainment & Fan Experiences',
    description: 'Entertainment events, concerts, and fan activities',
    category: 'editorial',
    icon: 'Music',
    defaultProps: { articleCount: 3, kicker: 'Entertainment', title: 'NFR Entertainment & Fan Experiences', description: '', ctaText: '', ctaUrl: '', layout: 'grid', showFooterLink: true, background: '', spacing: '', containerWidth: '', cardGap: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'data' },
      { key: 'featuredIds', label: 'Pinned articles', type: 'featured', tab: 'data', helpText: 'Shown first, in this order. Remaining slots fill automatically from this section.' },
      { key: 'ctaText', label: 'CTA button text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      { key: 'selectionPolicy', label: 'When content is used elsewhere', type: 'select', tab: 'data', options: [{ value: 'strict', label: 'Strict — never repeat an article' }, { value: 'smart-fallback', label: 'Smart fallback — repeat only to avoid an empty section' }, { value: 'independent', label: 'Independent — ignore what other sections used' }], helpText: 'Strict keeps every article on the page unique. Smart fallback re-shows one article only when this section would otherwise be empty.' },
      { key: 'fallbackMinimum', label: 'Fallback minimum cards (1–4)', type: 'number', max: 4, tab: 'data', requires: ['selectionPolicy'], helpText: 'How many articles Smart fallback may re-show. Default 1.' },
      { key: 'categoryId', label: 'Category link (advanced)', type: 'text', tab: 'data', helpText: 'Stable category ID. Leave empty to match by section name — set it so renaming the category cannot empty this section.' },
      LAYOUT_SWITCH,
      GRID_COLUMNS,
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      CARD_GAP,
      SHOW_FOOTER_LINK,
    ],
  },
  {
    type: 'events-shopping',
    label: 'Events & Cowboy Christmas',
    description: 'Shopping events, Cowboy Christmas, and marketplace',
    category: 'editorial',
    icon: 'ShoppingBag',
    defaultProps: { articleCount: 3, kicker: 'Events & Shopping', title: 'NFR Events & Cowboy Christmas', description: '', ctaText: '', ctaUrl: '', layout: 'grid', showFooterLink: true, background: '', spacing: '', containerWidth: '', cardGap: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'data' },
      { key: 'featuredIds', label: 'Pinned articles', type: 'featured', tab: 'data', helpText: 'Shown first, in this order. Remaining slots fill automatically from this section.' },
      { key: 'ctaText', label: 'CTA button text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      { key: 'selectionPolicy', label: 'When content is used elsewhere', type: 'select', tab: 'data', options: [{ value: 'strict', label: 'Strict — never repeat an article' }, { value: 'smart-fallback', label: 'Smart fallback — repeat only to avoid an empty section' }, { value: 'independent', label: 'Independent — ignore what other sections used' }], helpText: 'Strict keeps every article on the page unique. Smart fallback re-shows one article only when this section would otherwise be empty.' },
      { key: 'fallbackMinimum', label: 'Fallback minimum cards (1–4)', type: 'number', max: 4, tab: 'data', requires: ['selectionPolicy'], helpText: 'How many articles Smart fallback may re-show. Default 1.' },
      { key: 'categoryId', label: 'Category link (advanced)', type: 'text', tab: 'data', helpText: 'Stable category ID. Leave empty to match by section name — set it so renaming the category cannot empty this section.' },
      LAYOUT_SWITCH,
      GRID_COLUMNS,
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      CARD_GAP,
      SHOW_FOOTER_LINK,
    ],
  },
  {
    type: 'more-rodeo',
    label: 'More Rodeo: Hubs & Recurring Events',
    description: 'Links to rodeo hubs and recurring event pages',
    category: 'rodeo',
    icon: 'LayoutGrid',
    maxInstances: 1,
    managedAt: { href: ROUTES.ADMIN_RODEO_COVERAGE, label: 'Manage hubs & events' },
    defaultProps: { kicker: 'More Rodeo', title: 'More Rodeo: Hubs & Recurring Events', description: '', defaultTab: 'events', background: '', spacing: '', containerWidth: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      {
        key: 'defaultTab', label: 'Tab shown first', type: 'select', tab: 'data',
        options: [{ value: 'events', label: 'Recurring events (default)' }, { value: 'hubs', label: 'Hubs' }],
        helpText: 'Both tabs are always present. This only decides which one is open when the page loads.',
      },
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
    ],
  },
  {
    type: 'learning',
    label: 'Rodeo 101 — Rules, Formats & History',
    description: 'Educational content about rodeo rules and history',
    category: 'editorial',
    icon: 'BookOpen',
    defaultProps: { articleCount: 4, kicker: 'Rodeo 101', title: 'Rules, Formats & Rodeo History', description: '', ctaText: '', ctaUrl: '', layout: 'grid', background: '', spacing: '', containerWidth: '', cardGap: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'data' },
      { key: 'featuredIds', label: 'Pinned articles', type: 'featured', tab: 'data', helpText: 'Shown first, in this order. Remaining slots fill automatically from the content source below.' },
      { key: 'ctaText', label: 'CTA button text', type: 'text', tab: 'actions' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'actions', requires: ['ctaText'] },
      /**
       * HOME-02.06 — Rodeo 101's own content source.
       *
       * Until now this section had NO content control: it took whatever the
       * global `ArticleType.evergreen` flag happened to mark, which is a
       * site-wide setting also read by the article editor and the
       * structured-data path. Narrowing the section therefore meant changing
       * something global, so a module about rules and history showed streaming,
       * ticket, travel and performance-times articles.
       *
       * Leaving all three empty preserves exactly that evergreen behaviour, so
       * the layout stored on the live site is unaffected until an editor
       * configures it.
       */
      { key: 'categoryId', label: 'Category', type: 'select', optionsSource: 'categories', tab: 'data', helpText: 'Restrict to one category. Empty = draw from every category, as now.' },
      { key: 'subcategoryId', label: 'Subcategory', type: 'select', optionsSource: 'subcategories', tab: 'data', requires: ['categoryId'], helpText: 'Restrict to one subcategory. Empty = any.' },
      { key: 'articleTypes', label: 'Article types', type: 'multiselect', optionsSource: 'articleTypes', tab: 'data', helpText: 'Pick the educational types this module should show — e.g. Rules & Format, History, Records & Past Winners. None selected = the site-wide evergreen types, as before.' },
      { key: 'selectionPolicy', label: 'When content is used elsewhere', type: 'select', tab: 'data', options: [{ value: 'strict', label: 'Strict — never repeat an article' }, { value: 'smart-fallback', label: 'Smart fallback — repeat only to avoid an empty section' }, { value: 'independent', label: 'Independent — ignore what other sections used' }], helpText: 'This module resolves after the others, so Strict can leave it short when the sections above have taken its articles. Smart fallback re-shows the minimum needed.' },
      { key: 'fallbackMinimum', label: 'Fallback minimum cards (1–4)', type: 'number', max: 4, tab: 'data', requires: ['selectionPolicy'], helpText: 'How many articles Smart fallback may re-show. Default 1.' },
      LAYOUT_SWITCH,
      GRID_COLUMNS,
      CONTENT_WIDTH,
      ...BAND_APPEARANCE,
      CARD_GAP,
      /*
        NO "show the archive link" control here, unlike the sibling bands: this
        module already suppresses its footer link automatically whenever the
        heading carries a CTA to the same destination (HOME-02.07). A manual
        toggle would be a second, conflicting authority over one link.
      */
    ],
  },
  /* ── Premium blocks (homepage) ────────────────────────────────── */
  SHARED_RICH_TEXT_BLOCK,
  SHARED_IMAGE_TEXT_BLOCK,
  {
    type: 'stats-banner',
    label: 'Stats Banner',
    description: 'Highlight row of key statistics or numbers',
    category: 'info',
    icon: 'BarChart3',
    duplicatable: true,
    maxInstances: 3,
    defaultProps: {
      title: '', stat1Label: '', stat1Value: '', stat2Label: '', stat2Value: '', stat3Label: '', stat3Value: '', stat4Label: '', stat4Value: '',
      background: '', spacing: '', containerWidth: '', cardGap: '',
    },
    editableProps: [
      { key: 'title', label: 'Section title', type: 'text', tab: 'content' },
      { key: 'stat1Label', label: 'Stat 1 label', type: 'text', tab: 'content' },
      { key: 'stat1Value', label: 'Stat 1 value', type: 'text', tab: 'content', requires: ['stat1Label'] },
      { key: 'stat2Label', label: 'Stat 2 label', type: 'text', tab: 'content' },
      { key: 'stat2Value', label: 'Stat 2 value', type: 'text', tab: 'content', requires: ['stat2Label'] },
      { key: 'stat3Label', label: 'Stat 3 label', type: 'text', tab: 'content' },
      { key: 'stat3Value', label: 'Stat 3 value', type: 'text', tab: 'content', requires: ['stat3Label'] },
      { key: 'stat4Label', label: 'Stat 4 label', type: 'text', tab: 'content' },
      { key: 'stat4Value', label: 'Stat 4 value', type: 'text', tab: 'content', requires: ['stat4Label'] },
      {
        key: 'columns', label: 'Stats per row (2–4)', type: 'number', min: 2, max: 4, tab: 'layout',
        helpText: 'Desktop columns. Four is the existing value; the row is always two across on mobile. A stat with no label or no value is not drawn, so a banner with three filled stats and four columns leaves a gap — set this to match.',
      },
      CONTENT_WIDTH,
      /*
        `background` is offered but the banner keeps painting charcoal while it
        is unset, because the shared `ink` surface adds a bottom rule this block
        has never had. See `StatsBanner`.
      */
      ...BAND_APPEARANCE,
      CARD_GAP,
    ],
  },
  SHARED_CTA_BANNER,
  SHARED_FAQ_BLOCK,
  {
    type: 'newsletter-signup',
    label: 'Newsletter Signup (retired)',
    /**
     * RETIRED — owner decision D-11 (Stage 05).
     *
     * This block rendered a styled email form with a `readOnly` input and a
     * button carrying no handler: a visitor could click it and nothing happened.
     * No address was ever captured, so no personal data was collected — but it
     * was a broken promise on a live publication. The Website Experience
     * Blueprint had already recorded that it should stay hidden until a
     * subscription backend exists; that decision was never enforced.
     *
     * Retired rather than deleted so a stored layout containing it remains
     * valid and editable. It is unavailable in the block library, absent from
     * default layouts, and has no renderer — see `SectionDef.retired`.
     *
     * No subscription backend was created and no provider was introduced.
     */
    description: 'Retired: the newsletter block is unavailable until a subscription backend and consent workflow are approved.',
    category: 'cta',
    icon: 'Mail',
    maxInstances: 2,
    duplicatable: true,
    retired: true,
    defaultProps: { title: 'Stay Updated', description: 'Get the latest NFR coverage delivered to your inbox.', ctaText: 'Subscribe', placeholderText: 'Enter your email' },
    editableProps: [
      { key: 'title', label: 'Heading', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
      { key: 'ctaText', label: 'Button text', type: 'text', tab: 'content' },
      { key: 'placeholderText', label: 'Placeholder', type: 'text', tab: 'content' },
    ],
  },
];

/* ── Section landing sections ───────────────────────────────────── */

const SECTION_LANDING_SECTIONS: SectionDef[] = [
  {
    type: 'landing-hero',
    label: 'Section Hero Banner',
    description: 'Top hero banner for section landing pages',
    category: 'hero',
    icon: 'Layout',
    required: true,
    maxInstances: 1,
    defaultProps: { kicker: '', title: '', description: '', heroImageUrl: '' },
    editableProps: [
      { key: 'heroImageUrl', label: 'Hero image', type: 'image', tab: 'content' },
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
    ],
  },
  {
    type: 'landing-featured',
    label: 'Featured Story',
    description: 'Highlighted featured article for the section',
    category: 'editorial',
    icon: 'Star',
    maxInstances: 1,
    defaultProps: { ctaText: 'Read Full Story', featuredIds: '' },
    editableProps: [
      { key: 'featuredIds', label: 'Featured article', type: 'featured', tab: 'content', helpText: 'Pick a featured story. Empty = newest article in this section.' },
      { key: 'ctaText', label: 'CTA text', type: 'text', tab: 'content' },
    ],
  },
  {
    type: 'landing-grid',
    label: 'Article Grid',
    description: 'Paginated grid of section articles',
    category: 'content',
    icon: 'Grid',
    maxInstances: 1,
    defaultProps: { articleCount: 9, ctaText: 'View Category Archive' },
    editableProps: [
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'content' },
      { key: 'ctaText', label: 'CTA text', type: 'text', tab: 'content' },
    ],
  },
  {
    type: 'landing-stat-pills',
    label: 'Stat Pills (show/hide)',
    /**
     * Stage 04 Task E — this is a VISIBILITY TOGGLE, not a rendered block, and
     * that is by design. `resolveSectionLandingSlots` reads whether this slot is
     * present and visible, derives `pillsVisible` from it, then skips it; the
     * pills themselves are rendered inside the hero. It therefore has, and
     * should have, no `blockRegistry` entry.
     *
     * The previous `defaultProps.pills[]` array was read by nothing — the pill
     * labels and values are computed in `LandingHeroBlock` from live article
     * counts — so it is removed rather than left looking configurable.
     */
    description: 'Shows or hides the stat badges inside the section hero. Values are calculated automatically.',
    category: 'info',
    icon: 'BarChart',
    maxInstances: 1,
    defaultProps: {},
    editableProps: [],
  },
  {
    type: 'landing-competition-disciplines',
    label: 'Discipline Guides',
    /**
     * REGISTERED IN STAGE 07 TASK E.
     *
     * Before this it had a renderer in `blockRegistry` but NO definition
     * anywhere, so `resolveSectionLandingSlots` injected it and the block
     * printed two headings - "Championship Disciplines" and "NFR Discipline
     * Guides" - that no administrator could reach, reorder, hide or edit. It was
     * the clearest remaining case of public copy with no owner in the Admin.
     *
     * Now a real definition: addable, orderable, hideable, with its kicker,
     * heading and description editable. `defaultProps` carry the exact strings
     * the block hardcoded, so a page that does not set them renders byte-for-byte
     * what it rendered before.
     *
     * `excludeFromDefaults` keeps it out of the five default section-landing
     * layouts. Only the Competition section has disciplines, so seeding it
     * everywhere would place a block that renders nothing on four pages. The
     * resolver still injects it on Competition when no stored slot exists, so
     * the current public page is unchanged until an operator takes control of it.
     *
     * The data stays with the existing `getAllDisciplines()` call - no second
     * competition data source, and no duplication of the section resolver.
     */
    description: 'Grid of links to the NFR discipline guides. Only the Competition section has disciplines to show; on other sections this block renders nothing.',
    category: 'rodeo',
    icon: 'Grid',
    maxInstances: 1,
    excludeFromDefaultsIn: ['section-landing'],
    defaultProps: { kicker: 'Championship Disciplines', title: 'NFR Discipline Guides', description: '' },
    editableProps: [
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Heading', type: 'text', tab: 'content' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
    ],
  },
  SHARED_RICH_TEXT_BLOCK,
  SHARED_CTA_BANNER,
];

/* ── Detail template sections ───────────────────────────────────── */

const DETAIL_TEMPLATE_SECTIONS: SectionDef[] = [
  {
    type: 'detail-hero',
    label: 'Page Hero (retired)',
    /**
     * RETIRED IN STAGE 07 - owner decision D-02, approved as Option B:
     * "the three inert detail markers (detail-hero, detail-body, detail-faq) are
     * confirmed for removal rather than promotion."
     *
     * It never had a renderer. The entity hero on every detail page is rendered
     * by the route from the CMS record, so this definition advertised control
     * that did not exist: an operator could set `heroImageUrl`, save, and see
     * nothing change. `showImage` was declared `text` while defaulting to a
     * boolean, so it could not have worked either.
     *
     * RETIRED, NOT DELETED. Deleting the definition would remove the type from
     * `getKnownSectionTypes`, so `saveDraft` would reject any stored layout that
     * still contains a `detail-hero` slot - locking an operator out of editing a
     * page they never touched. Stage 04 found zero PageLayout rows in the
     * development and test databases, but PRODUCTION HAS NEVER BEEN INSPECTED,
     * so such a layout may exist. Physical deletion is deferred until the
     * production inventory is run or the owner confirms no layouts exist.
     *
     * `required` is also dropped: a required block with no renderer could be
     * neither removed nor hidden in the Builder while contributing nothing.
     */
    description: 'Retired. The page hero is rendered by the template from the CMS record.',
    category: 'hero',
    icon: 'Layout',
    retired: true,
    retiredBy: 'D-02 (Stage 07)',
    maxInstances: 1,
    defaultProps: { showImage: true, heroImageUrl: '' },
    editableProps: [
      { key: 'heroImageUrl', label: 'Override hero image', type: 'image', tab: 'content' },
      { key: 'showImage', label: 'Show hero image', type: 'text', tab: 'content' },
    ],
  },
  {
    type: 'detail-body',
    label: 'Main Content (retired)',
    /**
     * RETIRED IN STAGE 07 - owner decision D-02 (Option B). No renderer, no
     * props, no contract: it declared `defaultProps: {}` and `editableProps: []`,
     * so it was a marker for a region the route owns and the Builder cannot
     * touch. The article body belongs to the CMS record.
     *
     * Retained as a definition for the same stored-layout safety reason as
     * `detail-hero`. `required` dropped for the same reason.
     */
    description: 'Retired. The main content is the CMS record body, rendered by the template.',
    category: 'content',
    icon: 'FileText',
    retired: true,
    retiredBy: 'D-02 (Stage 07)',
    maxInstances: 1,
    defaultProps: {},
    editableProps: [],
  },
  {
    type: 'detail-related',
    label: 'Related Content',
    description: 'Related articles grid below the main content',
    category: 'editorial',
    icon: 'Link',
    maxInstances: 1,
    defaultProps: { articleCount: 3, title: 'Related Coverage' },
    editableProps: [
      { key: 'title', label: 'Section title', type: 'text', tab: 'content' },
      { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES, tab: 'content' },
    ],
  },
  {
    type: 'detail-faq',
    label: 'FAQ Section (retired - use the FAQ Section block)',
    /**
     * RETIRED IN STAGE 07 - owner decision D-02 (Option B), and SUPERSEDED.
     *
     * It had no renderer and only a `title` prop, so it could never have shown a
     * question or an answer. The replacement is the shared `faq-block`, which
     * Stage 07 Task D added to this family: it has a real renderer and five
     * question/answer pairs, so the FAQ region the directive asks for is now
     * genuinely editable rather than a heading with nothing under it.
     *
     * Retained as a definition for stored-layout safety (see `detail-hero`).
     */
    description: 'Retired. Use the FAQ Section block, which renders real questions and answers.',
    category: 'info',
    icon: 'HelpCircle',
    retired: true,
    retiredBy: 'D-02 (Stage 07)',
    maxInstances: 1,
    defaultProps: { title: 'Frequently Asked Questions' },
    editableProps: [
      { key: 'title', label: 'Section title', type: 'text', tab: 'content' },
    ],
  },
  {
    type: 'detail-cta',
    label: 'Call to Action',
    description: 'Bottom CTA for article pages',
    category: 'cta',
    icon: 'Megaphone',
    maxInstances: 1,
    defaultProps: { ctaText: '', ctaUrl: '' },
    editableProps: [
      { key: 'ctaText', label: 'CTA text', type: 'text', tab: 'content' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'content', requires: ['ctaText'] },
    ],
  },
  /* -- Approved appendage regions (Stage 07 Task D) -------------------
   *
   * Owner decision D-02 was approved as Option B: "shared structured editorial
   * templates, WITH OPTIONAL APPROVED APPENDAGE SECTIONS". These four are those
   * sections. Each already has a working renderer proven by the Stage 03
   * registry contract, so adding it to this family gives the seven detail
   * templates real presentation control rather than another inert marker.
   *
   * What they deliberately are NOT: a replacement for the structured core. The
   * title, body, metadata, breadcrumbs and entity relationships stay owned by
   * the CMS record and rendered by the route. These blocks compose AROUND that
   * core, below the structured content, exactly where `ArticleAppendageSlots`
   * already places appendage slots in all seven public routes.
   *
   * Per D-03 the layout is TEMPLATE-level: one layout per `template:*` key,
   * shared by every entity of that type. No per-entity override is introduced,
   * because the approved architecture does not authorise one.
   *
   * Instance caps are per-family so a detail page cannot become an unbounded
   * free-form page - the Stage 02 guard against scope creep into a free-form
   * builder (architecture section 10).
   */
  // Referenced by IDENTITY, never cloned. Stage 04 Task B made a shared block a
  // single definition object so two families could not carry divergent caps, and
  // `tests/stage04-property-fixes.test.ts` asserts that identity. The per-family
  // caps and default-layout exclusions therefore live on the shared objects
  // themselves (`familyLimits`, `excludeFromDefaultsIn`), not on a copy made
  // here - a spread would have silently reintroduced the divergence Stage 04
  // removed.
  SHARED_RICH_TEXT_BLOCK,
  SHARED_IMAGE_TEXT_BLOCK,
  SHARED_FAQ_BLOCK,
  SHARED_CTA_BANNER,
];

/* ── Directory sections ─────────────────────────────────────────── */

const DIRECTORY_SECTIONS: SectionDef[] = [
  {
    type: 'directory-hero',
    label: 'Directory Hero',
    /**
     * GIVEN A REAL RENDERER IN STAGE 07 TASK F.
     *
     * Previously the two directory routes read `title` and `description` out of
     * this slot and rendered them inside their own header markup, while
     * `heroImageUrl` was resolved and then silently dropped. So the block was
     * half-wired: editing the text worked, editing the image did nothing, and
     * because no renderer produced an element there was no `data-slot-id`, which
     * made the block unclickable on the Stage 06 canvas.
     *
     * `DirectoryHeroBlock` now renders the whole header, including the image,
     * and the routes delegate to it. One H1 still, in the same position.
     *
     * `kicker` is new and editable; its default is the string the routes
     * hardcoded ("Directory"), so unset layouts render as before.
     */
    description: 'Heading block at the top of a directory listing page.',
    category: 'hero',
    icon: 'Layout',
    required: true,
    maxInstances: 1,
    defaultProps: { kicker: 'Directory', title: '', description: '', heroImageUrl: '' },
    editableProps: [
      { key: 'heroImageUrl', label: 'Hero image', type: 'image', tab: 'content' },
      { key: 'kicker', label: 'Kicker', type: 'text', tab: 'content' },
      { key: 'title', label: 'Title', type: 'text', tab: 'content', helpText: 'Empty = the default heading for this directory.' },
      { key: 'description', label: 'Description', type: 'textarea', tab: 'content' },
    ],
  },
  {
    type: 'directory-grid',
    label: 'Entity Listing',
    /**
     * THE REQUIRED-BLOCK CONTRADICTION, RESOLVED IN STAGE 07 TASK F.
     *
     * This block was `required: true` AND had no renderer. An operator could
     * therefore neither remove it nor hide it, and it contributed nothing to the
     * page - the worst of both states, and the reason the Stage 06 handover
     * flagged it as unsavable-if-deleted.
     *
     * The directive requires the contradiction to be resolved "atomically with
     * the new directory rendering design", and there were two ways to do it:
     * drop `required` and delete the block, or make `required` TRUE by giving it
     * a renderer. The second is correct, because the thing it represents - the
     * search form, the result count, the entries and the pagination - really is
     * mandatory on a listing page and really is already on it. Deleting the
     * block would have left the listing unrepresented in the Builder, which is
     * the dishonesty this programme exists to remove.
     *
     * So `required` stays and is now truthful, and `systemContent` records the
     * other half of the truth: the Builder owns WHERE the listing sits, and
     * nothing else. The entries come from the route's authoritative database
     * query (`listPublicCompetitors` / `listPublicVenues`) - never from layout
     * JSON, so no competitor or venue record is ever duplicated into a slot.
     *
     * `columns` was declared and ignored. It is now consumed by the renderer and
     * clamped, so the one control this block advertises actually works.
     */
    description: 'The search form, entries and pagination. Built from the live database; the Builder sets only where it appears.',
    category: 'directory',
    icon: 'Grid',
    required: true,
    systemContent: true,
    maxInstances: 1,
    defaultProps: { columns: 3 },
    editableProps: [
      { key: 'columns', label: 'Grid columns', type: 'number', min: 1, max: 4, tab: 'layout' },
    ],
  },
  {
    type: 'directory-cta',
    label: 'Call to Action',
    description: 'Bottom CTA for directory pages',
    category: 'cta',
    icon: 'Megaphone',
    maxInstances: 1,
    defaultProps: { ctaText: '', ctaUrl: '' },
    editableProps: [
      { key: 'ctaText', label: 'CTA text', type: 'text', tab: 'content' },
      { key: 'ctaUrl', label: 'CTA link URL', type: 'url', tab: 'content', requires: ['ctaText'] },
    ],
  },
  /**
   * One approved presentation block for directories (Stage 07 Task F).
   *
   * Before this a directory layout held exactly three slots, two of which were
   * fixed, so "meaningful presentation editing" amounted to a heading and a
   * button. `rich-text-block` lets an operator put an explanatory paragraph
   * above or below the listing - a real composition decision - without touching
   * the listing itself, which stays required and database-owned.
   *
   * Capped at 2 per directory. Nothing is added that could remove required
   * directory functionality, and no filter, sort or personalisation control is
   * introduced: the directive forbids speculative controls, and Stage 06 has a
   * test asserting the inspector never mentions them.
   */
  // Library-only here, for the same reason as the detail appendages: the two
  // live directory pages must render exactly what they render today until an
  // operator adds a block deliberately. Referenced by identity; the directory
  // cap and exclusion live on the shared definition.
  SHARED_RICH_TEXT_BLOCK,
];

/* ── Registry map ───────────────────────────────────────────────── */

const PAGE_FAMILY_REGISTRY: Record<string, SectionDef[]> = {
  homepage: HOMEPAGE_SECTIONS,
  'section-landing': SECTION_LANDING_SECTIONS,
  'detail-template': DETAIL_TEMPLATE_SECTIONS,
  'directory': DIRECTORY_SECTIONS,
};

/* ── Lookups ────────────────────────────────────────────────────── */

export function getSectionsForFamily(family: string): SectionDef[] {
  return PAGE_FAMILY_REGISTRY[family] ?? [];
}

export function getPageFamily(pageKey: string): string {
  if (pageKey === 'homepage') return 'homepage';
  if (pageKey.startsWith('section:')) return 'section-landing';
  if (pageKey.startsWith('template:')) return 'detail-template';
  if (pageKey.startsWith('directory:')) return 'directory';
  return 'unknown';
}

export function buildDefaultSlots(family: string): SectionSlot[] {
  const defs = getSectionsForFamily(family);
  const seen = new Set<string>();
  return defs
    .filter((def) => {
      // Retired blocks are never placed in a default layout (Stage 05 D-11,
      // Stage 07 D-02).
      if (def.retired) return false;
      // Offered in the library but not seeded into THIS family's default
      // layout (Stage 07 - see `excludeFromDefaultsIn`).
      if (def.excludeFromDefaultsIn?.includes(family)) return false;
      if (seen.has(def.type)) return false;
      seen.add(def.type);
      return true;
    })
    .map((def, i) => ({
      id: defaultSlotId(family, def.type),
      sectionType: def.type,
      visible: true,
      order: i,
      props: { ...def.defaultProps },
    }));
}

/**
 * Deterministic id for a slot in a DEFAULT layout (Stage 06).
 *
 * This replaced `generateBlockId()` inside `buildDefaultSlots`, and the reason
 * is a defect browser verification caught that no unit test could.
 *
 * A page with no stored `PageLayout` row renders registry defaults. Those
 * defaults were computed TWICE and independently: once in the browser by the
 * Builder (to populate its structure tree) and once on the server by
 * `resolveSections` (to render the page in the canvas iframe). Each call minted
 * fresh random UUIDs, so the tree's ids and the canvas's `data-slot-id`s never
 * matched — click-to-select and tree-to-canvas highlighting silently did
 * nothing. With zero `PageLayout` rows in the development and test databases,
 * that meant EVERY page.
 *
 * A default layout is a pure function of (family, section type), so its ids can
 * be too. Any two computations now agree, and selection works before a draft
 * has ever been saved.
 *
 * Properties relied on elsewhere: unique within a family (types are deduped
 * above), stable across processes and reloads, and matching the canvas bridge's
 * `^[A-Za-z0-9_-]{1,64}$` allow-list. The `default-` prefix cannot collide with
 * a stored id, which is a UUID or `blk_…`.
 */
export function defaultSlotId(family: string, sectionType: string): string {
  return `default-${family}-${sectionType}`;
}

export function getAllFamilies(): string[] {
  return Object.keys(PAGE_FAMILY_REGISTRY);
}

/**
 * Blocks an admin may ADD to this family. Retired blocks are excluded, so the
 * Builder's library cannot offer them (Stage 05 D-11). Use
 * `getKnownSectionTypes` for validating what a stored layout may legitimately
 * still contain.
 */
export function getAvailableBlockTypes(family: string): SectionDef[] {
  const all = getSectionsForFamily(family);
  const seen = new Set<string>();
  return all.filter((d) => {
    if (d.retired) return false;
    if (seen.has(d.type)) return false;
    seen.add(d.type);
    return true;
  });
}

/**
 * Every section type a stored layout for this family may legitimately contain,
 * including retired ones. Save validation uses this so a layout stored before a
 * block was retired stays editable; the block library uses
 * `getAvailableBlockTypes`, so it can never be added again.
 */
export function getKnownSectionTypes(family: string): Map<string, SectionDef> {
  const map = new Map<string, SectionDef>();
  for (const d of getSectionsForFamily(family)) if (!map.has(d.type)) map.set(d.type, d);
  return map;
}

/** Whether a section type has been retired and should no longer be offered. */
export function isRetiredSectionType(family: string, type: string): boolean {
  return getKnownSectionTypes(family).get(type)?.retired === true;
}

export function getBlockCategories(family: string): BlockCategory[] {
  const blocks = getAvailableBlockTypes(family);
  const cats = new Set<BlockCategory>();
  for (const b of blocks) cats.add(b.category);
  return [...cats];
}

export function countBlockInstances(slots: SectionSlot[], blockType: string): number {
  return slots.filter((s) => s.sectionType === blockType).length;
}

/**
 * The instance cap that applies to a block on a given page family (Stage 04
 * Task B). `familyLimits` wins where present, so a multi-family block can carry
 * a stricter cap on one family than another and have it actually enforced.
 */
export function resolveMaxInstances(blockDef: SectionDef, family?: string): number | undefined {
  if (family && blockDef.familyLimits && family in blockDef.familyLimits) {
    return blockDef.familyLimits[family];
  }
  return blockDef.maxInstances;
}

export function canAddBlock(slots: SectionSlot[], blockDef: SectionDef, family?: string): boolean {
  const max = resolveMaxInstances(blockDef, family);
  if (max === undefined) return true;
  return countBlockInstances(slots, blockDef.type) < max;
}

export function ensureSlotIds(slots: SectionSlot[]): SectionSlot[] {
  return slots.map((s) => ({
    ...s,
    id: s.id || generateBlockId(),
  }));
}

/* ── Known page keys ────────────────────────────────────────────── */

export const KNOWN_PAGE_KEYS = [
  'homepage',
  'section:competition',
  'section:entertainment',
  'section:events-shopping',
  'section:plan-watch',
  'section:rodeo-events',
  'template:article',
  'template:rodeo-hub',
  'template:rodeo-edition',
  'template:discipline',
  'template:category',
  'template:info-page',
  'template:competitor',
  'template:venue',
  'directory:competitors',
  'directory:venues',
] as const;

export type KnownPageKey = (typeof KNOWN_PAGE_KEYS)[number];

export const PAGE_KEY_LABELS: Record<string, string> = {
  homepage: 'Homepage',
  'section:competition': 'Section — Competition',
  'section:entertainment': 'Section — Entertainment',
  'section:events-shopping': 'Section — Events & Shopping',
  'section:plan-watch': 'Section — Plan & Watch',
  'section:rodeo-events': 'Section — Rodeo Events',
  'template:article': 'Template — Article Detail',
  'template:rodeo-hub': 'Template — Rodeo Hub / Event',
  'template:rodeo-edition': 'Template — Annual Edition',
  'template:discipline': 'Template — Discipline Guide',
  'template:category': 'Template — Category Archive',
  'template:info-page': 'Template — Information & Policy Page',
  'template:competitor': 'Template — Competitor Detail',
  'template:venue': 'Template — Venue Detail',
  'directory:competitors': 'Directory — Competitors',
  'directory:venues': 'Directory — Venues',
};

const DEAD_PAGE_KEYS = new Set<string>([]);

export const ADMIN_VISIBLE_PAGE_KEYS = KNOWN_PAGE_KEYS.filter((k) => !DEAD_PAGE_KEYS.has(k));

export { HOMEPAGE_SECTIONS, SECTION_LANDING_SECTIONS, DETAIL_TEMPLATE_SECTIONS, DIRECTORY_SECTIONS };
