import React from 'react';
import { PromoVideo } from './PromoVideo';
import {
  PROMO_FOCAL_POSITION,
  promoOverlayStyle,
  type PromoMediaResolved,
  type PromoResponsiveSources,
} from '../../lib/content/promoBannerSchema';

/**
 * MON-01-PRO §4/§5 — the banner's media layer: ONE component for four cases.
 *
 * WHY ONE COMPONENT. §4 is explicit that a background image, an inline image, a
 * background video and an inline video must not be four systems. They differ in
 * exactly two ways — whether the element is an `img` or a `video`, and whether
 * the box fills the banner or sits beside the copy — so they are two props
 * here, not four code paths. Everything else (fit, focal point, overlay,
 * mobile source, intrinsic size) is shared, which is what keeps "switching from
 * image to video must not render both" true by construction: there is one slot
 * and one element in it.
 *
 * A PLAIN COMPONENT. No `'use client'`, so it renders on the server inside the
 * public page and, identically, inside the admin's live preview, which is a
 * client subtree. The only client code in the whole media story is `PromoVideo`
 * — because pausing off screen and honouring `prefers-reduced-motion` genuinely
 * need the browser — and it is imported, not inlined, for exactly that reason.
 *
 * NOTHING IS EVER STRETCHED. The element is `object-cover` or `object-contain`
 * and never `w-full h-full` on a bare `img` without one of them, so §5's "images
 * and videos must never be stretched or distorted" is a property of the markup
 * rather than a promise.
 *
 * CLS. `width` and `height` are written whenever the Media Library recorded
 * them, so the box has an intrinsic ratio before the bytes arrive. When they
 * were not recorded — an operator typed a bare URL — the ASPECT RATIO OF THE
 * CONTAINER still reserves the space, because the container's height comes from
 * the banner's size preset and not from the picture.
 */

/**
 * Responsive sources resolved by a SERVER caller from the Media Library's
 * recorded derivatives.
 *
 * Optional, and absent is the pre-MON-01-PRO behaviour (serve the original).
 * It is a prop rather than a lookup because `lib/media/responsiveUrls.ts` is
 * `server-only` and this component must stay renderable from the admin's client
 * preview — so the one caller that can resolve it (the public data layer) does,
 * and the one that cannot (the preview) serves the original, which is what it
 * showed before.
 */
export type { PromoResponsiveSources };

interface PromoBannerMediaProps {
  media: PromoMediaResolved;
  /**
   * `background` fills the banner behind the copy; `plate` is a framed box in
   * the row beside it.
   */
  variant: 'background' | 'plate';
  responsive?: PromoResponsiveSources;
  /** Classes for the media element. The caller owns the box. */
  className?: string;
  /** Above-the-fold banners load eagerly; a mid-article one does not. */
  eager?: boolean;
}

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';

export const PromoBannerMedia: React.FC<PromoBannerMediaProps> = ({
  media, variant, responsive, className = '', eager = true,
}) => {
  const fitClass = media.fit === 'contain' ? 'object-contain' : 'object-cover';
  const elementClass = `absolute inset-0 h-full w-full ${fitClass} ${className}`.trim();
  const focalStyle: React.CSSProperties = { objectPosition: PROMO_FOCAL_POSITION[media.focal] };

  /**
   * A phone that is configured to show NOTHING.
   *
   * The layer is hidden below the breakpoint AND the image is marked lazy, which
   * together are what actually prevent the download: a lazy image inside a
   * `display:none` subtree never becomes visible, so no current browser fetches
   * it. Hiding alone would not have been enough — a hidden eager image is still
   * requested.
   */
  const hideOnPhone = media.mobile.mode === 'none';

  /* ── Video ─────────────────────────────────────────────────── */
  if (media.kind === 'video') {
    const own = media.mobile.mode === 'own' ? media.mobile : null;
    return (
      <PromoVideo
        src={media.url}
        poster={media.posterUrl}
        label={media.alt || undefined}
        fit={media.fit}
        focal={media.focal}
        className={elementClass}
        mobileSrc={own && own.kind === 'video' ? own.url : null}
        mobilePoster={own ? own.posterUrl : null}
        mobileFocal={own ? own.focal : null}
        mobileStaticSrc={
          media.mobile.mode === 'poster'
            ? media.mobile.url
            : own && own.kind === 'image'
              ? own.url
              : null
        }
        /* A framed side plate is small; the pause control belongs on the band. */
        controls={variant === 'background'}
      />
    );
  }

  /* ── Image ─────────────────────────────────────────────────── */
  /**
   * `<picture>` rather than JavaScript, because an image's device choice is a
   * solved problem: the browser evaluates the media condition BEFORE it fetches
   * anything, so a phone with its own source downloads that one and only that
   * one. This is the art-direction half of §10 — a 20:3 letterbox is not a
   * phone banner at any resolution — and it costs no script.
   */
  const own = media.mobile.mode === 'own' && media.mobile.kind === 'image' ? media.mobile : null;
  const mobileSource = own?.url ?? null;

  return (
    <picture className={hideOnPhone ? 'hidden md:block' : undefined}>
      {mobileSource && (
        <source
          media={MOBILE_MEDIA_QUERY}
          srcSet={responsive?.mobileSrcSet ?? mobileSource}
          {...(responsive?.mobileSrcSet ? { sizes: '100vw' } : {})}
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={media.url}
        srcSet={responsive?.srcSet}
        sizes={responsive?.srcSet ? (variant === 'background' ? '100vw' : '(min-width: 768px) 50vw, 100vw') : undefined}
        alt={media.alt}
        /*
          An empty `alt` is a DECORATIVE image and is correct: a photograph
          behind a headline that already says what the promotion is adds
          nothing a screen reader needs, and a generated description would be
          invented copy. An operator who types alt text gets it used.
        */
        aria-hidden={media.alt ? undefined : 'true'}
        /*
          No `width`/`height` attributes: the element is absolutely positioned
          to fill a box whose size is already decided by the banner's size
          preset, so the intrinsic ratio contributes nothing to layout and an
          attribute pair would only be a second, contradictory source of truth.
          The space is reserved by the container, which is what prevents shift.
        */
        className={elementClass}
        style={focalStyle}
        loading={hideOnPhone || !eager ? 'lazy' : 'eager'}
        decoding="async"
        {...(eager && !hideOnPhone ? { fetchPriority: 'high' as const } : {})}
      />
    </picture>
  );
};

/**
 * The translucent wash between the media and the copy.
 *
 * A separate element rather than a `::before`, so it is one `div` with one
 * inline style built from a validated hex and a clamped integer — and so a
 * banner whose overlay is set to zero renders NO element at all rather than a
 * transparent one. `aria-hidden` because it is paint, not content.
 */
export const PromoMediaOverlay: React.FC<{ media: PromoMediaResolved }> = ({ media }) => {
  const style = promoOverlayStyle(media);
  if (!style) return null;
  return <div aria-hidden="true" className="absolute inset-0" style={style} />;
};

export default PromoBannerMedia;
