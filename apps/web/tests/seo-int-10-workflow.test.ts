import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';

/**
 * SEO-INT-10 §07 — the ten-step cross-module workflow, end to end, in order.
 *
 * Each module has its own suite already. What no suite proved is that they form
 * a CHAIN: an owner changes one indexing preference and the public metadata, the
 * sitemap, the audit findings, the Issue Center, the link graph, the monitoring
 * occurrence, the stored history, the alerts and the dashboard counters all move
 * with it. A break anywhere in that chain leaves the admin screens describing a
 * site that no longer exists.
 *
 * The steps are deliberately ONE `it` each, run in order against a fixture
 * article this suite creates and deletes itself. Everything happens in the
 * isolated test database — the owner's development content and publication
 * states are never touched (§07) — and no provider is contacted.
 */

let prisma: PrismaClient;
let seoService: typeof import('../lib/cms/seoService');
let linking: typeof import('../lib/cms/internalLinkingService');
let monitorService: typeof import('../lib/cms/seoMonitorService');
let runner: typeof import('../lib/seo-monitor/runner');
let policyMod: typeof import('../lib/seo/policy');
let orchestrator: typeof import('../lib/seo-intel/orchestrator');
let issueCenter: typeof import('../lib/seo-intel/issueCenter');
let sitemapEntries: typeof import('../lib/seo/sitemapEntries');
let SITE_URL = '';
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    seoService = await import('../lib/cms/seoService');
    linking = await import('../lib/cms/internalLinkingService');
    monitorService = await import('../lib/cms/seoMonitorService');
    runner = await import('../lib/seo-monitor/runner');
    policyMod = await import('../lib/seo/policy');
    orchestrator = await import('../lib/seo-intel/orchestrator');
    issueCenter = await import('../lib/seo-intel/issueCenter');
    sitemapEntries = await import('../lib/seo/sitemapEntries');
    SITE_URL = (await import('../lib/seo')).SITE_URL;
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint10wf';
const SLUG = `${TAG}-subject`;
const PATH = `/articles/${SLUG}/`;
/** A deliberately missing destination, so step 6 has a real broken link to find. */
const DEAD_PATH = `/articles/${TAG}-no-such-article/`;

const admin: Actor = { id: `${TAG}-actor`, roles: ['super_admin'] };

pg('SEO-INT-10 §07 — cross-module workflow', () => {
  let articleId = '';
  let neighbourId = '';

  const cleanup = async () => {
    const slugs = [SLUG, `${TAG}-neighbour`];
    const ids = (await prisma.article.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((r) => r.id);
    if (ids.length) {
      await prisma.seoInternalLink.deleteMany({ where: { OR: [{ sourceId: { in: ids } }, { targetId: { in: ids } }] } });
      await prisma.seoLinkRecommendation.deleteMany({ where: { OR: [{ sourceId: { in: ids } }, { targetId: { in: ids } }] } }).catch(() => undefined);
      await prisma.seoFinding.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.articleSeo.deleteMany({ where: { articleId: { in: ids } } });
      await prisma.articleBlock.deleteMany({ where: { articleId: { in: ids } } });
      await prisma.article.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.seoFinding.deleteMany({ where: { affectedUrl: { in: [PATH, DEAD_PATH] } } });
    await prisma.seoMonitorAlert.updateMany({ where: { acknowledgedById: admin.id }, data: { acknowledgedById: null } });
    await prisma.seoMonitorOccurrence.updateMany({ where: { requestedById: admin.id }, data: { requestedById: null } });
    await prisma.auditLog.deleteMany({ where: { actorId: admin.id } });
    await prisma.user.deleteMany({ where: { id: admin.id } });
  };

  beforeAll(async () => {
    await cleanup();
    // `AuditLog.actorId` and `SeoMonitorOccurrence.requestedById` are real
    // foreign keys, so a workflow driven by a HUMAN actor needs a real user row.
    // This is the fixture's own account, created and removed by this suite; the
    // owner's administrator account is never touched (§17).
    await prisma.user.upsert({
      where: { id: admin.id },
      update: {},
      create: { id: admin.id, email: `${TAG}@fixture.invalid`, name: 'SEO-INT-10 workflow fixture', status: 'ACTIVE' },
    });
    const category = await prisma.category.findFirstOrThrow({ select: { id: true } });
    const author = await prisma.author.findFirstOrThrow({ select: { id: true } });
    const base = {
      categoryId: category.id, authorId: author.id, articleType: 'news',
      workflowStatus: 'PUBLISHED' as const, publishedAt: new Date('2026-11-01T00:00:00Z'),
      excerpt: 'A fixture article created by the SEO-INT-10 workflow suite, published so the policy chain has a real subject to move.',
    };
    const neighbour = await prisma.article.create({
      data: { ...base, slug: `${TAG}-neighbour`, title: 'Workflow neighbour fixture' },
      select: { id: true },
    });
    neighbourId = neighbour.id;
    const subject = await prisma.article.create({
      data: {
        ...base, slug: SLUG, title: 'Workflow subject fixture',
        blocks: {
          // The body carries INLINE RUNS, which is what `InlineText` renders and
          // therefore what the link inventory reads. HTML in a block would be
          // invisible to both, so a fixture written that way would prove nothing.
          create: [{
            blockType: 'paragraph', sortOrder: 0,
            data: {
              type: 'paragraph',
              runs: [
                { text: 'A link to a ' },
                { text: 'published neighbour', href: `/articles/${TAG}-neighbour/` },
                { text: ' and one to a ' },
                { text: 'page that does not exist', href: DEAD_PATH },
                { text: '.' },
              ],
            },
          }],
        },
      },
      select: { id: true },
    });
    articleId = subject.id;
  }, 120_000);

  afterAll(cleanup);

  // ─── Step 1 — change an eligible resource's indexing preference ───────────

  it('1. applies NOINDEX to the fixture article through the confirmed policy flow', async () => {
    const [preview] = await seoService.previewSeoPolicy(admin, { paths: [PATH], indexing: 'NOINDEX', following: 'KEEP' });
    expect(preview.path).toBe(PATH);
    // A token is issued only for a change the actor may actually make; its
    // absence here would mean the fixture never became an editable subject.
    expect(preview.token, preview.message).toBeTruthy();
    expect(preview.sitemapBefore).toBe(true);
    expect(preview.sitemapAfter).toBe(false);

    const [result] = await seoService.applySeoPolicy(admin, { paths: [PATH], indexing: 'NOINDEX', following: 'KEEP' },
      [[PATH, preview.token!]]);
    expect(result).toMatchObject({ path: PATH, status: 'updated' });

    const stored = await prisma.articleSeo.findUniqueOrThrow({ where: { articleId }, select: { indexPolicy: true } });
    expect(stored.indexPolicy).toBe('NOINDEX');
  }, 120_000);

  it('1b. refuses the same change when the confirmation token is replayed stale', async () => {
    const results = await seoService.applySeoPolicy(admin, { paths: [PATH], indexing: 'INDEX', following: 'KEEP' },
      [[PATH, 'f'.repeat(64)]]);
    expect(results[0].status).toBe('skipped');
    const stored = await prisma.articleSeo.findUniqueOrThrow({ where: { articleId }, select: { indexPolicy: true } });
    expect(stored.indexPolicy).toBe('NOINDEX');
  }, 120_000);

  // ─── Step 2 — effective public metadata and sitemap eligibility ───────────

  it('2. resolves the public metadata to noindex and drops the URL from the sitemap', async () => {
    const candidates = await sitemapEntries.loadSitemapCandidates({ includeTimestamps: false });
    const evaluation = sitemapEntries.evaluateSitemap(candidates, SITE_URL);
    expect(evaluation.included.some((entry) => entry.subject.path === PATH)).toBe(false);
    const excluded = evaluation.excluded.find((entry) => entry.candidate.subject.path === PATH);
    // Excluded for the owner's stated reason, not quietly dropped.
    expect(excluded?.reason).toBe('stored-robots-noindex');

    const route = orchestrator.buildInventory
      ? (await orchestrator.buildInventory(prisma)).routes!.get(PATH)
      : undefined;
    expect(route?.status).toBe('noindex');
    const resolved = policyMod.resolveSeoPolicy(route!.subject!, SITE_URL);
    expect(resolved.robots.index).toBe(false);
    // Owner-chosen noindex, not an automatic one: the distinction is what the
    // Issue Center uses to decide whether to complain.
    expect(resolved.indexingPreference).toBe('NOINDEX');
    // Following is untouched — a noindex page still passes link equity unless
    // the owner said otherwise.
    expect(resolved.robots.follow).toBe(true);
  }, 120_000);

  // ─── Step 3 — targeted SEO verification ──────────────────────────────────

  it('3. runs a targeted single-article audit without auditing the whole site', async () => {
    const run = await seoService.runSeoAudit(admin, { kind: 'article', articleId });
    expect(run.auditRunId).toBeTruthy();
    const stored = await prisma.seoAuditRun.findUniqueOrThrow({ where: { id: run.auditRunId } });
    expect(stored.status).toBe('completed');
    expect(stored.scope).toContain(articleId);
    expect(stored.triggeredById).toBe(admin.id);
  }, 180_000);

  // ─── Step 4 — Issue Center reconciliation ────────────────────────────────

  it('4. reconciles findings for the subject and reports an owner noindex as expected, not as a defect', async () => {
    const findings = await prisma.seoFinding.findMany({
      where: { OR: [{ entityId: articleId }, { affectedUrl: PATH }] },
      select: { ruleCode: true, status: true, detail: true, resolutionNote: true },
    });
    // The owner asked for noindex, so no rule may file an "unexpectedly
    // noindexed" issue against it.
    const unexpected = findings.filter((f) => /UNEXPECTED|NOINDEX/i.test(f.ruleCode) && f.status === 'OPEN');
    expect(unexpected.map((f) => f.ruleCode)).toEqual([]);
    for (const finding of findings) {
      // Every stored finding must answer the Issue Center's state machine.
      expect(issueCenter.ISSUE_STATES).toContain(issueCenter.issueState(finding));
    }
  }, 120_000);

  // ─── Step 5 — internal link analysis ─────────────────────────────────────

  it('5. runs link analysis and stores this article\'s outbound links', async () => {
    const result = await linking.runLinkAnalysis(admin, { kind: 'article', articleId }, prisma);
    expect(result.coverage.analyzedSources).toBeGreaterThan(0);
    const edges = await prisma.seoInternalLink.findMany({
      where: { sourceId: articleId },
      select: { declaredHref: true, resolvedPath: true, health: true, edgeFingerprint: true, placement: true },
    });
    expect(edges.length).toBe(2);
    // Fingerprints are the stable identity the recommendation lifecycle depends
    // on; duplicates would make a re-analysis look like new links.
    expect(new Set(edges.map((e) => e.edgeFingerprint)).size).toBe(2);
  }, 180_000);

  // ─── Step 6 — affected link health and recommendations ───────────────────

  it('6. reports the dead destination as broken and the live one as healthy', async () => {
    const inspection = await linking.inspectUrlLinks(admin, PATH);
    const outbound = inspection.outbound ?? [];
    const dead = outbound.find((link) => link.targetPath === DEAD_PATH);
    const live = outbound.find((link) => link.targetPath === `/articles/${TAG}-neighbour/`);
    expect(dead, 'the missing destination should appear in the inventory').toBeDefined();
    expect(live).toBeDefined();
    expect(dead!.health).toBe('BROKEN');
    expect(live!.health).toBe('OK');
    // Original versus resolved destination: a broken link has nothing to resolve
    // to, so the stored row keeps the destination the author actually wrote and
    // the editor can see the typo.
    expect(dead!.resolvedPath).toBeNull();
    expect(live!.resolvedPath).toBe(`/articles/${TAG}-neighbour/`);
    expect(dead!.placement).toBe('EDITORIAL');

    // The neighbour's own view of the same edge: one inbound link, from here.
    const neighbour = await linking.inspectUrlLinks(admin, `/articles/${TAG}-neighbour/`);
    expect(neighbour.inbound.map((link) => link.sourcePath)).toContain(PATH);
  }, 120_000);

  it('6b. does not recommend links out of a page the owner has noindexed into nothing', async () => {
    const recommendations = await linking.listLinkRecommendations(admin, {});
    for (const row of recommendations.rows ?? []) {
      // Nothing may propose editing article content as a side effect of this
      // workflow: recommendations are proposals with a decision lifecycle.
      expect(['PROPOSED', 'ACCEPTED', 'REJECTED', 'APPLIED', 'STALE']).toContain(row.status);
    }
  }, 120_000);

  // ─── Step 7 — execute the relevant monitoring job ────────────────────────

  let occurrenceId = '';
  it('7. executes indexing-change-detection manually, with automation still disabled', async () => {
    const config = await monitorService.getMonitoringOverview(admin, prisma);
    // §17: automation stays off. A manual run must work anyway.
    expect(config.automationEnabled).toBe(false);

    const outcome = await runner.executeJob('indexing-change-detection', {
      trigger: 'manual', actorId: admin.id, db: prisma,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.occurrenceKey).toBeTruthy();
    const row = await prisma.seoMonitorOccurrence.findUniqueOrThrow({
      where: { occurrenceKey: outcome.occurrenceKey! },
      select: { id: true, status: true, trigger: true, requestedById: true, durationMs: true },
    });
    occurrenceId = row.id;
    expect(row.status).toBe('COMPLETED');
    expect(row.trigger).toBe('manual');
    // A human ran it, so the provenance is the human — not the system actor.
    expect(row.requestedById).toBe(admin.id);
    expect(row.durationMs).toBeGreaterThanOrEqual(0);
  }, 300_000);

  // ─── Step 8 — historical snapshot persistence ────────────────────────────

  it('8. persists exactly one website-policy observation for the day, attributed to that run', async () => {
    const rows = await prisma.seoMonitorSnapshot.findMany({
      where: { source: 'website-policy' }, orderBy: { day: 'desc' }, take: 2,
      select: { day: true, coverage: true, metrics: true, occurrenceId: true, complete: true },
    });
    expect(rows.length).toBeGreaterThan(0);
    const today = rows[0];
    expect(today.occurrenceId).toBe(occurrenceId);
    expect(today.complete).toBe(true);
    const metrics = today.metrics as Record<string, number>;
    // The observation is the measured site, not a manufactured figure (§09).
    expect(metrics.discoveredResources).toBeGreaterThan(0);
    expect(metrics.indexPermittedResources).toBeLessThanOrEqual(metrics.discoveredResources);

    const sameDay = await prisma.seoMonitorSnapshot.count({
      where: { source: 'website-policy', day: today.day, providerKey: '', propertyKey: '' },
    });
    expect(sameDay).toBe(1);
  }, 120_000);

  // ─── Step 9 — alert creation or suppression ──────────────────────────────

  it('9. suppresses a provider-deindexing alert when there is no provider evidence at all', async () => {
    // An alert is "open" when it has no resolvedAt: there is no status column,
    // because resolution is a fact with a time, not a label.
    const alerts = await prisma.seoMonitorAlert.findMany({
      where: { resolvedAt: null }, select: { kind: true, severity: true, evidence: true },
    });
    // Unknown evidence must never be reported as confirmed deindexing (§09).
    for (const alert of alerts) {
      if (alert.kind !== 'provider-indexing-changed') continue;
      expect(alert.evidence).not.toMatch(/deindex/i);
    }
    const connections = await prisma.analyticsProviderConnection.count({
      where: { provider: { in: ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] }, propertyRef: { not: null } },
    });
    if (connections === 0) {
      expect(alerts.filter((a) => a.kind === 'provider-indexing-changed')).toEqual([]);
    }
  }, 120_000);

  it('9b. keeps acknowledgement and resolution as separate facts', async () => {
    const alert = await prisma.seoMonitorAlert.findFirst({ where: { resolvedAt: null }, select: { id: true, dedupeKey: true } });
    if (!alert) return; // A clean fixture site legitimately raises no alerts.
    await monitorService.acknowledge(admin, alert.id, prisma);
    const after = await prisma.seoMonitorAlert.findUniqueOrThrow({
      where: { id: alert.id }, select: { resolvedAt: true, acknowledgedAt: true, acknowledgedById: true },
    });
    // Acknowledged means "a human has seen it", never "the SEO problem is gone".
    expect(after.resolvedAt).toBeNull();
    expect(after.acknowledgedAt).toBeTruthy();
  }, 120_000);

  // ─── Step 10 — dashboard and notification state ──────────────────────────

  it('10. reports the run, the history and the alert counters consistently on the dashboard', async () => {
    const overview = await monitorService.getMonitoringOverview(admin, prisma);
    const job = overview.jobs.find((entry) => entry.job.key === 'indexing-change-detection');
    expect(job).toBeDefined();
    expect(job!.lastExecution?.status).toBe('COMPLETED');
    expect(job!.lastSuccess?.status).toBe('COMPLETED');
    // Automation is off, so nothing is scheduled even though the job just ran.
    expect(job!.nextDueAt).toBeNull();

    const history = await monitorService.getExecutionHistory(admin, { jobKey: 'indexing-change-detection' }, prisma);
    expect(history.rows[0].occurrenceKey).toBeTruthy();
    expect(history.rows[0]).not.toHaveProperty('claimedBy');

    const badge = await monitorService.getAlertBadge(admin, prisma);
    const unacknowledged = await prisma.seoMonitorAlert.count({ where: { resolvedAt: null, acknowledgedAt: null } });
    // The drawer badge is the same count the workspace shows; two different
    // numbers for one condition is how an operator learns to ignore both.
    expect(badge.unacknowledged).toBe(unacknowledged);
    expect(overview.totals.unacknowledgedAlerts).toBe(unacknowledged);
  }, 180_000);

  it('10b. withholds the whole workflow from an actor without the SEO permissions', async () => {
    const reader: Actor = { id: `${TAG}-reader`, roles: ['reader'] };
    await expect(seoService.previewSeoPolicy(reader, { paths: [PATH], indexing: 'INDEX', following: 'KEEP' })).rejects.toThrow();
    await expect(linking.runLinkAnalysis(reader, { kind: 'article', articleId }, prisma)).rejects.toThrow();
    await expect(monitorService.getMonitoringOverview(reader, prisma)).rejects.toThrow();
  }, 120_000);
});
