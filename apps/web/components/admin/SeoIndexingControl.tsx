'use client';

import {
  resolveSeoPolicy,
  INDEXING_PREFERENCES,
  FOLLOWING_PREFERENCES,
  type IndexingPreference,
  type FollowingPreference,
  type MandatoryProtection,
} from '../../lib/seo/policy';
import { robotsToString } from '../../lib/seo/robots';

/**
 * SEO-INT-02 §4 — THE shared page-level indexing control.
 *
 * One component for every page family (articles, categories, subcategories,
 * sections, disciplines, rodeo hubs/events/editions, venues, competitors, info
 * and legal pages, author profiles, the homepage and coverage pages), so an
 * operator sees the same two controls and the same explanation wherever they
 * are, and there is no second place where indexing is decided.
 *
 * IT RESOLVES THE POLICY ITSELF, with `resolveSeoPolicy` — the SAME pure
 * resolver the public pages and the sitemap use (lib/seo/policy.ts carries no
 * `server-only` and no database access). So the effective robots, the deciding
 * level, the explanation and the sitemap verdict shown here update live as the
 * operator changes a dropdown, and cannot drift from what the page emits.
 *
 * IT WRITES NOTHING. The owning editor passes `value` and `onChange` and saves
 * through its own server action, which is where the entity's existing
 * permission check and its draft/publish workflow live. This component is
 * deliberately incapable of bypassing either.
 */

export interface SeoIndexingContext {
  /** The page's own path, for the canonical comparison. */
  path: string;
  /** Mandatory restriction in force (draft, archived, private, …), or null. */
  protection?: MandatoryProtection | null;
  /** Keep `follow` while the protection applies (route-specific; see policy.ts). */
  protectionKeepsFollow?: boolean;
  /** The page type's automatic eligibility verdict. Default true. */
  contentEligible?: boolean;
  /** Keep `follow` when automatic eligibility withholds the page. */
  contentEligibleKeepsFollow?: boolean;
  /** False where owner promotion does not apply to this page family. */
  overridable?: boolean;
  /** The page type's global default. Default true (indexed). */
  typeDefaultIndex?: boolean;
  /** Effective canonical as the page renders it, when it points elsewhere. */
  canonical?: string | null;
  siteUrl: string;
}

export interface SeoIndexingControlProps {
  indexing: IndexingPreference;
  following: FollowingPreference;
  onChange: (next: { indexing: IndexingPreference; following: FollowingPreference }) => void;
  context: SeoIndexingContext;
  disabled?: boolean;
  /** Shown above the controls, e.g. "Draft — publishes with the page". */
  workflowNotice?: string;
  idPrefix?: string;
}

const INDEX_LABEL: Record<IndexingPreference, string> = {
  AUTO: 'Automatic — let the rules decide',
  INDEX: 'Index — allow search engines (overrides thin-content restrictions)',
  NOINDEX: 'No index — withhold from search results',
};

const FOLLOW_LABEL: Record<FollowingPreference, string> = {
  AUTO: 'Automatic — let the rules decide',
  FOLLOW: 'Follow — crawl the links on this page',
  NOFOLLOW: 'No follow — do not crawl the links on this page',
};

const SOURCE_LABEL = {
  'mandatory-protection': 'Mandatory system protection',
  'owner-preference': 'Owner preference',
  'automatic-eligibility': 'Automatic eligibility',
  'page-type-default': 'Page-type default',
} as const;

const EXCLUSION_LABEL = {
  'unpublished': 'not published',
  'protected': 'a mandatory system protection is in force',
  'content-noindex': 'automatic eligibility withholds this page',
  'stored-robots-noindex': 'a stored noindex directive',
  'editor-noindex': 'an editor set this page to noindex',
  'owner-noindex': 'the indexing preference is set to NOINDEX',
  'canonical-away': 'this page canonicalises to another URL',
  'type-not-in-sitemap': 'this page type is not listed in the sitemap',
} as const;

export function SeoIndexingControl(props: SeoIndexingControlProps) {
  const { indexing, following, onChange, context, disabled, workflowNotice } = props;
  const p = props.idPrefix ?? 'seo-policy';

  const policy = resolveSeoPolicy(
    {
      path: context.path,
      published: true,
      protection: context.protection ?? null,
      ...(context.protectionKeepsFollow === undefined ? {} : { protectionKeepsFollow: context.protectionKeepsFollow }),
      contentEligible: context.contentEligible !== false,
      contentEligibleKeepsFollow: context.contentEligibleKeepsFollow === true,
      overridable: context.overridable !== false,
      typeDefaultIndex: context.typeDefaultIndex !== false,
      canonical: context.canonical ?? null,
      indexing,
      following,
    },
    context.siteUrl,
  );

  return (
    <section className="rounded-xs border border-stone-200 bg-white p-4 space-y-3" data-testid="seo-indexing-control">
      <header className="space-y-1">
        <h3 className="font-mono text-[11px] uppercase tracking-wider text-stone-500">Search indexing policy</h3>
        {workflowNotice && <p className="text-[11px] text-amber-700">{workflowNotice}</p>}
      </header>

      {policy.mandatoryProtection && (
        <p
          className="rounded-xs border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
          data-testid="seo-mandatory-notice"
        >
          <strong>Restricted by the system.</strong> {policy.explanation} This restriction cannot be
          overridden from here.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-stone-700">Indexing</span>
          <select
            id={`${p}-indexing`}
            className="w-full rounded-xs border border-stone-300 px-2 py-1.5 text-xs"
            value={indexing}
            disabled={disabled}
            onChange={(e) => onChange({ indexing: e.target.value as IndexingPreference, following })}
          >
            {INDEXING_PREFERENCES.map((v) => (
              <option key={v} value={v}>{INDEX_LABEL[v]}</option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="block text-xs font-medium text-stone-700">Link following</span>
          <select
            id={`${p}-following`}
            className="w-full rounded-xs border border-stone-300 px-2 py-1.5 text-xs"
            value={following}
            disabled={disabled}
            onChange={(e) => onChange({ indexing, following: e.target.value as FollowingPreference })}
          >
            {FOLLOWING_PREFERENCES.map((v) => (
              <option key={v} value={v}>{FOLLOW_LABEL[v]}</option>
            ))}
          </select>
        </label>
      </div>

      <dl className="grid gap-x-6 gap-y-1 text-[11px] sm:grid-cols-2">
        <div>
          <dt className="font-mono uppercase text-stone-400">Effective robots</dt>
          <dd className="font-mono text-stone-800" data-testid="seo-effective-robots">{robotsToString(policy.robots)}</dd>
        </div>
        <div>
          <dt className="font-mono uppercase text-stone-400">Decided by</dt>
          <dd className="text-stone-700" data-testid="seo-policy-source">{SOURCE_LABEL[policy.source]}</dd>
        </div>
        <div>
          <dt className="font-mono uppercase text-stone-400">In sitemap</dt>
          <dd className="text-stone-700" data-testid="seo-sitemap-eligibility">
            {policy.sitemapEligible
              ? 'Yes'
              : `No — ${policy.sitemapExclusionReason ? EXCLUSION_LABEL[policy.sitemapExclusionReason] : 'excluded'}`}
          </dd>
        </div>
        <div>
          <dt className="font-mono uppercase text-stone-400">Override available</dt>
          <dd className="text-stone-700">{policy.overrideAvailable ? 'Yes' : 'No'}</dd>
        </div>
      </dl>

      <p className="text-[11px] leading-relaxed text-stone-600" data-testid="seo-policy-explanation">
        {policy.explanation}
      </p>

      {/*
        §4 — these two things are NOT the same, and conflating them is how an
        operator comes to believe a page is in Google because a checkbox here is
        ticked. This control is permission only.
      */}
      <p className="text-[11px] leading-relaxed text-stone-500">
        This setting is permission, not status: it tells search engines whether they <em>may</em> index
        the page. Whether Google has actually indexed it is reported separately in Search Engine
        Intelligence and is not changed from here.
      </p>
    </section>
  );
}
