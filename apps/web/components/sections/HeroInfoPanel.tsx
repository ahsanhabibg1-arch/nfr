import React from 'react';
import { CtaButton, CtaIconGlyph } from '../ui/CtaButton';
import {
  HERO_ACCENT_HEX,
  type HeroActionRendered,
  type HeroInfoItem,
  type HeroPanelLayout,
  type HeroPanelSurface,
  type HeroPanelAccent,
  type HeroPanelAccentColor,
  type HeroPanelSpacing,
  type HeroCtaAlign,
} from '../../lib/cms/heroPanel';

/**
 * MON-02 — the Editorial Hero's optional information & action panel.
 *
 * A SEPARATE FILE, not an inline fragment in `EditorialHero`. The hero is
 * already a long component carrying the lead stage, the scrim, the byline and
 * the secondary card row; adding four presentation vocabularies and a button
 * row inline would have made the one place an operator's "the panel is
 * overlapping the headline" report has to be investigated the hardest file in
 * the section folder to read.
 *
 * NO `'use client'`, no state and no handlers. The hero stopped needing them in
 * Stage 08 Task H, when its click handlers became real anchors, and this panel
 * must not reintroduce them: every button here is a `CtaButton`, which is a
 * link.
 *
 * THE OVERLAP RULE, §9. Nothing here is absolutely positioned and nothing is
 * given a fixed height. The panel is a block in the hero's normal flow, so it
 * occupies real space between the description and the byline and cannot be
 * drawn over either. A long value wraps and grows the panel, which grows the
 * hero — the behaviour §9 asks for in place of clipping.
 *
 * EVERY COLOUR IS WRITTEN FOR A DARK BACKDROP, because the hero band is always
 * `#0F1115` with a gradient scrim over the image. That is why these three
 * surfaces are not the shared `sectionAppearance` set: there is no light
 * variant of this surface to offer, and offering one would produce an
 * unreadable plate.
 */

const GOLD = '#D5AA60';

const SURFACES: Record<HeroPanelSurface, string> = {
  /** Frosted charcoal: the image stays faintly visible behind the facts. */
  translucent: 'bg-[#0F1115]/55 backdrop-blur-sm border border-white/15',
  ink: 'bg-[#0F1115]/90 border border-white/10',
  outline: 'bg-transparent border border-white/25',
};

/**
 * MON-05 — the ACCENT, as a CSS custom property rather than three class sets.
 *
 * The edge, the labels and the divider all take the same colour, so it is set
 * once on the panel element and read by everything inside it. The value is one
 * of three constants from a closed vocabulary — nothing an operator types
 * reaches this attribute.
 */
const ACCENT_VAR = '--nfr-hero-accent';

const SPACINGS: Record<HeroPanelSpacing, { pad: string; gap: string }> = {
  compact: { pad: 'p-3 sm:p-3.5', gap: 'gap-2.5' },
  normal: { pad: 'p-4 sm:p-5', gap: 'gap-4' },
};

const CTA_ALIGN: Record<HeroCtaAlign, string> = {
  left: 'justify-start',
  center: 'justify-center',
  right: 'justify-end',
};

export interface HeroInfoPanelProps {
  items: readonly HeroInfoItem[];
  /** The optional full-width row. Rendered only when `rowValue` has text. */
  rowLabel?: string;
  rowValue?: string;
  /** The wide row's own switch. Absent means ON, so stored rows keep showing. */
  rowEnabled?: boolean;
  rowIcon?: HeroInfoItem['icon'];
  actions: readonly HeroActionRendered[];
  layout?: HeroPanelLayout;
  surface?: HeroPanelSurface;
  accent?: HeroPanelAccent;
  accentColor?: HeroPanelAccentColor;
  spacing?: HeroPanelSpacing;
  ctaAlign?: HeroCtaAlign;
}

export const HeroInfoPanel: React.FC<HeroInfoPanelProps> = ({
  items,
  rowLabel,
  rowValue,
  rowEnabled,
  rowIcon = 'pin',
  actions,
  layout = 'two-column',
  surface = 'translucent',
  accent = 'top',
  accentColor = 'gold',
  spacing = 'normal',
  ctaAlign = 'left',
}) => {
  const row = rowValue?.trim() ?? '';
  const showRow = rowEnabled !== false && row.length > 0;
  const hasPanel = items.length > 0 || showRow;
  // Nothing configured: render nothing at all rather than an empty plate.
  if (!hasPanel && actions.length === 0) return null;

  const { pad, gap } = SPACINGS[spacing];
  const accentHex = HERO_ACCENT_HEX[accentColor] ?? GOLD;
  const accentClass = accent === 'left' ? 'border-l-2' : accent === 'top' ? 'border-t-[3px]' : '';
  const panelStyle: React.CSSProperties = { [ACCENT_VAR]: accentHex } as React.CSSProperties;
  if (accent === 'left') panelStyle.borderLeftColor = accentHex;
  if (accent === 'top') panelStyle.borderTopColor = accentHex;

  return (
    <div className="mt-5">
      {hasPanel && (
        <div
          data-hero-info-panel=""
          className={[SURFACES[surface], accentClass, pad, 'rounded-[5px]'].filter(Boolean).join(' ')}
          style={panelStyle}
        >
          {items.length > 0 && (
            /*
              A DESCRIPTION LIST, not a grid of divs.

              Each cell is a label and the value it labels, which is what `dl`
              exists for: a screen reader announces "Event dates, December 3 to
              12" as a pair instead of reading four unrelated strings. `dl` with
              a grid display is valid and keeps the semantics intact.
            */
            <dl
              className={[
                'grid',
                layout === 'stacked' ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2',
                gap,
              ].join(' ')}
            >
              {items.map((item, i) => (
                /*
                  MON-05 — each fact is its own CELL with a hairline rule on
                  its leading edge, so two facts side by side read as two
                  facts rather than as one run-on line. The rule is the accent
                  colour at low opacity via `color-mix`, which degrades to no
                  rule (not to a wrong colour) in a browser without it.
                */
                <div
                  key={`${item.label}-${i}`}
                  className={[
                    'min-w-0',
                    layout === 'stacked'
                      ? i > 0 ? 'border-t border-white/10 pt-3' : ''
                      : 'sm:border-l sm:border-white/10 sm:pl-3.5 sm:first:border-l-0 sm:first:pl-0',
                  ].filter(Boolean).join(' ')}
                >
                  <dt
                    className="flex items-center gap-1.5 text-[10px] font-sans font-bold uppercase tracking-[0.16em]"
                    style={{ color: `var(${ACCENT_VAR}, ${GOLD})` }}
                  >
                    {item.icon && <CtaIconGlyph icon={item.icon} />}
                    <span className="min-w-0 break-words">{item.label}</span>
                  </dt>
                  {/*
                    SANS, not serif, since MON-05.

                    These are facts read at a glance — a date range, a start
                    time, a broadcaster — not prose. The serif face the hero
                    uses for its headline made them read as a second headline
                    and lost against the photograph; a tight bold sans at the
                    same size reads as data and holds the eye where the
                    operator put it.

                    `break-words`, not `truncate`. A long value must wrap and
                    grow the cell; clipping it would hide information the
                    operator deliberately entered, which is the failure §9
                    names.
                  */}
                  <dd className="mt-1 font-sans text-sm sm:text-base font-bold text-white leading-tight tracking-tight break-words">
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {showRow && (
            /*
              MON-06 — the approved venue row: FULL WIDTH, a hairline divider
              above it, its own faintly lighter surface, and a leading icon.
              It is one fact belonging to the whole panel rather than to either
              column, and that is what the separation says.
            */
            <div className={items.length > 0 ? 'mt-3 border-t border-white/12 pt-3' : ''}>
              <div className="flex w-full items-start gap-2 rounded-[4px] border border-white/10 bg-white/[0.07] px-3 py-2">
                <span className="mt-[3px] shrink-0 text-[13px]" style={{ color: `var(${ACCENT_VAR}, ${GOLD})` }}>
                  <CtaIconGlyph icon={rowIcon} />
                </span>
                <div className="min-w-0">
                  {rowLabel?.trim() && (
                    <p
                      className="text-[10px] font-sans font-bold uppercase tracking-[0.16em]"
                      style={{ color: `var(${ACCENT_VAR}, ${GOLD})` }}
                    >
                      {rowLabel.trim()}
                    </p>
                  )}
                  <p className="font-sans text-xs sm:text-sm font-semibold uppercase tracking-wide text-stone-100 leading-snug break-words">
                    {row}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {actions.length > 0 && (
        /*
          OUTSIDE the panel plate and outside every anchor on the page.

          §10 requires that a custom button is not nested inside the lead
          article's link or any other interactive element. Here that is
          structural rather than a rule to remember: this row is a sibling of
          the headline and of the byline's "Read Full Article" anchor, and
          `CtaButton` renders one anchor per button with nothing interactive
          inside it.

          `flex-wrap` is the whole of the mobile story — two buttons that sit
          side by side at 1280px stack at 360px with no media query and no
          horizontal overflow.
        */
        <div
          data-hero-actions=""
          className={`mt-4 flex flex-wrap items-center gap-3 ${CTA_ALIGN[ctaAlign]}`}
        >
          {actions.map((action, i) => {
            const { bg, fg, ...cta } = action;
            /*
              MON-06 — the approved pairing when the operator has not chosen a
              style: solid gold first, gold-outline second, both at one size so
              the pair reads as balanced rather than as a button and an
              afterthought. An explicit choice always wins.
            */
            const styled = {
              ...cta,
              style: cta.style ?? (i === 0 ? 'primary' : 'outline-gold'),
              size: cta.size ?? 'md',
            } as typeof cta;
            return <CtaButton key={`${cta.href}-${i}`} cta={styled} bg={bg} fg={fg} />;
          })}
        </div>
      )}
    </div>
  );
};
