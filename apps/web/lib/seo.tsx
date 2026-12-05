/**
 * NFRGuide — Server-side SEO helpers (Batch 01 §12).
 *
 * Replaces the Phase 0 client-side DOM-injection `useSEO` hook with Next.js
 * Metadata API objects and JSON-LD builders that are rendered into the initial
 * server HTML. Canonical/robots/sitemap all derive from one SITE_URL policy.
 *
 * Structured data is emitted ONLY from verified content fields and uses types
 * that reflect the actual page (Article/NewsArticle for articles) — never a
 * fabricated SportsEvent (Master Requirements §8.2).
 */

import type { Metadata } from 'next';
import { Article, Author, Discipline } from '../types';
import { INDEX_FOLLOW, LEGACY_NOINDEX, type RobotsPolicy } from './seo/robots';
import { PRODUCTION_SITE_URL } from './seo/canonical';
import { articleUrl } from '../config/routes';
import { ARTICLE_TYPES, isNewsType } from './content/articleTypes';

export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || PRODUCTION_SITE_URL
).replace(/\/$/, '');

export const DEFAULT_OG_IMAGE = '/assets/images/hero_bull_riding_1793166440262.jpg';

interface BuildMetaInput {
  title: string;
  description: string;
  /** Canonical path beginning with '/' and (per policy) ending with '/'. */
  path: string;
  image?: string;
  type?: 'website' | 'article';
  /**
   * Route-level shorthand: when true, emit noindex, nofollow (unavailable / not-found /
   * thin / filtered states). Unchanged pre-S3 behaviour. Ignored when `robots` is given.
   */
  noindex?: boolean;
  /**
   * Independent index/follow policy (Batch S3). Takes precedence over `noindex`.
   * Used for stored editorial directives (ArticleSeo.robots, EntitySeo.noindex).
   */
  robots?: RobotsPolicy;
  publishedTime?: string;
  authorName?: string;
  /** Absolute canonical URL overriding the path-derived one (same-site only, validated upstream). */
  canonical?: string;
  /**
   * AUTH-01F — Open Graph title and description, DISTINCT from the search
   * result title and meta description.
   *
   * Both fall back to the search values when unset, which is exactly what this
   * function did before they existed — so every existing caller renders
   * byte-identical metadata and only a page that passes them changes.
   *
   * `ogTitle` is NOT run through `brandedTitle`. The social card already shows
   * the site name beside the title, so appending the brand there produces
   * "NFRGuide Competition Desk — NFRGuide · nfrguide.com".
   */
  ogTitle?: string;
  ogDescription?: string;
}

function absolute(pathOrUrl: string | undefined): string {
  if (!pathOrUrl) return `${SITE_URL}${DEFAULT_OG_IMAGE}`;
  if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
  return `${SITE_URL}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

/**
 * The rendered `<title>`: the brand suffix is appended unless the title already
 * names the brand (root layout sets no template, so this is authoritative).
 *
 * Stage 09 Task H: exported so the admin search-appearance preview shows the
 * title exactly as `buildMetadata` renders it, instead of a second copy of the
 * rule that could drift.
 */
export function brandedTitle(title: string): string {
  return title.includes('NFRGuide') ? title : `${title} — NFRGuide`;
}

export function buildMetadata({
  title,
  description,
  path,
  image,
  type = 'website',
  noindex = false,
  robots: robotsPolicy,
  publishedTime,
  authorName,
  canonical: canonicalOverride,
  ogTitle,
  ogDescription,
}: BuildMetaInput): Metadata {
  const robots = robotsPolicy ?? (noindex ? LEGACY_NOINDEX : INDEX_FOLLOW);
  const canonical = canonicalOverride || `${SITE_URL}${path}`;
  const ogImage = absolute(image);
  // Mirror the Phase 0 suffix behaviour without double-appending when the brand
  // is already present (root layout sets no template, so this is authoritative).
  const fullTitle = brandedTitle(title);
  const socialTitle = ogTitle?.trim() || fullTitle;
  const socialDescription = ogDescription?.trim() || description;
  return {
    title: { absolute: fullTitle },
    description,
    metadataBase: new URL(SITE_URL),
    alternates: { canonical },
    robots: { index: robots.index, follow: robots.follow },
    openGraph: {
      title: socialTitle,
      description: socialDescription,
      url: canonical,
      type,
      images: [{ url: ogImage }],
      ...(publishedTime ? { publishedTime } : {}),
      ...(authorName ? { authors: [authorName] } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title: socialTitle,
      description: socialDescription,
      images: [ogImage],
    },
  };
}

/**
 * Article types that are time-bound news reporting and therefore NewsArticle (owner
 * decision D2, Batch A). Every other editorial type is a general Article.
 */
/**
 * Batch 04-A — kept as an export for compatibility, now DERIVED from the
 * authoritative registry so it cannot drift from the editor's vocabulary.
 *
 * The membership is unchanged: `news`, `event update` (and therefore `News` and
 * `Event Update`, since the comparison lower-cases). Structured data on live
 * pages is deliberately untouched by this batch.
 */
export const NEWS_ARTICLE_TYPES: ReadonlySet<string> = new Set(
  ARTICLE_TYPES.filter((t) => t.news).map((t) => t.value.toLowerCase()),
);

/**
 * Batch 04-A — delegates to the registry so the editor's vocabulary and the
 * structured-data decision cannot diverge. Behaviour is identical: still
 * case-insensitive, still exactly `News` / `Event Update` / legacy `news`.
 */
export function isNewsArticleType(articleType: string | null | undefined): boolean {
  return isNewsType(articleType);
}

/**
 * Batch 04-E — how a MANAGED classification reaches this synchronous builder.
 *
 * This module is isomorphic and every function in it is synchronous, and four
 * existing suites pin those signatures. Rather than make the SEO layer async
 * (and with it every caller, including client-reachable code), the server
 * resolves the classification and passes it in.
 *
 * `schemaType` omitted → the in-repository compatibility registry decides,
 * which is exactly today's behaviour. So a caller that has not been updated,
 * a test, or a deploy running ahead of its migration all keep working.
 *
 * It can only ever be one of the two supported classifications, and anything
 * unrecognised resolves to `Article`: a page must never be able to claim
 * `NewsArticle` because a definition was missing.
 */
/**
 * Stage 03 (H-06) — the shipped publisher name.
 *
 * Kept as the fallback for every structured-data builder: a page rendered
 * before the setting exists, a caller that passes nothing, or a failed read
 * all still declare a publisher rather than omitting one.
 */
export const DEFAULT_PUBLISHER_NAME = 'NFRGuide';

export interface ArticleJsonLdOptions {
  schemaType?: 'Article' | 'NewsArticle';
  /**
   * Stage 03 (H-06) — the publisher name, resolved from the administrator's
   * site identity by the Server Component that renders the page.
   *
   * Passed in rather than read here for the same reason `schemaType` is: these
   * builders are synchronous and isomorphic, and four suites pin that. Omitted
   * or blank keeps `DEFAULT_PUBLISHER_NAME`, which is the behaviour that
   * shipped, so no caller breaks and no page loses its publisher.
   */
  publisherName?: string;
  /** Published primary logo path (FC-03). */
  publisherLogo?: string;
}

/**
 * Stage 06-R FC-03 — ONE builder for the publisher Organization node.
 *
 * Both structured-data consumers (`articleJsonLd` and `disciplineJsonLd`) used
 * to assemble their own Organization literal. Adding a logo to one and not the
 * other would have published two conflicting definitions of the same
 * publisher, so the node is built here and shared.
 *
 * The logo is OPTIONAL and omitted unless a valid one is configured — an
 * invalid, missing or unpublished logo must never become an inaccessible
 * `logo` property in structured data. `absolute()` resolves it against the
 * canonical production origin, because schema.org consumers fetch the URL.
 *
 * These builders are synchronous and isomorphic (four suites pin that), so the
 * resolved values arrive as options from the Server Component rather than
 * being read here.
 */
export interface PublisherOptions {
  publisherName?: string;
  /** Same-origin Media Library path of the PUBLISHED primary logo. */
  publisherLogo?: string;
}

export function publisherOrganization(opts?: PublisherOptions): Record<string, unknown> {
  const logo = opts?.publisherLogo?.trim();
  return {
    '@type': 'Organization',
    name: opts?.publisherName?.trim() || DEFAULT_PUBLISHER_NAME,
    url: SITE_URL,
    ...(logo ? { logo: { '@type': 'ImageObject', url: absolute(logo) } } : {}),
  };
}

/**
 * AUTH-01F — THE author entity node, shared by article markup and the profile
 * page so the two can never describe the same desk differently.
 *
 * WHAT WAS WRONG BEFORE. Every article declared
 * `author: { '@type': 'Person', name, jobTitle }`. Five of the six bylines on
 * this site are editorial DESKS — "NFRGuide Competition Desk" is an
 * organization, not a person — so the markup asserted a false identity type on
 * essentially every article, and offered no `@id` and no `url`, which left the
 * author as an anonymous inline literal that nothing could be joined to.
 *
 * THE IDENTIFIER STRATEGY, and why it is the slug rather than the row id.
 *
 * §8 asks for "a consistent author entity identifier strategy that avoids
 * unnecessary identity changes when the display name changes". The `@id` is
 * derived from the SLUG, not the display name, so renaming
 * "Elena Morales" → "NFRGuide Competition Desk" leaves the entity identity
 * untouched — which is exactly the churn the requirement names. The row id
 * would be even more stable, but in this database the ids are historical
 * (`author-elena-morales`) and an `@id` is published on every article page;
 * emitting a retired person's name in the markup of every article is a worse
 * outcome than re-identifying on the rare, explicit, redirect-accompanied slug
 * change.
 *
 * `url` IS EMITTED ONLY FOR A PUBLIC PROFILE. §8: "No author schema URLs
 * pointing to inaccessible or non-public profiles." `profilePath` is undefined
 * unless the profile is published and not archived, so a hidden profile yields
 * an entity with a name, a type and an identifier — and no link to a 404. The
 * non-public `@id` is a root-relative fragment rather than a profile URL, so it
 * does not imply a page that is not there.
 *
 * `sameAs` IS EMITTED ONLY WHEN THE OWNER ENTERED ONE. §8 forbids fabricating
 * social profiles, affiliations and sameAs references, so there is no
 * derivation here of any kind — an empty array becomes an absent property.
 */
export function authorEntityId(author: Pick<Author, 'slug' | 'profilePath'>): string {
  if (author.profilePath) return `${SITE_URL}${author.profilePath}#identity`;
  // Not a page URL, and not claimed to be one.
  return `${SITE_URL}/#author-${author.slug ?? 'unknown'}`;
}

export function authorEntityNode(author: Author): Record<string, unknown> {
  const sameAs = (author.sameAs ?? []).map((u) => u.trim()).filter(Boolean);
  return {
    // ORGANIZATION for an editorial desk, Person for a genuine individual
    // contributor. One stored column decides both this and the CMS
    // classification, so the two cannot contradict each other.
    '@type': author.entityType === 'PERSON' ? 'Person' : 'Organization',
    '@id': authorEntityId(author),
    name: author.name,
    ...(author.role ? { [author.entityType === 'PERSON' ? 'jobTitle' : 'description']: author.role } : {}),
    ...(author.profilePath ? { url: `${SITE_URL}${author.profilePath}` } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  };
}

/**
 * ProfilePage for a public author profile (§8).
 *
 * `mainEntity` is the SAME node `articleJsonLd` emits, carrying the same
 * `@id` — which is the whole point of sharing the builder: a consumer reading
 * an article and then the profile sees one entity described twice, not two
 * entities with the same name.
 *
 * Only information the page actually SHOWS reaches the markup. `description`
 * comes from the intro or the biography the page renders, never from a
 * generated sentence; `image` is emitted only when the page draws that image.
 * That is the line between accurate structured data and cloaking, and it is the
 * same rule `faqPageJsonLd` already follows.
 */
export function authorProfileJsonLd(input: {
  author: Author;
  /** Prose the page renders — intro, else biography. */
  description?: string | null;
  /** Count of publicly eligible articles the archive actually lists. */
  publishedArticleCount?: number;
}): Record<string, unknown> | null {
  const { author } = input;
  if (!author.profilePath) return null;
  const url = `${SITE_URL}${author.profilePath}`;
  const description = input.description?.trim();
  const image = author.avatar?.trim();
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    '@id': `${url}#profilepage`,
    url,
    name: author.name,
    ...(description ? { description } : {}),
    mainEntity: {
      ...authorEntityNode(author),
      ...(image ? { image: absolute(image) } : {}),
      ...(description ? { description } : {}),
    },
    ...(typeof input.publishedArticleCount === 'number'
      ? {
          mainEntityOfPage: url,
          // The number the page displays, from the same count the archive
          // paginates — so the markup cannot advertise a total the reader
          // cannot reach.
          interactionStatistic: {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/WriteAction',
            userInteractionCount: input.publishedArticleCount,
          },
        }
      : {}),
  };
}

/**
 * CollectionPage for the authors directory (§8).
 *
 * The `itemListElement` entries reference each author by the SAME `@id` the
 * profile and the article markup use, so the directory is a list of known
 * entities rather than a third description of them.
 */
export function authorsDirectoryJsonLd(input: {
  authors: Author[];
  name: string;
  description: string;
  path: string;
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${SITE_URL}${input.path}#collection`,
    url: `${SITE_URL}${input.path}`,
    name: input.name,
    description: input.description,
    publisher: publisherOrganization(),
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: input.authors.length,
      itemListElement: input.authors.map((a, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: authorEntityNode(a),
      })),
    },
  };
}

function resolveSchemaType(article: Article, opts?: ArticleJsonLdOptions): 'Article' | 'NewsArticle' {
  if (opts?.schemaType === 'NewsArticle') return 'NewsArticle';
  if (opts?.schemaType === 'Article') return 'Article';
  return isNewsArticleType(article.articleType) ? 'NewsArticle' : 'Article';
}

export function articleJsonLd(article: Article, opts?: ArticleJsonLdOptions): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': resolveSchemaType(article, opts),
    headline: article.title,
    description: article.deck || article.excerpt,
    image: absolute(article.heroImage),
    datePublished: article.publishedAt,
    dateModified: article.updatedAt || article.publishedAt,
    author: authorEntityNode(article.author),
    // Stage 03 (H-06) + Stage 06-R (FC-03): the administrator's site name and
    // published logo when the page resolved them; the shipped defaults
    // otherwise. Author identity is separate above.
    publisher: publisherOrganization(opts),
    articleSection: article.category,
    // Batch 02 Task E: the article's RESOLVED public path, via the one shared
    // builder. Hardcoding `/articles/<slug>/` here made the structured data
    // point at a URL the app 308s away from, disagreeing with the rendered
    // canonical for every article that has a subcategory.
    mainEntityOfPage: `${SITE_URL}${articleUrl(article)}`,
  };
}

export function disciplineJsonLd(
  discipline: Discipline,
  opts?: PublisherOptions,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: `${discipline.name} Guide`,
    description: discipline.summary,
    image: absolute(discipline.image),
    publisher: publisherOrganization(opts),
    mainEntityOfPage: `${SITE_URL}/disciplines/${discipline.slug}/`,
  };
}

/**
 * schema.org Event for a rodeo edition — emitted ONLY when dates are verified
 * (Master Reqs §8.2: never fabricate event data). Returns null for editions with
 * unknown dates, so the page omits structured event data rather than inventing it.
 */
export function rodeoEditionJsonLd(input: {
  name: string;
  startAt: string | null;
  endAt: string | null;
  url: string;
  description?: string | null;
  venue?: { name: string; city: string | null; state: string | null; country: string | null } | null;
}): Record<string, unknown> | null {
  if (!input.startAt) return null;
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: input.name,
    startDate: input.startAt,
    url: input.url,
  };
  if (input.endAt) data.endDate = input.endAt;
  if (input.description) data.description = input.description;
  if (input.venue) {
    const { city, state, country } = input.venue;
    data.location = {
      '@type': 'Place',
      name: input.venue.name,
      // Stage 09 Task C: a venue with no stored locality used to emit an empty
      // `PostalAddress` node — a structurally present address that asserts
      // nothing. Omit it, as venueJsonLd already does.
      ...(city || state || country
        ? {
            address: {
              '@type': 'PostalAddress',
              ...(city ? { addressLocality: city } : {}),
              ...(state ? { addressRegion: state } : {}),
              ...(country ? { addressCountry: country } : {}),
            },
          }
        : {}),
    };
  }
  return data;
}

/**
 * schema.org Place for a venue (Batch 12). Built ONLY from verified stored fields;
 * optional address/geo/capacity are omitted when unknown rather than fabricated.
 */
export function venueJsonLd(input: {
  name: string; url: string; description?: string | null;
  city?: string | null; state?: string | null; country?: string | null;
  latitude?: number | null; longitude?: number | null; capacity?: number | null;
}): Record<string, unknown> {
  // Stage 09 Task C: callers pass a route path; schema.org `url` must be absolute,
  // like every breadcrumb and article node. `absolute()` leaves an http(s) URL as is.
  const data: Record<string, unknown> = { '@context': 'https://schema.org', '@type': 'Place', name: input.name, url: absolute(input.url) };
  if (input.description) data.description = input.description;
  if (input.city || input.state || input.country) {
    data.address = {
      '@type': 'PostalAddress',
      ...(input.city ? { addressLocality: input.city } : {}),
      ...(input.state ? { addressRegion: input.state } : {}),
      ...(input.country ? { addressCountry: input.country } : {}),
    };
  }
  if (typeof input.latitude === 'number' && typeof input.longitude === 'number') {
    data.geo = { '@type': 'GeoCoordinates', latitude: input.latitude, longitude: input.longitude };
  }
  if (typeof input.capacity === 'number') data.maximumAttendeeCapacity = input.capacity;
  return data;
}

/**
 * schema.org Person for a competitor/athlete (Batch 12). Built ONLY from verified
 * stored fields; no fabricated achievements, rankings or prize money are emitted.
 */
export function competitorJsonLd(input: {
  name: string; url: string; description?: string | null; image?: string | null;
  disciplines?: string[]; hometown?: string | null;
}): Record<string, unknown> {
  // Stage 09 Task C: absolute `url` (callers pass a route path) — see venueJsonLd.
  const data: Record<string, unknown> = { '@context': 'https://schema.org', '@type': 'Person', name: input.name, url: absolute(input.url) };
  if (input.description) data.description = input.description;
  if (input.image) data.image = absolute(input.image);
  if (input.hometown) data.homeLocation = { '@type': 'Place', name: input.hometown };
  if (input.disciplines && input.disciplines.length) data.knowsAbout = input.disciplines;
  return data;
}

export function breadcrumbJsonLd(
  items: { name: string; path: string }[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${SITE_URL}${item.path}`,
    })),
  };
}

/**
 * FAQPage structured data (Batch 11). Returns null unless there is at least one
 * visible FAQ, and is built from EXACTLY the enabled FAQs rendered on the page (no
 * hidden content). Rich-result display is at the search engine's discretion — this
 * only provides accurate structured data, it does not guarantee rich results.
 */
export function faqPageJsonLd(faqs: { question: string; answer: string }[]): Record<string, unknown> | null {
  if (!faqs || faqs.length === 0) return null;

  /**
   * Stage 09 Task C — defence in depth, closing no live hole.
   *
   * schema.org requires a `Question` to carry both a `name` and an
   * `acceptedAnswer.text`; a `Question` with an empty answer is invalid markup
   * rather than an incomplete one. The emitter previously mapped every entry
   * through unconditionally, so an empty `answer` would have been published as
   * `acceptedAnswer: { text: '' }`.
   *
   * To be precise about severity: this was **not reachable** through the
   * supported path. `faqService` validates both fields with
   * `z.string().trim().min(3)` on create and update, so no stored `EntityFaq`
   * row can hold a blank question or answer, and the audit found no other
   * writer. The filter makes the guarantee local to the emitter instead of
   * resting on a validator three modules away — it is hardening, not a fix for
   * an observed defect, and it changes nothing for valid input.
   */
  const complete = faqs.filter((f) => (f.question ?? '').trim() !== '' && (f.answer ?? '').trim() !== '');
  if (complete.length === 0) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: complete.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  };
}

/**
 * Serialize structured data for embedding in a <script type="application/ld+json">.
 *
 * Values include CMS-editable text (titles, decks, author names, FAQ answers, venue and
 * event names), so a raw JSON.stringify could contain `</script>` (any casing) or `<!--`
 * and break out of the element. `<`, `>` and `&` only ever occur inside JSON string
 * literals, so replacing them with \uXXXX escapes keeps the output valid, equivalent JSON
 * while making it impossible to close the script element. U+2028/U+2029 are escaped too
 * (legal in JSON, but line terminators in older JS parsers).
 */
// Built from char codes so the source file never contains the raw separator characters.
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), 'g');
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), 'g');

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(LINE_SEPARATOR, '\\u2028')
    .replace(PARAGRAPH_SEPARATOR, '\\u2029');
}

/** Render JSON-LD in server components. All structured data goes through serializeJsonLd. */
export function JsonLd({ data }: { data: Record<string, unknown> | Record<string, unknown>[] }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
