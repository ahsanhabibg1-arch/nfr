import { afterEach, describe, expect, it } from 'vitest';
import { boundedDatabaseUrl } from '../lib/db';

/**
 * FINAL-SEO-RELEASE-01 §1 — Prisma connection pool safety.
 *
 * THE DEFECT. The bound was gated on `NODE_ENV === 'production'`, but the
 * twenty-connection ceiling belongs to the DATABASE, not to the build. Pointing
 * a development server at the managed database reproduced the production
 * failure exactly — `next dev` on a many-core machine sized Prisma's default
 * pool at `cpus * 2 + 1` and opened ~95 sockets, so the first `/sitemap.xml`
 * (thirteen parallel queries) returned:
 *
 *     P2037  Too many database connections opened
 *
 * THE RULE ASSERTED HERE. Bound a REMOTE target in every environment; leave a
 * LOCAL PostgreSQL alone (it allows 100 connections, and the DB-backed suites
 * need genuinely concurrent connections to exercise leases and fencing); and
 * never override an explicit `connection_limit`, so the deploy configuration
 * stays authoritative.
 */

const CLOUD = 'postgresql://u:p@pg-example-0000.aivencloud.com:12345/defaultdb?sslmode=require';
const LOCAL = 'postgresql://u:p@localhost:5432/nfrguide_dev';

const original = process.env.DATABASE_POOL_LIMIT;
afterEach(() => {
  if (original === undefined) delete process.env.DATABASE_POOL_LIMIT;
  else process.env.DATABASE_POOL_LIMIT = original;
});

describe('FINAL-SEO-RELEASE-01 Prisma pool bound', () => {
  it('bounds a remote target regardless of NODE_ENV', () => {
    const bounded = boundedDatabaseUrl(CLOUD);
    expect(bounded).toBeDefined();
    expect(bounded).toContain('connection_limit=2');
    expect(bounded).toContain('pool_timeout=30');
    // The existing query string is preserved, not replaced.
    expect(bounded).toContain('sslmode=require');
    expect(bounded!.startsWith(CLOUD)).toBe(true);
  });

  it('leaves a local database on Prisma’s default pool', () => {
    expect(boundedDatabaseUrl(LOCAL)).toBeUndefined();
    expect(boundedDatabaseUrl('postgresql://u:p@127.0.0.1:5432/nfrguide_test')).toBeUndefined();
    expect(boundedDatabaseUrl('postgresql://u:p@db.local:5432/x')).toBeUndefined();
  });

  it('never overrides an explicit connection_limit', () => {
    expect(boundedDatabaseUrl(`${CLOUD}&connection_limit=10`)).toBeUndefined();
    expect(boundedDatabaseUrl('postgresql://u:p@host:5432/d?connection_limit=1')).toBeUndefined();
  });

  it('is configurable through DATABASE_POOL_LIMIT', () => {
    process.env.DATABASE_POOL_LIMIT = '8';
    expect(boundedDatabaseUrl(CLOUD)).toContain('connection_limit=8');
    // A nonsense value falls back to the conservative default rather than
    // producing `connection_limit=NaN`, which Prisma would reject at startup.
    for (const bad of ['', 'many', '0', '-3']) {
      process.env.DATABASE_POOL_LIMIT = bad;
      expect(boundedDatabaseUrl(CLOUD), bad).toContain('connection_limit=2');
    }
  });

  it('appends with the right separator and fails safe on an unparseable URL', () => {
    const noQuery = 'postgresql://u:p@pg.example.com:5432/db';
    expect(boundedDatabaseUrl(noQuery)).toBe(`${noQuery}?connection_limit=2&pool_timeout=30`);
    // An unreadable URL is treated as remote: a pool that is too small is a
    // slow page, a pool that is too large is a dead database.
    expect(boundedDatabaseUrl('not a url')).toContain('connection_limit=2');
    expect(boundedDatabaseUrl(undefined)).toBeUndefined();
    expect(boundedDatabaseUrl('')).toBeUndefined();
  });
});

/**
 * FINAL-SEO-RELEASE-01 §1 — the public IndexNow key verification route.
 *
 * IndexNow authenticates a submission by fetching `keyLocation` and comparing
 * its body to the submitted key, so this route is the only thing that makes a
 * submission accepted. It must serve the key as plain text with no caching (a
 * cached 404 from before the key was configured would keep submissions
 * rejected), and it must serve NOTHING at all when the key is absent or
 * malformed rather than a 200 with an empty or invalid body, which IndexNow
 * would read as a key mismatch.
 */
describe('FINAL-SEO-RELEASE-01 IndexNow key route', () => {
  const originalKey = process.env.INDEXNOW_KEY;
  afterEach(() => {
    if (originalKey === undefined) delete process.env.INDEXNOW_KEY;
    else process.env.INDEXNOW_KEY = originalKey;
  });

  it('serves the configured key as uncached plain text', async () => {
    process.env.INDEXNOW_KEY = 'abcd1234efgh5678';
    const { GET } = await import('../app/indexnow-key.txt/route');
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('abcd1234efgh5678\n');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('text/plain');
  });

  it('serves nothing when the key is missing or malformed', async () => {
    const { GET } = await import('../app/indexnow-key.txt/route');
    for (const bad of [undefined, '', '   ', 'short', 'has space', 'bad/slash']) {
      if (bad === undefined) delete process.env.INDEXNOW_KEY;
      else process.env.INDEXNOW_KEY = bad;
      const res = GET();
      expect(res.status, String(bad)).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
});
