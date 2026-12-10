/**
 * SEO-INT-06 — Issue Center domain model.
 *
 * PURE MODULE. No Prisma, no `server-only`, no network: it is imported by the
 * service, by the client view (for labels) and by tests. Everything here is a
 * deterministic projection of data that already exists — a rule code, a
 * finding's stored columns, an entity type — onto the three things an editor
 * needs before touching anything:
 *
 *   1. WHAT CAUSED IT          (`rootCause`)
 *   2. WHAT IT COSTS           (`impact`)
 *   3. WHO MAY FIX IT, AND HOW (`fix` + `actions`)
 *
 * Nothing in this file invents a measurement. `impact` describes the mechanism
 * (a noindex page cannot rank), never a traffic number, because no traffic data
 * is connected. `rootCause` names the field or relationship the engine actually
 * read.
 */

import type { Category, Severity } from './types';

/* ------------------------------------------------------------------ *
 * Resolution states (Task 05)
 * ------------------------------------------------------------------ */

/**
 * The six states the UI must distinguish. These are a PROJECTION of the
 * existing `SeoFindingStatus` enum plus the resolution mode recorded in
 * `SeoFinding.detail`; no enum value and no column was added.
 *
 * The split that matters: `SeoFindingStatus.RESOLVED` means two completely
 * different things depending on who wrote it. The engine writing it means "I
 * re-ran the rule against current data and it no longer fires" — a verified
 * technical resolution. A human writing it means "I believe I dealt with this"
 * — a claim the engine has not checked. Showing both as "Resolved" let an
 * unverified claim read as proof, which is exactly what Task 05 forbids.
 */
export const ISSUE_STATES = [
  'OPEN', 'IN_PROGRESS', 'REOPENED', 'MANUALLY_RESOLVED', 'VERIFIED_RESOLVED', 'DISMISSED',
] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export const ISSUE_STATE_LABELS: Record<IssueState, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  REOPENED: 'Reopened',
  MANUALLY_RESOLVED: 'Manually resolved',
  VERIFIED_RESOLVED: 'Verified resolved',
  DISMISSED: 'Dismissed',
};

/** One line stating exactly how much confidence each state carries. */
export const ISSUE_STATE_MEANING: Record<IssueState, string> = {
  OPEN: 'Detected by the engine and not yet acted on.',
  IN_PROGRESS: 'Someone has taken it on. The engine still detects it.',
  REOPENED: 'Was resolved, then detected again by a later run.',
  MANUALLY_RESOLVED: 'A person recorded this as handled. NOT verified by the engine — a recheck may reopen it.',
  VERIFIED_RESOLVED: 'The engine re-ran this rule against current data and it no longer fires.',
  DISMISSED: 'Accepted as-is by decision. The engine stops reporting it but keeps the record.',
};

/** States an editor still has work to do in. */
export const ACTIVE_ISSUE_STATES: readonly IssueState[] = ['OPEN', 'IN_PROGRESS', 'REOPENED'];

/** How the resolution of a `RESOLVED` row was arrived at. */
export type ResolutionMode = 'MANUAL' | 'VERIFIED';

export interface ResolutionRecord {
  mode: ResolutionMode;
  at: string;
  by?: string | null;
  /** The engine version that verified it (VERIFIED only). */
  engineVersion?: string;
}

export type HistoryEvent =
  | 'detected' | 'reopened' | 'in-progress' | 'manually-resolved'
  | 'verified-resolved' | 'dismissed' | 'rechecked' | 'direct-fix-applied';

export interface HistoryEntry {
  at: string;
  event: HistoryEvent;
  by?: string | null;
  note?: string | null;
}

export const HISTORY_EVENT_LABELS: Record<HistoryEvent, string> = {
  'detected': 'Detected',
  'reopened': 'Reopened',
  'in-progress': 'Marked in progress',
  'manually-resolved': 'Marked resolved (manual)',
  'verified-resolved': 'Verified resolved by the engine',
  'dismissed': 'Dismissed',
  'rechecked': 'Targeted recheck',
  'direct-fix-applied': 'Direct fix applied',
};

/** Reserved keys inside `SeoFinding.detail` that an audit run must NOT overwrite. */
export const RESERVED_DETAIL_KEYS = ['resolution', 'history'] as const;

/** Bound on stored history so the JSON column cannot grow without limit. */
export const MAX_HISTORY_ENTRIES = 24;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function readResolution(detail: unknown): ResolutionRecord | null {
  if (!isRecord(detail)) return null;
  const r = detail.resolution;
  if (!isRecord(r)) return null;
  const mode = r.mode;
  if (mode !== 'MANUAL' && mode !== 'VERIFIED') return null;
  return {
    mode,
    at: typeof r.at === 'string' ? r.at : '',
    by: typeof r.by === 'string' ? r.by : null,
    ...(typeof r.engineVersion === 'string' ? { engineVersion: r.engineVersion } : {}),
  };
}

export function readHistory(detail: unknown): HistoryEntry[] {
  if (!isRecord(detail) || !Array.isArray(detail.history)) return [];
  return detail.history.flatMap((raw) => {
    if (!isRecord(raw) || typeof raw.at !== 'string') return [];
    const event = raw.event;
    if (typeof event !== 'string' || !Object.hasOwn(HISTORY_EVENT_LABELS, event)) return [];
    return [{
      at: raw.at,
      event: event as HistoryEvent,
      by: typeof raw.by === 'string' ? raw.by : null,
      note: typeof raw.note === 'string' ? raw.note : null,
    }];
  });
}

/**
 * Carry the reserved keys of an existing `detail` forward onto the detail a new
 * audit run produced, optionally appending one history entry.
 *
 * An audit run replaces `detail` with the analyzer's fresh evidence, which is
 * right — the evidence must describe current data. But the resolution record
 * and the history are not evidence; they are the finding's provenance, and
 * losing them on every run would make "Verified resolved" indistinguishable
 * from "Manually resolved" the moment the next audit touched the row.
 */
export function mergeFindingDetail(
  existingDetail: unknown,
  nextDetail: unknown,
  options: { append?: HistoryEntry | null; resolution?: ResolutionRecord | null | 'clear' } = {},
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = isRecord(nextDetail) ? { ...nextDetail } : {};
  for (const key of RESERVED_DETAIL_KEYS) delete next[key];

  const resolution = options.resolution === 'clear'
    ? null
    : options.resolution ?? readResolution(existingDetail);
  if (resolution) next.resolution = { ...resolution };

  const history = readHistory(existingDetail);
  if (options.append) history.push(options.append);
  if (history.length) next.history = history.slice(-MAX_HISTORY_ENTRIES);

  return Object.keys(next).length ? next : undefined;
}

/** Project the stored status + resolution mode onto the six-state model. */
export function issueState(finding: { status: string; detail?: unknown; resolutionNote?: string | null }): IssueState {
  switch (finding.status) {
    case 'IN_PROGRESS': return 'IN_PROGRESS';
    case 'REOPENED': return 'REOPENED';
    case 'IGNORED': return 'DISMISSED';
    case 'RESOLVED': {
      const recorded = readResolution(finding.detail);
      if (recorded) return recorded.mode === 'VERIFIED' ? 'VERIFIED_RESOLVED' : 'MANUALLY_RESOLVED';
      /**
       * Rows written before SEO-INT-06 have no resolution record. The engine's
       * own auto-resolution has always stamped a fixed note, so it is
       * recognisable; anything else is treated as a HUMAN claim, which is the
       * cautious reading — it never upgrades an unverified row to "verified".
       */
      return finding.resolutionNote?.startsWith('Auto-resolved') ? 'VERIFIED_RESOLVED' : 'MANUALLY_RESOLVED';
    }
    default: return 'OPEN';
  }
}

/** The `SeoFindingStatus` values that back each projected state (for querying). */
export const STATE_TO_STATUSES: Record<IssueState, readonly string[]> = {
  OPEN: ['OPEN'],
  IN_PROGRESS: ['IN_PROGRESS'],
  REOPENED: ['REOPENED'],
  MANUALLY_RESOLVED: ['RESOLVED'],
  VERIFIED_RESOLVED: ['RESOLVED'],
  DISMISSED: ['IGNORED'],
};

/* ------------------------------------------------------------------ *
 * Fix classification (Task 03)
 * ------------------------------------------------------------------ */

/**
 * DIRECT  — the correct change is deterministic, reversible and lives in one
 *           already-audited mutation service. Still gated behind preview +
 *           explicit confirmation + server-side authorization (Task 04).
 * GUIDED  — the system knows exactly WHERE the fix goes and opens that editor
 *           on that field, but a human decides WHAT to write. Anything that
 *           would mean composing editorial text, choosing a canonical, naming
 *           a source or picking an association is here, by design.
 * MANUAL  — no single mechanical change is correct. The Issue Center shows the
 *           conflicting entities and the evidence, and stops there.
 */
export type FixClass = 'DIRECT' | 'GUIDED' | 'MANUAL';

export const FIX_CLASS_LABELS: Record<FixClass, string> = {
  DIRECT: 'Direct fix',
  GUIDED: 'Guided fix',
  MANUAL: 'Manual review',
};

export const FIX_CLASS_MEANING: Record<FixClass, string> = {
  DIRECT: 'A deterministic change this screen can apply after you confirm a before/after preview.',
  GUIDED: 'This screen opens the right editor on the right field. You decide what to write.',
  MANUAL: 'No mechanical fix is correct here. Inspect the evidence and the conflicting entities.',
};

/* ------------------------------------------------------------------ *
 * Contextual actions (Task 03)
 * ------------------------------------------------------------------ */

export type ActionKind =
  | 'DIRECT_FIX_INDEXING'
  | 'EDIT_ARTICLE'
  | 'EDIT_INDEXING_POLICY'
  | 'MANAGE_SOURCES'
  | 'EDIT_RODEO_ASSOCIATIONS'
  | 'REVIEW_INTERNAL_LINKS'
  | 'MANAGE_EDITION_COVERAGE'
  | 'MANAGE_REDIRECTS'
  | 'MANAGE_MEDIA'
  | 'INSPECT_CONFLICTING_ENTITIES'
  | 'INSPECT_URL'
  | 'VERIFY_PROVIDER_SITEMAP'
  | 'VIEW_PUBLIC_PAGE';

export const ACTION_LABELS: Record<ActionKind, string> = {
  DIRECT_FIX_INDEXING: 'Fix indexing policy',
  EDIT_ARTICLE: 'Edit Article',
  EDIT_INDEXING_POLICY: 'Edit Indexing Policy',
  MANAGE_SOURCES: 'Manage Sources',
  EDIT_RODEO_ASSOCIATIONS: 'Edit Rodeo Associations',
  REVIEW_INTERNAL_LINKS: 'Review Internal Links',
  MANAGE_EDITION_COVERAGE: 'Manage Edition Coverage',
  MANAGE_REDIRECTS: 'Manage Redirects',
  MANAGE_MEDIA: 'Open Media Library',
  INSPECT_CONFLICTING_ENTITIES: 'Inspect Conflicting Entities',
  INSPECT_URL: 'Inspect URL',
  VERIFY_PROVIDER_SITEMAP: 'Synchronize Sitemap Evidence',
  VIEW_PUBLIC_PAGE: 'View Public Page',
};

/**
 * The editor field each rule is actionable at. These are the EXISTING editor
 * anchors (`utils/seoValidator.ts` FIELD_META and the `id="editor-…"` wrappers
 * in AdminArticleEditorShell), so a guided action lands on a real field rather
 * than the top of a long form.
 */
export const RULE_EDITOR_ANCHOR: Record<string, string> = {
  ART_NO_HEADLINE: 'field-01-headline',
  ART_NO_SEO_TITLE: 'field-05-seotitle',
  ART_TITLE_LEN: 'field-05-seotitle',
  ART_DUP_SEO_TITLE: 'field-05-seotitle',
  ART_NO_META_DESC: 'field-06-metadesc',
  ART_META_DESC_LEN: 'field-06-metadesc',
  ART_DUP_META_DESC: 'field-06-metadesc',
  ART_NO_EXCERPT: 'field-03-excerpt',
  ART_NO_CATEGORY: 'editor-primary-section',
  ART_EMPTY_BODY: 'field-04-body',
  ART_THIN_BODY: 'field-04-body',
  ART_HEADING_HIERARCHY: 'field-04-body',
  ART_DUP_HEADINGS: 'field-04-body',
  ART_FUTURE_PUBDATE: 'editor-workflow-state',
  ART_NO_FEATURED_IMAGE: 'editor-rights-status',
  ED_NO_SOURCES: 'editor-sources',
  ED_NO_RODEO_ENTITY: 'editor-relationships',
  ED_STALE_EDITION: 'editor-relationships',
  RODEO_ARTICLE_EDITION_MISMATCH: 'editor-relationships',
  SD_ARTICLE_NO_HEADLINE: 'field-01-headline',
  SD_ARTICLE_NO_DATE: 'editor-workflow-state',
  SD_ARTICLE_NO_IMAGE: 'editor-rights-status',
  IMG_NO_ALT: 'field-08-imagealt',
  IMG_GENERIC_SEO_TITLE: 'field-07-imageseotitle',
  IMG_BROKEN_REF: 'editor-rights-status',
  IMG_PRIVATE_ON_PUBLISHED: 'editor-rights-status',
  IMG_RIGHTS_UNCONFIRMED: 'editor-rights-status',
  LINK_BROKEN: 'field-04-body',
  LINK_TO_UNPUBLISHED: 'field-04-body',
  LINK_REDIRECTED: 'field-04-body',
  LINK_ANCHOR_EMPTY: 'field-04-body',
  LINK_ANCHOR_NONDESCRIPTIVE: 'field-04-body',
  LINK_EXTERNAL_NOT_VERIFIED: 'field-04-body',
  LINK_INVENTORY: 'field-04-body',
  LINK_OPPORTUNITY: 'field-04-body',
  LINK_ORPHAN: 'editor-relationships',
  LINK_WEAK_CONTEXTUAL: 'field-04-body',
  LINK_REDIRECT_CHAIN: 'field-04-body',
  LINK_CANONICAL_CONFLICT: 'field-04-body',
  LINK_TO_PROTECTED: 'field-04-body',
  LINK_REPEATED_CONTEXTUAL: 'field-04-body',
};

/* ------------------------------------------------------------------ *
 * The playbook: cause, impact, fix class, actions — per rule
 * ------------------------------------------------------------------ */

export interface Playbook {
  /** What the engine actually read to conclude this. Never a guess. */
  rootCause: string;
  /** The mechanism by which this costs search performance. No invented metrics. */
  impact: string;
  fix: FixClass;
  /** Candidate actions, in the order they should be offered. Permission-filtered later. */
  actions: readonly ActionKind[];
}

const ARTICLE_EDIT: readonly ActionKind[] = ['EDIT_ARTICLE', 'INSPECT_URL', 'VIEW_PUBLIC_PAGE'];

export const ISSUE_PLAYBOOK: Record<string, Playbook> = {
  /* ---- Article metadata ---- */
  ART_NO_HEADLINE: { rootCause: 'The article record has no title.', impact: 'The page has no H1 and no schema headline, so search engines have nothing to match a query against.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_NO_SEO_TITLE: { rootCause: 'ArticleSeo.seoTitle is empty, so rendering falls back to the editorial headline.', impact: 'The result title is the headline, which is written for readers on the page rather than for a search result.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_NO_META_DESC: { rootCause: 'ArticleSeo.metaDescription is empty.', impact: 'The search snippet is machine-chosen from the body instead of written for the query.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_TITLE_LEN: { rootCause: 'The stored SEO title length is outside the configured guidance range (Settings, Editorial thresholds).', impact: 'Internal editorial guidance only. Length is not a Google indexing rule; an over-long title may be rewritten in the result.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_META_DESC_LEN: { rootCause: 'The stored meta description length is outside the configured guidance range (Settings, Editorial thresholds).', impact: 'Internal editorial guidance only. An over-long description may be truncated in the result.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_DUP_SEO_TITLE: { rootCause: 'Two or more articles store the identical SEO title.', impact: 'Identical titles make the pages compete with each other for the same query and read as near-duplicates.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  ART_DUP_META_DESC: { rootCause: 'Two or more articles store the identical meta description.', impact: 'Identical snippets give a searcher no reason to choose one result over the other.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  ART_NO_EXCERPT: { rootCause: 'The article has no excerpt, which feeds cards, previews and the description fallback.', impact: 'Listings and social previews fall back to truncated body text.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_NO_CATEGORY: { rootCause: 'The article has no primary category, so it is absent from its section archive and breadcrumb.', impact: 'The page loses the internal links an archive would give it and has no topical parent.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_EMPTY_BODY: { rootCause: 'No block carries editorial text: paragraphs, headings, lists, quotes, callouts, tables, FAQs and footnotes are all empty. Media, embeds and CTA blocks are not counted as editorial text.', impact: 'A page with no readable text cannot be indexed usefully, whatever its metadata says.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_THIN_BODY: { rootCause: 'The body carries editorial text but fewer words than the configured guidance minimum (Settings, Editorial thresholds).', impact: 'Guidance only. Short editorial pieces are legitimate; this is a prompt to check the piece is as complete as intended, NOT a confirmed indexing failure.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_HEADING_HIERARCHY: { rootCause: 'A body long enough to want sections has no heading blocks.', impact: 'Without headings there are no section anchors for a long read, and no structure to summarise.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_DUP_HEADINGS: { rootCause: 'Two heading blocks carry identical text.', impact: 'Repeated headings make a page outline ambiguous for readers and for section links.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_FUTURE_PUBDATE: { rootCause: 'The article is PUBLISHED and its publishedAt is in the future.', impact: 'A future date is shown to readers and emitted in schema, and sorts the piece ahead of newer work.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  ART_NO_FEATURED_IMAGE: { rootCause: 'A published article has no hero image.', impact: 'Cards, social previews and Article schema have no image.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'MANAGE_MEDIA', 'INSPECT_URL'] },

  /* ---- Editorial ---- */
  ED_NO_SOURCES: { rootCause: 'The article has no attached Source references. The engine counts records in the Sources panel; it cannot read attribution written into prose.', impact: 'Factual claims carry no machine-readable provenance. Whether this piece needs sources is an editorial judgement about its claims, not a universal requirement.', fix: 'GUIDED', actions: ['MANAGE_SOURCES', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  ED_NO_RODEO_ENTITY: { rootCause: 'The article links to no discipline, hub, event or edition.', impact: 'The piece is missing from every rodeo entity archive it would otherwise be listed in, losing those inbound internal links.', fix: 'GUIDED', actions: ['EDIT_RODEO_ASSOCIATIONS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  ED_STALE_EDITION: { rootCause: 'The article references an edition whose year is earlier than the current year.', impact: 'A past-year reference may be correct for retrospective coverage. Verify before changing anything.', fix: 'MANUAL', actions: ['EDIT_RODEO_ASSOCIATIONS', 'INSPECT_URL'] },

  /* ---- Technical ---- */
  TECH_NO_CANONICAL: { rootCause: 'A published article has no stored canonical URL; the page renders its own URL as canonical.', impact: 'The rendered canonical is correct, but nothing is recorded, so a future duplicate has no stated preference to point at.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'INSPECT_URL', 'VIEW_PUBLIC_PAGE'] },
  TECH_CANONICAL_MISMATCH: { rootCause: 'The stored canonical URL and the page own canonical route disagree. The evidence states which of the two the page renders.', impact: 'A canonical pointing away withdraws this URL from search in favour of the target; an ignored canonical means the stored value is doing nothing.', fix: 'MANUAL', actions: ['EDIT_ARTICLE', 'INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  TECH_PUBLISHED_NOINDEX: { rootCause: 'The route renders noindex although no mandatory protection and no owner NOINDEX preference asks for it: the restriction comes from a page-type default or from automatic eligibility.', impact: 'The page is withheld from search entirely, so no metadata, link or content work on it can have any effect.', fix: 'DIRECT', actions: ['DIRECT_FIX_INDEXING', 'EDIT_INDEXING_POLICY', 'INSPECT_URL', 'VIEW_PUBLIC_PAGE'] },
  TECH_SITEMAP_EXCLUDED: { rootCause: 'The sitemap and the page policy disagree about this URL, or two entities resolve to one sitemap URL. The evidence names the expected and the actual state.', impact: 'A missing URL is slower to be discovered; a listed-but-excluded URL sends a crawler to a page that tells it not to index.', fix: 'GUIDED', actions: ['EDIT_INDEXING_POLICY', 'INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  TECH_REDIRECT_LOOP: { rootCause: 'A redirect target is itself a redirect source.', impact: 'Each extra hop loses link signal, and a true loop is an error page.', fix: 'GUIDED', actions: ['MANAGE_REDIRECTS', 'INSPECT_URL'] },
  TECH_REDIRECT_TARGET_UNKNOWN: { rootCause: 'A redirect points at a path that resolves to no public route or published article.', impact: 'The redirect delivers a 404, so any link equity reaching it is lost.', fix: 'GUIDED', actions: ['MANAGE_REDIRECTS', 'INSPECT_URL'] },
  EXT_CANONICAL: { rootCause: 'Fresh URL Inspection evidence says the search engine selected a canonical different from the inspected URL and its declared canonical.', impact: 'The inspected URL may consolidate search signals into a different URL. This is provider evidence for one inspected URL, not a complete indexing report.', fix: 'MANUAL', actions: ['INSPECT_URL', 'EDIT_INDEXING_POLICY', 'VIEW_PUBLIC_PAGE'] },
  EXT_CRAWL_FAILURE: { rootCause: 'The provider returned a failed or blocked page-fetch state for this inspected URL.', impact: 'The provider could not retrieve the page at inspection time, so it cannot refresh that URL in its index.', fix: 'GUIDED', actions: ['INSPECT_URL', 'VIEW_PUBLIC_PAGE'] },
  EXT_INDEXING_MISMATCH: { rootCause: 'The website currently permits indexing, but fresh provider evidence reports the inspected URL as not indexed.', impact: 'The website setting is permissive; the external result may reflect crawl, canonical, quality or processing conditions. It must not overwrite owner policy.', fix: 'MANUAL', actions: ['INSPECT_URL', 'VIEW_PUBLIC_PAGE', 'EDIT_INDEXING_POLICY'] },
  EXT_SITEMAP_PROCESSING: { rootCause: 'The selected provider returned a fetch or processing error for this exact sitemap and property.', impact: 'The provider may not be consuming current sitemap entries. Discovery and submitted counts are not indexing confirmation.', fix: 'GUIDED', actions: ['VERIFY_PROVIDER_SITEMAP', 'VIEW_PUBLIC_PAGE'] },

  /* ---- Structured data ---- */
  SD_ARTICLE_NO_HEADLINE: { rootCause: 'The article has no title, so the generated Article JSON-LD would carry no headline.', impact: 'Article structured data without a headline is invalid and will not produce a rich result.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  SD_ARTICLE_NO_DATE: { rootCause: 'The article has no publication date for Article JSON-LD datePublished.', impact: 'News and article results rely on a publication date; without one freshness cannot be established.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  SD_ARTICLE_NO_IMAGE: { rootCause: 'The article has no hero image for Article JSON-LD image.', impact: 'Image-bearing rich results are unavailable for this page.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'MANAGE_MEDIA', 'INSPECT_URL'] },
  SD_CANONICAL_MISMATCH: { rootCause: 'A same-site canonical points elsewhere, so the JSON-LD URL (always this page own URL) and the rendered canonical disagree.', impact: 'Structured data and the canonical tag claim different preferred URLs for the same content.', fix: 'MANUAL', actions: ['EDIT_ARTICLE', 'INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },

  /* ---- Internal links ---- */
  LINK_BROKEN: { rootCause: 'A link in the body resolves to no public route, or its scheme is one the renderer refuses.', impact: 'Readers reach a 404 and crawl budget is spent on a dead end.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  LINK_TO_UNPUBLISHED: { rootCause: 'A body link targets an article that is not published, so the route 404s for readers.', impact: 'The link is dead for everyone outside the CMS.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  LINK_REDIRECTED: { rootCause: 'A body link targets a known redirect source rather than its destination.', impact: 'An avoidable hop. The link still works.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'MANAGE_REDIRECTS', 'EDIT_ARTICLE'] },
  LINK_ORPHAN: { rootCause: 'No other article links to this one and it has no related-article relationship. Section and taxonomy archives are not counted as editorial inbound links.', impact: 'The page depends on archives and the sitemap for discovery, and receives no editorial link signal.', fix: 'GUIDED', actions: ['EDIT_RODEO_ASSOCIATIONS', 'REVIEW_INTERNAL_LINKS', 'INSPECT_URL'] },
  LINK_INVENTORY: { rootCause: 'Informational count of the links in the body, split by role.', impact: 'None. No link count is required for publication and none is enforced.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'INSPECT_URL'] },
  LINK_EXTERNAL_NOT_VERIFIED: { rootCause: 'An external destination was found in the body. The audit makes no network requests, so it was not fetched.', impact: 'Unknown: this records a limit of the audit, not a defect. Open the link to confirm it resolves.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },
  LINK_ANCHOR_EMPTY: { rootCause: 'A rendered link in the body has no readable anchor text.', impact: 'Nothing describes the destination to a reader using assistive technology or to a crawler.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },
  LINK_ANCHOR_NONDESCRIPTIVE: { rootCause: 'A link anchor text is a context-free phrase such as "click here".', impact: 'The anchor passes no topical signal about its destination.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },
  LINK_OPPORTUNITY: { rootCause: 'Two published articles share a discipline, event or category and are not linked.', impact: 'A possible internal link, offered for editorial judgement. Nothing is wrong with the page.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },
  LINK_WEAK_CONTEXTUAL: { rootCause: 'The page is reachable — a section listing, navigation or a global block links to it — but no editorial prose links to it.', impact: 'Discovery is fine. The page receives no topical link signal from the body of any article.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  LINK_REDIRECT_CHAIN: { rootCause: 'A body link targets a redirect source whose destination is itself a redirect, or the hops form a loop.', impact: 'Every extra hop loses link signal, and a loop is an error page for the reader.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'MANAGE_REDIRECTS', 'EDIT_ARTICLE'] },
  LINK_CANONICAL_CONFLICT: { rootCause: 'A body link targets a page that renders but whose canonical URL points at a different page.', impact: 'The link feeds a URL the site does not want indexed. The page itself still works.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  LINK_TO_PROTECTED: { rootCause: 'A body link targets a route behind sign-in, or an admin or API route, which is never a public destination.', impact: 'A reader who is not signed in cannot follow the link, and a crawler cannot reach it.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  LINK_REPEATED_CONTEXTUAL: { rootCause: 'The body links to one destination more times than the guidance limit.', impact: 'Repetition dilutes the anchor signal and reads as padding. No count is enforced.', fix: 'MANUAL', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },

  /* ---- Rodeo entities ---- */
  RODEO_DUP_SLUG: { rootCause: 'Two entities in the SAME routing namespace resolve to one public URL. Entities in different namespaces, and editions sharing a year slug under different parent events, are not conflicts and are not reported.', impact: 'One URL can only render one entity, so the other is unreachable at its own address.', fix: 'MANUAL', actions: ['INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  RODEO_EVENT_NO_EDITION: { rootCause: 'A recurring event has no annual editions recorded.', impact: 'The event page has no editions to link to, so year-specific coverage has nowhere to attach.', fix: 'GUIDED', actions: ['MANAGE_EDITION_COVERAGE', 'INSPECT_URL'] },
  RODEO_ORPHAN_EDITION: { rootCause: 'An edition whose year is not in the future has no articles attached.', impact: 'The edition page lists nothing, so it is withheld from indexing as an empty archive. A future edition awaiting coverage is expected and is not reported.', fix: 'GUIDED', actions: ['MANAGE_EDITION_COVERAGE', 'INSPECT_URL'] },
  RODEO_ARTICLE_EDITION_MISMATCH: { rootCause: 'The article links an edition whose parent event is not among the article linked events.', impact: 'The piece appears under an edition without its event, so entity archives disagree about what it covers.', fix: 'GUIDED', actions: ['EDIT_RODEO_ASSOCIATIONS', 'EDIT_ARTICLE', 'INSPECT_URL'] },
  RODEO_EDITION_NO_VENUE_DATE: { rootCause: 'An edition has neither a venue nor a year recorded.', impact: 'Event structured data and reader-facing details are incomplete. Never fabricate the missing values.', fix: 'GUIDED', actions: ['MANAGE_EDITION_COVERAGE', 'INSPECT_URL'] },

  /* ---- Images ---- */
  IMG_NO_ALT: { rootCause: 'Neither the article-level ALT nor the asset ALT is set, so the renderer is standing the headline in. An asset deliberately saved with an empty ALT is decorative and is not reported.', impact: 'The image carries no description for assistive technology or image search.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'MANAGE_MEDIA'] },
  IMG_GENERIC_SEO_TITLE: { rootCause: 'Neither the article nor the asset has an image SEO title.', impact: 'Image search has no title for the asset.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'MANAGE_MEDIA'] },
  IMG_BROKEN_REF: { rootCause: 'The hero image is a managed /api/media/ URL that resolves to no asset.', impact: 'The image 404s on a published page.', fix: 'GUIDED', actions: ['EDIT_ARTICLE', 'MANAGE_MEDIA'] },
  IMG_PRIVATE_ON_PUBLISHED: { rootCause: 'A published article hero asset is not PUBLIC.', impact: 'The image 404s for every reader.', fix: 'GUIDED', actions: ['MANAGE_MEDIA', 'EDIT_ARTICLE'] },
  IMG_RIGHTS_UNCONFIRMED: { rootCause: 'A published article uses a managed asset whose usage rights are unconfirmed.', impact: 'A rights decision a person must make. Nothing may confirm rights on anyone behalf.', fix: 'MANUAL', actions: ['MANAGE_MEDIA', 'EDIT_ARTICLE'] },
  IMG_NO_DIMENSIONS: { rootCause: 'The asset has no recorded width/height.', impact: 'Layout shift on load, and no dimensions for image structured data.', fix: 'GUIDED', actions: ['MANAGE_MEDIA'] },
};

/** Fallback for a rule with no explicit entry — never a placeholder, always honest. */
const CATEGORY_FALLBACK: Record<Category, Playbook> = {
  content: { rootCause: 'A stored article field did not satisfy this rule.', impact: 'Affects how the page is presented in search results.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  editorial: { rootCause: 'An editorial relationship or attribution this rule checks is absent.', impact: 'Affects provenance and the archives this piece appears in.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  technical: { rootCause: 'A route, canonical or sitemap state did not satisfy this rule.', impact: 'Affects whether and how the URL is crawled and indexed.', fix: 'GUIDED', actions: ['EDIT_INDEXING_POLICY', 'INSPECT_URL'] },
  structured_data: { rootCause: 'The structured data this page would emit is incomplete.', impact: 'Affects eligibility for rich results.', fix: 'GUIDED', actions: ARTICLE_EDIT },
  internal_link: { rootCause: 'A link in the article body did not satisfy this rule.', impact: 'Affects internal link signal and reader navigation.', fix: 'GUIDED', actions: ['REVIEW_INTERNAL_LINKS', 'EDIT_ARTICLE'] },
  rodeo_entity: { rootCause: 'A rodeo entity record did not satisfy this rule.', impact: 'Affects rodeo entity pages and the coverage attached to them.', fix: 'MANUAL', actions: ['INSPECT_CONFLICTING_ENTITIES', 'INSPECT_URL'] },
  image: { rootCause: 'A media asset or image field did not satisfy this rule.', impact: 'Affects accessibility and image search.', fix: 'GUIDED', actions: ['MANAGE_MEDIA', 'EDIT_ARTICLE'] },
};

export function playbookFor(ruleCode: string, category: string): Playbook {
  if (Object.hasOwn(ISSUE_PLAYBOOK, ruleCode)) return ISSUE_PLAYBOOK[ruleCode];
  return CATEGORY_FALLBACK[category as Category] ?? CATEGORY_FALLBACK.technical;
}

/* ------------------------------------------------------------------ *
 * Grouping + summary projections (Task 01)
 * ------------------------------------------------------------------ */

export const SEVERITY_ORDER: readonly Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

/** Rank used for "most severe first" ordering, including the legacy enum values. */
export const SEVERITY_RANK: Record<string, number> = {
  CRITICAL: 0, HIGH: 1, MEDIUM: 2, WARNING: 3, LOW: 4, NOTICE: 5, INFO: 6, PASSED: 7,
};

export interface SeverityBucket { severity: string; findings: number; resources: number }
export interface CategoryBucket { category: string; findings: number; resources: number }

export interface IssueGroup {
  ruleCode: string;
  title: string;
  category: string;
  severity: string;
  kind: string;
  fix: FixClass;
  /** Findings in this group within the current filter. */
  findings: number;
  /** DISTINCT affected resources (entity, or URL when there is no entity id). */
  resources: number;
  /** Representative finding id, so the group can open the inspector. */
  sampleFindingId: string;
}

/** Stable identity of the resource a finding is about, for distinct counting. */
export function resourceKey(f: { entityType: string; entityId?: string | null; affectedUrl?: string | null }): string {
  return `${f.entityType}:${f.entityId ?? f.affectedUrl ?? ''}`;
}
