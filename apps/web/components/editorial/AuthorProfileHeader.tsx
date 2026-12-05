import React from 'react';
import type { Author } from '../../types';
import { AuthorAvatar } from './AuthorAvatar';
import { ImageWithCredit } from '../ImageWithCredit';
import { IMAGE_SIZES } from '../../lib/media/imageMeta';

/**
 * AUTH-01C/D — the PUBLIC AUTHOR PROFILE IDENTITY HEADER, and the third of the
 * three shared presentation components.
 *
 * It consumes the same `Author` identity the compact byline and the author card
 * consume, and it draws the avatar with the same `AuthorAvatar`. That is the
 * §5 requirement that "all must consume the same authoritative author identity
 * data", and it is what stops the profile page from becoming a fourth opinion
 * about how a desk looks.
 *
 * THE ONLY `<h1>` ON THE PROFILE PAGE. §6 requires "exactly one appropriate
 * H1", and the author name is it — not the site name, not a section label. The
 * editorial title below it is a paragraph, because it qualifies the name rather
 * than introducing a new section.
 *
 * NO FABRICATED STATISTICS. The article count is passed in from the same query
 * the archive paginates, and the "profile" label says what it counts. §6
 * forbids fake statistics, and a count derived from anything other than the
 * articles actually listed below would be one.
 *
 * THE COVER IMAGE IS OPTIONAL TWICE OVER: the author must have one, and the
 * presentation setting must allow it. When either is absent the header is a
 * plain identity band, which is the normal case rather than a degraded one.
 */

interface AuthorProfileHeaderProps {
  author: Author;
  /** Publicly eligible articles assigned to this author. */
  publishedArticleCount: number;
  /** Organisation / individual descriptor from the shared vocabulary. */
  identityDescriptor: string;
  className?: string;
}

const GOLD = '#D4A757';

export const AuthorProfileHeader: React.FC<AuthorProfileHeaderProps> = ({
  author,
  publishedArticleCount,
  identityDescriptor,
  className = '',
}) => {
  const p = author.presentation;
  const showCover = (p?.showCoverImage ?? true) && !!author.coverImage?.trim();
  const intro = author.profileIntro?.trim();

  return (
    <header className={className}>
      {showCover && (
        /*
          FIXED ASPECT RATIO, so the band reserves its height before the image
          arrives. A cover that sized itself to the loaded image is the classic
          source of the jump that pushes the name down the page as you read it
          — §9's "avoid layout shift", in the one place on this page with a
          large image.
        */
        <div className="mb-6 overflow-hidden rounded-sm border border-line">
          <ImageWithCredit
            src={author.coverImage!}
            alt={author.coverImageAlt?.trim() || `${author.name} cover image`}
            sizes={IMAGE_SIZES.hero}
            aspectRatioClass="aspect-[3/1]"
          />
        </div>
      )}

      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        <AuthorAvatar author={author} size="xl" />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="h-px w-6 shrink-0" style={{ backgroundColor: GOLD }} />
            <p className="text-[10px] font-mono uppercase tracking-[0.14em]" style={{ color: GOLD }}>
              {identityDescriptor}
            </p>
          </div>

          <h1 className="mt-2 text-2xl sm:text-3xl lg:text-4xl font-serif font-bold text-content leading-tight break-words">
            {author.name}
          </h1>

          {author.role && (
            <p className="mt-1.5 text-sm font-semibold uppercase tracking-wider text-[#8B5E3C]">
              {author.role}
            </p>
          )}

          {intro && (
            <p className="mt-4 max-w-2xl text-sm sm:text-base text-content-muted leading-relaxed">
              {intro}
            </p>
          )}

          <p className="mt-4 text-xs font-mono uppercase tracking-wider text-content-muted">
            {publishedArticleCount} published {publishedArticleCount === 1 ? 'article' : 'articles'}
          </p>
        </div>
      </div>
    </header>
  );
};
