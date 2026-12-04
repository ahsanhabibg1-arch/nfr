import {
  type PromoMedia,
  type PromoMediaArea,
  type PromoMediaKind,
  type PromoMediaPlacement,
  type PromoSize,
} from './promoBannerSchema';

/**
 * MON-01-PRO §6 — WHAT TO UPLOAD, worked out from the banner in front of you.
 *
 * WHY THIS IS A MODULE AND NOT A PARAGRAPH IN THE EDITOR.
 *
 * §6 calls the guidance a mandatory admin usability requirement, and the thing
 * that makes it useful is that it CHANGES: a 2400×360 strip and a 1080×1350
 * phone poster are different uploads, and an operator told "2400×480" while
 * configuring a right-hand side video has been actively misled. So the
 * recommendation is derived from the three values that actually determine the
 * container — size preset, media placement and device — in one place that the
 * editor reads and the tests check, rather than being prose that drifts from
 * the layout the first time a preset changes.
 *
 * THE NUMBERS ARE THE SPEC'S, ADJUSTED TO THE IMPLEMENTED CONTAINERS. §6 gives
 * the initial design targets and says to adjust them to the real container
 * proportions; the banner's measure is the site's 1280px grid at up to 2× for
 * retina, which is where 2400 comes from, and the four background heights are
 * the four size presets' own minimum heights scaled to that width.
 *
 * NOTHING HERE IS A GATE. Every number is advice: an upload is never refused
 * for being 1600px wide, because §6 says recommended dimensions are guidance
 * and not mandatory upload dimensions. The only refusals are the security ones
 * in `lib/media/validation.ts`.
 */

export interface MediaRecommendation {
  /** Short label for the configuration this advice is for. */
  configuration: string;
  width: number;
  height: number;
  /** Simplified aspect ratio, e.g. "20:3". */
  ratio: string;
  /** Recommended container formats, most preferred first. */
  formats: string;
  /** Recommended maximum file size, in bytes. */
  maxBytes: number;
  /** One sentence on cropping and the focal point. */
  cropping: string;
}

export type MediaDevice = 'desktop' | 'mobile';

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** A readable aspect ratio from two pixel counts. */
export function aspectRatio(width: number, height: number): string {
  if (!width || !height) return '—';
  const d = gcd(width, height) || 1;
  const w = Math.round(width / d);
  const h = Math.round(height / d);
  // A ratio like 1920:1081 tells nobody anything; fall back to a decimal.
  if (w > 40 || h > 40) return `${(width / height).toFixed(2)}:1`;
  return `${w}:${h}`;
}

const MB = 1024 * 1024;

/** The four background heights, keyed by the size preset that produces them. */
const BACKGROUND: Record<PromoSize, { height: number; label: string }> = {
  compact: { height: 360, label: 'Compact background' },
  standard: { height: 480, label: 'Standard background' },
  large: { height: 600, label: 'Large background' },
  xl: { height: 800, label: 'Extra-large background' },
};

/** A side-media column's pixel width at the 2400px retina measure. */
const AREA_FRACTION: Record<PromoMediaArea, number> = {
  third: 1 / 3,
  'two-fifths': 2 / 5,
  half: 1 / 2,
};

/**
 * The recommendation for one configuration.
 *
 * `kind` only changes the FORMATS and the SIZE BUDGET — a video and an image
 * that fill the same container want the same pixels — which is why the two
 * axes are separate rather than six hardcoded rows.
 */
export function recommendMedia(input: {
  size: PromoSize | undefined;
  placement: PromoMediaPlacement | undefined;
  kind: PromoMediaKind | undefined;
  area?: PromoMediaArea | undefined;
  device: MediaDevice;
}): MediaRecommendation {
  const size: PromoSize = input.size ?? 'standard';
  const placement: PromoMediaPlacement = input.placement ?? 'background';
  const isVideo = input.kind === 'video';
  const side = placement === 'left' || placement === 'right';

  if (input.device === 'mobile') {
    /**
     * A PHONE IS A DIFFERENT PICTURE, NOT A SMALLER ONE.
     *
     * §10's first instruction is "do not simply shrink the desktop banner", and
     * the crop is the reason: a 20:3 letterbox at 390px tall is 58px of
     * photograph. A full-background phone banner wants a portrait 4:5 frame; a
     * stacked one wants a 16:9 plate above the copy.
     */
    if (side) {
      return {
        configuration: 'Mobile stacked media',
        width: 1080,
        height: 608,
        ratio: '16:9',
        formats: isVideo ? 'MP4 (H.264) — WebM also supported' : 'WebP, or JPEG',
        maxBytes: isVideo ? 1 * MB : 250 * 1024,
        cropping: 'Cropped to 16:9 above the copy. Keep the subject centred; the focal point moves the crop, not the frame.',
      };
    }
    return {
      configuration: 'Mobile full background',
      width: 1080,
      height: 1350,
      ratio: '4:5',
      formats: isVideo ? 'MP4 (H.264) — WebM also supported' : 'WebP, or JPEG',
      maxBytes: isVideo ? 1 * MB : 350 * 1024,
      cropping: 'Portrait. The headline sits over the lower half, so keep faces and logos in the upper two thirds.',
    };
  }

  if (side) {
    const fraction = AREA_FRACTION[input.area ?? 'two-fifths'];
    const width = Math.round((2400 * fraction) / 20) * 20;
    const height = Math.round((width * 9) / 16 / 20) * 20;
    return {
      configuration: `Desktop ${placement}-side media`,
      width: Math.max(width, 960),
      height: Math.max(height, 540),
      ratio: '16:9',
      formats: isVideo ? 'MP4 (H.264) — WebM also supported' : 'WebP, or JPEG',
      maxBytes: isVideo ? 3 * MB : 500 * 1024,
      cropping: 'Fills its column at 16:9 and is never stretched. Use Contain for a logo or a product on a plain ground.',
    };
  }

  const { height, label } = BACKGROUND[size] ?? BACKGROUND.standard;
  return {
    configuration: label,
    width: 2400,
    height,
    ratio: aspectRatio(2400, height),
    formats: isVideo ? 'MP4 (H.264) — WebM also supported' : 'WebP, or JPEG',
    maxBytes: isVideo ? 3 * MB : 600 * 1024,
    cropping: 'A wide letterbox behind the copy. Keep the subject off the text side and set the focal point to match.',
  };
}

/** Human bytes, for both the recommendation and the actual file. */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
}

export interface MediaWarning {
  /** `low-resolution`, `heavy`, `aspect` — so a test can name one. */
  code: 'low-resolution' | 'heavy' | 'aspect';
  text: string;
}

/**
 * NON-BLOCKING warnings about the selected asset (§6).
 *
 * Returns an empty list when the metadata is unknown — §6 forbids pretending
 * metadata is available when it cannot be determined, and an operator who typed
 * a bare URL has given this function nothing to measure. Silence is the honest
 * answer; a warning invented from an absent width would be worse than none.
 *
 * The thresholds are deliberately loose. These are advisory, so they fire when
 * an upload is clearly wrong for its container — half the recommended width,
 * twice the recommended weight, an aspect ratio off by more than a third — and
 * stay quiet otherwise.
 */
export function assessMedia(
  actual: Pick<PromoMedia, 'width' | 'height' | 'bytes'>,
  rec: MediaRecommendation,
): MediaWarning[] {
  const out: MediaWarning[] = [];
  const { width, height, bytes } = actual;

  if (typeof width === 'number' && width > 0 && width < rec.width * 0.5) {
    out.push({
      code: 'low-resolution',
      text: `This file is ${width}px wide — under half the recommended ${rec.width}px. It will look soft on a high-density screen.`,
    });
  }

  if (typeof bytes === 'number' && bytes > rec.maxBytes * 2) {
    out.push({
      code: 'heavy',
      text: `This file is ${formatBytes(bytes)}, well over the ${formatBytes(rec.maxBytes)} target. It will slow the page for every visitor who sees the banner.`,
    });
  }

  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    const have = width / height;
    const want = rec.width / rec.height;
    if (Math.abs(have - want) / want > 0.34) {
      out.push({
        code: 'aspect',
        text: `This file is ${aspectRatio(width, height)}; the container is about ${rec.ratio}. It will be cropped — check the focal point.`,
      });
    }
  }

  return out;
}

/**
 * The video guidance §7 asks to be shown, as data rather than prose in a JSX
 * file — so the editor and the tests read the same numbers.
 */
export const PROMO_VIDEO_GUIDANCE = {
  durationSeconds: '5–10 seconds',
  formats: 'MP4 (H.264), or WebM',
  frameRate: '24–30 fps',
  desktopBytes: '1–3 MB',
  mobileBytes: 'under 1 MB',
  audio: 'Muted always — a promotional banner never plays sound.',
} as const;
