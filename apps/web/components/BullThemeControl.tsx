'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTheme } from './ThemeProvider';

/**
 * The living navbar — NFRGuide's theme control (TH-02).
 *
 * A rodeo bucking bull, hitched to a ranch post, standing on the masthead's
 * bottom edge with its tail hanging past it into the page. By day it stands,
 * rubs its head on the post, grazes and lifts its head; at night it folds its
 * legs and beds down. Bedding down IS the theme change.
 *
 * ANATOMY. Built to the supplied mascot reference rather than to a farm cow:
 * the mass is carried forward — heavy crested neck into a pronounced shoulder
 * hump, deep brisket, barrel tucking back to a defined hindquarter — with the
 * topline highest at the hump and the head carried low and broad.
 *
 * ARTICULATION. Every limb is an upper segment and a lower segment with a knee
 * between them, each with its own pivot. Lying down is those joints closing
 * and the body settling onto them, not the legs being hidden while the torso
 * slides downward.
 *
 * COST. Idle motion — breathing, blink, ear, tail sway, grass — is CSS
 * keyframes and costs no React render. The behaviour cycle changes one data
 * attribute every few seconds. The only continuously running script is an
 * actual tail drag, and that writes a custom property through a ref.
 *
 * The theme changes the moment a gesture is recognised, never on animation end.
 */

/** Travel before a pull counts as a drag rather than a click, in px. */
const DRAG_THRESHOLD = 10;
/** How far a pull can bend the tail, in degrees. */
const MAX_TAIL_PULL = 46;

/** Daytime behaviours, each holding for its own randomised span (ms). */
const DAY_ACTS = [
  { act: 'idle', min: 5200, max: 9000 },
  { act: 'rub', min: 2800, max: 4200 },
  { act: 'idle', min: 4200, max: 7000 },
  { act: 'graze', min: 3600, max: 6200 },
  { act: 'idle', min: 4000, max: 6500 },
  { act: 'alert', min: 1800, max: 2800 },
] as const;

const rand = (min: number, max: number) => min + Math.random() * (max - min);

export const BullThemeControl: React.FC<{ size?: 'full' | 'compact'; className?: string }> = ({
  size = 'full',
  className = '',
}) => {
  const ctx = useTheme();
  /**
   * Gradient ids must be unique PER INSTANCE.
   *
   * Two of these render at once — one for desktop, one for phones, each hidden
   * at the other's widths — and SVG ids are document-global. With both using
   * `nfr-hide`, every `url(#nfr-hide)` resolved to the FIRST match, which
   * belongs to the `display:none` copy; the visible one then painted with no
   * fill at all. That is why the bull lost its colour below 1024px.
   */
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const rootRef = useRef<HTMLButtonElement>(null);
  const tailRef = useRef<SVGGElement>(null);

  const drag = useRef({ active: false, startX: 0, startY: 0, moved: false, pointerId: -1 });
  const [dragging, setDragging] = useState(false);
  const [act, setAct] = useState<string>('idle');

  const night = ctx?.resolved === 'dark';
  const ready = Boolean(ctx?.ready);

  const setTailAngle = useCallback((deg: number) => {
    tailRef.current?.style.setProperty('--nfr-tail-pull', `${deg}deg`);
  }, []);

  const toggle = useCallback(() => {
    if (!ctx) return;
    // An explicit choice, so `system` is deliberately left behind — the reader
    // has just said which they want. System stays on the control beside this.
    ctx.setPreference(ctx.resolved === 'dark' ? 'light' : 'dark');
  }, [ctx]);

  /* ---- daytime behaviour cycle ---------------------------------------
     A chain of timeouts rather than an interval, so each behaviour holds for
     its own randomised span and the animal never falls into a visible loop.
     Only by day — a bedded bull has one pose — and it idles while hidden. */
  useEffect(() => {
    if (!ready || night) { setAct('idle'); return; }
    let i = 0;
    let timer: number | undefined;
    const step = () => {
      if (document.hidden) { timer = window.setTimeout(step, 4000); return; }
      const slot = DAY_ACTS[i % DAY_ACTS.length];
      i += 1;
      setAct(slot.act);
      timer = window.setTimeout(step, rand(slot.min, slot.max));
    };
    timer = window.setTimeout(step, 2400);
    return () => window.clearTimeout(timer);
  }, [ready, night]);

  /* ---- tail drag ---- */
  const onPointerDown = (e: React.PointerEvent) => {
    if (!(e.target as Element)?.closest?.('[data-nfr-tail]')) return;
    drag.current = { active: true, startX: e.clientX, startY: e.clientY, moved: false, pointerId: e.pointerId };
    setDragging(true);
    rootRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current.active) return;
    const dx = e.clientX - drag.current.startX;
    const dy = e.clientY - drag.current.startY;
    if (!drag.current.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) drag.current.moved = true;
    const pull = Math.max(-MAX_TAIL_PULL, Math.min(MAX_TAIL_PULL, dx * 0.95 + dy * 0.3));
    setTailAngle(pull);
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!drag.current.active) return;
    const wasDrag = drag.current.moved;
    drag.current.active = false;
    setDragging(false);
    setTailAngle(0); // springs back through the CSS transition
    rootRef.current?.releasePointerCapture?.(drag.current.pointerId);
    if (wasDrag) {
      // The pull IS the gesture; stop the browser also firing the click that
      // would toggle it straight back again.
      e.preventDefault();
      toggle();
    }
  };

  /* ---- pause while the tab is hidden ---- */
  useEffect(() => {
    const sync = () => rootRef.current?.setAttribute('data-nfr-anim', document.hidden ? 'paused' : 'running');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  const label = night
    ? 'Night mode. Activate to raise the bull and switch to day.'
    : 'Day mode. Activate to bed the bull down and switch to night.';

  /*
   * An EXPLICIT height, not `h-full`.
   *
   * The artwork is absolutely positioned, so the button has no in-flow content
   * and therefore no intrinsic height; `h-full` measured against an auto-height
   * parent and collapsed to zero, which left the animal floating at the top of
   * the bar at a fraction of its size. `h-18` is the masthead's own height,
   * so the ground line lands exactly on its bottom edge.
   */
  const wrapper = size === 'compact' ? 'h-18 w-[66px]' : 'h-18 w-[92px] 2xl:w-[112px]';

  return (
    <button
      ref={rootRef}
      type="button"
      onClick={() => { if (!drag.current.moved) toggle(); drag.current.moved = false; }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      aria-label={label}
      title={night ? 'Night — switch to day' : 'Day — switch to night'}
      aria-pressed={night}
      data-bull-state={night ? 'night' : 'day'}
      data-bull-act={night ? 'rest' : act}
      data-bull-drag={dragging ? 'on' : 'off'}
      className={`nfr-bull relative shrink-0 cursor-pointer bg-transparent border-0 p-0 rounded-sm
        focus-visible:ring-2 focus-visible:ring-[#D4A757] ${wrapper} ${ready ? '' : 'invisible'} ${className}`}
    >
      {/*
        The viewBox runs PAST the ground line: y=0..62 is sky, post and animal,
        y=62 is the ground, and y=62..92 is the strip below the masthead where
        the tail hangs. Translating the artwork down by that strip's share of
        its own height (30/92) puts the ground line exactly on the masthead's
        bottom edge — so the bar's own border is the ground, and the tail falls
        past it into the page. No panel, capsule or backdrop anywhere.
      */}
      <svg
        viewBox="0 0 150 92"
        className="absolute bottom-0 left-0 w-full h-auto overflow-visible translate-y-[32.6%] pointer-events-none"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id={`nfr-hide-${uid}`} x1="0.25" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stopColor="#9C7E5C" />
            <stop offset="55%" stopColor="#7A6248" />
            <stop offset="100%" stopColor="#5B4733" />
          </linearGradient>
          <linearGradient id={`nfr-hide-far-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6B5540" />
            <stop offset="100%" stopColor="#4C3B2B" />
          </linearGradient>
          <linearGradient id={`nfr-muscle-${uid}`} x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="#B49572" />
            <stop offset="100%" stopColor="#8A6F53" />
          </linearGradient>
          <linearGradient id={`nfr-horn-${uid}`} x1="0" y1="0" x2="0.8" y2="1">
            <stop offset="0%" stopColor="#F4ECDA" />
            <stop offset="100%" stopColor="#CDBE9E" />
          </linearGradient>
          <linearGradient id={`nfr-post-${uid}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#6B4A2E" />
            <stop offset="45%" stopColor="#8A6038" />
            <stop offset="100%" stopColor="#53371F" />
          </linearGradient>
          <linearGradient id={`nfr-sunglow-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F3C96B" />
            <stop offset="100%" stopColor="#D4A757" />
          </linearGradient>
          <radialGradient id={`nfr-halo-${uid}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#D4A757" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#D4A757" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* ---------------- sky ---------------- */}
        <g className="nfr-bull-sky">
          <g className="nfr-bull-sun">
            <circle cx="133" cy="15" r="12" fill={`url(#nfr-halo-${uid})`} />
            <circle cx="133" cy="15" r="5.6" fill={`url(#nfr-sunglow-${uid})`} />
          </g>
          <g className="nfr-bull-night-sky">
            <path d="M136 8.8a7 7 0 1 0 0 13.8 8.5 8.5 0 0 1 0-13.8Z" fill="#E8E2D2" />
            <g className="nfr-bull-stars" fill="#F3EDDC">
              <circle className="nfr-star nfr-star-a" cx="114" cy="10" r="0.85" />
              <circle className="nfr-star nfr-star-b" cx="124" cy="23" r="0.7" />
              <circle className="nfr-star nfr-star-c" cx="146" cy="26" r="0.75" />
              <circle className="nfr-star nfr-star-a" cx="108" cy="24" r="0.6" />
            </g>
          </g>
        </g>

        {/* ---------------- birds ----------------
            A small flock crossing right to left above the animal, in the same
            hide tones so they read as part of the scene rather than as clip
            art dropped on top. They cross occasionally rather than
            continuously: the loop is long and they are transparent for most
            of it, which keeps the masthead calm. */}
        <g className="nfr-bull-birds" fill="none" stroke="#9C7E5C" strokeLinecap="round">
          {/* Roughly twice the first attempt. At the old size the wing span
              was four units against a 150-unit scene, which at navbar scale is
              a few pixels — it read as an insect, not a bird. */}
          <g className="nfr-bird nfr-bird-1">
            <path d="M0 0c2.8-3.6 5.6-3.6 7.6 0" strokeWidth="1.5" />
            <path d="M7.6 0c2.1-3.6 4.9-3.6 7.6 0" strokeWidth="1.5" />
          </g>
          <g className="nfr-bird nfr-bird-2" stroke="#7A6248">
            <path d="M0 0c2.3-3 4.6-3 6.3 0" strokeWidth="1.35" />
            <path d="M6.3 0c1.8-3 4-3 6.3 0" strokeWidth="1.35" />
          </g>
          <g className="nfr-bird nfr-bird-3" stroke="#B49572">
            <path d="M0 0c1.9-2.5 3.8-2.5 5.2 0" strokeWidth="1.2" />
            <path d="M5.2 0c1.6-2.5 3.4-2.5 5.2 0" strokeWidth="1.2" />
          </g>
        </g>

        {/* ---------------- hitching post ----------------
            Driven into the same ground line; no platform under it. */}
        <g className="nfr-bull-post">
          <path d="M29 18h7l1 44h-9z" fill={`url(#nfr-post-${uid})`} />
          <path d="M27.8 15.4h9.4l.6 3h-10.6z" fill="#9A6E42" />
          <g stroke="#3E2A19" strokeWidth="0.55" opacity="0.5" fill="none">
            <path d="M31 21v38" />
            <path d="M34 22v36" />
          </g>
          <circle cx="37.4" cy="30" r="2.2" fill="none" stroke="#B9A079" strokeWidth="1.1" />
        </g>

        {/* ---------------- the animal ---------------- */}
        <g className="nfr-bull-animal">
          {/* ---- off-side legs: behind the barrel, darker ---- */}
          <g className="nfr-bull-legs-far" fill={`url(#nfr-hide-far-${uid})`}>
            <g className="nfr-limb nfr-fore-far">
              <path className="nfr-upper" d="M80 37.5c3.6 0 5.6 1.6 5.6 4.2 0 2.2-.5 5.4-1.2 8.3h-5.2c.4-4.2.7-8.6.8-12.5Z" />
              <g className="nfr-lower">
                <path d="M79.2 50h5.2c-.6 3.6-1 7.4-1.1 10.6h-4.8c.2-3.6.5-7.2.7-10.6Z" />
                <path className="nfr-hoof" d="M77.8 58.6h6.4l.5 3.4h-7.4z" fill="#2A2018" />
              </g>
            </g>
            <g className="nfr-limb nfr-hind-far">
              <path className="nfr-upper" d="M111.4 36.5c3.8-.2 5.9 1.8 5.9 4.6 0 2.4-.7 5.6-1.6 8.4h-5.2c.5-4.4.8-9.1.9-13Z" />
              <g className="nfr-lower">
                <path d="M110.5 49.5h5.2c-.8 3.5-1.3 7.3-1.5 11.1h-4.8c.4-3.8.8-7.6 1.1-11.1Z" />
                <path className="nfr-hoof" d="M109 58.6h6.4l.5 3.4h-7.4z" fill="#2A2018" />
              </g>
            </g>
          </g>

          {/* ---- barrel, hump and hindquarter ----
              One closed outline: brisket low at the chest, topline climbing to
              the hump over the withers, then falling away to a heavy rump. */}
          <g className="nfr-bull-body-group">
            <path
              className="nfr-bull-torso"
              d="M76 40
                 C76 32 80 26 88 23
                 C96 20 108 21 116 26
                 C123 30.5 126 37 125 43
                 C124 49 118 52 108 52.5
                 C96 53 85 52 79 48
                 C76.5 46.2 76 43 76 40 Z"
              fill={`url(#nfr-hide-${uid})`}
            />
            {/* the hump, proud of the topline */}
            <path d="M84 25.5C86 20 92 17.5 98 19.5 92.5 21 88 23 84.5 26.5 Z" fill={`url(#nfr-muscle-${uid})`} />
            {/* muscle panels: shoulder, haunch, stifle */}
            <g fill={`url(#nfr-muscle-${uid})`} opacity="0.5">
              <path d="M84 33c4-3 9.5-4 14-2.4-4.8.8-9.2 2.4-12.6 4.6Z" />
              <path d="M112 29c6 2.4 10 6.8 11 12.6-2.8-5-6.6-9-11-11Z" />
              <path d="M114 44c2.6 3.6 3 8.2 1 12-.2-4.2-.8-8.2-2-11.6Z" />
            </g>
            {/* brisket shadow, so the chest reads deep rather than flat */}
            <path d="M79 48.5c9 3.6 25 4 35 .6-8 5-27 5.2-35-.6Z" fill="#17110C" opacity="0.45" />
            {/* antique-gold rim light along the topline */}
            <path d="M85 25.5C88.5 21 94 19 100 20c6 1 11.5 3.4 15.5 6.6"
              fill="none" stroke="#D4A757" strokeWidth="1.2" opacity="0.5" strokeLinecap="round" />
          </g>

          {/* ---- near-side legs ---- */}
          <g className="nfr-bull-legs-near" fill={`url(#nfr-hide-${uid})`}>
            <g className="nfr-limb nfr-fore-near">
              <path className="nfr-upper" d="M85.5 37c4.4 0 6.8 2 6.8 5 0 2.6-.6 6.2-1.4 9.4h-6.2c.4-4.8.7-10 .8-14.4Z" />
              <g className="nfr-lower">
                <path d="M84.7 51.4h6.2c-.7 3.4-1.1 6.8-1.2 9.6h-5.8c.3-3.3.6-6.5.8-9.6Z" />
                <path className="nfr-hoof" d="M83 58.4h7.6l.6 3.6h-8.8z" fill="#2A2018" />
              </g>
            </g>
            <g className="nfr-limb nfr-hind-near">
              <path className="nfr-upper" d="M115.6 35.5c4.8-.2 7.4 2.2 7.4 5.6 0 2.9-.9 6.8-2 10.3h-6.4c.6-5.2.9-11.2 1-15.9Z" />
              <g className="nfr-lower">
                <path d="M114.6 51.4h6.4c-.9 3.3-1.5 6.6-1.7 9.6h-5.8c.4-3.3.8-6.5 1.1-9.6Z" />
                <path className="nfr-hoof" d="M112.8 58.4h7.6l.6 3.6h-8.8z" fill="#2A2018" />
              </g>
            </g>
          </g>

          {/* ---- head and neck ---- */}
          <g className="nfr-bull-head">
            {/* crested neck: wide at the hump, narrowing to the poll */}
            <path d="M84 27C78 29 72 32.5 68 37.5L72 48C75.5 43 80 39 85.5 36.5 Z" fill="#6E573F" />
            {/* skull: broad brow, heavy cheek, jaw to the muzzle */}
            <path
              className="nfr-bull-skull"
              d="M69 36C62 36.5 56 40 53 45.5 51 49 52.5 52.5 56 53.5 61 55 67 53 70 49 72.5 45.5 72.5 40 69 36 Z"
              fill={`url(#nfr-hide-${uid})`}
            />
            {/* brow ridge, in gold — the one ornamental touch */}
            <path d="M64.5 40.5c2.4 1 4 2.8 4.4 5-2.2-1.4-4-2.9-5.4-4.4Z" fill="#D4A757" opacity="0.38" />
            {/* muzzle */}
            <g className="nfr-bull-muzzle">
              <path d="M55 48.5C50.5 49.5 47 52 46 55c-.8 2.4 1 4.3 4.2 4.3 3.6 0 6.8-1.8 8-4.2 1.1-2.4-.4-5-3.2-6.6 Z" fill="#9C8A77" />
              <ellipse cx="50.5" cy="54.5" rx="1.3" ry="1" fill="#140F0C" />
              <path className="nfr-bull-jaw" d="M53 57.6c2.8.8 5.6.3 7.4-1-.9 2.4-3.6 3.7-6.6 3.4Z" fill="#4A3927" />
            </g>
            {/* eye: lid line above it, so it reads as expression and not a dot */}
            <g className="nfr-bull-eye">
              <ellipse cx="63" cy="43.5" rx="2" ry="2.1" fill="#140F0C" />
              <circle cx="63.7" cy="42.8" r="0.62" fill="#F3EDDC" opacity="0.95" />
              <path d="M60.6 41.3c1.6-1.3 3.7-1.5 5.3-.5" stroke="#1A130E" strokeWidth="1" fill="none" strokeLinecap="round" />
            </g>
            {/* ear, set behind the brow */}
            <path className="nfr-bull-ear" d="M70.5 37.5C67 35.6 63.4 36 61.4 38.4c2.2 2.4 5.8 3.4 8.8 2.7 Z" fill="#5A4733" />
            {/*
              HORNS. Thick at the boss and tapering, tips lifted — filled shapes
              rather than strokes, so they carry the weight the reference has.
              The off-side horn is short and duller: horns run laterally, so in
              profile the far one is heavily foreshortened, and drawing it long
              reads as one tusk crossing the neck.
            */}
            <g className="nfr-bull-horns">
              <path d="M70 35C73.5 33.6 77 33.4 80 34.4L79.4 37.4C76.6 36.6 73.2 36.8 70.2 38 Z" fill="#B5A68A" />
              <circle cx="80.4" cy="35.6" r="1.5" fill="#B5A68A" />
              <path d="M67.5 35.6C61.5 33.2 55 33.6 50 37L52 40.4C56.2 37.8 61.4 37.3 66.2 38.8 Z" fill={`url(#nfr-horn-${uid})`} />
              <path d="M51.6 40.6C49.6 38.4 48.8 35.5 49.4 32.8L52.8 33.5C52.4 35.4 52.8 37.4 54 39 Z" fill={`url(#nfr-horn-${uid})`} />
              <circle cx="51.1" cy="32.5" r="1.9" fill="#F4ECDA" />
            </g>
          </g>

          {/* ---- tail: dock on the rump, hanging PAST the ground line ----
              Drawn last so it lies over the hindquarter. The transparent
              rectangle is the grab area; a 2.8px rope is not a pointer target. */}
          {/*
            The anchor carries the BODY's settle so the dock stays attached to
            the rump; the inner group keeps the sway and the drag rotation. Two
            transforms on one element would overwrite each other, which is why
            the tail stayed up in the air when the animal lay down.
          */}
          <g className="nfr-bull-tail-anchor">
          <g ref={tailRef} className="nfr-bull-tail" data-nfr-tail style={{ pointerEvents: 'auto' }}>
            <path
              className="nfr-tail-rope"
              d="M123 31C128 34 130.5 40 130 47.5 129.6 54 129 61 129 69"
              stroke="#5A4733" strokeWidth="2.8" fill="none" strokeLinecap="round"
            />
            <path className="nfr-tail-tuft" d="M129 68.5c3 2.4 3.7 6.8 1.6 10.5-2.9-1.9-4.5-5-4.6-8.4Z" fill="#4A3927" />
            <path d="M119 29h18v54h-18z" fill="transparent" />
          </g>
          </g>
        </g>

        {/* ---- tether: slack from the post ring to the halter, so it reads as
                tied rather than held ---- */}
        <g className="nfr-bull-tether" fill="none" stroke="#C7A878" strokeWidth="1.1" strokeLinecap="round" opacity="0.7">
          <path className="nfr-tether-line" d="M39.4 30.6C44 38 48.5 44.5 52.5 50" />
          <path d="M55.6 51.6c-1.6 1.6-3.6 2.6-5.8 3" opacity="0.9" />
        </g>

        {/* ---- grass: CLUMPS, not scattered single blades ----
            Single blades spread evenly along the edge read as a dotted line
            rather than as ground. Pasture grows in tufts, so these are four
            tufts of three or four blades each, left where the animal and the
            post are not standing. */}
        <g className="nfr-bull-grass">
          <g stroke="currentColor" strokeLinecap="round" fill="none">
            {/* tuft 1 */}
            <g className="nfr-tuft nfr-blade-a">
              <path d="M8 62c-1.4-4.6.6-7.6 2.2-9.6" strokeWidth="1.7" opacity="0.62" />
              <path d="M11.6 62c.4-4 .2-6.8-.6-9" strokeWidth="1.5" opacity="0.5" />
              <path d="M15 62c1.6-4 1.2-6.8-.4-9.2" strokeWidth="1.7" opacity="0.62" />
              <path d="M18.2 62c1.2-3 1-5.2-.2-7" strokeWidth="1.4" opacity="0.42" />
            </g>
            {/* tuft 2, tight against the post */}
            <g className="nfr-tuft nfr-blade-b">
              <path d="M42 62c-1.6-4.8.4-8 2.2-10.2" strokeWidth="1.7" opacity="0.62" />
              <path d="M45.6 62c.2-4.4 0-7.4-.8-9.6" strokeWidth="1.5" opacity="0.5" />
              <path d="M49 62c1.8-4.2 1.4-7.2-.4-9.8" strokeWidth="1.7" opacity="0.62" />
            </g>
            {/* tuft 3, under the barrel */}
            <g className="nfr-tuft nfr-blade-c">
              <path d="M94 62c-1.2-4-.2-6.6 1.4-8.4" strokeWidth="1.6" opacity="0.55" />
              <path d="M97.4 62c.6-3.6.4-6.2-.4-8.2" strokeWidth="1.4" opacity="0.45" />
              <path d="M100.6 62c1.6-3.6 1.2-6.2-.4-8.4" strokeWidth="1.6" opacity="0.55" />
            </g>
            {/* tuft 4, past the hindquarter */}
            <g className="nfr-tuft nfr-blade-a">
              <path d="M134 62c-1.6-4.6.4-7.8 2.2-9.8" strokeWidth="1.7" opacity="0.62" />
              <path d="M137.6 62c.2-4.2 0-7-.8-9.2" strokeWidth="1.5" opacity="0.5" />
              <path d="M141 62c1.8-4 1.4-7-.4-9.4" strokeWidth="1.7" opacity="0.62" />
              <path d="M144 62c1.2-2.8 1-5 -.2-6.8" strokeWidth="1.4" opacity="0.42" />
            </g>
          </g>
        </g>
      </svg>
    </button>
  );
};

export default BullThemeControl;
