/**
 * SEO-INT-09 §10 — change detection.
 *
 * PURE. Takes two compatible observations plus a little provider state and
 * returns alert candidates. No database, no clock, no side effects — which is
 * what lets every rule below be asserted directly.
 *
 * DEDUPE KEYS NAME THE CONDITION, NOT ITS SIZE. "12 broken links" and "15
 * broken links" are the same open condition; the count lives in `evidence` and
 * `detail`, which are refreshed on every sighting, so a worsening figure updates
 * one alert instead of opening a second. Keys therefore contain no counts.
 *
 * TWO RULES THAT ARE NOT NEGOTIABLE:
 *
 *  1. ONLY COMPATIBLE OBSERVATIONS ARE COMPARED. A website-policy row is never
 *     compared with a provider-evidence row, and one property's evidence is
 *     never compared with another's. Mixing lanes produces confident nonsense.
 *
 *  2. UNKNOWN IS NOT BAD NEWS. Missing or stale provider evidence means the
 *     provider has not told us, which is NOT deindexing. A drop in
 *     `knownIndexed` that is matched by a rise in `unknownEvidence` is a
 *     coverage change, reported as reduced evidence — never as pages falling
 *     out of the index.
 */

import type { SnapshotSource } from './snapshots';

export interface Observation {
  source: SnapshotSource;
  providerKey: string;
  propertyKey: string;
  observedAt: Date;
  complete: boolean;
  coverage: number;
  metrics: Record<string, number>;
}

export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export interface AlertCandidate {
  /** Identity of the CONDITION. Stable across runs while it persists. */
  dedupeKey: string;
  kind: string;
  severity: AlertSeverity;
  title: string;
  evidence: string;
  detail?: Record<string, unknown>;
  resourceType?: string;
  resourceId?: string;
  affectedUrl?: string;
  providerKey?: string;
  propertyKey?: string;
  contextHref?: string;
}

export const DETECTOR_KINDS = [
  'indexing-policy-unexpected',
  'internal-links-broken',
  'canonical-conflicts-new',
  'sitemap-eligibility-drop',
  'findings-critical-new',
  'provider-indexing-changed',
  'provider-evidence-stale',
  'provider-sync-failing',
  'provider-connection-failed',
  'provider-quota-exhausted',
  'monitoring-job-abandoned',
  'monitoring-stalled',
] as const;

const n = (o: Observation, key: string) => o.metrics[key] ?? 0;

/** True when the two observations describe the same lane and can be compared. */
export function comparable(a: Observation, b: Observation): boolean {
  return a.source === b.source && a.providerKey === b.providerKey && a.propertyKey === b.propertyKey;
}

/**
 * Website-policy changes: what the site now declares versus what it declared at
 * the previous observation.
 *
 * `previous` may be null (the first ever snapshot). Then only absolute
 * conditions fire — a first run must not report "0 → 12 broken links" as if
 * twelve links had just broken.
 */
export function detectPolicyChanges(current: Observation, previous: Observation | null): AlertCandidate[] {
  if (current.source !== 'website-policy') return [];
  if (previous && !comparable(current, previous)) return [];
  const out: AlertCandidate[] = [];
  const seoHref = '/admin/seo/';

  const unexpected = n(current, 'unexpectedIndexingResources');
  if (unexpected > 0) {
    out.push({
      dedupeKey: 'indexing-policy-unexpected',
      kind: 'indexing-policy-unexpected', severity: 'HIGH',
      title: `${unexpected} resource${unexpected === 1 ? '' : 's'} have an unexpected indexing policy`,
      evidence: `The inventory reports ${unexpected} resource${unexpected === 1 ? '' : 's'} whose indexing policy does not match what its type should declare.`,
      detail: { unexpected, previous: previous ? n(previous, 'unexpectedIndexingResources') : null },
      contextHref: `${seoHref}?tab=inventory&indexing=unexpected`,
    });
  }

  const broken = n(current, 'internalLinksBroken') + n(current, 'internalLinksUnpublished') + n(current, 'internalLinksProtected');
  const brokenBefore = previous
    ? n(previous, 'internalLinksBroken') + n(previous, 'internalLinksUnpublished') + n(previous, 'internalLinksProtected')
    : 0;
  if (broken > 0 && (!previous || broken > brokenBefore)) {
    out.push({
      dedupeKey: 'internal-links-broken',
      kind: 'internal-links-broken', severity: 'HIGH',
      title: `${broken} internal link defect${broken === 1 ? '' : 's'} in the link graph`,
      evidence: previous
        ? `Link defects rose from ${brokenBefore} to ${broken} (broken, unpublished or protected destinations).`
        : `The first link analysis found ${broken} link defect${broken === 1 ? '' : 's'}.`,
      detail: { broken, brokenBefore },
      contextHref: `${seoHref}?tab=linking`,
    });
  }

  const canonical = n(current, 'internalLinksCanonicalConflict');
  const canonicalBefore = previous ? n(previous, 'internalLinksCanonicalConflict') : 0;
  if (previous && canonical > canonicalBefore) {
    out.push({
      dedupeKey: 'canonical-conflicts-new',
      kind: 'canonical-conflicts-new', severity: 'LOW',
      title: `${canonical - canonicalBefore} new canonical conflict${canonical - canonicalBefore === 1 ? '' : 's'} in internal links`,
      evidence: `Links pointing at pages whose canonical is elsewhere rose from ${canonicalBefore} to ${canonical}.`,
      detail: { canonical, canonicalBefore },
      contextHref: `${seoHref}?tab=linking`,
    });
  }

  const eligible = n(current, 'sitemapEligibleResources');
  const eligibleBefore = previous ? n(previous, 'sitemapEligibleResources') : 0;
  const permitted = n(current, 'indexPermittedResources');
  // A drop in sitemap eligibility while the index-permitted population did NOT
  // shrink means pages that should be listed are missing from the sitemap.
  if (previous && eligible < eligibleBefore && permitted >= n(previous, 'indexPermittedResources')) {
    out.push({
      dedupeKey: 'sitemap-eligibility-drop',
      kind: 'sitemap-eligibility-drop', severity: 'MEDIUM',
      title: `Sitemap eligibility fell from ${eligibleBefore} to ${eligible}`,
      evidence: `${eligibleBefore - eligible} resource${eligibleBefore - eligible === 1 ? '' : 's'} left the sitemap while the index-permitted population did not shrink.`,
      detail: { eligible, eligibleBefore, permitted },
      contextHref: `${seoHref}?tab=inventory&sitemap=excluded`,
    });
  }

  const critical = n(current, 'openFindingsCritical') + n(current, 'openFindingsHigh');
  const criticalBefore = previous ? n(previous, 'openFindingsCritical') + n(previous, 'openFindingsHigh') : 0;
  if (critical > 0 && (!previous || critical > criticalBefore)) {
    out.push({
      dedupeKey: 'findings-critical-new',
      kind: 'findings-critical-new', severity: critical > criticalBefore + 5 ? 'CRITICAL' : 'HIGH',
      title: `${critical} open critical or high-severity finding${critical === 1 ? '' : 's'}`,
      evidence: previous
        ? `Critical and high findings rose from ${criticalBefore} to ${critical}.`
        : `The first audit left ${critical} critical or high finding${critical === 1 ? '' : 's'} open.`,
      detail: { critical, criticalBefore },
      contextHref: `${seoHref}?tab=issues&severity=HIGH`,
    });
  }

  return out;
}

/**
 * Provider-evidence changes for ONE property.
 *
 * The deindexing guard lives here: a fall in `knownIndexed` is only reported as
 * a confirmed indexing change when the evidence population did not shrink. If
 * `unknownEvidence` absorbed the difference, it is a coverage change.
 */
export function detectProviderChanges(current: Observation, previous: Observation | null): AlertCandidate[] {
  if (current.source !== 'provider-evidence') return [];
  if (previous && !comparable(current, previous)) return [];
  const out: AlertCandidate[] = [];
  const scope = `${current.providerKey}:${current.propertyKey}`;

  const indexed = n(current, 'knownIndexed');
  const notIndexed = n(current, 'knownNotIndexed');
  const inspected = n(current, 'inspectedResources');

  if (previous) {
    const indexedBefore = n(previous, 'knownIndexed');
    const inspectedBefore = n(previous, 'inspectedResources');
    const lost = indexedBefore - indexed;
    if (lost > 0) {
      const evidenceShrank = inspected < inspectedBefore;
      if (evidenceShrank) {
        // THE GUARD. Fewer confirmations because we have fewer observations is
        // not deindexing, and is never reported as such.
        out.push({
          dedupeKey: `provider-evidence-stale:coverage:${scope}`,
          kind: 'provider-evidence-stale', severity: 'LOW',
          title: `${current.providerKey} evidence coverage for ${current.propertyKey} shrank`,
          evidence: `Confirmed-indexed fell from ${indexedBefore} to ${indexed}, but inspected URLs also fell from ${inspectedBefore} to ${inspected}. This is reduced evidence, not confirmed deindexing.`,
          detail: { indexed, indexedBefore, inspected, inspectedBefore },
          providerKey: current.providerKey, propertyKey: current.propertyKey,
        });
      } else {
        out.push({
          dedupeKey: `provider-indexing-changed:${scope}`,
          kind: 'provider-indexing-changed', severity: lost > 5 ? 'HIGH' : 'MEDIUM',
          title: `${current.providerKey} confirms ${lost} fewer indexed URL${lost === 1 ? '' : 's'} for ${current.propertyKey}`,
          evidence: `Confirmed-indexed fell from ${indexedBefore} to ${indexed} across an unchanged or larger evidence set (${inspectedBefore} → ${inspected} inspected URLs).`,
          detail: { indexed, indexedBefore, notIndexed, inspected, inspectedBefore },
          providerKey: current.providerKey, propertyKey: current.propertyKey,
          contextHref: '/admin/seo/?tab=engines',
        });
      }
    }
  }

  const stale = n(current, 'staleEvidence');
  if (stale > 0 && inspected > 0 && stale >= inspected / 2) {
    out.push({
      dedupeKey: `provider-evidence-stale:age:${scope}`,
      kind: 'provider-evidence-stale', severity: 'LOW',
      title: `Most ${current.providerKey} evidence for ${current.propertyKey} is stale`,
      evidence: `${stale} of ${inspected} inspected URLs were last confirmed too long ago to be relied on.`,
      detail: { stale, inspected },
      providerKey: current.providerKey, propertyKey: current.propertyKey,
    });
  }

  return out;
}

export interface ProviderHealth {
  providerKey: string;
  propertyKey: string;
  /** Consecutive failed synchronizations, counted from stored run history. */
  consecutiveFailures: number;
  connectionStatus: string;
  authErrorCode: string | null;
  quotaExhausted: boolean;
  quotaScope: string | null;
  quotaResetAt: Date | null;
}

/** Operational provider conditions: repeated failures, auth loss, quota. */
export function detectProviderHealth(health: ProviderHealth): AlertCandidate[] {
  const out: AlertCandidate[] = [];
  const scope = `${health.providerKey}:${health.propertyKey}`;

  if (health.consecutiveFailures >= 3) {
    out.push({
      dedupeKey: `provider-sync-failing:${scope}`,
      kind: 'provider-sync-failing', severity: 'HIGH',
      title: `${health.providerKey} synchronization has failed ${health.consecutiveFailures} times in a row`,
      evidence: `The last ${health.consecutiveFailures} synchronization runs for ${health.propertyKey} failed. Evidence for this property is no longer being refreshed.`,
      detail: { consecutiveFailures: health.consecutiveFailures },
      providerKey: health.providerKey, propertyKey: health.propertyKey,
      contextHref: '/admin/seo/?tab=engines',
    });
  }

  if (health.authErrorCode || health.connectionStatus === 'ERROR' || health.connectionStatus === 'DISABLED') {
    out.push({
      dedupeKey: `provider-connection-failed:${scope}`,
      kind: 'provider-connection-failed', severity: 'HIGH',
      title: `${health.providerKey} connection needs attention`,
      evidence: `The connection reports status "${health.connectionStatus}"${health.authErrorCode ? ` with error code "${health.authErrorCode}"` : ''}. Provider jobs will skip until it is reconnected.`,
      detail: { connectionStatus: health.connectionStatus, authErrorCode: health.authErrorCode },
      providerKey: health.providerKey, propertyKey: health.propertyKey,
      contextHref: '/admin/seo/?tab=engines',
    });
  }

  if (health.quotaExhausted) {
    out.push({
      dedupeKey: `provider-quota-exhausted:${scope}:${health.quotaScope ?? ''}`,
      kind: 'provider-quota-exhausted', severity: 'MEDIUM',
      title: `${health.providerKey} request budget is exhausted`,
      evidence: `The budget for "${health.quotaScope ?? 'this property'}" is used up${health.quotaResetAt ? `; it resets at ${health.quotaResetAt.toISOString()}` : ''}. Further requests are refused rather than retried.`,
      detail: { quotaScope: health.quotaScope, resetAt: health.quotaResetAt?.toISOString() ?? null },
      providerKey: health.providerKey, propertyKey: health.propertyKey,
    });
  }

  return out;
}

export interface MonitoringHealth {
  /** Jobs recovered as INTERRUPTED since the previous freshness check. */
  interruptedJobKeys: string[];
  /** Enabled jobs whose last successful run is older than their cadence allows. */
  stalledJobs: { jobKey: string; lastSuccessAt: Date | null; expectedWithinMinutes: number }[];
}

/** Monitoring watching itself: abandoned runs and jobs that quietly stopped. */
export function detectMonitoringHealth(health: MonitoringHealth): AlertCandidate[] {
  const out: AlertCandidate[] = [];

  for (const jobKey of [...new Set(health.interruptedJobKeys)]) {
    out.push({
      dedupeKey: `monitoring-job-abandoned:${jobKey}`,
      kind: 'monitoring-job-abandoned', severity: 'MEDIUM',
      title: `The ${jobKey} job was interrupted`,
      evidence: `A worker running ${jobKey} stopped heart-beating and its lease expired. No partial result was committed and nothing was removed.`,
      detail: { jobKey },
      contextHref: '/admin/seo/?tab=monitoring',
    });
  }

  for (const job of health.stalledJobs) {
    out.push({
      dedupeKey: `monitoring-stalled:${job.jobKey}`,
      kind: 'monitoring-stalled', severity: 'MEDIUM',
      title: `The ${job.jobKey} job has not succeeded recently`,
      evidence: job.lastSuccessAt
        ? `Its last successful run was ${job.lastSuccessAt.toISOString()}, which is longer ago than its schedule allows (${job.expectedWithinMinutes} minutes).`
        : `It is enabled but has never completed successfully.`,
      detail: { jobKey: job.jobKey, lastSuccessAt: job.lastSuccessAt?.toISOString() ?? null, expectedWithinMinutes: job.expectedWithinMinutes },
      contextHref: '/admin/seo/?tab=monitoring',
    });
  }

  return out;
}
