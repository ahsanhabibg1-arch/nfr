import React from 'react';
import Link from 'next/link';
import { Author } from '../../types';
import { AuthorAvatar } from './AuthorAvatar';

/**
 * AUTH-01C — the DETAILED PUBLIC AUTHOR CARD.
 *
 * FILENAME AND EXPORT NAME ARE DELIBERATELY UNCHANGED. `AuthorCard` is the name
 * §5 gives this component and is exported below; `AuthorBio` stays as the
 * primary export because `ArticleView`, `ArticleDraftPreview` and two standing
 * guardrail tests (`batch-b-detail`, `batchB`) name it. Renaming the file to
 * read better would have broken a heading-level guard that exists for a good
 * reason, for no behavioural gain.
 *
 * WHAT THIS REPLACES, and why each change is a correction rather than a
 * preference:
 *
 *   1. A FABRICATED BIOGRAPHY. The old card rendered, for any author without a
 *      bio: "Veteran rodeo journalist contributing independent reporting and
 *      championship analysis to NFRGuide.com." That is an unsupported editorial
 *      authority claim about a real byline, written by the template — exactly
 *      what §2 forbids. It is gone. An author with no biography now shows no
 *      biography paragraph, and the card is shorter.
 *
 *   2. "Credentials:" AS A MONOSPACE PREFIX. The approved vocabulary is
 *      Editorial Expertise, and it is a labelled field, not a code value.
 *
 *   3. HARDCODED LIGHT-ONLY COLOUR. `bg-[#FFFFFF]`, `text-stone-900`,
 *      `border-stone-200` read correctly in one theme and were rescued in the
 *      other by the global compatibility layer. Every surface here is a
 *      semantic token, so dark mode is a defined state rather than a repair.
 *
 *   4. NO LINK OUT. The card now offers "View author profile" when, and only
 *      when, a public profile exists.
 *
 * WHAT IT REFUSES TO DO. No verification badge, no icon larger than the text
 * beside it, no gradient, no "Follow", no social row, no award line, no
 * separator that does not separate two present things. §5 lists those as things
 * to avoid and they are also the difference between an editorial card and a
 * marketing card.
 *
 * EMPTY-SECTION DISCIPLINE. Every block below is conditional on its own content
 * being present. An author with only a name renders an eyebrow, an avatar, a
 * name, a title and the policy links — no empty rules, no placeholder text, no
 * headings with nothing under them.
 */

interface AuthorBioProps {
  author: Author;
  className?: string;
}

/** The eyebrow and the identity descriptor both follow the entity type. */
function vocabulary(entityType: Author['entityType']) {
  return entityType === 'PERSON'
    ? { eyebrow: 'ABOUT THE AUTHOR', descriptor: 'Contributing editorial staff of NFRGuide' }
    : { eyebrow: 'ABOUT THE EDITORIAL DESK', descriptor: 'An editorial desk of NFRGuide' };
}

const GOLD = '#D4A757';

/** A labelled attribute — Editorial Expertise or Editorial Beat. */
const Attribute: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="min-w-0">
    <dt className="text-[10px] font-mono uppercase tracking-wider text-content-muted">{label}</dt>
    <dd className="mt-0.5 text-xs text-content leading-relaxed break-words">{value}</dd>
  </div>
);

export const AuthorCard: React.FC<AuthorBioProps> = ({ author, className = '' }) => {
  const v = vocabulary(author.entityType);
  const p = author.presentation;
  const showExpertise = (p?.showExpertise ?? true) && !!author.credentials?.trim();
  const showBeat = (p?.showEditorialBeat ?? true) && !!author.editorialBeat?.trim();
  const showCommitment = p?.showEditorialCommitment ?? true;
  const hasAttributes = showExpertise || showBeat;
  const bio = author.bio?.trim();
  const intro = author.profileIntro?.trim();

  /*
    BALANCED COLUMNS ONLY WHEN THERE ARE TWO THINGS TO BALANCE.

    §5 allows expertise and beat to sit side by side on desktop "when
    sufficient space exists". A single attribute in a two-column grid is a
    half-empty row, so the grid is applied only when both are present and the
    operator has not chosen the stacked layout.
  */
  const twoUp = hasAttributes && showExpertise && showBeat && (p?.cardLayout ?? 'columns') === 'columns';

  return (
    <aside
      id="author-bio"
      aria-labelledby="author-bio-heading"
      className={`rounded-sm border border-line bg-surface-raised p-6 sm:p-7 shadow-xs ${className}`}
    >
      {/* Eyebrow + the one gold accent the card is allowed. */}
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="h-px w-6 shrink-0" style={{ backgroundColor: GOLD }} />
        <p className="text-[10px] font-mono uppercase tracking-[0.14em]" style={{ color: GOLD }}>
          {v.eyebrow}
        </p>
      </div>

      <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start">
        <AuthorAvatar author={author} size="md" />

        <div className="min-w-0 flex-1 font-sans">
          {/*
            NAME AND TITLE ARE VERTICALLY STACKED (§5), not opposite ends of a
            baseline row as before. The old arrangement pushed a long editorial
            title away from the name it qualifies and, at a desk-length name
            like "NFRGuide Visitor Information Desk", wrapped into the title.
          */}
          <h2
            id="author-bio-heading"
            className="text-base sm:text-lg font-serif font-bold text-content leading-snug break-words"
          >
            {author.name}
          </h2>
          {author.role && (
            <p className="mt-0.5 text-xs font-semibold uppercase tracking-wider text-[#8B5E3C]">
              {author.role}
            </p>
          )}
          <p className="mt-1 text-[11px] text-content-muted">{v.descriptor}</p>

          {hasAttributes && (
            <dl className={`mt-4 ${twoUp ? 'grid gap-4 sm:grid-cols-2' : 'space-y-3'}`}>
              {showExpertise && <Attribute label="Editorial Expertise" value={author.credentials!.trim()} />}
              {showBeat && <Attribute label="Editorial Beat" value={author.editorialBeat!.trim()} />}
            </dl>
          )}
        </div>
      </div>

      {/*
        FULL-WIDTH BIOGRAPHY, below the identity row rather than inside the
        narrow column beside the avatar. §5 asks for a "full-width readable
        biography", and 1000 characters in a column that starts 56px in and is
        shortened further by the attribute grid is the shape that made the old
        card feel cramped. No line clamp: §5 forbids truncating meaningful
        biography content.

        The short introduction is shown only when it is NOT the biography — an
        author who has filled one field and left the other empty must not read
        the same sentence twice.
      */}
      {intro && intro !== bio && (
        <p className="mt-5 text-xs sm:text-sm text-content leading-relaxed">{intro}</p>
      )}
      {bio && (
        <p className="mt-3 text-xs sm:text-sm text-content-muted leading-relaxed whitespace-pre-line">
          {bio}
        </p>
      )}

      {/*
        FOOTER. The policy links are MANDATORY and sit outside the commitment
        flag: §4 Group 05 preserves "mandatory disclosure notices" whatever the
        presentation setting, so no CMS control can remove the reader's route to
        the Editorial Policy or the Corrections Policy.
      */}
      <div className="mt-5 border-t border-line pt-4">
        {showCommitment && (
          <p className="text-[11px] text-content-muted leading-relaxed">
            NFRGuide is an independent publication. Coverage is reported independently,
            sourced responsibly, and corrected transparently.
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
          <Link href="/editorial-policy/" className="text-[#8B5E3C] font-medium hover:underline">
            Editorial Policy
          </Link>
          <Link href="/corrections/" className="text-[#8B5E3C] font-medium hover:underline">
            Corrections Policy
          </Link>
          {author.profilePath && (
            <Link href={author.profilePath} className="text-[#8B5E3C] font-semibold hover:underline">
              View author profile →
            </Link>
          )}
        </div>
      </div>
    </aside>
  );
};

/**
 * The name every existing caller and two guardrail tests use. Same component —
 * see the file header for why the old name is the one that stayed.
 */
export const AuthorBio = AuthorCard;
