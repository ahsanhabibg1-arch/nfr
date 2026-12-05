/**
 * AUTH-01 — the author identity VOCABULARY, shared by every surface.
 *
 * Isomorphic on purpose: no `server-only`, no Prisma, no `next/*`. The admin
 * workspace, the three public presentation components, the structured-data
 * builders and the service validation all import from here, so none of them can
 * invent a second answer to "what is this author's monogram?" or "is this
 * profile public?".
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE (§5): "Do not duplicate author-specific
 * mapping logic across multiple components." Before AUTH-01 the byline drew
 * `author.name.charAt(0)` and the bio card drew the same expression with a
 * different size and a different hardcoded palette — two implementations of one
 * idea, already diverging. Both now call `resolveMonogram`.
 */

import { z } from 'zod';

/* ── Identity ──────────────────────────────────────────────────────────── */

export type AuthorEntityTypeValue = 'ORGANIZATION' | 'PERSON';

/**
 * Label pairs that change with entity type (§4 Group 02: "Use
 * context-appropriate labels for genuine Person contributors").
 *
 * A desk has an "About the Editorial Desk"; a person has an "About the Author".
 * Same column, same stored text, different heading — which is a presentation
 * concern and therefore lives here rather than in six components.
 */
export interface AuthorVocabulary {
  /** The eyebrow above the public author card. */
  cardEyebrow: string;
  /** The heading over the biography on the profile page. */
  aboutHeading: string;
  /** How the identity descriptor reads in the profile hero. */
  identityDescriptor: string;
}

export function authorVocabulary(entityType: AuthorEntityTypeValue): AuthorVocabulary {
  return entityType === 'PERSON'
    ? {
        cardEyebrow: 'ABOUT THE AUTHOR',
        aboutHeading: 'About the Author',
        identityDescriptor: 'Contributing editorial staff',
      }
    : {
        cardEyebrow: 'ABOUT THE EDITORIAL DESK',
        aboutHeading: 'About the Editorial Desk',
        identityDescriptor: 'An editorial desk of NFRGuide',
      };
}

/**
 * The letters a branded avatar draws.
 *
 * Precedence: the owner's configured monogram, then initials derived from the
 * name. Derivation is the reason a new author needs neither an image nor a
 * manual monogram to look finished.
 *
 * DERIVATION, precisely. Words are split on whitespace, the publication's own
 * name is dropped (so "NFRGuide Competition Desk" yields CD rather than NC),
 * and so are the structural words that every desk shares and which therefore
 * distinguish nothing. What remains contributes its first letter, capped at two
 * — three letters in a 40px circle is a smear. A name made entirely of dropped
 * words falls back to its first character, so the function always returns
 * something drawable.
 */
const MONOGRAM_STOPWORDS = new Set(['nfrguide', 'the', 'and', '&', 'of', 'desk', 'team', 'information']);

export function resolveMonogram(author: { name: string; monogram?: string | null }): string {
  const configured = author.monogram?.trim();
  if (configured) return configured.slice(0, 3).toUpperCase();

  const words = author.name
    .split(/[\s—–-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  const meaningful = words.filter((w) => !MONOGRAM_STOPWORDS.has(w.toLowerCase()));
  const source = meaningful.length ? meaningful : words;
  const letters = source.slice(0, 2).map((w) => w[0]).join('');
  if (letters) return letters.toUpperCase();
  /*
    Last resort. The fallback character is taken from the LETTERS AND DIGITS of
    the name, not from its first character: a name made only of punctuation (an
    em dash, say) would otherwise be drawn as that punctuation, and a dash
    centred in a gold-on-charcoal circle reads as a rendering fault rather than
    as an identity.
  */
  const alnum = author.name.replace(/[^\p{L}\p{N}]/gu, '');
  return (alnum.charAt(0) || '?').toUpperCase();
}

/** At most three letters, letters only — what the CMS accepts as a monogram. */
export const MONOGRAM_RE = /^[A-Za-z]{1,3}$/;

/* ── Public eligibility ────────────────────────────────────────────────── */

/**
 * Is this author's PROFILE PAGE public?
 *
 * Deliberately narrow: it answers only whether `/authors/<slug>/` exists. It
 * says nothing about whether the author may appear as a byline, because §4
 * Group 07 requires that hiding a profile NOT remove the author identity from
 * articles. Those are two questions and this is one of them.
 */
export function isProfilePublic(author: {
  profileStatus: string;
  archivedAt?: Date | string | null;
  /** FIX-01 — present once the profile has a published version. */
  publishedSnapshot?: unknown;
  /** FIX-01 — taken down without discarding the published version. */
  profileHidden?: boolean | null;
}): boolean {
  if (author.profileStatus !== 'PUBLISHED') return false;
  if (author.archivedAt) return false;
  // FIX-01 Task 03 — hidden means "published, but not being served".
  if (author.profileHidden) return false;
  /*
    THE SNAPSHOT GATE, and why it is written to tolerate its own absence.

    After FIX-01 a public profile is one that HAS a published version. But
    `isProfilePublic` is also called with row shapes that do not select
    `publishedSnapshot` — the mapper's article author, for one — and there
    `undefined` means "not asked for", not "none". So an absent KEY is
    permissive and an explicit `null` is not: a caller that selects the column
    gets the real gate, and a caller that does not keeps the pre-FIX-01
    answer rather than silently reporting every author as unpublished.

    Callers that must be strict select the column. `authorContent.ts` does.
  */
  if ('publishedSnapshot' in author && author.publishedSnapshot === null) return false;
  return true;
}

/**
 * FIX-01 Task 03 — the three states §3 requires to be separate, as one answer.
 *
 * `status` is about the record, `visible` about the page, `indexable` about
 * search engines. The admin table renders all three as distinct columns
 * because an operator debugging "why can't I see my profile" needs to know
 * which of the three is the one saying no.
 */
export type AuthorPublicationState =
  | 'draft'        // never published
  | 'live'         // published and being served
  | 'hidden'       // published, temporarily withdrawn
  | 'unpublished'  // was published, snapshot discarded
  | 'archived';    // soft-deleted

export function authorPublicationState(author: {
  profileStatus: string;
  archivedAt?: Date | string | null;
  publishedSnapshot?: unknown;
  profileHidden?: boolean | null;
  profilePublishedAt?: Date | string | null;
}): AuthorPublicationState {
  if (author.archivedAt) return 'archived';
  const hasSnapshot = author.publishedSnapshot != null;
  if (author.profileStatus === 'PUBLISHED' && hasSnapshot) {
    return author.profileHidden ? 'hidden' : 'live';
  }
  // Published once, then withdrawn: the timestamp survives, the snapshot does not.
  if (!hasSnapshot && author.profilePublishedAt) return 'unpublished';
  return 'draft';
}

/**
 * Is the profile DEVELOPED enough to be worth indexing?
 *
 * §8: "Avoid indexing empty or insufficiently developed profiles by default."
 * A profile with no biography, no expertise, no beat and no published article
 * is a page whose only content is its own name — a thin page, and listing it
 * invites exactly the "crawled, not indexed" verdict the site has been working
 * off. It still RENDERS and still carries `follow`, because its links to the
 * author's work are real; it just is not offered to the index.
 *
 * Content-based, and therefore additive with the editor's `noindex` flag:
 * `mergeSeoMeta` combines them most-restrictively, so an editor can suppress a
 * rich profile but can never force a thin one into the index.
 */
export function isProfileSubstantive(author: {
  bio?: string | null;
  profileBody?: string | null;
  credentials?: string | null;
  editorialBeat?: string | null;
  publishedArticleCount: number;
}): boolean {
  const hasProse = !!(author.bio?.trim() || author.profileBody?.trim());
  const hasAttributes = !!(author.credentials?.trim() || author.editorialBeat?.trim());
  return author.publishedArticleCount > 0 && (hasProse || hasAttributes);
}

/* ── Presentation (§4 Group 05) ────────────────────────────────────────── */

/**
 * A SMALL, CLOSED set of controls — §4 Group 05 asks for "a small, maintainable
 * set of supported presentation controls" and for "shared components and
 * controlled design presets rather than arbitrary CSS or a new page builder".
 *
 * So there is no colour here, no spacing, no typography and no custom class:
 * nothing an operator types reaches a stylesheet. Each key either picks one of
 * two named layouts or hides a section that has nothing to say. The theme is
 * inherited from the site, which is why there is no theme control either.
 */
export const AuthorPresentationSchema = z.object({
  /** Profile page composition. `feature` gives the hero a cover band. */
  profileLayout: z.enum(['standard', 'feature']).default('standard'),
  /** Author card composition on article pages. */
  cardLayout: z.enum(['columns', 'stacked']).default('columns'),
  avatarShape: z.enum(['circle', 'square']).default('circle'),
  /** Show the editorial title under the name in the compact byline. */
  bylineShowTitle: z.boolean().default(true),
  showCoverImage: z.boolean().default(true),
  showExpertise: z.boolean().default(true),
  showEditorialBeat: z.boolean().default(true),
  showFeaturedArticles: z.boolean().default(true),
  /**
   * The editorial-commitment block on the card and the profile.
   *
   * Turning it off removes the THREE-POINT COMMITMENT COPY (independent
   * coverage, responsible sourcing, transparent corrections). It does NOT
   * remove the mandatory disclosure notice or the Editorial Policy and
   * Corrections Policy links — §4 Group 05 preserves those "while preserving
   * mandatory disclosure notices", so they are rendered outside this flag and
   * no CMS control can suppress them.
   */
  showEditorialCommitment: z.boolean().default(true),
});

export type AuthorPresentation = z.infer<typeof AuthorPresentationSchema>;

export const DEFAULT_AUTHOR_PRESENTATION: AuthorPresentation = AuthorPresentationSchema.parse({});

/**
 * Read stored JSON into a complete presentation object.
 *
 * NEVER THROWS. A profile page must not 500 because a hand-edited JSON column
 * holds an unknown layout name: unknown and malformed values fall back to the
 * default for that key, and the page renders. `catchall`-free strictness
 * belongs on the WRITE path, where `AuthorPresentationSchema.parse` rejects bad
 * input and tells the operator which field is wrong.
 */
export function resolveAuthorPresentation(stored: unknown): AuthorPresentation {
  if (!stored || typeof stored !== 'object') return DEFAULT_AUTHOR_PRESENTATION;
  const parsed = AuthorPresentationSchema.safeParse(stored);
  if (parsed.success) return parsed.data;
  // Per-key salvage: keep every value that IS valid rather than discarding the
  // operator's whole configuration because one key is wrong.
  const out = { ...DEFAULT_AUTHOR_PRESENTATION };
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (!(key in out)) continue;
    const single = AuthorPresentationSchema.pick({ [key]: true } as never).safeParse({ [key]: value });
    if (single.success) Object.assign(out, single.data);
  }
  return out;
}

/* ── Routes ────────────────────────────────────────────────────────────── */

/**
 * The canonical public paths. Trailing slash, matching every other public route
 * in this application (`next.config.mjs` sets `trailingSlash: true`, so a
 * path without one is 308'd and a structured-data URL written without one
 * points at a redirect).
 */
export const AUTHORS_DIRECTORY_PATH = '/authors/';
export function authorProfilePath(slug: string): string {
  return `/authors/${slug}/`;
}

/** Page size for the author article archive (§7: efficient, bounded). */
export const AUTHOR_ARCHIVE_PAGE_SIZE = 12;

/**
 * Slugs an author may not take.
 *
 * `/authors/<slug>/` is its own namespace, so it does not collide with the
 * site's depth-1 routes the way a subcategory does. What it DOES collide with
 * is the directory's own pagination and any future sub-route, plus the
 * framework paths that would be unreachable rather than broken. Checked on the
 * write path, which is where a bad name can still be refused.
 */
export const RESERVED_AUTHOR_SLUGS: ReadonlySet<string> = new Set([
  'page', 'pages', 'index', 'all', 'new', 'edit', 'delete', 'search', 'feed', 'rss',
  'api', 'admin', '_next', 'sitemap.xml', 'robots.txt', 'favicon.ico',
]);
