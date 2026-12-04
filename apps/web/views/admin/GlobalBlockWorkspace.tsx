'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AdminModal } from '@/components/admin/AdminModal';
import { RichTextBodyEditor } from '@/components/admin/editor/RichTextBodyEditor';
import { MediaField } from '@/components/admin/editor/MediaField';
import { MediaPickerModal, type SelectedMediaData } from '@/components/admin/editor/MediaPickerModal';
import { PromoBanner } from '@/components/public/PromoBanner';
import { GlobalBlockShell } from '@/components/public/GlobalBlockRenderer';
import type { ContentBlock } from '@/types';
import type { GlobalBlockRow } from '@/lib/cms/globalBlockService';
import {
  ALLOWED_PLACEMENTS, PLACEMENT_TARGETS, PLACEMENT_INFO, PLACEMENT_GROUP_ORDER,
  placementAcceptsTargets, placementDisplay, placementInfo, normalizePagePath,
  MID_INSERT_MODES,
  type PlacementRule, type TargetEntityType, type MidInsert,
} from '@/lib/cms/globalBlockContent';
import {
  emptyPromoBanner, promoCtas, stripBlankPromoCtas, describeInvalidPromoClick,
  isSafeMediaUrl, resolvePromoMedia,
  PROMO_SIZES, PROMO_WIDTHS, PROMO_SURFACES, PROMO_ACCENTS, PROMO_ALIGNMENTS,
  PROMO_BUTTON_ANIMATIONS, PROMO_GRADIENTS, PROMO_INK_MODES, PROMO_PRESETS,
  PROMO_MEDIA_KINDS, PROMO_MEDIA_PLACEMENTS, PROMO_MEDIA_FITS, PROMO_FOCALS,
  PROMO_MEDIA_AREAS, PROMO_OVERLAY_DIRECTIONS, PROMO_MOBILE_LAYOUTS,
  PROMO_MOBILE_MEDIA_MODES, PROMO_MOBILE_CTA_MODES, PROMO_CONTENT_WIDTHS,
  PROMO_TEXT_SCALES, PROMO_SPACINGS, PROMO_RADII,
  MAX_PROMO_HIGHLIGHTS, MAX_PROMO_CTAS,
  type PromoBannerBlock, type PromoCta, type PromoMedia,
} from '@/lib/content/promoBannerSchema';
import {
  recommendMedia, assessMedia, formatBytes, aspectRatio, PROMO_VIDEO_GUIDANCE,
} from '@/lib/content/promoMediaGuidance';
import { CTA_STYLES, CTA_ICONS, CTA_RELS } from '@/lib/content/ctaSchema';
import type { LinkTargetGroup } from '@/lib/cms/linkTargets';
import type { PlacementTargetOption } from '@/app/admin/placement-target-actions';
import { searchPlacementTargetsAction } from '@/app/admin/placement-target-actions';

/**
 * MON-01-PRO §2 — the Global Block editor as a WORKSPACE.
 *
 * WHAT WAS WRONG WITH THE OLD DIALOG, precisely. It was a `max-w-3xl` modal
 * with one vertical scroll container and, by MON-04, around seventy controls
 * inside it: six sections, three collapsible-by-nothing button cards, two
 * colour pickers per button and a swatch grid per colour. Everything worked and
 * nothing could be found. A field's own help text was correct and four screens
 * away from the thing it described, and the Save button was below all of it.
 *
 * SO THIS IS A LAYOUT CHANGE, NOT A FEATURE REWRITE. Every control that existed
 * still exists, reads and writes the same stored key, and is validated by the
 * same schema. What changed:
 *
 *   - EIGHT NAMED GROUPS instead of one scroll, in a left-hand list, so a field
 *     has an address an operator can be told ("Media → Overlay opacity");
 *   - THREE INDEPENDENT SCROLL AREAS — the group list, the settings panel and
 *     the preview — so reaching the last field no longer scrolls the preview
 *     off screen;
 *   - A STICKY ACTION BAR, so Save Draft, Preview and Publish are reachable
 *     from every group rather than from the bottom of the longest one;
 *   - A LIVE PREVIEW through the REAL public component, inside an iframe at a
 *     real device width, so a mobile layout choice can actually be seen;
 *   - AN UNSAVED-CHANGES INDICATOR and a confirmation before discarding,
 *     because a dialog this large is one stray Escape away from losing an
 *     afternoon;
 *   - PER-GROUP VALIDATION BADGES, computed from the same functions the service
 *     validates with, so the group containing the problem is marked before the
 *     save is attempted rather than after it is refused.
 *
 * NO CONTROL APPEARS TWICE. §2 asks for that explicitly and it is the reason
 * the groups are a partition of the fields rather than a set of views over
 * them: each field is rendered by exactly one group component, and a field in
 * two groups would be two inputs writing the same key with their own local
 * state.
 *
 * ADAPTIVE, NOT FIXED AT THREE COLUMNS. Below `2xl` the preview moves under
 * the settings panel; below `lg` the group list collapses to a horizontal strip
 * of chips. §2 asks for two- and one-column arrangements where the width
 * cannot comfortably carry three, and an admin on a laptop is the common case
 * rather than the degraded one.
 */

const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';
const btn = 'px-3 py-1.5 text-xs font-semibold rounded disabled:opacity-50';
const help = 'mt-1 text-[10px] leading-snug text-stone-400';
const card = 'rounded border border-stone-200 bg-stone-50/60 p-3 space-y-3';

/* ── Form state ─────────────────────────────────────────────────── */

export interface GlobalBlockFormState {
  internalName: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  body: ContentBlock[];
  /**
   * The promotional banner, when this block IS one.
   *
   * `null` means an ordinary rich-content block, which is every block that
   * existed before MON-01 and the default for a new one. The two are mutually
   * exclusive by construction: the payload sends either the banner node or the
   * rich body, never both, so there is no state in which a block carries two
   * competing presentations.
   */
  promo: PromoBannerBlock | null;
  placementRules: PlacementRule[];
  mediaUrl: string;
  mediaAlt: string;
  priority: number;
  startsAt: string;
  endsAt: string;
}

export const emptyGlobalBlockForm: GlobalBlockFormState = {
  internalName: '', type: 'MESSAGE', body: [], promo: null, placementRules: [],
  mediaUrl: '', mediaAlt: '', priority: 0, startsAt: '', endsAt: '',
};

/* ── The eight groups ───────────────────────────────────────────── */

type GroupKey =
  | 'general' | 'content' | 'design' | 'media'
  | 'buttons' | 'mobile' | 'targeting' | 'publishing';

interface GroupDef {
  key: GroupKey;
  n: string;
  label: string;
  hint: string;
  /**
   * Whether this group has anything to show for the block in hand.
   *
   * §2: "for other Global Block kinds, display only relevant configuration
   * groups and preserve their existing functionality". A rich-content block has
   * no banner design, no unified media and no mobile composition, so those
   * three groups are not shown for one — rather than being shown empty, which
   * is how an operator comes to believe a feature is broken.
   */
  applies: (form: GlobalBlockFormState) => boolean;
}

const GROUPS: GroupDef[] = [
  { key: 'general', n: '01', label: 'General', hint: 'Name, kind and status', applies: () => true },
  { key: 'content', n: '02', label: 'Content', hint: 'Headline and copy', applies: () => true },
  { key: 'design', n: '03', label: 'Layout & Design', hint: 'Preset, size, colour', applies: (f) => !!f.promo },
  {
    key: 'media',
    n: '04',
    label: 'Media',
    hint: 'Image or video',
    applies: (f) => !!f.promo || f.type === 'FEATURED_STORY',
  },
  { key: 'buttons', n: '05', label: 'Buttons & Links', hint: 'Conversion actions', applies: (f) => !!f.promo },
  { key: 'mobile', n: '06', label: 'Mobile', hint: 'Phone composition', applies: (f) => !!f.promo },
  { key: 'targeting', n: '07', label: 'Targeting', hint: 'Where it appears', applies: () => true },
  { key: 'publishing', n: '08', label: 'Publishing', hint: 'Schedule and priority', applies: () => true },
];

/* ── Validation, per group ──────────────────────────────────────── */

/**
 * The problems this form currently has, grouped by the tab they live in.
 *
 * COMPUTED FROM THE SAME FUNCTIONS THE SERVICE USES where one exists
 * (`describeInvalidPromoClick`, `isSafeMediaUrl`), so the badge an operator
 * sees and the refusal the service would produce cannot drift apart. The rest
 * are the required-field rules the service enforces by name.
 *
 * These are ADVISORY INDICATORS, not a client-side gate: Save still calls the
 * server and the server still decides. A client-side validity check that
 * disabled the button would be a second authority on what is valid, and the
 * first time the two disagreed an operator would be unable to save something
 * perfectly legal.
 */
function groupIssues(form: GlobalBlockFormState): Partial<Record<GroupKey, string[]>> {
  const out: Partial<Record<GroupKey, string[]>> = {};
  const add = (g: GroupKey, text: string) => { (out[g] ??= []).push(text); };

  if (!form.internalName.trim()) add('general', 'An internal name is required.');

  const promo = form.promo;
  if (promo) {
    if (!promo.headline?.trim()) add('content', 'The headline is required.');

    const buttons = promo.ctas ?? (promo.cta ? [promo.cta as PromoCta] : []);
    buttons.forEach((b, i) => {
      const label = (b.label ?? '').trim();
      const href = (b.href ?? '').trim();
      if (!label && !href) return; // an untouched slot is dropped on save
      if (!label) add('buttons', `Button ${i + 1} needs a label.`);
      if (!href) add('buttons', `Button ${i + 1} needs a destination URL.`);
    });
    const click = describeInvalidPromoClick(promo);
    if (click) add('buttons', click);

    const media = promo.media;
    if (media) {
      if ((media.kind === 'image' || media.kind === 'video') && !media.url?.trim()) {
        add('media', `Media type is ${media.kind} but no file is selected.`);
      }
      for (const [what, value, group] of [
        ['Media source', media.url, 'media'],
        ['Poster image', media.posterUrl, 'media'],
        ['Mobile media source', media.mobileUrl, 'mobile'],
        ['Mobile poster', media.mobilePosterUrl, 'mobile'],
      ] as Array<[string, string | undefined, GroupKey]>) {
        if (value && value.trim() && !isSafeMediaUrl(value)) {
          add(group, `${what} must be an internal /path or an https:// address.`);
        }
      }
    }
  } else if (form.body.length === 0) {
    add('content', 'This block has no content yet.');
  }

  if (promo && !form.placementRules.some((r) => r.placement === 'site-promo')
    && form.placementRules.length === 0) {
    add('targeting', 'No placements — this block renders nowhere.');
  }

  if (form.startsAt && form.endsAt && new Date(form.startsAt) >= new Date(form.endsAt)) {
    add('publishing', 'The end of the schedule must be after its start.');
  }

  return out;
}

/* ── Live preview ───────────────────────────────────────────────── */

const DEVICE_WIDTHS = { desktop: 1280, tablet: 834, mobile: 390 } as const;
type DeviceKey = keyof typeof DEVICE_WIDTHS;

/**
 * §12 — the preview, in an IFRAME at a real device width.
 *
 * WHY AN IFRAME AND NOT A NARROW DIV. Every responsive decision in this banner
 * is a CSS media query, and a media query answers questions about the VIEWPORT,
 * not about the box it happens to be in. A 390px-wide `div` on a 1440px screen
 * therefore shows the DESKTOP layout at a squeezed width — which is worse than
 * no mobile preview at all, because it looks like one. An iframe has its own
 * viewport, so `md:` resolves the way it will resolve on the device.
 *
 * The stylesheets are CLONED from the parent document rather than re-imported,
 * so the preview uses the exact compiled CSS the public site is using in this
 * build — including the dark-theme layer, the CTA animation keyframes and any
 * class generated since the last restart. Nothing is fetched and no build step
 * is involved.
 *
 * SCALED TO FIT with a transform, measured by `ResizeObserver`, so a 1280px
 * desktop preview fits a 560px panel without a horizontal scrollbar and without
 * lying about the width the layout was computed at.
 *
 * NOTHING INSIDE IT CAN NAVIGATE. The frame carries `sandbox="allow-same-origin"`
 * — no `allow-top-navigation`, no `allow-popups` — and the content is wrapped in
 * a click-capturing div. §12 requires that "external conversion links must not
 * accidentally navigate away from the editor during preview", and a sandbox
 * attribute is a far stronger guarantee of that than an event handler, because
 * it holds for a middle-click and a keyboard activation too.
 */
const DevicePreviewFrame: React.FC<{
  device: DeviceKey;
  theme: 'light' | 'dark';
  children: React.ReactNode;
}> = ({ device, theme, children }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [available, setAvailable] = useState(0);
  const width = DEVICE_WIDTHS[device];

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setAvailable(entry?.contentRect.width ?? 0));
    ro.observe(el);
    setAvailable(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  /** Clone the parent's styles into the frame, then expose its body for the portal. */
  const attach = () => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    doc.head.innerHTML = '';
    for (const node of Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'))) {
      doc.head.appendChild(node.cloneNode(true));
    }
    const meta = doc.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1';
    doc.head.appendChild(meta);
    doc.documentElement.style.background = 'transparent';
    doc.body.style.margin = '0';
    setBody(doc.body);
  };

  /**
   * ATTACH ON MOUNT, because `onLoad` alone does not fire for this frame.
   *
   * THE DEFECT THIS FIXES. An iframe with no `src` is already sitting at
   * `about:blank` by the time React attaches its `load` listener, so in
   * Chromium the event fires before the handler exists and then never fires
   * again. `body` stayed null, the portal never mounted, and the live preview
   * was PERMANENTLY BLANK — a panel with a device switcher, a theme switcher
   * and nothing in it. Caught by the browser verification; no unit test could
   * have seen it, because the bug is in the timing of a real load event.
   *
   * `onLoad` is kept for the case where the browser does navigate the frame,
   * and `attach` is idempotent, so the overlap costs one stylesheet clone. The
   * extra frame's retry covers a `contentDocument` that is not ready yet.
   */
  useEffect(() => {
    if (body) return;
    attach();
    const id = requestAnimationFrame(attach);
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body]);

  /**
   * THE FRAME IS AS TALL AS THE BANNER, not a fixed guess.
   *
   * A fixed height left a large empty rectangle under the banner in the
   * preview panel, which reads as a rendering fault rather than as spare room
   * — and on a phone preview it did the opposite, so a tall stacked layout was
   * cut off at the bottom. Measuring the portal's own content means a compact
   * banner takes a compact frame and an extra-large one is shown whole.
   *
   * `MIN_PREVIEW_HEIGHT` keeps the panel from collapsing in the instant before
   * the first measurement lands.
   */
  const [contentHeight, setContentHeight] = useState(0);
  useEffect(() => {
    if (!body) return;
    const measure = () => setContentHeight(body.scrollHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    return () => ro.disconnect();
  }, [body]);

  const MIN_PREVIEW_HEIGHT = 160;
  const frameHeight = Math.max(MIN_PREVIEW_HEIGHT, contentHeight);
  const scale = available > 0 ? Math.min(1, available / width) : 1;

  /**
   * THE IFRAME IS TAKEN OUT OF FLOW — the MON-01-PRO-FIX-01 root cause.
   *
   * THE DEFECT THIS FIXES. The frame carries an inline `width` of its virtual
   * device size (1280px for Desktop). While it was an in-flow child, that width
   * was the panel's MAX-CONTENT width, and a flex item that may not shrink
   * sizes to max-content — so the preview column pinned itself at 1306px, drove
   * the modal into horizontal overflow and crushed the settings column to 32px
   * at 1366×768. `overflow: hidden` did not save it: that zeroes MIN-content,
   * not max-content, so the two never met.
   *
   * `position: absolute` removes the frame from intrinsic sizing ENTIRELY, so
   * the virtual device width can never again influence the layout that contains
   * it. The holder is sized from the scaled height, and its width comes from
   * the grid track — the containment now runs one way only, which is what makes
   * it hold at every resolution rather than above one breakpoint.
   */
  return (
    <div
      ref={holderRef}
      className="relative w-full overflow-hidden"
      style={{ height: frameHeight * scale }}
    >
      <iframe
        ref={frameRef}
        onLoad={attach}
        title={`Banner preview — ${device}`}
        sandbox="allow-same-origin"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width,
          height: frameHeight,
          border: 0,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          display: 'block',
        }}
      />
      {body && createPortal(
        <div
          data-nfr-theme={theme}
          className={theme === 'dark' ? 'bg-[#0F1115]' : 'bg-[#F7F3EA]'}
          /*
            Belt and braces beside the sandbox: a captured click cannot reach a
            link's default action, so an affiliate URL cannot be followed by
            accident while an operator is judging a layout.
          */
          onClickCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          {children}
        </div>,
        body,
      )}
    </div>
  );
};

/* ── A colour control ───────────────────────────────────────────── */

/**
 * The house swatches, offered first.
 *
 * A palette rather than only a free picker, because the first choice an
 * operator should be able to make in one click is a colour that already belongs
 * to this site. The free picker beside it exists so the palette is a shortcut
 * and not a cage — a campaign partner's brand colour is a legitimate need.
 *
 * Nothing here is a style rule: each entry is six hex digits, validated by the
 * same `HEX_COLOR` regex the schema, the service and the renderer apply.
 */
const SWATCHES: ReadonlyArray<{ hex: string; name: string }> = [
  { hex: '#D4A757', name: 'NFR gold' },
  { hex: '#8B5E3C', name: 'Saddle brown' },
  { hex: '#0F1115', name: 'Ink' },
  { hex: '#1E293B', name: 'Navy' },
  { hex: '#3F3F46', name: 'Slate' },
  { hex: '#7F1D1D', name: 'Deep red' },
  { hex: '#14532D', name: 'Forest' },
  { hex: '#1E3A8A', name: 'Royal blue' },
  { hex: '#581C87', name: 'Plum' },
  { hex: '#B45309', name: 'Amber' },
  { hex: '#F7F3EA', name: 'Sand' },
  { hex: '#FFFFFF', name: 'White' },
];

/**
 * One colour control: swatches, a native picker, a hex box and a clear button.
 *
 * THE VALUE IS ALWAYS SIX HEX DIGITS OR ABSENT. The text box accepts partial
 * input while typing — an operator types `#D4A7` on the way to `#D4A757` — but
 * only commits a complete, valid colour; anything else leaves the stored value
 * untouched, so a half-typed colour can never be saved. Clearing the field
 * deletes the key rather than storing `''`, which is what makes "no custom
 * colour, use the preset" a real state instead of an empty string.
 */
export const ColorField: React.FC<{
  id: string;
  label: string;
  value: string | undefined;
  disabled: boolean;
  fallback?: string;
  onChange: (hex: string | undefined) => void;
}> = ({ id, label, value, disabled, fallback = '#D4A757', onChange }) => {
  const current = value ?? '';
  const valid = /^#[0-9a-fA-F]{6}$/.test(current);
  const [text, setText] = useState(current);

  useEffect(() => { setText(value ?? ''); }, [value]);

  const commit = (raw: string) => {
    setText(raw);
    const v = raw.trim();
    if (v === '') { onChange(undefined); return; }
    if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
  };

  return (
    <div>
      <span className={lbl} id={`${id}-label`}>{label}</span>
      <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-labelledby={`${id}-label`}>
        {SWATCHES.map((s) => (
          <button
            key={s.hex}
            type="button"
            disabled={disabled}
            title={`${s.name} (${s.hex})`}
            aria-label={`${label}: ${s.name}`}
            aria-pressed={valid && current.toUpperCase() === s.hex.toUpperCase()}
            onClick={() => onChange(s.hex)}
            className={`h-6 w-6 rounded-sm border transition-transform hover:scale-110 disabled:opacity-40 ${
              valid && current.toUpperCase() === s.hex.toUpperCase()
                ? 'border-stone-900 ring-2 ring-stone-900/30'
                : 'border-stone-300'
            }`}
            style={{ backgroundColor: s.hex }}
          />
        ))}
        <input
          id={id}
          type="color"
          disabled={disabled}
          aria-label={`${label}: custom colour`}
          value={valid ? current : fallback}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-6 w-8 cursor-pointer rounded-sm border border-stone-300 bg-white p-0.5 disabled:opacity-40"
        />
        <input
          type="text"
          disabled={disabled}
          aria-label={`${label}: hex value`}
          value={text}
          placeholder="#D4A757"
          spellCheck={false}
          onChange={(e) => commit(e.target.value)}
          className="w-24 rounded border border-stone-200 bg-white p-1 font-mono text-[11px] uppercase"
        />
        {value !== undefined && !disabled && (
          <button type="button" className="text-[11px] text-stone-600 hover:underline"
            onClick={() => onChange(undefined)}>
            Default
          </button>
        )}
      </div>
    </div>
  );
};

/* ── Small shared inputs ────────────────────────────────────────── */

const Select: React.FC<{
  id: string;
  label: string;
  value: string;
  options: readonly string[];
  disabled?: boolean;
  onChange: (v: string) => void;
  labels?: Record<string, string>;
  helpText?: string;
}> = ({ id, label, value, options, disabled, onChange, labels, helpText }) => (
  <div>
    <label className={lbl} htmlFor={id}>{label}</label>
    <select id={id} className={inp} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => <option key={o} value={o}>{labels?.[o] ?? o}</option>)}
    </select>
    {helpText && <p className={help}>{helpText}</p>}
  </div>
);

const Check: React.FC<{
  id: string; label: string; checked: boolean; disabled?: boolean;
  onChange: (v: boolean) => void; helpText?: string;
}> = ({ id, label, checked, disabled, onChange, helpText }) => (
  <div>
    <label className="flex items-center gap-2 text-xs text-stone-700" htmlFor={id}>
      <input id={id} type="checkbox" className="rounded border-stone-300" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
    {helpText && <p className={help}>{helpText}</p>}
  </div>
);


/* ── §4 + §6: one media source, with guidance attached to it ────── */

/**
 * A media source field: Media Library, upload, replace, remove, a validated
 * direct URL, a preview — and the §6 guidance panel directly beneath it.
 *
 * WHY THE GUIDANCE IS INSIDE THE FIELD AND NOT BESIDE IT. §6 requires the
 * recommendation to sit "directly below every relevant media
 * selection/upload field" and to update with the banner's size, the media
 * placement and the device. A paragraph elsewhere on the screen would answer
 * the question for the wrong configuration the moment either changed, which is
 * the specific failure the requirement is written against. So the
 * recommendation is a prop-driven part of the field, and the field is used
 * three times — desktop media, poster, mobile media — each with its own
 * configuration and therefore its own numbers.
 *
 * WHAT IT CLAIMS ABOUT THE SELECTED FILE. Only what the Media Library actually
 * recorded. A video upload has no dimensions (nothing transcodes it, so nothing
 * measures it) and a hand-typed URL has no record at all; both say so rather
 * than printing a zero. That is §6's "do not pretend metadata is available when
 * it cannot be determined", and it is also why the warnings below return an
 * empty list for unknown metadata instead of a reassuring "looks fine".
 */
const MediaSourceField: React.FC<{
  idPrefix: string;
  label: string;
  kind: 'image' | 'video';
  url: string | undefined;
  alt?: string | undefined;
  showAlt?: boolean;
  disabled: boolean;
  /** The configuration this file will be used in, for the recommendation. */
  recommendation: ReturnType<typeof recommendMedia>;
  /** Metadata recorded for the CURRENTLY selected file, if any is known. */
  meta?: { width?: number; height?: number; bytes?: number; mime?: string };
  onPick: (media: SelectedMediaData) => void;
  onUrl: (url: string | undefined) => void;
  onAlt?: (alt: string | undefined) => void;
  helpText?: string;
}> = ({
  idPrefix, label, kind, url, alt, showAlt = false, disabled, recommendation, meta,
  onPick, onUrl, onAlt, helpText,
}) => {
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);
  const trimmed = (url ?? '').trim();
  const unsafe = trimmed.length > 0 && !isSafeMediaUrl(trimmed);
  const warnings = meta ? assessMedia(meta, recommendation) : [];

  return (
    <div className="space-y-2">
      <span className={lbl}>{label}</span>

      {trimmed ? (
        <div className="group relative overflow-hidden rounded border border-stone-200 bg-stone-100">
          {kind === 'video' ? (
            <video src={trimmed} muted loop playsInline controls preload="metadata"
              className="h-32 w-full bg-stone-900 object-contain" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={trimmed} alt={alt || 'Selected media preview'} className="h-32 w-full object-contain" />
          )}
          {!disabled && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 opacity-0 transition-all group-hover:bg-black/40 group-hover:opacity-100 focus-within:bg-black/40 focus-within:opacity-100">
              <button type="button" onClick={() => setPicking(true)}
                className="rounded bg-white px-2.5 py-1 text-[10px] font-semibold text-stone-800 shadow">Replace</button>
              <button type="button" onClick={() => onUrl(undefined)}
                className="rounded bg-rose-600 px-2.5 py-1 text-[10px] font-semibold text-white shadow">Remove</button>
            </div>
          )}
        </div>
      ) : (
        <button type="button" disabled={disabled} onClick={() => setPicking(true)}
          className="flex h-16 w-full items-center justify-center gap-2 rounded border-2 border-dashed border-stone-200 text-stone-400 transition-colors hover:border-[#D4A757] hover:text-[#D4A757] disabled:opacity-50">
          <span className="text-lg leading-none">+</span>
          <span className="text-[11px]">
            Select {kind === 'video' ? 'a video' : 'an image'} from the Media Library, or upload one
          </span>
        </button>
      )}

      {unsafe && (
        <p className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] text-rose-900">
          This is not a usable media address. Use an internal <span className="font-mono">/path</span> or an{' '}
          <span className="font-mono">https://</span> URL.
        </p>
      )}

      {helpText && <p className={help}>{helpText}</p>}

      {showAlt && trimmed && (
        <div>
          <label className={lbl} htmlFor={`${idPrefix}-alt`}>
            {kind === 'video' ? 'Describe the footage (optional)' : 'Image alt text'}
          </label>
          <input id={`${idPrefix}-alt`} className={inp} value={alt ?? ''} disabled={disabled}
            placeholder={kind === 'video' ? 'Leave empty for decorative footage' : 'Describe the image for screen readers'}
            onChange={(e) => onAlt?.(e.target.value || undefined)} />
          <p className={help}>
            Leave this empty when the media is decorative — the headline already says what the promotion is,
            and an invented description is worse than none.
          </p>
        </div>
      )}

      {/* §6 — the recommendation, for THIS configuration. */}
      <div className="rounded border border-stone-200 bg-white px-2.5 py-2 text-[11px] leading-relaxed text-stone-600">
        <p className="font-mono text-[10px] uppercase tracking-wide text-stone-400">
          Recommended — {recommendation.configuration}
        </p>
        <p className="mt-1">
          <strong>{recommendation.width} × {recommendation.height} px</strong>
          {' · '}{recommendation.ratio}
          {' · '}{recommendation.formats}
          {' · up to '}{formatBytes(recommendation.maxBytes)}
        </p>
        <p className="mt-0.5 text-stone-500">{recommendation.cropping}</p>
        {kind === 'video' && (
          <p className="mt-1 text-stone-500">
            {PROMO_VIDEO_GUIDANCE.durationSeconds} · {PROMO_VIDEO_GUIDANCE.frameRate} ·{' '}
            desktop {PROMO_VIDEO_GUIDANCE.desktopBytes}, mobile {PROMO_VIDEO_GUIDANCE.mobileBytes}.{' '}
            {PROMO_VIDEO_GUIDANCE.audio}
          </p>
        )}
        <p className="mt-1 text-stone-400">
          Guidance, not a requirement — a file of another size is accepted and cropped to fit.
        </p>

        {trimmed && (
          <p className="mt-1.5 border-t border-stone-100 pt-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wide text-stone-400">Selected — </span>
            {meta?.width && meta?.height
              ? <>{meta.width} × {meta.height} px · {aspectRatio(meta.width, meta.height)}</>
              : <span className="text-stone-400">dimensions not recorded</span>}
            {meta?.bytes ? <> · {formatBytes(meta.bytes)}</> : null}
            {meta?.mime ? <> · {meta.mime}</> : null}
          </p>
        )}
      </div>

      {warnings.map((w) => (
        <p key={w.code} className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
          {w.text}
        </p>
      ))}

      {!disabled && (
        <div>
          <button type="button" onClick={() => setManual((m) => !m)}
            className="text-[10px] text-stone-500 underline hover:text-stone-800">
            {manual ? 'Hide the URL field' : 'Use a direct URL instead'}
          </button>
          {manual && (
            <div className="mt-1">
              <label className={lbl} htmlFor={`${idPrefix}-url`}>Media URL or path</label>
              <input id={`${idPrefix}-url`} className={inp} value={url ?? ''}
                placeholder="/assets/… or https://…"
                onChange={(e) => onUrl(e.target.value || undefined)} />
              <p className={help}>
                A direct URL carries no dimensions or file size, so the checks above cannot run for it.
              </p>
            </div>
          )}
        </div>
      )}

      <MediaPickerModal
        isOpen={picking}
        kind={kind}
        onClose={() => setPicking(false)}
        onSelect={(m) => { onPick(m); setPicking(false); }}
      />
    </div>
  );
};

/* ── Group panel plumbing ───────────────────────────────────────── */

interface PanelProps {
  form: GlobalBlockFormState;
  setForm: (next: GlobalBlockFormState) => void;
  disabled: boolean;
  editing: GlobalBlockRow | null;
  linkTargets: LinkTargetGroup[];
}

/**
 * Edit the banner node, with the two rules that keep it clean.
 *
 * A BLANK OPTIONAL STRING STORES NO KEY. `setText` deletes rather than writing
 * `''`, so "no eyebrow" is an absent key and not an empty one — which is what
 * makes an absent value mean "the default" everywhere downstream.
 *
 * NESTED OBJECTS ARE REMOVED WHEN EMPTY, for the same reason: a `media` object
 * containing only `{ kind: 'none' }` is noise in every stored body, and
 * `resolvePromoMedia` already reads an absent object and a `none` kind
 * identically.
 */
function promoEditor(form: GlobalBlockFormState, setForm: (f: GlobalBlockFormState) => void) {
  const promo = form.promo as PromoBannerBlock;
  const write = (next: PromoBannerBlock) => setForm({ ...form, promo: next });

  const set = <K extends keyof PromoBannerBlock>(key: K, value: PromoBannerBlock[K]) =>
    write({ ...promo, [key]: value });

  const setOrDrop = (key: string, value: unknown) => {
    const next = { ...promo } as Record<string, unknown>;
    if (value === undefined || value === '' || value === null) delete next[key];
    else next[key] = value;
    write(next as PromoBannerBlock);
  };

  const media = (promo.media ?? {}) as PromoMedia;
  /**
   * A LOOSE patch, deliberately.
   *
   * Every value here arrives from a `<select>` or an `<input>` as a string, and
   * each one is a member of a closed vocabulary the SCHEMA validates on save.
   * Typing this parameter as `Partial<PromoMedia>` would require a cast at each
   * of the twenty call sites, which is the same unsoundness spread out — and
   * the real guarantee is the Zod enum at the boundary, not the cast.
   */
  const setMedia = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...media };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '' || v === null) delete next[k];
      else next[k] = v;
    }
    const meaningful = Object.keys(next).some((k) => k !== 'kind') || (next.kind && next.kind !== 'none');
    setOrDrop('media', meaningful ? next : undefined);
  };

  const mobile = (promo.mobile ?? {}) as Record<string, unknown>;
  const setMobile = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...mobile };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '' || v === null) delete next[k];
      else next[k] = v;
    }
    setOrDrop('mobile', Object.keys(next).length > 0 ? next : undefined);
  };

  /**
   * The button ROW.
   *
   * Reading through both fields means the form shows a banner saved before
   * MON-04 (one button in the legacy `cta` field) exactly as it shows a new
   * one, and WRITING always goes to `ctas`. The legacy key is deleted on the
   * first write so a block never carries both and the two can never disagree.
   */
  const buttons: PromoCta[] = (promo.ctas && promo.ctas.length > 0)
    ? promo.ctas
    : promo.cta ? [promo.cta as PromoCta] : [];

  const writeButtons = (list: PromoCta[]) => {
    const next = { ...promo } as Record<string, unknown>;
    delete next.cta;
    if (list.length) next.ctas = list; else delete next.ctas;
    /*
      §8 — the entire-banner destination is an INDEX into this list, so removing
      a button must not leave the index pointing past the end. Clamped here, at
      the one place the list changes length.
    */
    if (typeof next.clickableCta === 'number' && (next.clickableCta as number) >= list.length) {
      delete next.clickableCta;
    }
    if (list.length === 0) delete next.clickable;
    write(next as PromoBannerBlock);
  };

  return { promo, write, set, setOrDrop, media, setMedia, mobile, setMobile, buttons, writeButtons };
}

/* ── 01 General ─────────────────────────────────────────────────── */

const GeneralPanel: React.FC<PanelProps> = ({ form, setForm, disabled, editing }) => (
  <div className="space-y-4">
    <div>
      <label className={lbl} htmlFor="gb-name">Internal name</label>
      <input id="gb-name" className={inp} value={form.internalName} disabled={disabled}
        onChange={(e) => setForm({ ...form, internalName: e.target.value })} />
      <p className={help}>Only ever shown in the admin. Name it so a colleague can find it in six months.</p>
    </div>

    <div>
      <label className={lbl} htmlFor="gb-kind">Block kind</label>
      {/*
        Rich content OR a promotional banner.

        Switching to "Promotional banner" does not discard the rich body and
        switching back does not discard the banner: both stay in form state and
        only the selected one is sent. An editor who switches by accident loses
        nothing, and nothing is written until they press Save Draft.
      */}
      <select
        id="gb-kind"
        className={inp}
        disabled={disabled}
        value={form.promo ? 'promo' : 'rich'}
        onChange={(e) => setForm({
          ...form,
          promo: e.target.value === 'promo' ? (form.promo ?? emptyPromoBanner()) : null,
        })}
      >
        <option value="rich">Rich content (message, CTA or featured plate)</option>
        <option value="promo">Promotional campaign banner</option>
      </select>
      <p className={help}>
        A promotional banner gets its own design presets, unified media and conversion buttons.
        Rich content is the reusable message, CTA and featured-plate block.
      </p>
    </div>

    {!form.promo && (
      <div>
        <label className={lbl} htmlFor="gb-type">Presentation</label>
        <select id="gb-type" className={inp} value={form.type} disabled={disabled}
          onChange={(e) => setForm({ ...form, type: e.target.value as GlobalBlockFormState['type'] })}>
          <option value="MESSAGE">Message strip (light)</option>
          <option value="CTA">Call-to-action band (dark)</option>
          <option value="FEATURED_STORY">Featured plate (with image)</option>
        </select>
      </div>
    )}

    <div className={card}>
      <span className={lbl}>Status</span>
      {editing ? (
        <ul className="space-y-1 text-[11px] text-stone-600">
          <li>Publication: <strong>{editing.status}</strong></li>
          <li>Visibility: <strong>{editing.enabled ? 'On' : 'Off'}</strong>
            {!editing.enabled && <span className="text-amber-700"> — a published block with Visibility Off renders nowhere.</span>}
          </li>
          <li>Unpublished draft changes: <strong>{editing.hasUnpublishedChanges ? 'yes' : 'no'}</strong></li>
          <li>Last updated: {editing.updatedAt.slice(0, 10)}</li>
        </ul>
      ) : (
        <p className="text-[11px] text-stone-500">
          Not created yet. Save Draft creates it as an unpublished, invisible draft.
        </p>
      )}
      <p className={help}>
        Publishing and Visibility are two separate gates. Visibility is toggled from the list behind this
        dialog; publishing is the button in the bar below.
      </p>
    </div>
  </div>
);

/* ── 02 Content ─────────────────────────────────────────────────── */

const ContentPanel: React.FC<PanelProps> = ({ form, setForm, disabled }) => {
  if (!form.promo) {
    return (
      <div className="space-y-2">
        <p className="text-[11px] text-stone-500">
          The same editor the Article Editor uses. Use <span className="font-mono">Insert → Call-to-action buttons</span>{' '}
          (or type <span className="font-mono">/cta</span>) to add a row of buttons anywhere in the content.
          Headings start at H2 — a reusable block never adds a second H1 to a page.
        </p>
        <RichTextBodyEditor
          blocks={form.body}
          onChange={(next) => setForm({ ...form, body: next })}
          disabled={disabled}
        />
      </div>
    );
  }

  const { promo, write, set, setOrDrop } = promoEditor(form, setForm);
  const highlights = promo.highlights ?? [];
  const setHighlights = (list: string[]) => {
    const kept = list.filter((v) => v.trim().length > 0);
    setOrDrop('highlights', kept.length ? kept : undefined);
  };

  return (
    <div className="space-y-4">
      <div>
        <label className={lbl} htmlFor="promo-eyebrow">Eyebrow / date line (optional)</label>
        <input id="promo-eyebrow" className={inp} disabled={disabled} value={promo.eyebrow ?? ''}
          onChange={(e) => setOrDrop('eyebrow', e.target.value)} />
        <p className={help}>A short line above the headline, drawn in the accent colour.</p>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-headline">Headline</label>
        <input id="promo-headline" className={inp} disabled={disabled} value={promo.headline ?? ''}
          onChange={(e) => set('headline', e.target.value)} />
        <p className={help}>Required. Rendered as an H2, so the banner never adds a second H1 to a page.</p>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-highlight">Highlighted headline fragment (optional)</label>
        <input id="promo-highlight" className={inp} disabled={disabled} value={promo.highlight ?? ''}
          onChange={(e) => setOrDrop('highlight', e.target.value)} />
        <p className={help}>Drawn in the accent colour after the headline, inside the same heading.</p>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-description">Supporting description (optional)</label>
        <textarea id="promo-description" rows={3} className={`${inp} resize-y`} disabled={disabled}
          value={promo.description ?? ''} onChange={(e) => setOrDrop('description', e.target.value)} />
      </div>

      <div className="space-y-1.5">
        <span className={lbl}>Feature highlights (optional, up to {MAX_PROMO_HIGHLIGHTS})</span>
        {highlights.map((h, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className={inp} disabled={disabled} value={h} aria-label={`Highlight ${i + 1}`}
              onChange={(e) => setHighlights(highlights.map((v, j) => (j === i ? e.target.value : v)))} />
            {!disabled && (
              <button type="button" className="text-[11px] text-rose-600 hover:underline"
                onClick={() => setHighlights(highlights.filter((_, j) => j !== i))}>Remove</button>
            )}
          </div>
        ))}
        {!disabled && highlights.length < MAX_PROMO_HIGHLIGHTS && (
          <button type="button" className={`${btn} border border-stone-300 text-stone-700`}
            onClick={() => write({ ...promo, highlights: [...highlights, ''] })}>
            Add a highlight
          </button>
        )}
        <p className={help}>Rendered as a real list, so a screen reader announces how many there are.</p>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-note">Disclosure / supporting note (optional)</label>
        <input id="promo-note" className={inp} disabled={disabled} value={promo.note ?? ''}
          onChange={(e) => setOrDrop('note', e.target.value)} />
        <p className={help}>
          Use this for a visible affiliate or sponsorship disclosure. Nothing is added automatically.
        </p>
      </div>
    </div>
  );
};

/* ── 03 Layout & Design ─────────────────────────────────────────── */

const PRESET_LABELS: Record<string, string> = {
  classic: 'Classic — the existing banner, unchanged',
  broadcast: 'Championship Broadcast — sports score bar',
  ticket: 'Premium Ticket — digital access pass',
  streaming: 'Modern Streaming — cinematic tile',
};

const SIZE_LABELS: Record<string, string> = {
  compact: 'Compact', standard: 'Standard', large: 'Large', xl: 'Extra large',
};

const DesignPanel: React.FC<PanelProps> = ({ form, setForm, disabled }) => {
  if (!form.promo) return null;
  const { promo, set, setOrDrop } = promoEditor(form, setForm);

  return (
    <div className="space-y-4">
      <Select
        id="promo-preset" label="Design preset" disabled={disabled}
        value={promo.preset ?? 'classic'} options={PROMO_PRESETS} labels={PRESET_LABELS}
        onChange={(v) => set('preset', v as PromoBannerBlock['preset'])}
        helpText="A preset changes the arrangement only. It overwrites none of the settings below, so switching back restores exactly what you had."
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Select id="promo-size" label="Banner size / height" disabled={disabled}
          value={promo.size ?? 'standard'} options={PROMO_SIZES} labels={SIZE_LABELS}
          onChange={(v) => set('size', v as PromoBannerBlock['size'])} />
        <Select id="promo-width" label="Width" disabled={disabled}
          value={promo.width ?? 'contained'} options={PROMO_WIDTHS}
          labels={{ contained: 'Contained (1280px)', full: 'Full width' }}
          onChange={(v) => set('width', v as PromoBannerBlock['width'])} />
        <Select id="promo-surface" label="Surface" disabled={disabled}
          value={promo.surface ?? 'ink'} options={PROMO_SURFACES}
          onChange={(v) => set('surface', v as PromoBannerBlock['surface'])} />
        <Select id="promo-accent" label="Accent position" disabled={disabled}
          value={promo.accent ?? 'left'} options={PROMO_ACCENTS}
          onChange={(v) => set('accent', v as PromoBannerBlock['accent'])} />
        <Select id="promo-align" label="Text alignment" disabled={disabled}
          value={promo.align ?? 'left'} options={PROMO_ALIGNMENTS}
          onChange={(v) => set('align', v as PromoBannerBlock['align'])} />
        <Select id="promo-content-width" label="Content width" disabled={disabled}
          value={promo.contentWidth ?? 'full'} options={PROMO_CONTENT_WIDTHS}
          labels={{ narrow: 'Narrow', normal: 'Normal', wide: 'Wide', full: 'Full (no limit)' }}
          onChange={(v) => setOrDrop('contentWidth', v === 'full' ? undefined : v)} />
        <Select id="promo-text-scale" label="Typography size" disabled={disabled}
          value={promo.textScale ?? ''} options={['', ...PROMO_TEXT_SCALES]}
          labels={{ '': 'Preset default', sm: 'Small', md: 'Medium', lg: 'Large', xl: 'Extra large' }}
          onChange={(v) => setOrDrop('textScale', v || undefined)} />
        <Select id="promo-radius" label="Border radius" disabled={disabled}
          value={promo.radius ?? ''} options={['', ...PROMO_RADII]}
          labels={{ '': 'Preset default', none: 'Square', sm: 'Slight', md: 'Rounded', lg: 'Soft' }}
          onChange={(v) => setOrDrop('radius', v || undefined)} />
        <Select id="promo-spacing" label="Internal spacing" disabled={disabled}
          value={promo.spacing ?? 'normal'} options={PROMO_SPACINGS}
          labels={{ tight: 'Tight', normal: 'From the size preset', roomy: 'Roomy' }}
          onChange={(v) => setOrDrop('spacing', v === 'normal' ? undefined : v)} />
      </div>

      <p className="text-[10px] text-stone-500">
        The four surfaces are the ones the site already paints, so the banner is correct in both the light and
        the dark public theme. A custom colour below is painted exactly as chosen in both, so pick the text
        shade to match it.
      </p>

      <div className={card}>
        <span className={lbl}>Banner colour (optional)</span>
        <ColorField id="promo-surface-color" label="Background colour" value={promo.surfaceColor}
          disabled={disabled} fallback="#0F1115" onChange={(hex) => setOrDrop('surfaceColor', hex)} />

        {promo.surfaceColor && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select id="promo-gradient" label="Gradient" disabled={disabled}
                value={promo.gradient ?? 'none'} options={PROMO_GRADIENTS}
                onChange={(v) => set('gradient', v as PromoBannerBlock['gradient'])}
                helpText="A gradient needs both colours. With one, the banner stays a flat fill." />
              <Select id="promo-ink" label="Text shade on this colour" disabled={disabled}
                value={promo.ink ?? 'light'} options={PROMO_INK_MODES}
                labels={{ light: 'Light copy (for a dark banner)', dark: 'Dark copy (for a light banner)' }}
                onChange={(v) => set('ink', v as PromoBannerBlock['ink'])} />
            </div>
            {promo.gradient && promo.gradient !== 'none' && (
              <ColorField id="promo-surface-color-2" label="Second gradient colour" value={promo.surfaceColor2}
                disabled={disabled} fallback="#1E293B" onChange={(hex) => setOrDrop('surfaceColor2', hex)} />
            )}
          </>
        )}

        <ColorField id="promo-accent-color" label="Accent colour (border, eyebrow, highlighted headline)"
          value={promo.accentColor} disabled={disabled} fallback="#D4A757"
          onChange={(hex) => setOrDrop('accentColor', hex)} />

        <ColorField id="promo-text-color" label="Text colour (optional)"
          value={(promo as { textColor?: string }).textColor} disabled={disabled} fallback="#FFFFFF"
          onChange={(hex) => setOrDrop('textColor', hex)} />
        <p className={help}>
          Leave the text colour on Default unless the headline needs to sit on a photograph or a custom fill —
          the default pairs with the surface and has measured contrast.
        </p>
      </div>
    </div>
  );
};

/* ── 04 Media ───────────────────────────────────────────────────── */

const FOCAL_LABELS: Record<string, string> = {
  'top-left': 'Top left', top: 'Top', 'top-right': 'Top right',
  left: 'Left', center: 'Centre', right: 'Right',
  'bottom-left': 'Bottom left', bottom: 'Bottom', 'bottom-right': 'Bottom right',
};

const MediaPanel: React.FC<PanelProps> = ({ form, setForm, disabled }) => {
  /**
   * The FEATURED_STORY image keeps its own existing field.
   *
   * It is a different thing from a banner's media — it is stored in the block's
   * `mediaUrl`/`mediaAlt` columns, not in the body — so it keeps the shared
   * `MediaField` it already used. Putting the two behind one control would have
   * meant one of them writing to a place its renderer does not read.
   */
  if (!form.promo) {
    if (form.type !== 'FEATURED_STORY') return null;
    return (
      <MediaField
        idPrefix="gb-media"
        label="Featured image"
        altLabel="Image alt text"
        helpText="Used by the Featured plate presentation. Draft changes go live only when you press Publish."
        disabled={disabled}
        value={{ url: form.mediaUrl, alt: form.mediaAlt }}
        onChange={({ url, alt }) => setForm({ ...form, mediaUrl: url, mediaAlt: alt })}
      />
    );
  }

  const { promo, media, setMedia } = promoEditor(form, setForm);
  const kind = media.kind ?? 'none';
  const placement = media.placement ?? 'background';
  const side = placement === 'left' || placement === 'right';

  const rec = recommendMedia({
    size: promo.size, placement, kind, area: media.area, device: 'desktop',
  });

  /** Apply a Media Library selection, recording whatever metadata it carries. */
  const applyPick = (m: SelectedMediaData) => setMedia({
    url: m.url,
    assetId: m.id,
    alt: media.alt ?? (m.altText || undefined),
    width: m.width,
    height: m.height,
    bytes: m.bytes,
    mime: m.mimeType,
  });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Select id="promo-media-kind" label="Media type" disabled={disabled}
          value={kind} options={PROMO_MEDIA_KINDS}
          labels={{ none: 'None — colour or gradient only', image: 'Image', video: 'Looping video' }}
          onChange={(v) => {
            /*
              §4 — switching type must not "render both or destroy unrelated
              configuration". The SOURCE is cleared because an MP4 in an `img`
              and a JPEG in a `video` are both broken; every framing choice —
              fit, focal point, overlay, placement, the mobile decision — is
              KEPT, because those are equally meaningful for either kind and
              re-entering six controls to try a video is not a feature.
            */
            if (v === 'none') setMedia({ kind: undefined, url: undefined, assetId: undefined, width: undefined, height: undefined, bytes: undefined, mime: undefined });
            else setMedia({ kind: v, url: undefined, assetId: undefined, width: undefined, height: undefined, bytes: undefined, mime: undefined });
          }}
          helpText="None keeps a fully working colour or gradient banner, and hides every control below." />

        {kind !== 'none' && (
          <Select id="promo-media-placement" label="Media placement" disabled={disabled}
            value={placement} options={PROMO_MEDIA_PLACEMENTS}
            labels={{ background: 'Full banner background', left: 'Left-side media', right: 'Right-side media' }}
            onChange={(v) => setMedia({ placement: v === 'background' ? undefined : v })} />
        )}
      </div>

      {kind === 'none' && (
        <p className="rounded border border-stone-200 bg-white px-2.5 py-2 text-[11px] text-stone-500">
          No media. The banner paints the surface, gradient and accent from{' '}
          <strong>Layout &amp; Design</strong>, which is a complete and fully supported configuration.
        </p>
      )}

      {kind !== 'none' && (
        <>
          <MediaSourceField
            idPrefix="promo-media"
            label={kind === 'video' ? 'Promotional video' : 'Banner image'}
            kind={kind}
            url={media.url}
            alt={media.alt}
            showAlt
            disabled={disabled}
            recommendation={rec}
            meta={{ width: media.width, height: media.height, bytes: media.bytes, mime: media.mime }}
            onPick={applyPick}
            onUrl={(url) => setMedia({ url, assetId: undefined, width: undefined, height: undefined, bytes: undefined, mime: undefined })}
            onAlt={(alt) => setMedia({ alt })}
          />

          {kind === 'video' && (
            <MediaSourceField
              idPrefix="promo-poster"
              label="Poster / static fallback"
              kind="image"
              url={media.posterUrl}
              disabled={disabled}
              recommendation={recommendMedia({ size: promo.size, placement, kind: 'image', area: media.area, device: 'desktop' })}
              onPick={(m) => setMedia({ posterUrl: m.url })}
              onUrl={(url) => setMedia({ posterUrl: url })}
              helpText="Shown before playback starts, to readers who asked their system to reduce motion, and whenever playback fails. Strongly recommended — without it those readers see the banner's colour instead."
            />
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Select id="promo-media-fit" label="Media fit" disabled={disabled}
              value={media.fit ?? 'cover'} options={PROMO_MEDIA_FITS}
              labels={{ cover: 'Cover — fill and crop', contain: 'Contain — fit the whole frame' }}
              onChange={(v) => setMedia({ fit: v === 'cover' ? undefined : v })}
              helpText="Neither option stretches the file. Contain suits a logo or a product on a plain ground." />
            <Select id="promo-media-focal" label="Focal position" disabled={disabled}
              value={media.focal ?? 'center'} options={PROMO_FOCALS} labels={FOCAL_LABELS}
              onChange={(v) => setMedia({ focal: v === 'center' ? undefined : v })}
              helpText="Which part of the frame survives the crop." />
            {side && (
              <Select id="promo-media-area" label="Media area width" disabled={disabled}
                value={media.area ?? 'two-fifths'} options={PROMO_MEDIA_AREAS}
                labels={{ third: 'One third', 'two-fifths': 'Two fifths', half: 'Half' }}
                onChange={(v) => setMedia({ area: v === 'two-fifths' ? undefined : v })} />
            )}
          </div>

          <div className={card}>
            <span className={lbl}>Background overlay</span>
            <p className="text-[10px] text-stone-500">
              The wash between the media and the copy. A background photograph starts at 55% so the headline
              stays readable; side media starts at none, because nothing is layered over anything.
            </p>
            <ColorField id="promo-overlay-color" label="Overlay colour" value={media.overlayColor}
              disabled={disabled} fallback="#0F1115" onChange={(hex) => setMedia({ overlayColor: hex })} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={lbl} htmlFor="promo-overlay-opacity">
                  Overlay opacity — {media.overlayOpacity ?? (side ? 0 : 55)}%
                </label>
                <input id="promo-overlay-opacity" type="range" min={0} max={95} step={5} disabled={disabled}
                  className="w-full"
                  value={media.overlayOpacity ?? (side ? 0 : 55)}
                  onChange={(e) => setMedia({ overlayOpacity: Number(e.target.value) })} />
              </div>
              <Select id="promo-overlay-direction" label="Overlay direction" disabled={disabled}
                value={media.overlayDirection ?? 'flat'} options={PROMO_OVERLAY_DIRECTIONS}
                labels={{ flat: 'Even wash', 'to-right': 'Fade to the right', 'to-left': 'Fade to the left', 'to-top': 'Fade upward', 'to-bottom': 'Fade downward' }}
                onChange={(v) => setMedia({ overlayDirection: v === 'flat' ? undefined : v })} />
            </div>
          </div>
        </>
      )}
    </div>
  );
};

/* ── 05 Buttons & Links ─────────────────────────────────────────── */

/**
 * §9 — the button editor as COLLAPSIBLE CARDS with meaningful summaries.
 *
 * THE DEFECT THIS MUST NOT REPEAT, named in §9: "adding a new button must
 * immediately expose editable fields; empty draft rows must not become
 * invisible or permanently block saving". A collapsible card is exactly how
 * that happens — a new row appended collapsed is a row an operator cannot see,
 * and MON-05's hero actions shipped that bug. So:
 *
 *   - a NEW button opens EXPANDED, and is the only expanded card;
 *   - a card with a missing field CANNOT be collapsed shut on the operator —
 *     its summary states which field is missing, in words, in the collapsed
 *     header, so an incomplete button is louder when closed than when open;
 *   - a COMPLETELY EMPTY row is labelled as droppable rather than as invalid,
 *     because the save strips it and succeeds. "Add a button, then think about
 *     it" is a reachable state, which was the whole of the MON-04 fix.
 */
const ButtonsPanel: React.FC<PanelProps> = ({ form, setForm, disabled }) => {
  if (!form.promo) return null;
  const { promo, set, setOrDrop, buttons, writeButtons } = promoEditor(form, setForm);
  const [open, setOpen] = useState<number | null>(buttons.length === 1 ? 0 : null);

  const patch = (i: number, p: Partial<PromoCta>) =>
    writeButtons(buttons.map((b, j) => (j === i ? { ...b, ...p } : b)));

  /** Deleting the key, not storing `''` — an unused option stores nothing. */
  const patchKey = (i: number, key: keyof PromoCta, raw: string | undefined) =>
    writeButtons(buttons.map((b, j) => {
      if (j !== i) return b;
      const copy = { ...b } as Record<string, unknown>;
      if (raw === undefined || raw === '') delete copy[key as string];
      else copy[key as string] = raw;
      return copy as PromoCta;
    }));

  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= buttons.length) return;
    const next = [...buttons];
    [next[i], next[j]] = [next[j], next[i]];
    writeButtons(next);
    setOpen(j);
  };

  const summarise = (c: PromoCta): { text: string; tone: 'ok' | 'warn' | 'empty' } => {
    const label = (c.label ?? '').trim();
    const href = (c.href ?? '').trim();
    if (!label && !href) return { text: 'Empty — dropped when you save', tone: 'empty' };
    if (!label) return { text: 'Needs a label', tone: 'warn' };
    if (!href) return { text: 'Needs a destination URL', tone: 'warn' };
    return { text: `${label} → ${href}`, tone: 'ok' };
  };

  const clickProblem = describeInvalidPromoClick(promo);
  const usable = promoCtas(promo);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className={lbl}>Conversion buttons ({buttons.length}/{MAX_PROMO_CTAS})</span>
        {!disabled && buttons.length < MAX_PROMO_CTAS && (
          <button type="button" className={`${btn} border border-stone-300 text-stone-700`}
            onClick={() => { writeButtons([...buttons, { label: '', href: '' }]); setOpen(buttons.length); }}>
            Add a button
          </button>
        )}
      </div>

      {buttons.length === 0 && (
        <p className="text-[11px] italic text-stone-500">
          No buttons. An announcement without an action is still a valid banner.
        </p>
      )}

      {buttons.map((cta, i) => {
        const s = summarise(cta);
        const expanded = open === i;
        return (
          <div key={i} className="rounded border border-stone-200 bg-white">
            <div className="flex items-center gap-1 border-b border-stone-100 px-2.5 py-2">
              <button type="button" onClick={() => setOpen(expanded ? null : i)}
                aria-expanded={expanded}
                className="mr-auto flex min-w-0 items-center gap-2 text-left">
                <span aria-hidden="true" className="text-[10px] text-stone-400">{expanded ? '▾' : '▸'}</span>
                <span className="text-[11px] font-semibold text-stone-700 whitespace-nowrap">
                  Button {i + 1}{i === 0 && buttons.length > 1 ? ' · primary' : ''}
                </span>
                <span className={`truncate text-[11px] ${
                  s.tone === 'ok' ? 'text-stone-500' : s.tone === 'warn' ? 'text-rose-600 font-semibold' : 'text-amber-600'
                }`}>
                  {s.text}
                </span>
              </button>
              <button type="button" disabled={disabled || i === 0} aria-label={`Move button ${i + 1} up`}
                className="rounded border border-stone-200 px-1.5 py-0.5 text-[11px] disabled:opacity-40"
                onClick={() => move(i, -1)}>↑</button>
              <button type="button" disabled={disabled || i === buttons.length - 1} aria-label={`Move button ${i + 1} down`}
                className="rounded border border-stone-200 px-1.5 py-0.5 text-[11px] disabled:opacity-40"
                onClick={() => move(i, 1)}>↓</button>
              {!disabled && (
                <button type="button" className="px-2 py-0.5 text-[11px] text-rose-600 hover:underline"
                  onClick={() => { writeButtons(buttons.filter((_, j) => j !== i)); setOpen(null); }}>
                  Remove
                </button>
              )}
            </div>

            {expanded && (
              <div className="space-y-3 p-2.5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={lbl} htmlFor={`promo-cta-${i}-label`}>Button label</label>
                    <input id={`promo-cta-${i}-label`} className={inp} disabled={disabled} value={cta.label ?? ''}
                      onChange={(e) => patch(i, { label: e.target.value })} />
                  </div>
                  <div>
                    <label className={lbl} htmlFor={`promo-cta-${i}-href`}>Destination URL</label>
                    <input id={`promo-cta-${i}-href`} className={inp} disabled={disabled} value={cta.href ?? ''}
                      placeholder="https://… or /path/"
                      onChange={(e) => patch(i, { href: e.target.value })} />
                    <p className={help}>
                      {/*
                        Affiliate tracking parameters are PRESERVED. The URL is
                        stored and rendered exactly as entered, query string
                        included; only the scheme is constrained.
                      */}
                      Stored and rendered exactly as typed, tracking parameters included. Must be an{' '}
                      <span className="font-mono">https://</span> address, an internal{' '}
                      <span className="font-mono">/path/</span> or a <span className="font-mono">#fragment</span>.
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Select id={`promo-cta-${i}-style`} label="Style" disabled={disabled}
                    value={cta.style ?? ''} options={['', ...CTA_STYLES]}
                    labels={{ '': 'Preset default' }}
                    onChange={(v) => patchKey(i, 'style', v || undefined)}
                    helpText="Ignored when a custom colour is set below." />
                  <Select id={`promo-cta-${i}-icon`} label="Icon" disabled={disabled}
                    value={cta.icon ?? ''} options={['', ...CTA_ICONS]} labels={{ '': 'None' }}
                    onChange={(v) => patchKey(i, 'icon', v || undefined)} />
                  <Select id={`promo-cta-${i}-rel`} label="Link relationship" disabled={disabled}
                    value={cta.rel ?? 'normal'} options={CTA_RELS}
                    onChange={(v) => patch(i, { rel: v as PromoCta['rel'] })}
                    helpText="Editorial links stay normal." />
                  <div className="flex items-end">
                    <Check id={`promo-cta-${i}-newtab`} label="Open in a new tab" disabled={disabled}
                      checked={!!cta.newTab} onChange={(v) => patch(i, { newTab: v })} />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <ColorField id={`promo-cta-${i}-bg`} label="Button colour" value={cta.bg}
                    disabled={disabled} fallback="#D4A757" onChange={(hex) => patchKey(i, 'bg', hex)} />
                  <ColorField id={`promo-cta-${i}-fg`} label="Label colour" value={cta.fg}
                    disabled={disabled} fallback="#0F1115" onChange={(hex) => patchKey(i, 'fg', hex)} />
                </div>

                {(cta.bg || cta.fg) && (
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-stone-500">Preview:</span>
                    <span className="inline-flex items-center rounded-sm px-4 py-2 font-sans text-sm font-semibold tracking-wide"
                      style={{ backgroundColor: cta.bg ?? '#D4A757', color: cta.fg ?? '#0F1115' }}>
                      {(cta.label ?? '').trim() || 'Button label'}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {buttons.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className={lbl} htmlFor="promo-cta-note">Text below the buttons (optional)</label>
            <input id="promo-cta-note" className={inp} disabled={disabled} value={promo.ctaNote ?? ''}
              onChange={(e) => setOrDrop('ctaNote', e.target.value)} />
          </div>
          <Select id="promo-cta-anim" label="Button animation" disabled={disabled}
            value={promo.buttonAnimation ?? 'none'} options={PROMO_BUTTON_ANIMATIONS}
            onChange={(v) => set('buttonAnimation', v as PromoBannerBlock['buttonAnimation'])}
            helpText="Applies to every button in the row. All motion is switched off automatically for visitors who ask their system to reduce motion." />
        </div>
      )}

      {/* §8 — the entire banner as a link. */}
      <div className={card}>
        <span className={lbl}>Entire banner clickable</span>
        <Check
          id="promo-clickable"
          label="Make the whole banner navigate to a button's destination"
          disabled={disabled || usable.length === 0}
          checked={!!(promo as { clickable?: boolean }).clickable}
          onChange={(v) => setOrDrop('clickable', v || undefined)}
          helpText={usable.length === 0
            ? 'Add a conversion button first — the banner takes its destination from one, so there is nothing to point at yet.'
            : 'The headline, description, media and empty space all become part of one link. Secondary buttons keep their own destinations, and the video pause control keeps working.'}
        />

        {(promo as { clickable?: boolean }).clickable && usable.length > 1 && (
          <Select
            id="promo-clickable-cta"
            label="Which button supplies the destination"
            disabled={disabled}
            value={String((promo as { clickableCta?: number }).clickableCta ?? 0)}
            options={usable.map((_, i) => String(i))}
            labels={Object.fromEntries(usable.map((c, i) => [String(i), `Button ${i + 1} — ${c.label} → ${c.href}`]))}
            onChange={(v) => setOrDrop('clickableCta', Number(v) === 0 ? undefined : Number(v))}
          />
        )}

        {(promo as { clickable?: boolean }).clickable && (
          <p className="text-[10px] text-stone-500">
            The banner reuses that button&rsquo;s URL, its link relationship and its new-tab behaviour exactly,
            with its tracking parameters untouched.
          </p>
        )}

        {clickProblem && (
          <p className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] text-rose-900">
            {clickProblem}
          </p>
        )}
      </div>
    </div>
  );
};

/* ── 06 Mobile ──────────────────────────────────────────────────── */

const MobilePanel: React.FC<PanelProps> = ({ form, setForm, disabled }) => {
  if (!form.promo) return null;
  const { promo, media, setMedia, mobile, setMobile } = promoEditor(form, setForm);
  const kind = media.kind ?? 'none';
  const mobileMode = (media.mobileMode as string | undefined) ?? 'inherit';

  const rec = recommendMedia({
    size: promo.size,
    placement: media.placement,
    kind: mobileMode === 'poster' ? 'image' : kind === 'none' ? 'image' : kind,
    area: media.area,
    device: 'mobile',
  });

  return (
    <div className="space-y-4">
      <p className="text-[11px] text-stone-500">
        A phone is a different composition, not a smaller one. These settings apply below 768px and leave the
        desktop arrangement alone.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Select id="promo-mobile-layout" label="Mobile layout" disabled={disabled}
          value={(mobile.layout as string) ?? 'inherit'} options={PROMO_MOBILE_LAYOUTS}
          labels={{
            inherit: 'Same as desktop',
            'media-top': 'Media above the content (recommended)',
            'media-background': 'Full-background media',
            'text-only': 'Compact, text only',
          }}
          onChange={(v) => setMobile({ layout: v === 'inherit' ? undefined : v })}
          helpText="Media above the content is the recommended arrangement for a new multimedia campaign: a readable headline, concise copy and a prominent full-width action." />
        <Select id="promo-mobile-align" label="Mobile content alignment" disabled={disabled}
          value={(mobile.align as string) ?? 'left'} options={PROMO_ALIGNMENTS}
          onChange={(v) => setMobile({ align: v === 'left' ? undefined : v })} />
        <Select id="promo-mobile-spacing" label="Mobile spacing" disabled={disabled}
          value={(mobile.spacing as string) ?? 'normal'} options={PROMO_SPACINGS}
          labels={{ tight: 'Tight', normal: 'Same as desktop', roomy: 'Roomy' }}
          onChange={(v) => setMobile({ spacing: v === 'normal' ? undefined : v })} />
        <Select id="promo-mobile-text" label="Mobile headline size" disabled={disabled}
          value={(mobile.textScale as string) ?? ''} options={['', ...PROMO_TEXT_SCALES]}
          labels={{ '': 'Same as desktop', sm: 'Small', md: 'Medium', lg: 'Large', xl: 'Extra large' }}
          onChange={(v) => setMobile({ textScale: v || undefined })} />
        <Select id="promo-mobile-cta-mode" label="Mobile button arrangement" disabled={disabled}
          value={(mobile.ctaMode as string) ?? 'stack'} options={PROMO_MOBILE_CTA_MODES}
          labels={{ stack: 'Stacked, one per line', row: 'Side by side, wrapping' }}
          onChange={(v) => setMobile({ ctaMode: v === 'stack' ? undefined : v })} />
        <div className="flex items-end">
          <Check id="promo-mobile-cta-full" label="Full-width primary action"
            disabled={disabled}
            checked={mobile.ctaFullWidth !== false}
            onChange={(v) => setMobile({ ctaFullWidth: v ? undefined : false })}
            helpText="On by default. Every button is at least 44px tall either way." />
        </div>
      </div>

      {kind === 'none' ? (
        <p className="rounded border border-stone-200 bg-white px-2.5 py-2 text-[11px] text-stone-500">
          This banner has no media, so there is no separate mobile media to configure. Choose a media type in{' '}
          <strong>Media</strong> first.
        </p>
      ) : (
        <div className={card}>
          <span className={lbl}>Mobile media</span>
          <Select id="promo-mobile-media-mode" label="What a phone loads" disabled={disabled}
            value={mobileMode} options={PROMO_MOBILE_MEDIA_MODES}
            labels={{
              inherit: 'Inherit the desktop media',
              poster: kind === 'video' ? 'The poster image instead of the video' : 'A still image instead',
              own: 'Its own separate media',
              none: 'No media on a phone',
            }}
            onChange={(v) => setMedia({ mobileMode: v === 'inherit' ? undefined : v })}
            helpText="Only one of the two is ever downloaded. A phone never fetches both the desktop and the mobile file." />

          {mobileMode === 'own' && (
            <>
              <MediaSourceField
                idPrefix="promo-mobile-media"
                label="Mobile media"
                kind={kind === 'video' ? 'video' : 'image'}
                url={media.mobileUrl}
                alt={media.mobileAlt}
                showAlt
                disabled={disabled}
                recommendation={rec}
                meta={{ width: media.mobileWidth, height: media.mobileHeight, bytes: media.mobileBytes }}
                onPick={(m) => setMedia({
                  mobileUrl: m.url, mobileWidth: m.width, mobileHeight: m.height, mobileBytes: m.bytes,
                  mobileAlt: media.mobileAlt ?? (m.altText || undefined),
                })}
                onUrl={(url) => setMedia({ mobileUrl: url, mobileWidth: undefined, mobileHeight: undefined, mobileBytes: undefined })}
                onAlt={(alt) => setMedia({ mobileAlt: alt })}
              />
              <Select id="promo-mobile-focal" label="Mobile focal position" disabled={disabled}
                value={(media.mobileFocal as string) ?? media.focal ?? 'center'} options={PROMO_FOCALS}
                labels={FOCAL_LABELS}
                onChange={(v) => setMedia({ mobileFocal: v })} />
            </>
          )}

          {(mobileMode === 'poster' || (kind === 'video' && mobileMode !== 'none' && mobileMode !== 'own')) && (
            <MediaSourceField
              idPrefix="promo-mobile-poster"
              label="Mobile poster (optional)"
              kind="image"
              url={media.mobilePosterUrl}
              disabled={disabled}
              recommendation={recommendMedia({ size: promo.size, placement: media.placement, kind: 'image', area: media.area, device: 'mobile' })}
              onPick={(m) => setMedia({ mobilePosterUrl: m.url })}
              onUrl={(url) => setMedia({ mobilePosterUrl: url })}
              helpText="A portrait crop for phones. Leave it empty to use the desktop poster."
            />
          )}
        </div>
      )}
    </div>
  );
};

/* ── 07 Targeting ───────────────────────────────────────────────── */

/**
 * §11 — placements as positions on the site, not as database keys.
 *
 * The STORED IDENTIFIERS AND SEMANTICS ARE UNCHANGED. What an operator reads is
 * `PLACEMENT_INFO`'s human name, its group and one sentence saying where the
 * block will appear; what is written is the same key that was written before.
 * The key is still shown, in a monospace whisper beside the name, because an
 * operator who has been told "it needs site-promo" has to be able to find it.
 *
 * COMPATIBILITY IS REPORTED, NOT ENFORCED BY DELETION. §11 requires explicit
 * warnings for existing assignments that cannot work "without silently deleting
 * saved configuration", so a promotional banner on a non-`site-promo` placement
 * keeps its rule and is told what that rule will actually do. Every placement
 * does render a promotional banner — they all pass through the same
 * `GlobalBlockShell` — so the honest warning is about REACH, not support.
 */
const PlacementRuleEditor: React.FC<{
  rules: PlacementRule[];
  onChange: (rules: PlacementRule[]) => void;
  disabled?: boolean;
  linkTargets?: LinkTargetGroup[];
  isPromo: boolean;
}> = ({ rules, onChange, disabled = false, linkTargets = [], isPromo }) => {
  const [adding, setAdding] = useState('');
  const used = new Set(rules.map((r) => r.placement));
  const available = ALLOWED_PLACEMENTS.filter((p) => !used.has(p));

  const update = (placement: string, next: Partial<PlacementRule>) =>
    onChange(rules.map((r) => (r.placement === placement ? { ...r, ...next } : r)));

  const grouped = PLACEMENT_GROUP_ORDER
    .map((g) => ({ group: g, items: available.filter((p) => PLACEMENT_INFO[p].group === g) }))
    .filter((g) => g.items.length > 0);

  return (
    <div className="space-y-2">
      {rules.length === 0 && (
        <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
          <strong>No placements.</strong> This block renders nowhere on the public site. It can still be
          inserted into an article body by reference from the Article Editor.
        </p>
      )}

      {rules.map((rule) => {
        const info = placementInfo(rule.placement);
        return (
          <div key={rule.placement} className={card}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold text-stone-800">{placementDisplay(rule.placement)}</span>
              <span className="font-mono text-[10px] text-stone-400">{rule.placement}</span>
              {placementAcceptsTargets(rule.placement) ? (
                <select
                  className="rounded border border-stone-200 bg-white p-1 text-[11px]"
                  value={rule.mode}
                  disabled={disabled}
                  onChange={(e) => update(rule.placement, { mode: e.target.value as 'all' | 'specific' })}
                  aria-label={`Targeting for ${placementDisplay(rule.placement)}`}
                >
                  <option value="all">
                    {rule.placement === 'site-promo' ? 'All pages (sitewide)' : 'All pages of this type'}
                  </option>
                  <option value="specific">Specific pages only</option>
                </select>
              ) : (
                <span className="text-[10px] text-stone-400">single page — no targeting</span>
              )}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(rules.filter((r) => r.placement !== rule.placement))}
                className="ml-auto text-[11px] text-rose-600 hover:underline"
              >
                Remove
              </button>
            </div>

            {info && <p className="text-[10px] leading-snug text-stone-500">{info.description}</p>}

            {/*
              §11 — the compatibility warning, stated rather than implied.

              `getActivePromoBanners` reads only `site-promo`, so a promotional
              banner on any other placement renders inside that page's region
              instead of as a band under the navigation. The owner built exactly
              that once — a correct banner on `homepage-top` — and had no signal
              anywhere that it could not appear where they expected.
            */}
            {isPromo && info && info.reach !== 'sitewide' && (
              <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                This renders the banner <strong>{info.reach === 'in-article' ? 'inside the article text' : 'inside that page region'}</strong>,
                not as a band below the navigation. Add <span className="font-mono">site-promo</span> as well if
                you want the site-wide band.
              </p>
            )}

            {/* The mid-article insertion point. */}
            {rule.placement === 'article-mid' && (
              <MidInsertEditor
                value={rule.insert ?? { at: 'middle' }}
                disabled={disabled}
                onChange={(insert) => update(rule.placement, { insert })}
              />
            )}

            {rule.mode === 'specific' && placementAcceptsTargets(rule.placement) && (
              <TargetPicker
                placement={rule.placement}
                targets={rule.targets}
                disabled={disabled}
                linkTargets={linkTargets}
                onChange={(targets) => update(rule.placement, { targets })}
              />
            )}
          </div>
        );
      })}

      {!disabled && available.length > 0 && (
        <div className="flex items-center gap-2">
          <select className={`${inp} max-w-md`} value={adding} onChange={(e) => setAdding(e.target.value)}
            aria-label="Add a placement">
            <option value="">Add a placement…</option>
            {grouped.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.items.map((p) => (
                  <option key={p} value={p}>{PLACEMENT_INFO[p].label} ({p})</option>
                ))}
              </optgroup>
            ))}
          </select>
          <button
            type="button"
            disabled={!adding}
            onClick={() => {
              if (!adding) return;
              onChange([...rules, {
                placement: adding as PlacementRule['placement'],
                mode: 'all',
                targets: [],
                ...(adding === 'article-mid' ? { insert: { at: 'middle' as const } } : {}),
              }]);
              setAdding('');
            }}
            className={`${btn} border border-stone-300 text-stone-700`}
          >
            Add
          </button>
        </div>
      )}
    </div>
  );
};

/** Where inside the article text a mid-content placement lands. */
const MidInsertEditor: React.FC<{
  value: MidInsert;
  disabled: boolean;
  onChange: (next: MidInsert) => void;
}> = ({ value, disabled, onChange }) => (
  <div className="rounded border border-stone-200 bg-white p-2 space-y-2">
    <Select
      id="mid-insert-at"
      label="Insertion point"
      disabled={disabled}
      value={value.at}
      options={MID_INSERT_MODES}
      labels={{
        middle: 'Article middle — automatically',
        paragraphs: 'After a number of paragraphs',
        sections: 'After a number of H2 sections',
      }}
      onChange={(v) => onChange({ at: v as MidInsert['at'], ...(value.n ? { n: value.n } : {}) })}
    />
    {value.at !== 'middle' && (
      <div>
        <label className={lbl} htmlFor="mid-insert-n">
          {value.at === 'paragraphs' ? 'Number of paragraphs' : 'Number of sections'}
        </label>
        <input
          id="mid-insert-n"
          type="number"
          min={1}
          max={50}
          className={`${inp} max-w-[8rem]`}
          disabled={disabled}
          value={value.n ?? ''}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange({ at: value.at, ...(Number.isInteger(n) && n >= 1 ? { n } : {}) });
          }}
        />
      </div>
    )}
    <p className={help}>
      The banner is only ever placed between two content blocks, so it never interrupts a paragraph, a table,
      a list, an image, a heading or an embed — and it is never placed directly after a heading. An article
      too short to have a middle, or one that does not reach the number you chose, skips the placement
      entirely rather than putting the banner somewhere else.
    </p>
  </div>
);

const TargetPicker: React.FC<{
  placement: string;
  targets: PlacementRule['targets'];
  disabled: boolean;
  linkTargets?: LinkTargetGroup[];
  onChange: (targets: PlacementRule['targets']) => void;
}> = ({ placement, targets, disabled, linkTargets = [], onChange }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlacementTargetOption[]>([]);
  const [busy, setBusy] = useState(false);
  const entityType = (PLACEMENT_TARGETS[placement as PlacementRule['placement']] ?? [])[0] as TargetEntityType | undefined;

  /**
   * A `page-path` placement picks PATHS, not rows, so it uses the route
   * catalogue instead of the entity search.
   *
   * `searchPlacementTargetsAction` searches managed tables by id; a path is not
   * in any of them. `listLinkTargets()` already enumerates every route the site
   * actually serves — the same list the navigation editor picks from — so a
   * select over it is both the correct control and the one that cannot store a
   * path that 404s. The path is normalised on the way in, so the stored target
   * matches what `PromoBannerSlot` compares against.
   */
  if (entityType === 'page-path') {
    const chosen = new Set(targets.map((t) => t.entityId));
    const add = (url: string, label: string) => {
      const entityId = normalizePagePath(url);
      if (chosen.has(entityId)) return;
      onChange([...targets, { entityType: 'page-path', entityId, label }]);
    };
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5">
          {targets.length === 0 && (
            <span className="text-[10px] text-amber-700">
              No pages selected — this placement currently matches nothing.
            </span>
          )}
          {targets.map((t) => (
            <span key={t.entityId} className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[11px]">
              <span>{t.label ?? t.entityId}</span>
              <span className="font-mono text-stone-400">{t.entityId}</span>
              {!disabled && (
                <button type="button" onClick={() => onChange(targets.filter((x) => x.entityId !== t.entityId))}
                  className="text-rose-500" aria-label={`Remove ${t.label ?? t.entityId}`}>×</button>
              )}
            </span>
          ))}
        </div>
        {!disabled && (
          <select className={`${inp} max-w-sm`} value="" aria-label="Add a page to this placement"
            onChange={(e) => {
              const [url, ...rest] = e.target.value.split('|');
              if (url) add(url, rest.join('|') || url);
            }}>
            <option value="">Add a page…</option>
            {linkTargets.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.targets.map((t) => (
                  <option key={`${g.group}-${t.url}`} value={`${t.url}|${t.label}`}>{t.label} — {t.url}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </div>
    );
  }

  const search = () => {
    if (!entityType) return;
    setBusy(true);
    void (async () => {
      const r = await searchPlacementTargetsAction(entityType, q);
      setResults(r.ok && 'items' in r ? r.items : []);
      setBusy(false);
    })();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {targets.length === 0 && (
          <span className="text-[10px] text-amber-700">
            No pages selected — this placement currently matches nothing.
          </span>
        )}
        {targets.map((t) => (
          <span key={t.entityId} className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[11px]">
            {t.label ?? t.entityId}
            {!disabled && (
              <button type="button" onClick={() => onChange(targets.filter((x) => x.entityId !== t.entityId))}
                className="text-rose-500" aria-label={`Remove ${t.label ?? t.entityId}`}>×</button>
            )}
          </span>
        ))}
      </div>

      {!disabled && (
        <div className="flex items-center gap-2">
          <input className={`${inp} max-w-xs`} value={q} placeholder={`Search ${entityType ?? 'pages'}…`}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }}
            aria-label={`Search pages for ${placement}`} />
          <button type="button" onClick={search} disabled={busy}
            className={`${btn} border border-stone-300 text-stone-700`}>
            {busy ? 'Searching…' : 'Search'}
          </button>
        </div>
      )}

      {results.length > 0 && (
        <ul className="max-h-40 overflow-y-auto rounded border border-stone-200 bg-white text-[11px]">
          {results.map((o) => {
            const already = targets.some((t) => t.entityId === o.id);
            return (
              <li key={o.id}>
                <button type="button" disabled={already}
                  onClick={() => { onChange([...targets, { entityType: o.entityType, entityId: o.id, label: o.label }]); setResults([]); setQ(''); }}
                  className="w-full px-2 py-1 text-left hover:bg-stone-50 disabled:text-stone-400">
                  {o.label}{already && ' — already selected'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

const TargetingPanel: React.FC<PanelProps> = ({ form, setForm, disabled, linkTargets }) => (
  <div className="space-y-3">
    {form.promo && (
      <p className="text-[11px] text-stone-500">
        A site-wide promotional band needs the <span className="font-mono">site-promo</span> placement
        (&ldquo;Below Navigation&rdquo;). Leave it on <em>All pages</em> for a sitewide promotion, or choose{' '}
        <em>Specific pages only</em> and pick <em>Home</em> for a homepage-only one.
      </p>
    )}
    {form.promo && !form.placementRules.some((r) => r.placement === 'site-promo')
      && form.placementRules.length > 0 && (
      <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
        <strong>This banner will not appear below the navigation.</strong>{' '}
        Only <span className="font-mono">site-promo</span> produces the site-wide band. The placements below
        render it inside their own page region instead.
      </p>
    )}
    <PlacementRuleEditor
      rules={form.placementRules}
      onChange={(placementRules) => setForm({ ...form, placementRules })}
      disabled={disabled}
      linkTargets={linkTargets}
      isPromo={!!form.promo}
    />
  </div>
);

/* ── 08 Publishing ──────────────────────────────────────────────── */

const PublishingPanel: React.FC<PanelProps> = ({ form, setForm, disabled, editing }) => (
  <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">
      <div>
        <label className={lbl} htmlFor="gb-priority">Priority (0–100)</label>
        <input id="gb-priority" type="number" min={0} max={100} className={inp} value={form.priority}
          disabled={disabled}
          onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} />
        <p className={help}>Higher wins when two blocks compete for the same slot.</p>
      </div>
      <div>
        <label className={lbl} htmlFor="gb-starts">Starts at</label>
        <input id="gb-starts" type="datetime-local" className={inp} value={form.startsAt} disabled={disabled}
          onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
      </div>
      <div>
        <label className={lbl} htmlFor="gb-ends">Ends at</label>
        <input id="gb-ends" type="datetime-local" className={inp} value={form.endsAt} disabled={disabled}
          onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
      </div>
    </div>

    <p className="text-[10px] leading-relaxed text-stone-500">
      Priority and the schedule are part of the draft: like the content and the placements, they reach the
      live block only when you press Publish.{' '}
      {/*
        TIMEZONE, stated rather than assumed. `datetime-local` has no timezone,
        so the browser reads what you type as local time and the value is stored
        as the corresponding instant in UTC. An operator scheduling the end of a
        promotion needs to know which clock the field means.
      */}
      Times are entered in <span className="font-mono">{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>{' '}
      — this browser&rsquo;s timezone — and stored as an exact instant, so the schedule holds wherever the
      visitor is.
    </p>

    <div className={card}>
      <span className={lbl}>Visibility</span>
      <p className="text-[11px] text-stone-600">
        {editing
          ? <>This block&rsquo;s visibility is currently <strong>{editing.enabled ? 'On' : 'Off'}</strong>.</>
          : 'A new block starts with visibility Off.'}
      </p>
      <p className={help}>
        Publishing is not the last step: the block must also have Visibility On, which is toggled from the
        Visibility column in the list behind this dialog. A published banner with Visibility Off renders
        nowhere.
      </p>
    </div>

    <div className={card}>
      <span className={lbl}>Draft and published state</span>
      <p className="text-[11px] text-stone-600">
        {editing?.status === 'published'
          ? 'This block is live. Saving a draft changes nothing visitors see — including its layout, media, schedule and priority — until you press Publish.'
          : 'This block has never been published, so it is not visible publicly.'}
      </p>
    </div>
  </div>
);

/* ── The workspace ──────────────────────────────────────────────── */

const PANELS: Record<GroupKey, React.FC<PanelProps>> = {
  general: GeneralPanel,
  content: ContentPanel,
  design: DesignPanel,
  media: MediaPanel,
  buttons: ButtonsPanel,
  mobile: MobilePanel,
  targeting: TargetingPanel,
  publishing: PublishingPanel,
};

export interface GlobalBlockWorkspaceProps {
  form: GlobalBlockFormState;
  setForm: (next: GlobalBlockFormState) => void;
  /** The snapshot the dialog opened with, for the unsaved-changes indicator. */
  initial: GlobalBlockFormState;
  editing: GlobalBlockRow | null;
  canManage: boolean;
  linkTargets: LinkTargetGroup[];
  busy: boolean;
  /** The result of the last Save or Publish, reported INSIDE the dialog. */
  notice: { text: string; kind: 'ok' | 'error' } | null;
  onClose: () => void;
  onSaveDraft: () => void;
  onPublish: () => void;
  onPreviewSaved: () => void;
}

export const GlobalBlockWorkspace: React.FC<GlobalBlockWorkspaceProps> = ({
  form, setForm, initial, editing, canManage, linkTargets, busy, notice,
  onClose, onSaveDraft, onPublish, onPreviewSaved,
}) => {
  const [group, setGroup] = useState<GroupKey>('general');
  const [device, setDevice] = useState<DeviceKey>('desktop');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  /**
   * How much room the preview is allowed, as a THREE-STATE choice.
   *
   * `hidden` gives the whole workspace to the settings, which is the answer at
   * 1024–1279 and on a phone; `normal` is the everyday split; `expanded` is for
   * judging a layout closely. It is a state rather than a boolean because the
   * requirement asks for both a Hide and an Expand control, and because the
   * grid track below is chosen from it — one value, one layout, no way for the
   * button label and the actual columns to disagree.
   */
  const [preview, setPreview] = useState<'hidden' | 'normal' | 'expanded'>('normal');
  const showPreview = preview !== 'hidden';

  /**
   * BELOW `xl` THE PREVIEW STARTS CLOSED.
   *
   * There it is a drawer laid over the settings, so opening it by default would
   * hide the controls the operator came for — the same complaint this fix
   * exists to answer, in a different costume. Run once on mount rather than on
   * every resize, so an operator who deliberately opens the drawer keeps it
   * open while they drag the window about.
   */
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1280) setPreview('hidden');
  }, []);
  const disabled = !canManage;

  const groups = useMemo(() => GROUPS.filter((g) => g.applies(form)), [form]);
  const issues = useMemo(() => groupIssues(form), [form]);

  /**
   * UNSAVED CHANGES, by comparing the form with the snapshot it opened with.
   *
   * A structural comparison rather than a `dirty` flag set by every `onChange`:
   * a flag has to be set in sixty places and will be forgotten in one, and —
   * worse — it stays true after an operator types a character and deletes it
   * again. Serialising is cheap at this size and is right by construction.
   */
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);

  /**
   * Keep the selected group reachable.
   *
   * Switching a block from a promotional banner to rich content removes four
   * groups. Without this, an operator sitting in "Media" would be left looking
   * at an empty panel with no way to tell that the group had gone.
   */
  useEffect(() => {
    if (!groups.some((g) => g.key === group)) setGroup('general');
  }, [groups, group]);

  const close = () => {
    if (dirty && !window.confirm('Discard unsaved changes to this block?')) return;
    onClose();
  };

  const Panel = PANELS[group];
  const activeGroup = groups.find((g) => g.key === group) ?? groups[0];

  /**
   * §12 — the preview renders the CURRENT FORM, through the REAL component.
   *
   * `stripBlankPromoCtas` is applied first for the same reason the save applies
   * it: an untouched button slot is not a button, and showing an empty gold
   * rectangle while someone decides what to type in it would be a preview of a
   * state that is never saved. Nothing is written to the database to produce
   * this — it is the in-memory node, so every keystroke is visible immediately.
   */
  const previewNode = form.promo
    ? <PromoBanner promo={stripBlankPromoCtas(form.promo)} blockId="preview" />
    : (
      <GlobalBlockShell
        block={{
          id: 'preview',
          type: form.type,
          body: form.body as never,
          mediaUrl: form.mediaUrl || null,
          mediaAlt: form.mediaAlt || null,
        }}
      />
    );

  const previewUsable = form.promo
    ? !!form.promo.headline?.trim()
    : form.body.length > 0;

  return (
    <AdminModal
      isOpen
      onClose={close}
      maxWidth="workspace"
      title={editing ? `Edit — ${editing.internalName || 'global block'}` : 'New global block'}
      subtitle={
        editing
          ? `${editing.status}${editing.enabled ? '' : ' · visibility off'}${dirty ? ' · unsaved changes' : editing.hasUnpublishedChanges ? ' · unpublished draft changes' : ''}`
          : 'Draft — nothing is created until you press Save Draft'
      }
      /*
        EXPLICIT GRID TRACKS, so the columns are stated rather than negotiated.
        `minmax(0,1fr)` on the settings track is what lets it shrink without a
        child's intrinsic width forcing it open, and the preview track is CAPPED
        by a max so it can never take room the settings needs — "settings must
        always have priority over preview", expressed as a constraint instead of
        a hope.

          < lg   one column; nav scrolls horizontally; preview is a drawer.
          lg     two columns (nav + settings); preview is a drawer.
          xl     three columns; the preview track appears, sized by `preview`.

        The third track only exists when the preview is showing, so hiding it
        hands its width straight to the settings.
      */
      bodyClassName={[
        'relative flex min-h-0 flex-1 flex-col font-sans text-xs text-stone-700',
        'lg:grid lg:grid-cols-[208px_minmax(0,1fr)]',
        showPreview
          ? (preview === 'expanded'
            ? 'xl:grid-cols-[216px_minmax(440px,1fr)_minmax(380px,620px)]'
            : 'xl:grid-cols-[216px_minmax(440px,1fr)_minmax(300px,440px)]')
          : 'xl:grid-cols-[216px_minmax(0,1fr)]',
      ].join(' ')}
      /*
        §2 — THE STICKY ACTION BAR.

        It is the modal's footer, so it is outside all three scroll areas and
        is therefore reachable from every group — which is the whole point. The
        old dialog put Save Draft after seventy controls, so the answer to "did
        that save?" was four seconds of scrolling away.

        The RESULT of the last action is reported HERE, beside the button that
        produced it. It used to be written to a strip in the page body behind
        the modal backdrop, on a page whose scrolling the modal had disabled —
        so a refused save looked exactly like a save that did nothing. That was
        the whole of the reported "it still will not save when I add a button":
        the save WAS being refused, and the refusal had nowhere to appear.
      */
      footerActions={
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2.5">
          {/*
            The way BACK to the preview once it is hidden, and the only way to
            it at all below `xl`, where it is a drawer rather than a column. In
            the footer because that bar is outside every scroll area, so the
            control is in the same place whichever group is open.
          */}
          {!showPreview && (
            <button
              type="button"
              onClick={() => setPreview('normal')}
              className="shrink-0 rounded border border-stone-300 bg-white px-2 py-1 text-[11px] text-stone-600 hover:bg-stone-50"
            >
              Show preview
            </button>
          )}

          {notice && (
            <div
              role="status"
              aria-live="polite"
              className={`min-w-0 flex-1 rounded border px-2.5 py-1.5 text-[11px] ${
                notice.kind === 'ok'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                  : 'border-rose-300 bg-rose-50 text-rose-900'
              }`}
            >
              {notice.kind === 'error' && <strong>Not saved. </strong>}
              {notice.text}
            </div>
          )}

          {!notice && (
            <span className="min-w-0 flex-1 text-[11px] text-stone-500">
              {dirty
                ? <span className="font-semibold text-amber-700">● Unsaved changes</span>
                : editing
                  ? editing.hasUnpublishedChanges
                    ? 'Saved draft — not published yet.'
                    : 'Saved and published.'
                  : 'Nothing created yet.'}
            </span>
          )}

          {canManage && (
            <>
              <button type="button" onClick={close} className={`${btn} border border-stone-300 text-stone-700`}>
                Close
              </button>
              <button type="button" onClick={onSaveDraft} disabled={busy}
                className={`${btn} bg-[#0F1115] text-[#D4A757]`}>
                {busy ? 'Saving…' : 'Save Draft'}
              </button>
              {editing && (
                <>
                  <button type="button" onClick={onPreviewSaved} disabled={busy}
                    className={`${btn} border border-stone-300 text-stone-700`}>
                    Preview saved draft
                  </button>
                  <button type="button" onClick={onPublish} disabled={busy}
                    className={`${btn} bg-emerald-700 text-white`}>
                    Publish
                  </button>
                </>
              )}
            </>
          )}
        </div>
      }
    >
      {/* ── Left: the eight groups ──────────────────────────── */}
      <nav
        aria-label="Configuration groups"
        className="min-w-0 shrink-0 border-b border-stone-200 bg-stone-50/70 p-2 lg:w-auto lg:min-h-0 lg:overflow-y-auto lg:border-b-0 lg:border-r"
      >
        <ul className="flex gap-1.5 overflow-x-auto lg:flex-col lg:gap-0.5 lg:overflow-x-visible">
          {groups.map((g) => {
            const bad = issues[g.key]?.length ?? 0;
            const active = g.key === group;
            return (
              <li key={g.key} className="shrink-0 lg:shrink">
                <button
                  type="button"
                  onClick={() => setGroup(g.key)}
                  aria-current={active ? 'true' : undefined}
                  className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left transition-colors ${
                    active ? 'bg-[#0F1115] text-[#D4A757]' : 'text-stone-700 hover:bg-stone-200/70'
                  }`}
                >
                  <span className={`font-mono text-[10px] ${active ? 'text-[#D4A757]/70' : 'text-stone-400'}`}>{g.n}</span>
                  <span className="min-w-0">
                    <span className="block whitespace-nowrap text-[11px] font-semibold">{g.label}</span>
                    <span className={`hidden lg:block text-[10px] ${active ? 'text-stone-400' : 'text-stone-500'}`}>{g.hint}</span>
                  </span>
                  {/*
                    §2 — a validation indicator on the tab that contains the
                    problem. The count is the number of named problems, so a
                    group with three bad fields says 3 rather than "!".
                  */}
                  {bad > 0 && (
                    <span
                      className="ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white"
                      aria-label={`${bad} issue${bad === 1 ? '' : 's'}`}
                    >
                      {bad}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* ── Middle: the settings panel ───────────────────────── */}
      <section
        aria-label={`${activeGroup?.label ?? 'Settings'} settings`}
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4 lg:flex-none"
      >
        <header className="mb-3 border-b border-stone-200 pb-2">
          <h3 className="font-serif text-sm font-bold text-stone-900">
            {activeGroup?.n} · {activeGroup?.label}
          </h3>
          <p className="text-[11px] text-stone-500">{activeGroup?.hint}</p>
        </header>

        {(issues[group]?.length ?? 0) > 0 && (
          <ul className="mb-3 space-y-1 rounded border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-900">
            {issues[group]!.map((t) => <li key={t}>{t}</li>)}
          </ul>
        )}

        <Panel form={form} setForm={setForm} disabled={disabled} editing={editing} linkTargets={linkTargets} />
      </section>

      {/* ── Right: the live preview ──────────────────────────── */}
      {/*
        BELOW `xl` THE PREVIEW IS A DRAWER, not a column.

        At 1024–1279 there is not enough width for three usable columns, and the
        requirement is explicit that the settings win. So the preview leaves the
        grid entirely and returns as an overlay panel the operator opens when
        they want it — `position: absolute`, so it occupies no track and cannot
        affect the columns behind it. On a phone it is the full width.

        At `xl` and above it is `static` again and takes the third track.
      */}
      {showPreview && (
        <aside
          aria-label="Live preview"
          className={[
            'absolute inset-y-0 right-0 z-30 flex w-full max-w-[560px] min-w-0 flex-col',
            'border-l border-stone-300 bg-stone-100 p-3 shadow-2xl',
            'overflow-y-auto',
            'xl:static xl:z-auto xl:w-auto xl:max-w-none xl:border-stone-200 xl:bg-stone-100/70 xl:shadow-none',
          ].join(' ')}
        >
          <div className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wide text-stone-500">Live preview</span>
            {/*
              Hide and Expand, the two controls the requirement names. Hiding
              removes the third grid track, so the settings column takes the
              width back; expanding widens the track within its cap.
            */}
            <button type="button" onClick={() => setPreview('hidden')}
              className="rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] text-stone-600 hover:bg-stone-50">
              Hide preview
            </button>
            <button type="button" onClick={() => setPreview(preview === 'expanded' ? 'normal' : 'expanded')}
              aria-pressed={preview === 'expanded'}
              className="hidden rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] text-stone-600 hover:bg-stone-50 xl:inline-block">
              {preview === 'expanded' ? 'Shrink preview' : 'Expand preview'}
            </button>
          </div>

          {/*
            The device and theme switches on their own row, and allowed to wrap.
            In a 300px column they do not fit beside the label, and the
            requirement is that they stay fully visible rather than being
            pushed out of sight by `ml-auto`.
          */}
          <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5">
            <div role="group" aria-label="Preview width" className="inline-flex overflow-hidden rounded border border-stone-300">
              {(['desktop', 'tablet', 'mobile'] as DeviceKey[]).map((d) => (
                <button key={d} type="button" onClick={() => setDevice(d)} aria-pressed={device === d}
                  className={`px-1.5 py-1 text-[10px] capitalize ${device === d ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-white text-stone-600'}`}>
                  {d} <span className="text-[9px] opacity-60">{DEVICE_WIDTHS[d]}</span>
                </button>
              ))}
            </div>
            <div role="group" aria-label="Preview theme" className="inline-flex overflow-hidden rounded border border-stone-300">
              {(['light', 'dark'] as const).map((t) => (
                <button key={t} type="button" onClick={() => setTheme(t)} aria-pressed={theme === t}
                  className={`px-1.5 py-1 text-[10px] capitalize ${theme === t ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-white text-stone-600'}`}>
                  {t}
                </button>
              ))}
            </div>
          </div>

          {previewUsable ? (
            <div className="min-w-0 rounded border border-stone-300 bg-white">
              <DevicePreviewFrame device={device} theme={theme}>{previewNode}</DevicePreviewFrame>
            </div>
          ) : (
            <p className="rounded border border-dashed border-stone-300 bg-white px-3 py-10 text-center text-[11px] text-stone-400">
              {form.promo ? 'Type a headline to see the banner.' : 'Add some content to see the block.'}
            </p>
          )}

          <p className={help}>
            The real public component at a real device width, so the mobile layout you choose is the mobile
            layout you see. Links are inert here, so an affiliate destination cannot be opened by accident.
            Nothing in this panel is saved until you press Save Draft.
          </p>
        </aside>
      )}
    </AdminModal>
  );
};
