import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESERVED_EXACT_PATHS, isReservedPath, isReservedRedirectSource,
  validateRedirectSource, validateRedirectDestinationShape,
} from '../lib/redirects/paths';

/**
 * HOME-03.04 — `/sitemap-index.xml` as a protected infrastructure path.
 *
 * THE DISTINCTION THIS SUITE PINS DOWN: route RESERVATION is not route
 * EXISTENCE. This application serves one sitemap and no sitemap-index, so the
 * path legitimately 404s — and reserving it neither creates a route nor changes
 * that response. What reservation buys is that the managed redirect engine can
 * never capture a path search engines probe by convention.
 *
 * CACHE-01 left this open on the reasoning that reserving a path nothing serves
 * would be inventing a route. That reasoning was wrong about what reservation
 * does, and the behaviour is asserted here rather than argued.
 */

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findVersion: vi.fn(),
  resolveLiveCanonical: vi.fn(),
  report: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    articleRedirect: { findMany: mocks.findMany, findFirst: mocks.findFirst },
    redirectCacheState: { findUnique: mocks.findVersion },
  },
}));
vi.mock('../lib/redirects/resolve', () => ({ resolveLiveCanonical: mocks.resolveLiveCanonical }));
vi.mock('@/lib/logger', () => ({ report: mocks.report }));

const VARIANTS = [
  '/sitemap-index.xml',
  '/sitemap-index.xml/',
  '/SITEMAP-INDEX.XML',
  '/Sitemap-Index.xml',
  '/SITEMAP-INDEX.XML/',
];

describe('the reserved path itself', () => {
  it('is in the reserved list, beside the other infrastructure documents', () => {
    expect(RESERVED_EXACT_PATHS).toContain('/sitemap-index.xml');
    // The historical set, intact.
    for (const p of ['/robots.txt', '/sitemap.xml', '/favicon.ico', '/manifest.json']) {
      expect(RESERVED_EXACT_PATHS, p).toContain(p);
    }
  });

  it('is recognised in every supported variant', () => {
    for (const p of VARIANTS) {
      expect(isReservedPath(p), p).toBe(true);
      expect(isReservedRedirectSource(p), p).toBe(true);
    }
  });

  it('does NOT over-reach to lookalike public paths', () => {
    // A guard that swallowed these would silently make real content
    // unredirectable, which is the opposite failure.
    for (const p of ['/sitemap-index/', '/sitemap-index.html', '/sitemaps-index.xml', '/my-sitemap-index.xml/']) {
      expect(isReservedPath(p), p).toBe(false);
    }
  });
});

describe('managed redirects cannot capture it', () => {
  it('refuses it as a redirect SOURCE, in every variant', () => {
    for (const p of VARIANTS) {
      const r = validateRedirectSource(p);
      expect(r.ok, `${p} was accepted as a source`).toBe(false);
      expect(r.reason).toBe('reserved');
    }
  });

  it('refuses it as a redirect DESTINATION', () => {
    for (const p of VARIANTS) {
      expect(validateRedirectDestinationShape(p, '/articles/old/').ok, `${p} was accepted as a destination`).toBe(false);
    }
  });

  it('still accepts an ordinary editorial redirect, so the guard is not over-broad', () => {
    expect(validateRedirectSource('/articles/old-slug/').ok).toBe(true);
    expect(validateRedirectDestinationShape('/articles/new-slug/', '/articles/old-slug/').ok).toBe(true);
  });
});

describe('the redirect engine never touches it', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
    vi.resetModules();
    mocks.findMany.mockReset().mockResolvedValue([]);
    mocks.findFirst.mockReset();
    mocks.findVersion.mockReset().mockResolvedValue({ version: 0n });
    mocks.resolveLiveCanonical.mockReset().mockResolvedValue(null);
    mocks.report.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('resolves to NO redirect and issues ZERO database queries, in every variant', async () => {
    const snapshot = await import('../lib/redirects/snapshot');
    for (const p of VARIANTS) {
      await expect(snapshot.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }
    // CACHE-01's property, extended to this path: not one version read, rule
    // load or overflow lookup for any of them.
    expect(mocks.findVersion).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('is unaffected by a legacy row that names it as a source', async () => {
    /**
     * The case the boundary guard exists for: a row written before the
     * validator covered this path, or inserted around the admin service. It is
     * live and well-formed, so only the guard and the snapshot filter stand
     * between it and a redirected sitemap-index.
     */
    mocks.findMany.mockResolvedValue([
      { sourcePath: '/sitemap-index.xml/', targetPath: '/articles/live/', statusCode: 308 },
      { sourcePath: '/articles/old/', targetPath: '/articles/live/', statusCode: 308 },
    ]);
    mocks.resolveLiveCanonical.mockImplementation(async (path: string) => (path === '/articles/live/' ? path : null));
    const snapshot = await import('../lib/redirects/snapshot');

    for (const p of VARIANTS) {
      await expect(snapshot.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }
    expect(mocks.findVersion).not.toHaveBeenCalled();

    // The legitimate row in the same snapshot still works, and loading it
    // proves the bad row was filtered out rather than merely bypassed.
    await expect(snapshot.resolveManagedRedirectAtBoundary('/articles/old/')).resolves.toEqual({
      targetPath: '/articles/live/',
      statusCode: 308,
    });
  });

  it('stays free once a snapshot is warm, and does not disturb its window', async () => {
    mocks.findMany.mockResolvedValue([{ sourcePath: '/articles/old/', targetPath: '/articles/live/', statusCode: 308 }]);
    mocks.resolveLiveCanonical.mockImplementation(async (path: string) => (path === '/articles/live/' ? path : null));
    const snapshot = await import('../lib/redirects/snapshot');

    await expect(snapshot.resolveManagedRedirectAtBoundary('/articles/old/')).resolves.toEqual({
      targetPath: '/articles/live/', statusCode: 308,
    });
    mocks.findVersion.mockClear();
    mocks.findMany.mockClear();

    for (const p of VARIANTS) await snapshot.resolveManagedRedirectAtBoundary(p);
    expect(mocks.findVersion).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('serves it unchanged when the redirect database is unavailable', async () => {
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));
    mocks.findMany.mockRejectedValue(new Error('connection refused'));
    const snapshot = await import('../lib/redirects/snapshot');

    for (const p of VARIANTS) {
      await expect(snapshot.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }
    // Nothing was attempted, so nothing was reported.
    expect(mocks.report).not.toHaveBeenCalled();
  });
});

describe('the 404 is preserved — reservation created no route', () => {
  it('no sitemap-index route file exists in the application', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const appDir = path.join(process.cwd(), 'app');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/sitemap[-_]index/i.test(entry.name)) found.push(full);
      }
    };
    walk(appDir);
    /**
     * The single-sitemap architecture is unchanged, which is what keeps the
     * legitimate 404. Reservation is a redirect-engine rule; it routes nothing.
     */
    expect(found, 'HOME-03.04 must not create a sitemap-index endpoint').toEqual([]);
    expect(fs.existsSync(path.join(appDir, 'sitemap.ts')), 'the one sitemap must still exist').toBe(true);
    expect(fs.existsSync(path.join(appDir, 'robots.ts')), 'robots.txt must still exist').toBe(true);
  });
});
