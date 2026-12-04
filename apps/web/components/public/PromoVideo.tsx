'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PROMO_FOCAL_POSITION, type PromoFocal, type PromoMediaFit } from '../../lib/content/promoBannerSchema';

/**
 * MON-01-PRO §7 — a short looping promotional video, with native video and
 * nothing else.
 *
 * NO PLAYER LIBRARY. §7 forbids one and nothing here needs one: autoplay,
 * looping, muting, inline playback and a poster are all attributes, and the
 * behaviours that are not — pause outside the viewport, honour
 * `prefers-reduced-motion`, choose the phone's source, fall back when playback
 * is refused — are a few lines of `IntersectionObserver` and `matchMedia`
 * between them. A player library would add a hundred kilobytes to every page
 * carrying a banner to re-implement attributes the element already has.
 *
 * `preload="none"` IS THE WHOLE OF "DO NOT LOAD UNNECESSARY VIDEO RESOURCES".
 *
 * The element paints its POSTER and fetches nothing. The first byte of video is
 * requested by `play()`, which happens only when the banner is actually on
 * screen, only when the reader has not asked for reduced motion, and only
 * after the effect below has settled which source a phone should use. So:
 *
 *   - a reader who scrolls past the banner downloads no video at all;
 *   - a reader on `prefers-reduced-motion` downloads no video at all, ever —
 *     the element is replaced by a plain poster image, so there is not even a
 *     metadata request;
 *   - a phone with its own mobile source downloads THAT ONE, never both, because
 *     the swap happens before anything is fetched;
 *   - a failed load (unsupported codec, blocked autoplay that also blocks the
 *     manual play, a 404) falls back to the poster image rather than leaving a
 *     black rectangle where a promotion should be.
 *
 * NO UNEXPECTED AUDIO, ever. `muted` is set on the element and re-asserted on
 * the DOM node before every `play()`, and there is no control that can unmute
 * it. A promotional band that starts talking is the worst thing a page can do
 * to a reader, and the only reliable way to prevent it is to give the feature
 * no path to exist.
 *
 * THE PAUSE CONTROL IS NOT INSIDE A LINK. §8 makes the whole banner clickable
 * with an overlay anchor; this button is a SIBLING of that anchor, above it in
 * the stacking order, so pressing pause pauses and cannot navigate. There is no
 * nested interactive element and no anchor inside an anchor.
 */

export interface PromoVideoProps {
  src: string;
  poster?: string | null;
  /** Describes the footage. Absent means decorative, and it is hidden. */
  label?: string;
  fit?: PromoMediaFit;
  focal?: PromoFocal;
  /** Extra classes for the element itself (sizing is the caller's business). */
  className?: string;
  /**
   * A phone's own source, when the operator configured one.
   *
   * Chosen BEFORE the first byte is requested, so only one of the two is ever
   * downloaded. Absent means the phone uses the same source as the desktop.
   */
  mobileSrc?: string | null;
  mobilePoster?: string | null;
  mobileFocal?: PromoFocal | null;
  /**
   * A STILL IMAGE to show instead of the video on a phone.
   *
   * §10: "static poster instead of video" and "no unnecessary duplication of
   * desktop/mobile media downloads". Decided here rather than with two
   * elements and a media query, because a hidden `<video>` or a hidden `<img>`
   * is still a hidden element a browser may fetch — and the point of the
   * option is that the phone does not fetch the video.
   */
  mobileStaticSrc?: string | null;
  /**
   * Whether the pause/resume control is drawn. Defaults to ON: a reader who
   * wants looping motion to stop should be able to stop it.
   */
  controls?: boolean;
}

const MOBILE_QUERY = '(max-width: 767px)';

export const PromoVideo: React.FC<PromoVideoProps> = ({
  src, poster, label, fit = 'cover', focal = 'center', className = '',
  mobileSrc, mobilePoster, mobileFocal, mobileStaticSrc, controls = true,
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  /** `null` until the media queries have been read, so nothing is assumed on the server. */
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const width = window.matchMedia(MOBILE_QUERY);
    setReduced(motion.matches);
    setNarrow(width.matches);
    const onMotion = (e: MediaQueryListEvent) => setReduced(e.matches);
    const onWidth = (e: MediaQueryListEvent) => setNarrow(e.matches);
    motion.addEventListener('change', onMotion);
    width.addEventListener('change', onWidth);
    return () => {
      motion.removeEventListener('change', onMotion);
      width.removeEventListener('change', onWidth);
    };
  }, []);

  /** The source actually used: the phone's own when there is one and we are on a phone. */
  const useMobile = narrow === true && !!mobileSrc;
  const activeSrc = useMobile ? (mobileSrc as string) : src;
  const activePoster = (useMobile ? (mobilePoster ?? poster) : poster) ?? null;
  const activeFocal = (useMobile ? (mobileFocal ?? focal) : focal) ?? 'center';

  /**
   * Play while on screen, pause while off it — and never fight the reader.
   *
   * `paused` is the reader's own choice and the observer does not override it:
   * a video the reader paused stays paused when it scrolls back into view.
   * Without that check, scrolling past a paused banner would restart it, which
   * is exactly what the control exists to prevent.
   *
   * This effect is also what requests the first byte, because `preload` is
   * `none`. It does not run until `reduced` is known to be false, so a
   * reduced-motion reader never reaches a `play()` call.
   */
  useEffect(() => {
    const el = ref.current;
    if (!el || reduced !== false || failed) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting) {
          if (!paused) {
            el.muted = true;
            void el.play().catch(() => { /* an autoplay refusal is not an error */ });
          }
        } else {
          el.pause();
        }
      },
      { threshold: 0.1 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reduced, failed, paused, activeSrc]);

  const toggle = useCallback((e: React.MouseEvent) => {
    /*
      Stopped here as well as being a sibling of the overlay link. Belt and
      braces: an ancestor that later becomes clickable by some other means
      still cannot turn "pause" into a navigation.
    */
    e.preventDefault();
    e.stopPropagation();
    const el = ref.current;
    if (!el) return;
    if (el.paused) {
      el.muted = true;
      void el.play().then(() => setPaused(false)).catch(() => setFailed(true));
    } else {
      el.pause();
      setPaused(true);
    }
  }, []);

  const objectClass = fit === 'contain' ? 'object-contain' : 'object-cover';

  /**
   * The static branch: reduced motion, or a failed load.
   *
   * It renders the POSTER as a plain image — not a `<video>` with autoplay
   * removed — so there is no video element to fetch metadata for and no chance
   * of a first frame appearing and then freezing. With no poster the surface
   * stays the banner's own colour or gradient, which is the documented fallback
   * surface (§5).
   */
  const phoneStill = narrow === true && mobileStaticSrc ? mobileStaticSrc : null;
  if (reduced === true || failed || phoneStill) {
    const still = phoneStill ?? activePoster;
    if (!still) return null;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={still}
        alt={label ?? ''}
        aria-hidden={label ? undefined : 'true'}
        className={`${objectClass} ${className}`}
        style={{ objectPosition: PROMO_FOCAL_POSITION[activeFocal] }}
        loading="lazy"
        decoding="async"
      />
    );
  }

  return (
    <>
      <video
        ref={ref}
        src={activeSrc}
        poster={activePoster ?? undefined}
        loop
        muted
        playsInline
        preload="none"
        /*
          `aria-hidden` when the footage carries no information a reader needs:
          a decorative loop behind a headline is announced as nothing, which is
          correct, and the pause control below stays reachable regardless.
        */
        aria-hidden={label ? undefined : 'true'}
        aria-label={label || undefined}
        tabIndex={-1}
        onError={() => setFailed(true)}
        className={`${objectClass} ${className}`}
        style={{ objectPosition: PROMO_FOCAL_POSITION[activeFocal] }}
      />
      {controls && (
        <button
          type="button"
          onClick={toggle}
          /*
            z-20 puts this above the §8 overlay link (z-10). The two are
            siblings, so this is a stacking decision and not a nesting one.
          */
          className="absolute bottom-2 right-2 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/30 bg-black/55 text-white transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          aria-label={paused ? 'Play the promotional video' : 'Pause the promotional video'}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="h-4 w-4" fill="currentColor">
            {paused ? <path d="M8 5v14l11-7z" /> : <path d="M8 5h3v14H8zM13 5h3v14h-3z" />}
          </svg>
        </button>
      )}
    </>
  );
};

export default PromoVideo;
