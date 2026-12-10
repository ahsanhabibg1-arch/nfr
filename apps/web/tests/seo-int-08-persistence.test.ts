import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';

/**
 * SEO-INT-08 §17 — persistence, recommendation lifecycle, partial-run safety and
 * scoped reconciliation, against the REAL isolated test database.
 *
 * `vitest.config.ts` points DATABASE_URL at the disposable test database (and
 * blanks it when there is none), so this suite self-skips rather than ever
 * touching the development or production database. Nothing here contacts a
 * provider, writes to R2, or runs a scheduled job.
 */

let prisma: PrismaClient;
let svc: typeof import('../lib/cms/internalLinkingService');
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    svc = await import('../lib/cms/internalLinkingService');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint08';
const ids = {
  user: `${TAG}-user`,
  author: `${TAG}-author`,
  category: `${TAG}-category`,
  source: `${TAG}-source`,
  target: `${TAG}-target`,
  draft: `${TAG}-draft`,
  sibling: `${TAG}-sibling`,
};
const admin: Actor = { id: ids.user, roles: ['super_admin'] };
const reader: Actor = { id: ids.user, roles: ['reader'] };

const paragraph = (text: string, href?: string) => ({
  type: 'paragraph',
  runs: href ? [{ text, href }] : [{ text }],
});

async function cleanup() {
  await prisma.seoInternalLink.deleteMany({ where: { OR: [{ sourceId: { startsWith: TAG } }, { targetId: { startsWith: TAG } }] } });
  await prisma.seoLinkRecommendation.deleteMany({ where: { OR: [{ sourceId: { startsWith: TAG } }, { targetId: { startsWith: TAG } }] } });
  await prisma.seoAuditRun.deleteMany({ where: { triggeredById: ids.user } });
  await prisma.articleBlock.deleteMany({ where: { articleId: { startsWith: TAG } } });
  await prisma.article.deleteMany({ where: { id: { startsWith: TAG } } });
  await prisma.auditLog.deleteMany({ where: { actorId: ids.user } });
  await prisma.author.deleteMany({ where: { id: ids.author } });
  await prisma.category.deleteMany({ where: { id: ids.category } });
  await prisma.user.deleteMany({ where: { id: ids.user } });
}

async function seed() {
  await prisma.user.create({ data: { id: ids.user, email: `${TAG}@example.invalid`, name: 'SEO-INT-08 fixture' } });
  await prisma.author.create({ data: { id: ids.author, slug: `${TAG}-author`, name: 'Fixture Desk', role: 'Editor' } });
  await prisma.category.create({ data: { id: ids.category, slug: `${TAG}-category`, name: 'Fixture Category' } });

  const base = {
    articleType: 'news', authorId: ids.author, categoryId: ids.category,
    createdById: ids.user, excerpt: 'Fixture excerpt for the internal linking suite.',
  };
  await prisma.article.create({ data: {
    ...base, id: ids.target, slug: `${TAG}-target`, title: 'Barrel Racing Technique Drills',
    workflowStatus: 'PUBLISHED', publishedAt: new Date('2026-01-02'),
    blocks: { create: [{ sortOrder: 0, blockType: 'paragraph', data: paragraph('Drills that build consistent barrel racing technique over a season.') }] },
  } });
  await prisma.article.create({ data: {
    ...base, id: ids.draft, slug: `${TAG}-draft`, title: 'Unpublished Fixture',
    workflowStatus: 'DRAFT',
    blocks: { create: [{ sortOrder: 0, blockType: 'paragraph', data: paragraph('Draft body.') }] },
  } });
  await prisma.article.create({ data: {
    ...base, id: ids.sibling, slug: `${TAG}-sibling`, title: 'Barrel Racing Technique Fundamentals',
    workflowStatus: 'PUBLISHED', publishedAt: new Date('2026-01-03'),
    blocks: { create: [{ sortOrder: 0, blockType: 'paragraph', data: paragraph('Fundamentals of barrel racing technique for a new competitor.') }] },
  } });
  await prisma.article.create({ data: {
    ...base, id: ids.source, slug: `${TAG}-source`, title: 'Barrel Racing Technique Overview',
    workflowStatus: 'PUBLISHED', publishedAt: new Date('2026-01-04'),
    blocks: { create: [
      { sortOrder: 0, blockType: 'paragraph', data: paragraph('Overview of barrel racing technique.') },
      { sortOrder: 1, blockType: 'paragraph', data: paragraph('See the drills', `/articles/${TAG}-target/`) },
      { sortOrder: 2, blockType: 'paragraph', data: paragraph('A link to a draft', `/articles/${TAG}-draft/`) },
    ] },
  } });
}

const linksOf = (sourceId: string) => prisma.seoInternalLink.findMany({ where: { sourceId }, orderBy: { targetPath: 'asc' } });

pg('SEO-INT-08 link graph persistence', () => {
  beforeAll(async () => { await cleanup(); await seed(); });
  afterAll(async () => { await cleanup(); });

  it('refuses to run or read without the SEO permissions', async () => {
    await expect(svc.runLinkAnalysis(reader, { kind: 'full' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.getLinkInventory(reader)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.decideRecommendation(reader, 'any-id', 'ACCEPTED')).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('stores one row per link occurrence, with declared and resolved targets and real health', async () => {
    const result = await svc.runLinkAnalysis(admin, { kind: 'full' });
    expect(result.coverage.scope).toBe(svc.LINK_ANALYSIS_SCOPE);
    expect(result.linksUpserted).toBeGreaterThan(0);

    const rows = await linksOf(ids.source);
    const toTarget = rows.find((r) => r.targetPath.includes(`${TAG}-target`));
    const toDraft = rows.find((r) => r.targetPath.includes(`${TAG}-draft`));
    expect(toTarget).toMatchObject({ placement: 'EDITORIAL', health: 'OK', anchorText: 'See the drills' });
    expect(toTarget?.resolvedPath).toBe(toTarget?.targetPath);
    expect(toTarget?.blockIndex).toBe(1);
    // Draft/published isolation: the link exists and is reported as a defect,
    // and the draft article is never itself treated as a published source.
    expect(toDraft?.health).toBe('UNPUBLISHED');
    expect(await linksOf(ids.draft)).toHaveLength(0);
  });

  it('records the run in the shared run table, distinguishable from a rule audit', async () => {
    const run = await prisma.seoAuditRun.findFirstOrThrow({
      where: { triggeredById: ids.user, scope: { startsWith: svc.LINK_ANALYSIS_SCOPE } },
      orderBy: { startedAt: 'desc' },
    });
    expect(run.status).toBe('completed');
    expect(run.engineVersion).toBeTruthy();
    const summary = run.summary as { kind?: string; coverage?: { analyzedSources?: number }; totals?: Record<string, number>; limitations?: string[] };
    expect(summary.kind).toBe('link-analysis');
    expect(summary.coverage?.analyzedSources).toBeGreaterThan(0);
    expect(summary.limitations?.length).toBeGreaterThan(0);
    // A link run never writes rule-audit scopes, so the two sets of metrics
    // cannot be confused for one another.
    expect(run.scope.startsWith(svc.LINK_ANALYSIS_SCOPE)).toBe(true);
  });

  it('paginates the inventory server-side and rejects an unknown filter value', async () => {
    const page = await svc.getLinkInventory(admin, { sourceType: 'article', size: 25, page: 1 });
    expect(page.pageSize).toBe(25);
    expect(page.rows.length).toBeLessThanOrEqual(25);
    // An unrecognised value is ignored rather than passed to the database.
    const unfiltered = await svc.getLinkInventory(admin, { health: "'; DROP TABLE x; --" });
    expect(unfiltered.total).toBe((await svc.getLinkInventory(admin)).total);
  });

  it('inspects inbound and outbound links for one path', async () => {
    const report = await svc.inspectUrlLinks(admin, `/articles/${TAG}-target/`);
    expect(report.inbound.some((l) => l.sourcePath.includes(`${TAG}-source`))).toBe(true);
    await expect(svc.inspectUrlLinks(admin, 'not-a-path')).rejects.toMatchObject({ code: 'validation' });
  });

  it('keeps a decision through a later run, and only verification marks a link inserted', async () => {
    const queue = await svc.listLinkRecommendations(admin, { status: 'PROPOSED' });
    const rec = queue.rows.find((r) => r.sourceId === ids.source && r.targetId === ids.sibling)
      ?? queue.rows.find((r) => r.sourceId.startsWith(TAG));
    expect(rec, 'the run should propose at least one fixture recommendation').toBeTruthy();

    const accepted = await svc.decideRecommendation(admin, rec!.id, 'ACCEPTED', 'Approved by the suite.');
    expect(accepted.status).toBe('ACCEPTED');

    // Accepting is not inserting: verification reads the SAVED body and finds nothing yet.
    const first = await svc.verifyRecommendationLink(admin, rec!.id);
    expect(first.inserted).toBe(false);
    expect(await prisma.seoLinkRecommendation.findUniqueOrThrow({ where: { id: rec!.id } })).toMatchObject({ status: 'ACCEPTED', verifiedAt: null });

    // A later run refreshes the evidence but never resets the decision.
    const rerun = await svc.runLinkAnalysis(admin, { kind: 'full' });
    expect(rerun.decisionsPreserved).toBeGreaterThan(0);
    const afterRerun = await prisma.seoLinkRecommendation.findUniqueOrThrow({ where: { id: rec!.id } });
    expect(['ACCEPTED', 'STALE']).toContain(afterRerun.status);

    // The editor adds the link and saves; only now is it verified as inserted.
    const blocks = await prisma.articleBlock.count({ where: { articleId: rec!.sourceId } });
    await prisma.articleBlock.create({ data: {
      articleId: rec!.sourceId, sortOrder: blocks, blockType: 'paragraph',
      data: paragraph(rec!.suggestedAnchor, rec!.targetPath),
    } });
    const verified = await svc.verifyRecommendationLink(admin, rec!.id);
    expect(verified.inserted).toBe(true);
    expect((await prisma.seoLinkRecommendation.findUniqueOrThrow({ where: { id: rec!.id } })).status).toBe('INSERTED');
  });

  it('refuses to act on a suggestion whose source changed since it was produced', async () => {
    // Simulates the real sequence: the suggestion was produced from one body,
    // the editor then changed that body, so the stored hash no longer matches.
    const row = await prisma.seoLinkRecommendation.findFirstOrThrow({
      where: { sourceId: { startsWith: TAG }, status: { in: ['PROPOSED', 'ACCEPTED'] } },
    });
    await prisma.seoLinkRecommendation.update({
      where: { id: row.id },
      data: { status: 'PROPOSED', sourceContentHash: 'a-hash-from-an-older-body' },
    });
    await expect(svc.decideRecommendation(admin, row.id, 'ACCEPTED')).rejects.toMatchObject({ code: 'validation' });
    expect((await prisma.seoLinkRecommendation.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('STALE');
  });

  it('removes a link that is gone, and only for the sources the run analyzed', async () => {
    // A link owned by a source OUTSIDE this run's scope must survive it.
    const foreign = await prisma.seoInternalLink.create({ data: {
      edgeFingerprint: `${TAG}-foreign-edge`, sourceType: 'navigation', sourceId: `${TAG}-nav`,
      sourcePath: 'navigation:header', declaredHref: `/articles/${TAG}-target/`,
      targetPath: `/articles/${TAG}-target/`, resolvedPath: `/articles/${TAG}-target/`,
      placement: 'NAVIGATION', anchorText: 'Drills', occurrenceIndex: 0, health: 'OK',
      lastSeenAt: new Date('2020-01-01'), firstSeenAt: new Date('2020-01-01'),
    } });

    const before = await linksOf(ids.source);
    const draftLink = before.find((r) => r.targetPath.includes(`${TAG}-draft`));
    expect(draftLink).toBeTruthy();
    await prisma.articleBlock.deleteMany({ where: { articleId: ids.source, sortOrder: 2 } });

    const scoped = await svc.runLinkAnalysis(admin, { kind: 'article', articleId: ids.source });
    expect(scoped.coverage.scope).toContain(ids.source);
    expect(await prisma.seoInternalLink.findUnique({ where: { id: draftLink!.id } })).toBeNull();
    // Untouched because its source was not in scope — a scoped run never
    // reconciles away another source's links.
    expect(await prisma.seoInternalLink.findUnique({ where: { id: foreign.id } })).not.toBeNull();
    await prisma.seoInternalLink.delete({ where: { id: foreign.id } });
  });

  it('marks a failed run failed and removes nothing', async () => {
    const before = await prisma.seoInternalLink.count({ where: { sourceId: { startsWith: TAG } } });
    expect(before).toBeGreaterThan(0);

    // Only the link WRITE fails; the lock, the inventory and the run row all
    // behave normally. This is the partial-run case: the run must abort before
    // reconciliation rather than halfway through it.
    const failing = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop !== 'seoInternalLink') return Reflect.get(target, prop, receiver);
        return new Proxy(Reflect.get(target, prop, receiver) as object, {
          get(inner, innerProp, innerReceiver) {
            if (innerProp === 'upsert') return () => { throw new Error('injected write failure'); };
            return Reflect.get(inner, innerProp, innerReceiver);
          },
        });
      },
    }) as PrismaClient;

    await expect(svc.runLinkAnalysis(admin, { kind: 'full' }, failing)).rejects.toThrow('injected write failure');
    expect(await prisma.seoInternalLink.count({ where: { sourceId: { startsWith: TAG } } })).toBe(before);
    const failed = await prisma.seoAuditRun.findFirstOrThrow({ where: { triggeredById: ids.user }, orderBy: { startedAt: 'desc' } });
    expect(failed.status).toBe('failed');
  });

  it('refuses a second concurrent run of the same scope instead of corrupting state', async () => {
    const results = await Promise.allSettled([
      svc.runLinkAnalysis(admin, { kind: 'full' }),
      svc.runLinkAnalysis(admin, { kind: 'full' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ code: 'validation' });
  });

  it('computes overview, diagnostics and content intelligence from stored rows', async () => {
    const overview = await svc.getLinkOverview(admin);
    expect(overview.discoveredLinks).toBeGreaterThan(0);
    expect(overview.lastAnalysis?.scope).toContain(svc.LINK_ANALYSIS_SCOPE);

    const diagnostics = await svc.getLinkDiagnostics(admin);
    const orphanIds = diagnostics.orphans.trueOrphans.map((o) => o.id);
    const weakIds = diagnostics.orphans.weakContextual.map((o) => o.id);
    // The target is linked contextually, so it is neither an orphan nor weak.
    expect(orphanIds).not.toContain(ids.target);
    expect(weakIds).not.toContain(ids.target);

    const intel = await svc.getContentIntelligence(admin);
    expect(Array.isArray(intel.clusters)).toBe(true);
    expect(intel.clusters.every((c) => c.searchEvidence === null)).toBe(true);
  });
});
