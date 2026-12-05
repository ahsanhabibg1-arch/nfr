import React from 'react';
import Link from 'next/link';
import type { Author } from '../../types';
import { AuthorAvatar } from './AuthorAvatar';

/**
 * AUTH-01E — the reusable author identity card.
 *
 * ONE COMPONENT, TWO CALLERS: the authors directory and the "Related editorial
 * desks" block at the foot of a profile. §7 requires the directory to "use
 * reusable author identity cards" and to "support future authors without
 * hardcoded directory markup" — so there is no per-author branch here, no
 * name-keyed lookup and no fixed list. Hand it an author and it renders.
 *
 * THE WHOLE CARD IS A LINK, via a stretched overlay anchor rather than by
 * wrapping the card in an `<a>`. Wrapping would put the coverage chips —
 * themselves links — inside an anchor, which is invalid HTML and makes the
 * nested links unreachable by keyboard. The overlay keeps one accessible name
 * for the card and leaves the chips independently focusable.
 *
 * COVERAGE IS OPTIONAL AND CAPPED. A desk with no published articles shows no
 * coverage line rather than an empty one.
 */

interface AuthorIdentityCardProps {
  author: Author;
  /** Publicly eligible article count, from the directory's grouped query. */
  publishedArticleCount: number;
  /** Up to three real coverage destinations, already filtered by the caller. */
  coverage?: { name: string; path: string }[];
  /**
   * The heading level the author's name takes, decided by the CALLER because
   * only the caller knows the document outline.
   *
   * MEASURED DEFECT THIS FIXES. The card hardcoded `<h3>`, and the directory
   * renders its cards directly under the page `<h1>` with no intervening
   * section heading — so the outline read `H1 H3 H3 H3 H3 H3 H3`, a skipped
   * level and the same accessibility fault `tests/batchB.test.ts` already
   * guards for the footer and the author card. On the profile page the cards
   * DO sit under an `<h2>` ("Other Editorial Desks"), where `h3` is correct.
   * One component, two legitimate levels, so the level is a prop rather than a
   * constant.
   */
  headingLevel?: 2 | 3;
  className?: string;
}

export const AuthorIdentityCard: React.FC<AuthorIdentityCardProps> = ({
  author,
  publishedArticleCount,
  coverage = [],
  headingLevel = 3,
  className = '',
}) => {
  const intro = author.profileIntro?.trim() || author.bio?.trim() || '';
  const href = author.profilePath;
  const Heading = (headingLevel === 2 ? 'h2' : 'h3') as 'h2' | 'h3';

  return (
    <article
      className={`relative flex flex-col gap-4 rounded-sm border border-line bg-surface-raised p-5 transition-colors hover:border-[#8B5E3C] ${className}`}
    >
      <div className="flex items-start gap-4">
        <AuthorAvatar author={author} size="lg" />
        <div className="min-w-0 flex-1">
          <Heading className="text-base font-serif font-bold text-content leading-snug break-words">
            {href ? (
              <Link href={href} className="hover:text-[#8B5E3C] transition-colors">
                {/*
                  The stretched hit area. `absolute inset-0` over the card, with
                  the heading's own text as the accessible name — so the link is
                  announced as the author's name, not as "card".
                */}
                <span className="absolute inset-0 z-10" aria-hidden="true" />
                {author.name}
              </Link>
            ) : (
              author.name
            )}
          </Heading>
          {author.role && (
            <p className="mt-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#8B5E3C]">
              {author.role}
            </p>
          )}
          <p className="mt-1 text-[11px] font-mono uppercase tracking-wider text-content-muted">
            {publishedArticleCount} {publishedArticleCount === 1 ? 'article' : 'articles'}
          </p>
        </div>
      </div>

      {intro && (
        <p className="text-xs text-content-muted leading-relaxed line-clamp-3">{intro}</p>
      )}

      {coverage.length > 0 && (
        <div className="relative z-20 mt-auto flex flex-wrap gap-1.5 pt-1">
          {coverage.map((c) => (
            <Link
              key={c.path}
              href={c.path}
              className="rounded bg-surface-sunken px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-content-muted hover:text-[#8B5E3C]"
            >
              {c.name}
            </Link>
          ))}
        </div>
      )}
    </article>
  );
};
