/**
 * FIX-02 — shared appearance resolution for Page Builder sections.
 *
 * WHAT THIS REPLACES. Eight homepage sections each hardcoded their surface:
 * `bg-[#F7F3EA] text-[#0F1115] py-16 border-b border-stone-300` and three
 * variations of it. An editor could not change a band's background, its
 * vertical rhythm or its content width, and two sections that look like
 * siblings offered different controls for no reason anyone could state.
 *
 * WHY THE CLASS LIST IS CLOSED, AND SHORT. The dark theme (TH-01) is applied by
 * CSS that overrides SPECIFIC utility classes — `app/globals.css` keys on
 * `.bg-[#F7F3EA]`, `.bg-[#FFFFFF]`, `.bg-white`, `.bg-stone-50`,
 * `.text-[#0F1115]` and so on. A background this module emitted that the theme
 * CSS did not already know about would look right in light mode and stay
 * stubbornly light in dark mode. So the four backgrounds here are exactly the
 * four surfaces the site already paints, each with the text and border colour
 * it is already paired with, and every class below already appears literally in
 * the section components. Nothing new has to be added to the theme, and nothing
 * can be hand-written into a layout: the values are a closed `select`, checked
 * server-side by `validateOneProp`, so no arbitrary CSS can reach the page.
 *
 * WHY AN ABSENT VALUE IS NOT A DEFAULT HERE. Each section keeps its OWN current
 * surface as the fallback it passes in — Latest Coverage is sand with `py-14`,
 * Quick Access is navy with `py-12`, Entertainment is navy with `py-16`. A
 * single module-wide default would have quietly restyled three live bands the
 * moment this shipped. An unconfigured section therefore renders the exact
 * class string it rendered before.
 *
 * No `server-only` marker: the resolvers and the client section components both
 * read this, for the same reason `slotProps.ts` carries none.
 */

/* ── Backgrounds ─────────────────────────────────────────────────── */

export const SECTION_BACKGROUNDS = ['none', 'sand', 'white', 'navy', 'ink'] as const;
export type SectionBackground = (typeof SECTION_BACKGROUNDS)[number];

/** Whether a background wants light-on-dark content. Drives headings and cards. */
export type SurfaceTone = 'light' | 'dark';

interface BackgroundSpec {
  /** Background + text + bottom-border classes, as the sections already write them. */
  surface: string;
  tone: SurfaceTone;
}

const BACKGROUNDS: Record<SectionBackground, BackgroundSpec> = {
  /**
   * No surface of its own — the block sits on the page background and adds no
   * bottom rule. This is what the three in-flow content blocks (Rich Text,
   * Image + Text, FAQ) do today, so it is their default and their "off".
   * Tone is `light` because their text classes (`text-[#0F1115]`,
   * `text-stone-700`) are the ones the dark theme already re-maps.
   */
  none: { surface: '', tone: 'light' },
  sand: { surface: 'bg-[#F7F3EA] text-[#0F1115] border-b border-stone-300', tone: 'light' },
  white: { surface: 'bg-[#FFFFFF] text-[#0F1115] border-b border-stone-300', tone: 'light' },
  navy: { surface: 'bg-[#1E293B] text-white border-b border-white/10', tone: 'dark' },
  ink: { surface: 'bg-[#0F1115] text-white border-b border-white/10', tone: 'dark' },
};

/** For a band that always paints a surface. `none` is not offered. */
export const SECTION_BACKGROUND_OPTIONS: { value: SectionBackground; label: string }[] = [
  { value: 'sand', label: 'Sand (light)' },
  { value: 'white', label: 'White (light)' },
  { value: 'navy', label: 'Navy (dark)' },
  { value: 'ink', label: 'Charcoal (dark)' },
];

/** For an in-flow content block, where "no surface" is the existing default. */
export const CONTENT_BACKGROUND_OPTIONS: { value: SectionBackground; label: string }[] = [
  { value: 'none', label: 'None (page background)' },
  ...SECTION_BACKGROUND_OPTIONS,
];

/* ── Vertical rhythm ─────────────────────────────────────────────── */

export const SECTION_SPACINGS = ['compact', 'normal', 'roomy'] as const;
export type SectionSpacing = (typeof SECTION_SPACINGS)[number];

const SPACINGS: Record<SectionSpacing, string> = {
  compact: 'py-10',
  normal: 'py-16',
  roomy: 'py-24',
};

export const SECTION_SPACING_OPTIONS: { value: SectionSpacing; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'normal', label: 'Normal' },
  { value: 'roomy', label: 'Roomy' },
];

/* ── Content width ───────────────────────────────────────────────── */

export const SECTION_WIDTHS = ['narrow', 'standard', 'wide'] as const;
export type SectionWidth = (typeof SECTION_WIDTHS)[number];

/**
 * `standard` is the 1280px measure every homepage band uses today, so it is
 * both the default and what an absent value resolves to.
 */
const WIDTHS: Record<SectionWidth, string> = {
  narrow: 'max-w-[1024px]',
  standard: 'max-w-[1280px]',
  wide: 'max-w-[1536px]',
};

export const SECTION_WIDTH_OPTIONS: { value: SectionWidth; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'standard', label: 'Standard' },
  { value: 'wide', label: 'Wide' },
];

/* ── Card gaps ───────────────────────────────────────────────────── */

export const CARD_GAPS = ['tight', 'normal', 'loose'] as const;
export type CardGap = (typeof CARD_GAPS)[number];

const CARD_GAP_CLASSES: Record<CardGap, string> = {
  tight: 'gap-4',
  normal: 'gap-6',
  loose: 'gap-8',
};

export const CARD_GAP_OPTIONS: { value: CardGap; label: string }[] = [
  { value: 'tight', label: 'Tight' },
  { value: 'normal', label: 'Normal' },
  { value: 'loose', label: 'Loose' },
];

export function cardGapClass(gap: CardGap | undefined): string {
  return CARD_GAP_CLASSES[gap ?? 'normal'];
}

/* ── Resolution ──────────────────────────────────────────────────── */

export interface SectionShellInput {
  background?: SectionBackground;
  spacing?: SectionSpacing;
  width?: SectionWidth;
}

export interface SectionShellDefaults {
  /** The section's existing background, used when the editor has set none. */
  background: SectionBackground;
  /** The section's existing padding class, e.g. `py-14`. Preserved verbatim. */
  padding: string;
}

export interface SectionShell {
  /** Everything the `<section>` element needs after `w-full`. */
  sectionClass: string;
  /** Everything the inner container needs after `mx-auto px-4 sm:px-6 lg:px-8`. */
  containerClass: string;
  tone: SurfaceTone;
  /** True when the surface is dark — the shape `SectionHeading` takes. */
  dark: boolean;
}

/**
 * Build a section's shell from its configured appearance and its own defaults.
 *
 * An unset property falls back to the section's existing value, so a layout
 * saved before FIX-02 produces a byte-identical class string.
 */
export function sectionShell(input: SectionShellInput, defaults: SectionShellDefaults): SectionShell {
  const bg = BACKGROUNDS[input.background ?? defaults.background] ?? BACKGROUNDS[defaults.background];
  const padding = input.spacing ? SPACINGS[input.spacing] : defaults.padding;
  const width = WIDTHS[input.width ?? 'standard'];
  return {
    sectionClass: `${bg.surface} ${padding}`.trim(),
    containerClass: width,
    tone: bg.tone,
    dark: bg.tone === 'dark',
  };
}
