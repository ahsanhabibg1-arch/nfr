import React from 'react';
import Link from 'next/link';
import { Author } from '../../types';
import { AuthorAvatar } from './AuthorAvatar';

interface AuthorBylineProps {
  author: Author;
  publishedAt: string;
  updatedAt?: string;
  reviewedAt?: string;
  readTime: string;
  className?: string;
}

/**
 * AUTH-01C — the COMPACT article byline.
 *
 * WHAT IS UNCHANGED, deliberately: the prop signature, the two-column
 * arrangement, the published / updated / fact-checked / read-time metadata and
 * its separators. §5 says "preserve existing valid article metadata", and this
 * line already carried the right facts in the right order — a byline rewrite
 * that quietly dropped `reviewedAt` would be a trust regression, not a redesign.
 *
 * WHAT CHANGED
 *
 *   1. THE AVATAR IS SHARED. `AuthorAvatar` draws it, so the byline and the
 *      author card can no longer show different letters or different colours
 *      for the same desk (§5's one-avatar-component rule).
 *
 *   2. THE NAME LINKS TO THE PROFILE when one is public. `author.profilePath`
 *      is undefined for a draft, withdrawn or never-published profile, and the
 *      name then falls back to the in-page `#author-bio` anchor exactly as
 *      before. So this never produces a link to a 404, and hiding a profile
 *      costs the article nothing but the hyperlink.
 *
 *   3. SEMANTIC THEME TOKENS. The old implementation was written in
 *      `text-stone-600` / `border-stone-200` and survived dark mode only
 *      through the global compatibility layer. §5 forbids hardcoded light-only
 *      colours, so the rule, the body text and the muted metadata now read from
 *      `--color-line` / `--color-content` / `--color-content-muted`, which are
 *      defined for both themes.
 *
 * IT STAYS COMPACT. §5: the byline "must not unnecessarily push article content
 * down the page". The vertical budget is unchanged — `py-4`, a 40px avatar, and
 * the title is a 11px line under the name rather than a third row. The whole
 * block is one flex row on `sm` and up, and only wraps on a phone, where the
 * metadata would not fit beside the name at any size.
 */
export const AuthorByline: React.FC<AuthorBylineProps> = ({
  author,
  publishedAt,
  updatedAt,
  reviewedAt,
  readTime,
  className = '',
}) => {
  const showTitle = author.presentation?.bylineShowTitle ?? true;
  const href = author.profilePath ?? '#author-bio';
  const nameClass = 'font-semibold text-content hover:text-[#8B5E3C] transition-colors inline-block';

  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4 border-y border-line text-xs font-sans text-content-muted ${className}`}
    >
      <div className="flex items-center gap-3">
        <AuthorAvatar author={author} size="sm" />
        <div className="min-w-0">
          {/*
            A real `Link` for an internal profile, a plain `<a>` for the in-page
            anchor. `next/link` on a `#hash` would attempt a client navigation to
            the current route, which is a wasted round trip for a scroll.
          */}
          {author.profilePath ? (
            <Link href={author.profilePath} className={nameClass}>
              By {author.name}
            </Link>
          ) : (
            <a href={href} className={nameClass}>
              By {author.name}
            </a>
          )}
          {showTitle && author.role && (
            <p className="text-[11px] text-content-muted truncate">{author.role}</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-content-muted font-sans sm:text-right">
        <span>Published {publishedAt}</span>
        {updatedAt && (
          <>
            <span aria-hidden="true">&middot;</span>
            <span>Updated {updatedAt}</span>
          </>
        )}
        {reviewedAt && (
          <>
            <span aria-hidden="true">&middot;</span>
            <span className="text-[#8B5E3C] font-medium">Fact-Checked {reviewedAt}</span>
          </>
        )}
        <span aria-hidden="true">&middot;</span>
        <span className="text-content font-medium">{readTime}</span>
      </div>
    </div>
  );
};
