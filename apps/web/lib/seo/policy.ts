/**
 * Batch S / S4 — the single SEO indexing & sitemap-eligibility policy.
 * SEO-INT-02 — extended into the UNIFIED INDEXING POLICY ENGINE.
 *
 * Pure functions (no DB, no Next runtime). Data loaders (lib/seo/sitemapEntries.ts) turn
 * each content type's records into an `SeoSubject` — preserving that type's existing
 * content/eligibility rules — and these functions decide, the same way for every type:
 *
 *   published  — the URL renders publicly (exists, published, not a hidden fixture)
 *   indexable  — published AND effective robots index:true
 *   in sitemap — indexable AND self-canonical AND the type is sitemap-eligible
 *
 * Robots `follow` never affects sitemap eligibility (a noindex,follow page is excluded
 * exactly like a noindex,nofollow one); only `index` does.
 *
 * SEO-INT-02 — ONE resolver, FOUR levels, in this authoritative order:
 *
 *   1. MANDATORY SYSTEM PROTECTIONS  — unpublished, draft, archived, private,
 *      preview, non-production, a route that does not exist, an empty
 *      placeholder. These can NEVER be overridden by an owner preference.
 *   2. EXPLICIT OWNER PREFERENCES    — `indexing` / `following`, for eligible
 *      public entities. INDEX may lift an editorial thin-content restriction;
 *      NOINDEX always applies.
 *   3. ENTITY-SPECIFIC AUTOMATIC ELIGIBILITY — the type's own content rule,
 *      carried in `contentEligible` exactly as before.
 *   4. GLOBAL PAGE-TYPE DEFAULTS     — `typeDefaultIndex` (index by default).
 *
 * Indexing and following are resolved INDEPENDENTLY: a page may be
 * `noindex, follow`, `index, nofollow`, or either in combination, and neither
 * preference is derived from the other.
 *
 * BACKWARD COMPATIBILITY. `editorNoindex` and `storedRobots` are the legacy
 * inputs. When `indexing`/`following` are absent they are DERIVED from those
 * fields (`legacyIndexingPreference` / `legacyFollowingPreference`), with the
 * legacy mappings SEO-INT-02 requires: an explicit legacy noindex becomes
 * NOINDEX, the ABSENCE of one becomes AUTO (never INDEX), and an existing
 * explicit nofollow becomes NOFOLLOW. So every existing caller keeps its exact
 * effective robots, and there is one policy path rather than two.
 */
import {
  type RobotsPolicy, combineRobots, parseRobotsDirective,
  INDEX_FOLLOW, EDITOR_NOINDEX, LEGACY_NOINDEX,
} from './robots';
import { canonicalUrlKey } from './canonical';

export interface SeoSubject {
  /** Self path, beginning and ending with "/" (e.g. "/articles/x/"). */
  path: string;
  /** Renders publicly (published workflow / public record / not a hidden fixture). */
  published: boolean;
  /**
   * The type's existing content-eligibility rule (e.g. hub has events or articles,
   * venue has content, coverage page has published rows, legal page approved or
   * published). `false` is a content-based noindex (noindex, nofollow). Default true.
   */
  contentEligible?: boolean;
  /** Stored ArticleSeo.robots directive (articles only). */
  storedRobots?: string | null;
  /** EntitySeo.noindex (editor). */
  editorNoindex?: boolean;
  /**
   * Effective canonical as rendered: an absolute same-site URL already resolved by the
   * page's own rule (normalizeSameSiteCanonical for articles, resolveCanonical for
   * EntitySeo), or null/undefined when the page is self-canonical.
   */
  canonical?: string | null;
  /** Whether this content type is listed in the sitemap at all. Default true. */
  sitemapType?: boolean;
}

/* ─────────────────────────── SEO-INT-02 unified model ─────────────────────── */

export const INDEXING_PREFERENCES = ['AUTO', 'INDEX', 'NOINDEX'] as const;
export const FOLLOWING_PREFERENCES = ['AUTO', 'FOLLOW', 'NOFOLLOW'] as const;

export type IndexingPreference = (typeof INDEXING_PREFERENCES)[number];
export type FollowingPreference = (typeof FOLLOWING_PREFERENCES)[number];

export function isIndexingPreference(v: unknown): v is IndexingPreference {
  return typeof v === 'string' && (INDEXING_PREFERENCES as readonly string[]).includes(v);
}
export function isFollowingPreference(v: unknown): v is FollowingPreference {
  return typeof v === 'string' && (FOLLOWING_PREFERENCES as readonly string[]).includes(v);
}

/**
 * A restriction an owner may NOT lift. `unpublished` is derived from
 * `published: false`; the rest are stated by the caller because only the page's
 * own loader knows them.
 */
export type MandatoryProtection =
  | 'unpublished'
  | 'draft'
  | 'archived'
  | 'private'
  | 'inaccessible'
  | 'preview'
  | 'non-production'
  | 'missing-route'
  | 'empty-placeholder';

export type PolicySource =
  | 'mandatory-protection'
  | 'owner-preference'
  | 'automatic-eligibility'
  | 'page-type-default';

export type PolicyReasonCode =
  | 'protected-unpublished'
  | 'protected-draft'
  | 'protected-archived'
  | 'protected-private'
  | 'protected-inaccessible'
  | 'protected-preview'
  | 'protected-non-production'
  | 'protected-missing-route'
  | 'protected-empty-placeholder'
  | 'owner-index'
  | 'owner-noindex'
  | 'auto-eligible'
  | 'auto-thin-content'
  | 'type-default-index'
  | 'type-default-noindex';

const PROTECTION_REASON: Record<MandatoryProtection, PolicyReasonCode> = {
  'unpublished': 'protected-unpublished',
  'draft': 'protected-draft',
  'archived': 'protected-archived',
  'private': 'protected-private',
  'inaccessible': 'protected-inaccessible',
  'preview': 'protected-preview',
  'non-production': 'protected-non-production',
  'missing-route': 'protected-missing-route',
  'empty-placeholder': 'protected-empty-placeholder',
};

/**
 * Protections whose pages have no links worth following either: a URL that
 * names nothing and an empty placeholder are soft-404s, and that is the
 * `noindex, nofollow` the route policy has always emitted for them. Every other
 * protection keeps `follow` so a withheld-but-real page does not throw away
 * internal link signal.
 */
const PROTECTION_BLOCKS_FOLLOW: ReadonlySet<MandatoryProtection> = new Set<MandatoryProtection>([
  'missing-route',
  'empty-placeholder',
]);

const PROTECTION_TEXT: Record<MandatoryProtection, string> = {
  'unpublished': 'not published, so it is withheld from search regardless of any indexing preference',
  'draft': 'a draft, so it is withheld from search regardless of any indexing preference',
  'archived': 'archived, so it is withheld from search regardless of any indexing preference',
  'private': 'private, so it is withheld from search regardless of any indexing preference',
  'inaccessible': 'not publicly reachable, so it is withheld from search regardless of any indexing preference',
  'preview': 'a preview, so it is withheld from search regardless of any indexing preference',
  'non-production': 'not the production site, so it is withheld from search regardless of any indexing preference',
  'missing-route': 'not a real route, so it is withheld from search regardless of any indexing preference',
  'empty-placeholder': 'an empty placeholder, so it is withheld from search regardless of any indexing preference',
};

export interface UnifiedPolicySubject extends SeoSubject {
  /** Stored owner indexing preference. Absent → derived from the legacy fields. */
  indexing?: IndexingPreference | null;
  /** Stored owner link-following preference. Absent → derived from the legacy fields. */
  following?: FollowingPreference | null;
  /** A mandatory protection beyond `published: false`. */
  protection?: MandatoryProtection | null;
  /**
   * Whether owner PROMOTION (INDEX / FOLLOW) is available for this page family.
   * Default true. A restriction (NOINDEX / NOFOLLOW) always applies — an owner
   * may always withhold a page, and may not always promote one.
   */
  overridable?: boolean;
  /** The page type's global default when nothing above decided. Default true. */
  typeDefaultIndex?: boolean;
  /**
   * When automatic eligibility withholds the page, keep `follow` anyway. For
   * real editorial archives whose outbound links are legitimate (SEO-01's
   * `derivedNoindexKeepsFollow`). Ignored when the page is indexable.
   */
  contentEligibleKeepsFollow?: boolean;
  /**
   * Override the protection's default `follow` under an AUTO following
   * preference. Supplied where a route's EXISTING directive differs from the
   * table's default: an archived discipline has always rendered
   * `noindex, nofollow` while an archived subcategory has always rendered
   * `noindex, follow`, and SEO-INT-02 changes neither.
   */
  protectionKeepsFollow?: boolean;
}

export interface ResolvedSeoPolicy {
  /** The stored (or legacy-derived) owner indexing preference. */
  indexingPreference: IndexingPreference;
  /** The stored (or legacy-derived) owner link-following preference. */
  followingPreference: FollowingPreference;
  /** The robots directives the page actually renders. */
  robots: RobotsPolicy;
  /** Which of the four levels decided `robots.index`. */
  source: PolicySource;
  reasonCode: PolicyReasonCode;
  /** One human-readable sentence, shown in the admin editors. */
  explanation: string;
  /** Whether an owner INDEX/FOLLOW promotion can take effect here at all. */
  overrideAvailable: boolean;
  /** Mandatory protection in force, or null. */
  mandatoryProtection: MandatoryProtection | null;
  sitemapEligible: boolean;
  sitemapExclusionReason: SitemapExclusionReason | null;
}

/** Legacy `editorNoindex` / `storedRobots` → an indexing preference. */
export function legacyIndexingPreference(s: SeoSubject): IndexingPreference {
  if (s.editorNoindex) return 'NOINDEX';
  if (s.storedRobots !== undefined && !parseRobotsDirective(s.storedRobots).index) return 'NOINDEX';
  // The ABSENCE of a legacy noindex is AUTO, never INDEX: nobody chose to
  // force-index these pages, and INDEX would lift thin-content restrictions
  // that are currently in force.
  return 'AUTO';
}

/** Legacy `storedRobots` → a following preference (explicit nofollow is preserved). */
export function legacyFollowingPreference(s: SeoSubject): FollowingPreference {
  if (s.storedRobots !== undefined && !parseRobotsDirective(s.storedRobots).follow) return 'NOFOLLOW';
  return 'AUTO';
}

/**
 * SEO-INT-02 — the indexing preference a STORED ROW means, reading its legacy
 * mirror defensively.
 *
 * `indexPolicy` is authoritative and every write keeps `noindex` in step with
 * it, but the two are separate columns, so a row could in principle be seen
 * with `noindex = true` and `indexPolicy = AUTO` — a backfill that did not
 * reach it, a direct SQL write, or a fixture. Letting AUTO win there would
 * silently FORCE-INDEX a page an editor had withheld, which is the one failure
 * mode Safeguard 2 exists to prevent. So a legacy `noindex` is honoured
 * whenever no explicit preference contradicts it, and the resolution stays
 * restrictive in the direction that cannot cause harm.
 */
export function storedIndexingPreference(
  row: { noindex?: boolean | null; indexPolicy?: IndexingPreference | null } | null | undefined,
): IndexingPreference {
  const pref = row?.indexPolicy ?? 'AUTO';
  if (pref === 'AUTO' && row?.noindex) return 'NOINDEX';
  return pref;
}

/** Companion of `storedIndexingPreference`; the following column has no legacy mirror. */
export function storedFollowingPreference(
  row: { followPolicy?: FollowingPreference | null } | null | undefined,
): FollowingPreference {
  return row?.followPolicy ?? 'AUTO';
}

function mandatoryProtectionOf(s: UnifiedPolicySubject): MandatoryProtection | null {
  if (s.protection) return s.protection;
  if (!s.published) return 'unpublished';
  return null;
}

/**
 * THE resolver. Returns the stored preferences, the effective robots, which
 * level decided, why, whether promotion is available, and sitemap eligibility.
 */
export function resolveSeoPolicy(s: UnifiedPolicySubject, siteUrl: string): ResolvedSeoPolicy {
  /*
    AUTO means "no explicit owner preference", so it falls through to the LEGACY
    fields rather than overriding them.

    That distinction is load-bearing. An article row written before this mission
    has `indexPolicy = AUTO` until the backfill reaches it, while its
    `robots = "noindex, follow"` directive is the decision actually in force.
    Reading the enum alone would have FORCE-INDEXED exactly those pages. So an
    explicit INDEX or NOINDEX wins, and AUTO defers to whatever the legacy
    `editorNoindex` / `storedRobots` fields say — which is `AUTO` again when
    they say nothing.
  */
  const indexingPreference = (s.indexing ?? 'AUTO') === 'AUTO'
    ? legacyIndexingPreference(s)
    : (s.indexing as IndexingPreference);
  const followingPreference = (s.following ?? 'AUTO') === 'AUTO'
    ? legacyFollowingPreference(s)
    : (s.following as FollowingPreference);
  const promotable = s.overridable !== false;
  const protection = mandatoryProtectionOf(s);
  const contentEligible = s.contentEligible !== false;
  const typeDefaultIndex = s.typeDefaultIndex !== false;

  let index: boolean;
  let source: PolicySource;
  let reasonCode: PolicyReasonCode;

  if (protection) {
    // LEVEL 1 — never overridable.
    index = false;
    source = 'mandatory-protection';
    reasonCode = PROTECTION_REASON[protection];
  } else if (indexingPreference === 'NOINDEX') {
    // LEVEL 2a — a restriction always applies.
    index = false;
    source = 'owner-preference';
    reasonCode = 'owner-noindex';
  } else if (indexingPreference === 'INDEX' && promotable) {
    // LEVEL 2b — promotion, which may lift an editorial thin-content rule.
    index = true;
    source = 'owner-preference';
    reasonCode = 'owner-index';
  } else if (!contentEligible) {
    // LEVEL 3 — the type's own automatic eligibility.
    index = false;
    source = 'automatic-eligibility';
    reasonCode = 'auto-thin-content';
  } else if (!typeDefaultIndex) {
    // LEVEL 4 — the page type's global default.
    index = false;
    source = 'page-type-default';
    reasonCode = 'type-default-noindex';
  } else if (s.contentEligible !== undefined) {
    index = true;
    source = 'automatic-eligibility';
    reasonCode = 'auto-eligible';
  } else {
    index = true;
    source = 'page-type-default';
    reasonCode = 'type-default-index';
  }

  /*
    FOLLOWING, resolved independently. AUTO takes the default that matches the
    page's situation: a soft-404 or empty placeholder is nofollow, an indexable
    page is follow, and a withheld-but-real page keeps follow unless its own
    content rule says the links are not real either.
  */
  const autoFollow = protection
    ? (s.protectionKeepsFollow ?? !PROTECTION_BLOCKS_FOLLOW.has(protection))
    : index
      ? true
      : contentEligible || s.contentEligibleKeepsFollow === true;
  const follow = followingPreference === 'NOFOLLOW'
    ? false
    : followingPreference === 'FOLLOW' && promotable && !protection
      ? true
      : autoFollow;

  const robots: RobotsPolicy = { index, follow };
  const exclusion = sitemapExclusionFor(s, siteUrl, { index, protection, indexingPreference });

  return {
    indexingPreference,
    followingPreference,
    robots,
    source,
    reasonCode,
    explanation: explainPolicy({ index, follow, source, reasonCode, protection, indexingPreference, followingPreference, promotable }),
    overrideAvailable: promotable && !protection,
    mandatoryProtection: protection,
    sitemapEligible: exclusion === null,
    sitemapExclusionReason: exclusion,
  };
}

function explainPolicy(a: {
  index: boolean; follow: boolean;
  source: PolicySource; reasonCode: PolicyReasonCode;
  protection: MandatoryProtection | null;
  indexingPreference: IndexingPreference;
  followingPreference: FollowingPreference;
  promotable: boolean;
}): string {
  const directive = `${a.index ? 'index' : 'noindex'}, ${a.follow ? 'follow' : 'nofollow'}`;
  let why: string;
  if (a.protection) {
    why = `This page is ${PROTECTION_TEXT[a.protection]}.`;
  } else if (a.reasonCode === 'owner-noindex') {
    why = 'An owner set this page to NOINDEX, so it is withheld from search.';
  } else if (a.reasonCode === 'owner-index') {
    why = 'An owner set this page to INDEX, which overrides the automatic thin-content restriction.';
  } else if (a.reasonCode === 'auto-thin-content') {
    why = 'Automatic eligibility withholds this page: it does not yet meet the minimum published content for its page type.';
  } else if (a.reasonCode === 'auto-eligible') {
    why = 'Automatic eligibility allows this page: it meets the published-content rule for its page type.';
  } else if (a.reasonCode === 'type-default-noindex') {
    why = 'This page type is not indexed by default.';
  } else {
    why = 'This page type is indexed by default and nothing restricts this page.';
  }
  const followNote = a.followingPreference === 'NOFOLLOW'
    ? ' Link following is set to NOFOLLOW.'
    : a.followingPreference === 'FOLLOW'
      ? (a.promotable ? ' Link following is set to FOLLOW.' : ' A FOLLOW preference is stored but promotion is unavailable for this page type.')
      : '';
  const promoteNote = !a.protection || a.indexingPreference !== 'INDEX'
    ? ''
    : ' The stored INDEX preference cannot take effect while that restriction is in force.';
  return `${why}${promoteNote}${followNote} Effective robots: ${directive}.`;
}

export type SitemapExclusionReason =
  | 'unpublished'
  | 'protected'
  | 'content-noindex'
  | 'stored-robots-noindex'
  | 'editor-noindex'
  | 'owner-noindex'
  | 'canonical-away'
  | 'type-not-in-sitemap';

export function isPublished(s: SeoSubject): boolean {
  return s.published;
}

/**
 * The robots policy the page renders (most restrictive of all applicable sources).
 *
 * SEO-INT-02: delegates to the one resolver. `published` is forced true here
 * because this function has always answered "what directives does this page
 * emit", separately from `isIndexable`'s publication check — callers such as
 * lib/seo-intel/analyzers.ts rely on that split.
 */
export function effectiveRobots(s: UnifiedPolicySubject): RobotsPolicy {
  return resolveSeoPolicy(s, '').robots;
}

/**
 * Comparison key for a URL: lower-cased host (no "www."), collapsed slashes, trailing
 * slash, no query/hash. Batch S5: delegates to the single normalizer (./canonical).
 */
export function canonicalKey(url: string, siteUrl: string): string | null {
  return canonicalUrlKey(url, siteUrl);
}

/** True when the effective canonical is absent or points at the page's own URL. */
export function isCanonicalSelf(s: Pick<SeoSubject, 'path' | 'canonical'>, siteUrl: string): boolean {
  if (!s.canonical || !s.canonical.trim()) return true;
  const self = canonicalKey(`${siteUrl.replace(/\/+$/, '')}${s.path}`, siteUrl);
  const target = canonicalKey(s.canonical.trim(), siteUrl);
  return !!self && self === target;
}

/**
 * Shared by the resolver and `sitemapExclusionReason`.
 *
 * The LEGACY REASON ORDER IS PRESERVED EXACTLY (content → stored robots →
 * editor → canonical → type) so the reasons reported for existing rows do not
 * change; `protected` and `owner-noindex` are additions for the cases that had
 * no reason before. Canonical eligibility stays independently enforced: a page
 * that canonicalises elsewhere is excluded even when an owner set INDEX.
 */
function sitemapExclusionFor(
  s: UnifiedPolicySubject,
  siteUrl: string,
  resolved: { index: boolean; protection: MandatoryProtection | null; indexingPreference: IndexingPreference },
): SitemapExclusionReason | null {
  if (!isPublished(s)) return 'unpublished';
  if (!resolved.index) {
    if (resolved.protection) return 'protected';
    if (s.contentEligible === false) return 'content-noindex';
    if (s.storedRobots !== undefined && !parseRobotsDirective(s.storedRobots).index) return 'stored-robots-noindex';
    if (s.editorNoindex) return 'editor-noindex';
    if (resolved.indexingPreference === 'NOINDEX') return 'owner-noindex';
    return 'content-noindex';
  }
  if (!isCanonicalSelf(s, siteUrl)) return 'canonical-away';
  if (s.sitemapType === false) return 'type-not-in-sitemap';
  return null;
}

export function isIndexable(s: UnifiedPolicySubject): boolean {
  return isPublished(s) && effectiveRobots(s).index;
}

/** First reason a subject is excluded from the sitemap, or null when it is included. */
export function sitemapExclusionReason(s: UnifiedPolicySubject, siteUrl: string): SitemapExclusionReason | null {
  return resolveSeoPolicy(s, siteUrl).sitemapExclusionReason;
}

export function isInSitemap(s: UnifiedPolicySubject, siteUrl: string): boolean {
  return sitemapExclusionReason(s, siteUrl) === null;
}

/** Newest of the given timestamps, or undefined when none is known (never "now"). */
export function newestDate(...dates: ReadonlyArray<Date | null | undefined>): Date | undefined {
  let best: Date | undefined;
  for (const d of dates) if (d && !Number.isNaN(d.getTime()) && (!best || d > best)) best = d;
  return best;
}

// Kept so existing importers of these constants through ./policy keep working.
export { combineRobots, INDEX_FOLLOW, EDITOR_NOINDEX, LEGACY_NOINDEX };
