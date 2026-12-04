import type { SectionSlot } from '@/lib/cms/sectionRegistry';
import {
  SECTION_BACKGROUNDS, SECTION_SPACINGS, SECTION_WIDTHS, CARD_GAPS,
  type SectionShellInput, type CardGap,
} from '@/lib/cms/sectionAppearance';
import { readHeroInfoItems, readHeroActions, type HeroInfoItem } from '@/lib/cms/heroPanel';
import type { Cta } from '@/lib/content/ctaSchema';

export interface BlockProps {
  slot: SectionSlot;
  data: Record<string, unknown>;
}

export function slotStr(slot: SectionSlot, key: string, fallback = ''): string {
  const v = slot.props[key];
  return typeof v === 'string' ? v : fallback;
}

/**
 * FIX-02 — read a boolean slot property.
 *
 * `fallback` is required and is always the section's PRE-EXISTING behaviour, so
 * an absent property cannot change what a stored layout renders. A string is
 * accepted because the Builder's API path may send `"true"`; anything else
 * (including a missing key) is the fallback rather than `false`, which is the
 * distinction a bare `Boolean(v)` loses.
 */
export function slotBool(slot: SectionSlot, key: string, fallback: boolean): boolean {
  const v = slot.props[key];
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return fallback;
}

/**
 * FIX-02 — the three shared appearance properties, read through the same
 * `enumProp` the resolvers use so an unrecognised stored value can never put a
 * section into an undefined state.
 *
 * `undefined` rather than a default is deliberate: `sectionShell` needs to know
 * the difference between "not configured" (keep this section's own surface) and
 * "configured to sand", and only one of those two may change a live page.
 */
export function slotAppearance(slot: SectionSlot): SectionShellInput {
  const p = slot.props;
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
    const raw = p[key];
    if (typeof raw !== 'string') return undefined;
    const v = raw.trim() as T;
    return allowed.includes(v) ? v : undefined;
  };
  return {
    background: pick('background', SECTION_BACKGROUNDS),
    spacing: pick('spacing', SECTION_SPACINGS),
    width: pick('containerWidth', SECTION_WIDTHS),
  };
}

/** FIX-02 — card gap, `undefined` when unset so the caller keeps its own. */
export function slotCardGap(slot: SectionSlot): CardGap | undefined {
  const raw = slot.props.cardGap;
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim() as CardGap;
  return CARD_GAPS.includes(v) ? v : undefined;
}

/* ── MON-02: the Editorial Hero's information & action panel ─────── */

/**
 * Read one of a closed set of string options from a slot property.
 *
 * `undefined` when unset or unrecognised, never a default: the same discipline
 * `slotAppearance` applies, and for the same reason — only the component knows
 * which of its existing behaviours "not configured" must keep rendering.
 */
export function slotEnum<T extends string>(slot: SectionSlot, key: string, allowed: readonly T[]): T | undefined {
  const raw = slot.props[key];
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim() as T;
  return allowed.includes(v) ? v : undefined;
}

/**
 * The hero's information items, validated element by element.
 *
 * Delegates to `readHeroInfoItems` rather than parsing here, so the Page
 * Builder's control, the save-time validator and this render path all agree
 * about what an item is.
 */
export function slotHeroInfoItems(slot: SectionSlot): HeroInfoItem[] {
  return readHeroInfoItems(slot.props.infoItems);
}

/** The hero's custom buttons — enabled ones with a safe destination only. */
export function slotHeroActions(slot: SectionSlot): Cta[] {
  return readHeroActions(slot.props.heroActions);
}
