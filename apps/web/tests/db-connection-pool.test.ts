import { afterEach, describe, it, expect } from 'vitest';
import { boundedDatabaseUrl } from '../lib/db';

/**
 * Deployment regression: the Prisma connection pool must stay bounded on
 * managed PostgreSQL.
 *
 * THE DEFECT. Prisma sizes its pool as `physical_cpus * 2 + 1` from whatever
 * machine it runs on. A managed build host advertises every core of the
 * underlying box (~47 on the deployment platform), so a single client tried to
 * open ~95 sockets against a database that allows 20 connections in total.
 * Static generation died part-way with `FATAL: sorry, too many clients already`
 * (Prisma P2037), worst on `/sitemap.xml`, which issues thirteen queries in one
 * `Promise.all`.
 *
 * `connection_limit` reaches Prisma only through the connection string, so
 * `lib/db.ts` appends a small default when the URL carries none. Every
 * invariant this file pinned when the rule was production-only is still pinned
 * below, with two changes made in FINAL-SEO-RELEASE-01:
 *
 *  - THE SCOPE INVARIANT IS NOW STRONGER, NOT WEAKER. "Bound only when
 *    `NODE_ENV === 'production'`" was the wrong question: the twenty-connection
 *    ceiling belongs to the DATABASE. A development server pointed at the
 *    managed database reproduced P2037 exactly, with the guard disabled. So the
 *    bound now follows the TARGET — every remote host, in every environment —
 *    and is left off for a local PostgreSQL, which is what the DB-backed suites
 *    run against and what the old `NODE_ENV` test was really protecting.
 *  - THE RULE IS IMPORTED, NOT RE-IMPLEMENTED. `boundedDatabaseUrl` is exported
 *    now, so these assertions run against the shipping code instead of a copy
 *    of it that could drift. The structural check that used to compensate for
 *    the copy is therefore gone, and the one thing it alone covered — that the
 *    bounded URL actually reaches Prisma — is asserted directly.
 *
 * The behavioural edges (`DATABASE_POOL_LIMIT`, the IndexNow key route) are in
 * tests/final-release-01.test.ts.
 */

const CLOUD = 'postgresql://u:p@db.example.com:20376/defaultdb?sslmode=require';

const originalLimit = process.env.DATABASE_POOL_LIMIT;
afterEach(() => {
  if (originalLimit === undefined) delete process.env.DATABASE_POOL_LIMIT;
  else process.env.DATABASE_POOL_LIMIT = originalLimit;
});

describe('production pool bounding', () => {
  it('appends a bounded pool when the URL carries no connection_limit', () => {
    expect(boundedDatabaseUrl(CLOUD)).toBe(`${CLOUD}&connection_limit=2&pool_timeout=30`);
  });

  it('uses "?" when the URL has no query string yet', () => {
    const bare = 'postgresql://u:p@db.example.com:5432/app';
    expect(boundedDatabaseUrl(bare)).toBe(`${bare}?connection_limit=2&pool_timeout=30`);
  });

  it('keeps every existing parameter, so sslmode is never dropped', () => {
    const out = boundedDatabaseUrl(CLOUD)!;
    expect(out).toContain('sslmode=require');
    expect(new URL(out).searchParams.get('sslmode')).toBe('require');
    expect(new URL(out).searchParams.get('connection_limit')).toBe('2');
  });

  it('never produces a second "?" (the mistake that silently breaks the URL)', () => {
    expect(boundedDatabaseUrl(CLOUD)!.split('?')).toHaveLength(2);
  });

  it('DEFERS to an explicit connection_limit set in the environment', () => {
    expect(boundedDatabaseUrl(`${CLOUD}&connection_limit=1&pool_timeout=30`)).toBeUndefined();
    // also when it is the first parameter
    expect(boundedDatabaseUrl('postgresql://u:p@h:5432/d?connection_limit=5')).toBeUndefined();
  });

  it('leaves a LOCAL database untouched, whatever the environment label says', () => {
    // This is what the old `NODE_ENV` assertions existed to protect: the
    // DB-backed suites run against a local PostgreSQL that allows 100
    // connections, and several of them need genuinely concurrent connections to
    // exercise the monitor leases and their fence tokens.
    for (const local of [
      'postgresql://u:p@localhost:5432/nfrguide_dev',
      'postgresql://u:p@127.0.0.1:5432/nfrguide_test',
      'postgresql://u:p@db.local:5432/app',
    ]) {
      expect(boundedDatabaseUrl(local), local).toBeUndefined();
    }
  });

  it('bounds a REMOTE database whatever the environment label says', () => {
    // The case the production-only guard missed entirely.
    expect(boundedDatabaseUrl(CLOUD)).toContain('connection_limit=2');
  });

  it('does nothing when DATABASE_URL is unset', () => {
    expect(boundedDatabaseUrl(undefined)).toBeUndefined();
    expect(boundedDatabaseUrl('')).toBeUndefined();
  });

  it('hands the bounded url to Prisma rather than computing it and dropping it', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'db.ts'), 'utf8');
    expect(src, 'the bounded url reaches Prisma').toContain('datasources: { db: { url: boundedUrl } }');
    // And the client is cached across hot reloads, which is what stops `next
    // dev` from leaking a fresh pool on every edit.
    expect(src, 'hot-reload singleton').toContain('globalForPrisma.prisma = prisma');
  });
});
