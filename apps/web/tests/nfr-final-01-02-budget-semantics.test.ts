/**
 * NFR-FINAL-01.02 / Workstream B — request-budget refusal semantics.
 *
 * The defect: both budget refusals were thrown as a bare `ServiceError`, whose
 * `name` is the inherited `"Error"`, so the run was filed under the category
 * `Error` and `syncFailureReason` fell through to generic text. The operator
 * saw a failure that read as a provider rejection, with the reset instant —
 * which the application had just computed — thrown away.
 */
import { describe, expect, it } from 'vitest';
import { budgetRefusalOf, syncFailureReason } from '@/lib/cms/searchEngineIntelligenceService';
import { ServiceError } from '@/lib/cms/articleService';
import { conservativeQuotaPolicy, propertyQuotaScope } from '@/lib/search-engines/quota';

describe('the defect this fixes', () => {
  it('ServiceError still inherits the name "Error", which is why a token is needed', () => {
    // Pinning the root cause: nothing about the class identifies itself.
    expect(new ServiceError('validation', 'x').name).toBe('Error');
  });

  it('no longer reports an internal budget refusal with generic failure text', () => {
    const generic = 'The run failed. See Synchronization History for the recorded category.';
    expect(syncFailureReason('internal_budget')).not.toBe(generic);
    expect(syncFailureReason('provider_backoff')).not.toBe(generic);
    expect(syncFailureReason('application_error')).not.toBe(generic);
  });
});

describe('internal budget vs provider quota', () => {
  it('states that an internal refusal never reached the provider', () => {
    const text = syncFailureReason('internal_budget', '2026-12-19T13:00:00.000Z')!;
    expect(text).toMatch(/this application's own conservative request budget/i);
    expect(text).toMatch(/not the provider's quota/i);
    expect(text).toMatch(/no request reached the provider/i);
  });

  it('attributes a provider backoff to the provider', () => {
    const text = syncFailureReason('provider_backoff', '2026-12-19T13:00:00.000Z')!;
    expect(text).toMatch(/provider rate-limited/i);
    expect(text).not.toMatch(/this application's own/i);
  });

  it('keeps an application defect distinct from both', () => {
    const text = syncFailureReason('application_error')!;
    expect(text).toMatch(/defect in this application/i);
    expect(text).toMatch(/not a configuration or quota problem/i);
  });

  it('still reports a genuine provider rejection by status', () => {
    expect(syncFailureReason('provider_429')).toMatch(/rate-limited/i);
    expect(syncFailureReason('provider_403')).toMatch(/refused the request \(403\)/);
    expect(syncFailureReason('provider_405')).toMatch(/API contract defect/);
  });
});

describe('actionable retry information', () => {
  it('shows the reset instant when one is known', () => {
    expect(syncFailureReason('internal_budget', '2026-12-19T13:00:00.000Z')).toMatch(/Retry after 2026-12-19 13:00 UTC/);
    expect(syncFailureReason('provider_backoff', '2026-12-20T06:30:00.000Z')).toMatch(/Retry after 2026-12-20 06:30 UTC/);
  });

  it('degrades to a pointer, not a fabricated time, when none is known', () => {
    const text = syncFailureReason('internal_budget', null)!;
    expect(text).not.toMatch(/Retry after/);
    expect(text).toMatch(/see Quota/i);
  });
});

describe('the refusal token', () => {
  it('round-trips the category and reset instant off a thrown ServiceError', () => {
    const error = new ServiceError('validation', 'budget', { budget: { category: 'internal_budget', resetAt: '2026-12-19T13:00:00.000Z' } });
    expect(budgetRefusalOf(error)).toEqual({ category: 'internal_budget', resetAt: '2026-12-19T13:00:00.000Z' });
  });

  it('returns null for errors that carry no token, so other failures are unaffected', () => {
    expect(budgetRefusalOf(new ServiceError('validation', 'something else'))).toBeNull();
    expect(budgetRefusalOf(new Error('network'))).toBeNull();
    expect(budgetRefusalOf({ status: 429 })).toBeNull();
    expect(budgetRefusalOf(null)).toBeNull();
  });
});

describe('safety limits are unchanged', () => {
  /*
    The brief forbids raising a quota or removing a safety limit to make a
    request succeed. These pin the values so a future change has to be
    deliberate rather than incidental to a reporting fix.
  */
  it('keeps the conservative synchronization budgets exactly as they were', () => {
    expect(conservativeQuotaPolicy('GOOGLE_SEARCH_CONSOLE', 'synchronization')).toEqual({ limit: 20, windowMs: 3_600_000 });
    expect(conservativeQuotaPolicy('BING_WEBMASTER', 'synchronization')).toEqual({ limit: 12, windowMs: 3_600_000 });
  });

  it('keeps the inspection and submission budgets unchanged', () => {
    expect(conservativeQuotaPolicy('GOOGLE_SEARCH_CONSOLE', 'url-inspection')).toEqual({ limit: 25, windowMs: 86_400_000 });
    expect(conservativeQuotaPolicy('BING_WEBMASTER', 'url-inspection')).toEqual({ limit: 50, windowMs: 86_400_000 });
    expect(conservativeQuotaPolicy('GOOGLE_SEARCH_CONSOLE', 'submission')).toEqual({ limit: 25, windowMs: 86_400_000 });
    expect(conservativeQuotaPolicy('BING_WEBMASTER', 'submission')).toEqual({ limit: 10, windowMs: 86_400_000 });
  });
});

describe('provider independence', () => {
  it('scopes the budget per provider, property and operation', () => {
    const g = propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'https://nfrguide.com/', 'synchronization');
    const b = propertyQuotaScope('BING_WEBMASTER', 'https://nfrguide.com/', 'synchronization');
    // Exhausting Google's budget cannot refuse Bing, and vice versa.
    expect(g).not.toBe(b);
    expect(g).toMatch(/^google_search_console:synchronization:/);
    expect(b).toMatch(/^bing_webmaster:synchronization:/);
    // Nor can synchronization exhaust inspection.
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'https://nfrguide.com/', 'url-inspection')).not.toBe(g);
    // Nor can one property's budget refuse another's.
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'https://other.example/', 'synchronization')).not.toBe(g);
  });

  it('does not leak the property URL into the scope key', () => {
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'https://nfrguide.com/', 'synchronization')).not.toContain('nfrguide');
  });
});
