/**
 * NFR-FINAL-01.02 / Workstream A — the indexing accounting invariants.
 *
 * The defect these pin: with an inventory of 258 and ONE inspection answering
 * UNKNOWN, the workspace reported `indexed 0 / not indexed 0 / unknown 257`.
 * The trio summed to 257, not 258, and the inspected URL was in no category.
 */
import { describe, expect, it } from 'vitest';
import { accountIndexing, assertPartition, formatCoverage, partitionError, type EvidenceInput } from '@/lib/search-engines/indexingAccounting';
import { SEARCH_PROVIDER_CAPABILITIES } from '@/lib/search-engines/capabilities';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const FRESH_AFTER = NOW - 30 * 86400000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * 86400000);

/** `n` synthetic inventory paths, `/url-0/` … */
const inventory = (n: number) => new Set(Array.from({ length: n }, (_, i) => `/url-${i}/`));
/** The production mapping: resolve against the site origin and keep the path. */
const toPath = (url: string) => { try { return new URL(url, 'https://nfrguide.com').pathname; } catch { return null; } };

const run = (evidence: EvidenceInput[], opts: { total?: number; verdictSupported?: boolean } = {}) =>
  accountIndexing({
    inventoryPaths: inventory(opts.total ?? 258),
    evidence,
    freshAfter: FRESH_AFTER,
    verdictSupported: opts.verdictSupported ?? true,
    toPath,
  });

describe('inventory partition invariant', () => {
  it('reproduces the reported case and makes the trio sum to the population', () => {
    // One inspection of 258 URLs, answered UNKNOWN. This is the exact
    // production state the audit reported as 0 / 0 / 257.
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'UNKNOWN', inspectedAt: at(1) }]);

    expect(a.total).toBe(258);
    expect(a.indexed).toBe(0);
    expect(a.notIndexed).toBe(0);
    // 257 never inspected + 1 inspected without a usable verdict.
    expect(a.unknown).toBe(258);
    expect(a.indexed + a.notIndexed + a.unknown).toBe(258);
    expect(() => assertPartition(a)).not.toThrow();

    // Inspection is reported SEPARATELY from the verdict, and is not lost.
    expect(a.inspected).toBe(1);
    expect(a.inspectedUnknown).toBe(1);
    expect(a.notInspected).toBe(257);
  });

  it('holds for a mixed population', () => {
    const a = run([
      { inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) },
      { inspectedUrl: '/url-1/', verdict: 'INDEXED', inspectedAt: at(2) },
      { inspectedUrl: '/url-2/', verdict: 'NOT_INDEXED', inspectedAt: at(1) },
      { inspectedUrl: '/url-3/', verdict: 'PARTIAL', inspectedAt: at(1) },
      { inspectedUrl: '/url-4/', verdict: 'UNKNOWN', inspectedAt: at(1) },
    ]);
    expect(a.indexed).toBe(2);
    expect(a.notIndexed).toBe(1);
    expect(a.inspected).toBe(5);
    expect(a.inspectedUnknown).toBe(2);
    expect(a.unknown).toBe(258 - 3);
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('treats PARTIAL as unknown, never as indexed', () => {
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'PARTIAL', inspectedAt: at(1) }]);
    expect(a.indexed).toBe(0);
    expect(a.inspectedUnknown).toBe(1);
  });
});

describe('duplicate and out-of-inventory evidence', () => {
  it('counts one URL once when two stored rows resolve to the same path', () => {
    const a = run([
      { inspectedUrl: 'https://nfrguide.com/url-0/', verdict: 'INDEXED', inspectedAt: at(1) },
      { inspectedUrl: '/url-0/', verdict: 'NOT_INDEXED', inspectedAt: at(5) },
    ]);
    // Newest row wins; the URL contributes exactly one unit to exactly one bucket.
    expect(a.indexed).toBe(1);
    expect(a.notIndexed).toBe(0);
    expect(a.inspected).toBe(1);
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('excludes evidence for URLs that are no longer in the inventory', () => {
    const a = run([
      { inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) },
      { inspectedUrl: '/deleted-article/', verdict: 'INDEXED', inspectedAt: at(1) },
      { inspectedUrl: 'https://example.com/other/', verdict: 'INDEXED', inspectedAt: at(1) },
    ]);
    expect(a.indexed).toBe(1);
    expect(a.outOfInventory).toBe(2);
    // The excluded rows cannot push `inspected` past the population.
    expect(a.inspected).toBeLessThanOrEqual(a.total);
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('never lets evidence drive `inspected` above the population', () => {
    const evidence = Array.from({ length: 10 }, (_, i) => ({ inspectedUrl: `/url-${i}/`, verdict: 'INDEXED', inspectedAt: at(1) }));
    const a = run(evidence, { total: 3 });
    expect(a.inspected).toBeLessThanOrEqual(3);
    expect(a.notInspected).toBeGreaterThanOrEqual(0);
    expect(() => assertPartition(a)).not.toThrow();
  });
});

describe('stale evidence', () => {
  it('counts evidence outside the window as unknown, not as a verdict', () => {
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(400) }]);
    expect(a.indexed).toBe(0);
    expect(a.stale).toBe(1);
    expect(a.inspected).toBe(0);
    expect(a.unknown).toBe(258);
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('prefers the newest row when a URL has both fresh and stale evidence', () => {
    const a = run([
      { inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) },
      { inspectedUrl: '/url-0/', verdict: 'NOT_INDEXED', inspectedAt: at(400) },
    ]);
    expect(a.indexed).toBe(1);
    expect(a.stale).toBe(0);
  });
});

describe('provider capability differences', () => {
  it('declares Google able and Bing unable to return a verdict', () => {
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.indexVerdict).toBe(true);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.indexVerdict).toBe(false);
  });

  it('never credits a verdict to a provider that cannot produce one', () => {
    // Even with INDEXED sitting in the column, Bing cannot assert it.
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) }], { verdictSupported: false });
    expect(a.indexed).toBe(0);
    expect(a.notIndexed).toBe(0);
    expect(a.inspectedUnknown).toBe(1);
    expect(a.inspected).toBe(1);
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('reports verdict coverage as unavailable, not as zero, for such a provider', () => {
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) }], { verdictSupported: false });
    expect(a.verdictCoverage).toBeNull();
    expect(a.coverage.verdict).toBe('Unavailable');
    // Inspection coverage is still a real, reportable number.
    expect(a.coverage.inspection).not.toBe('Unavailable');
  });
});

describe('coverage precision', () => {
  it('shows one inspection of 258 as 0.39%, not 0%', () => {
    const a = run([{ inspectedUrl: '/url-0/', verdict: 'UNKNOWN', inspectedAt: at(1) }]);
    expect(a.inspectionCoverage).toBeCloseTo(1 / 258, 10);
    expect(a.coverage.inspection).toBe('0.39%');
  });

  it('distinguishes a real zero from a small nonzero value', () => {
    expect(formatCoverage(0)).toBe('0%');
    expect(formatCoverage(1 / 258)).toBe('0.39%');
    expect(formatCoverage(1 / 10000)).toBe('0.01%');
    expect(formatCoverage(null)).toBe('n/a');
  });

  it('keeps larger ratios readable', () => {
    expect(formatCoverage(0.05)).toBe('5.0%');
    expect(formatCoverage(0.5)).toBe('50%');
    expect(formatCoverage(1)).toBe('100%');
  });
});

describe('zero and empty inventory', () => {
  it('reports an empty inventory as not applicable rather than 0%', () => {
    const a = run([], { total: 0 });
    expect(a.total).toBe(0);
    expect(a.inspectionCoverage).toBeNull();
    expect(a.coverage.inspection).toBe('n/a');
    expect(() => assertPartition(a)).not.toThrow();
  });

  it('reports zero inspections of a real inventory as 0%', () => {
    const a = run([]);
    expect(a.inspected).toBe(0);
    expect(a.coverage.inspection).toBe('0%');
    expect(a.unknown).toBe(258);
    expect(() => assertPartition(a)).not.toThrow();
  });
});

describe('partition checking', () => {
  it('throws, in the strict form, when the trio stops summing to the population', () => {
    const a = run([]);
    expect(() => assertPartition({ ...a, indexed: a.indexed + 1 })).toThrow(/not a partition/);
  });

  /*
    NFR-FINAL-01.03 — the request path uses the NON-FATAL form. The SEO
    workspace renders inside an admin error boundary, so a throw on a numeric
    invariant would replace the whole tool with an error screen. These pin that
    the non-fatal form reports the same fault without raising.
  */
  it('reports a broken partition without throwing', () => {
    const a = run([]);
    const broken = { ...a, indexed: a.indexed + 1 };
    expect(() => partitionError(broken)).not.toThrow();
    expect(partitionError(broken)).toMatch(/not a partition/);
  });

  it('returns null for every healthy case', () => {
    expect(partitionError(run([]))).toBeNull();
    expect(partitionError(run([], { total: 0 }))).toBeNull();
    expect(partitionError(run([{ inspectedUrl: '/url-0/', verdict: 'UNKNOWN', inspectedAt: at(1) }]))).toBeNull();
    expect(partitionError(run([{ inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(1) }], { verdictSupported: false }))).toBeNull();
    expect(partitionError(run([{ inspectedUrl: '/gone/', verdict: 'INDEXED', inspectedAt: at(1) }]))).toBeNull();
    expect(partitionError(run([{ inspectedUrl: '/url-0/', verdict: 'INDEXED', inspectedAt: at(400) }]))).toBeNull();
  });

  it('holds when evidence outnumbers a tiny inventory', () => {
    // The one arithmetic route to `inspected > total`, which would break the
    // sum. Keys come only from `inventoryPaths`, so it cannot be reached.
    const evidence = Array.from({ length: 50 }, (_, i) => ({ inspectedUrl: `/url-${i}/`, verdict: 'INDEXED', inspectedAt: at(1) }));
    for (const total of [0, 1, 2, 7]) {
      expect(partitionError(run(evidence, { total }))).toBeNull();
    }
  });

  it('is not called in a throwing form anywhere on a request path', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['lib/cms/searchEngineIntelligenceService.ts', 'lib/cms/seoService.ts']) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/assertPartition\(/);
      expect(source).toMatch(/partitionError\(/);
    }
  });
});
