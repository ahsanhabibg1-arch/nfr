import React from 'react';
import type { Author } from '../../types';

/**
 * AUTH-01C — THE author avatar. One component, every surface.
 *
 * WHAT IT REPLACES. The compact byline drew `author.name.charAt(0)` in a 40px
 * circle with its own palette; the bio card drew the same expression in a 56px
 * circle with a different palette. Two implementations of one idea, already
 * disagreeing about the colour, and a third was about to be written for the
 * profile hero. §5 forbids exactly that, so the monogram now arrives
 * pre-resolved on `Author.monogram` (see `resolveMonogram`) and this file is
 * the only place that decides how identity is DRAWN.
 *
 * NO LAYOUT SHIFT, by construction. Every size is a fixed pixel box, and the
 * image variant sets `width`/`height` to the same numbers. The avatar therefore
 * occupies its final space before the image loads — §9's "avoid layout shift"
 * and the reason this takes a `size` token rather than a free class string.
 *
 * SIX APPROVED MONOGRAMS (CD, ET, ED, EC, RR, VI) and anything an owner
 * configures later are handled identically: there is no per-author mapping
 * here, which is what lets a seventh author work without a code change.
 *
 * NO IMAGE ASSET IS REQUIRED. Monogram is the default, not the fallback-of-last-
 * resort: §4 Group 03 says "do not require six separate image assets for
 * monograms", so a desk with no picture is the normal case and renders as a
 * branded plate.
 */

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

/**
 * Pixel box and monogram type scale per size.
 *
 * Tailwind cannot build an arbitrary runtime class, so these are literal class
 * strings rather than interpolated numbers — and `px` carries the same number
 * for the `<img>` attributes, so the two can never disagree.
 */
const SIZES: Record<AvatarSize, { box: string; type: string; px: number }> = {
  /** Inline in a card footer or a directory row. */
  xs: { box: 'w-8 h-8', type: 'text-[10px]', px: 32 },
  /** The compact article byline. */
  sm: { box: 'w-10 h-10', type: 'text-xs', px: 40 },
  /** The public author card. */
  md: { box: 'w-14 h-14', type: 'text-lg', px: 56 },
  /** A directory card. */
  lg: { box: 'w-16 h-16', type: 'text-xl', px: 64 },
  /** The profile page identity hero. */
  xl: { box: 'w-20 h-20 sm:w-24 sm:h-24', type: 'text-2xl sm:text-3xl', px: 96 },
};

interface AuthorAvatarProps {
  author: Pick<Author, 'name' | 'monogram' | 'avatar' | 'avatarAlt' | 'presentation'>;
  size?: AvatarSize;
  /**
   * Overrides the author's own shape choice. The profile hero passes nothing
   * and inherits the CMS setting; a fixed-geometry context (a dense list) may
   * pin it.
   */
  shape?: 'circle' | 'square';
  className?: string;
}

export const AuthorAvatar: React.FC<AuthorAvatarProps> = ({
  author, size = 'md', shape, className = '',
}) => {
  const s = SIZES[size];
  const resolvedShape = shape ?? author.presentation?.avatarShape ?? 'circle';
  const radius = resolvedShape === 'square' ? 'rounded-sm' : 'rounded-full';
  const box = `${s.box} ${radius} shrink-0 overflow-hidden`;

  if (author.avatar) {
    return (
      <img
        src={author.avatar}
        /**
         * The author's CONTEXTUAL alt when set, otherwise the name.
         *
         * Never an empty string: this image is the only thing identifying the
         * author in a compact byline, so it is content, not decoration. Never
         * the word "avatar" either — a screen reader announces "image" already.
         */
        alt={author.avatarAlt?.trim() || author.name}
        width={s.px}
        height={s.px}
        loading="lazy"
        decoding="async"
        className={`${box} object-cover border border-line ${className}`}
      />
    );
  }

  return (
    <span
      className={`${box} ${s.type} bg-[#0F1115] text-[#D4A757] font-serif font-bold flex items-center justify-center tracking-wide select-none ${className}`}
      /**
       * `aria-hidden` because the author's NAME is always rendered as text
       * beside this plate on every surface that uses it. Announcing "CD" before
       * "NFRGuide Competition Desk" is noise, not information — the plate is a
       * visual restatement of the name, which is the definition of decorative.
       */
      aria-hidden="true"
      data-nfr-fixed-surface
    >
      {author.monogram || author.name.charAt(0).toUpperCase()}
    </span>
  );
};
