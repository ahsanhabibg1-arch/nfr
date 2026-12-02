import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient, WorkflowStatus } from '@prisma/client';

/**
 * GB-02 — the database-backed behaviour: draft/published isolation, targeted
 * placements, scheduling, batched reference resolution, usage tracking, safe
 * deletion and authorisation.
 *
 * ISOLATED DATABASE ONLY. `vitest.config.ts` blanks `DATABASE_URL` unless a
 * dedicated test database is configured, in which case these describes skip.
 * Every row is created under a random tag and removed afterwards, so the suite
 * neither depends on nor disturbs seeded data. Production is never contacted.
 *
 * The acceptance scenarios in §17 map onto the describes below: A (create,
 * draft, publish), B (specific targeting), C/D (references and central
 * update), F (lifecycle and usage), H (security and failure), I (legacy).
 */

let db: PrismaClient | undefined;
let svc: typeof import('../lib/cms/globalBlockService') | undefined;
let available = false;

if (process.env.DATABASE_URL) {
  db = new PrismaClient();
  try {
    await db.$queryRaw`SELECT 1`;
    available = true;
    svc = await import('../lib/cms/globalBlockService');
  } catch {
    available = false;
  }
}

const suite = available && db && svc ? describe : describe.skip;
const TAG = `gb02${Math.random().toString(36).slice(2, 8)}`;

/** A super_admin actor, which is what `system.config` requires. */
const ADMIN = { id: '', roles: ['super_admin'] as never };
/** An author: holds article permissions, NOT `system.config`. */
const AUTHOR = { id: '', roles: ['author'] as never };

const heading = (text: string) => ({ type: 'heading', level: 2, text });
const para = (text: string) => ({ type: 'paragraph', text });
const ctaGroup = (href = 'https://example.com/watch', label = 'Watch Now') => ({
  type: 'ctaGroup',
  buttons: [{ label, href, style: 'primary' }],
});

interface Ctx {
  categoryId: string;
  subcategoryId: string;
  otherCategoryId: string;
  articleId: string;
  authorId: string;
  createdBlockIds: string[];
}
let c: Ctx;

suite('GB-02 — global block lifecycle, placement and references', () => {
  beforeAll(async () => {
    for (const actor of [ADMIN, AUTHOR]) {
      const u = await db!.user.create({
        data: { email: `${TAG}-${actor.roles[0]}@example.test`, name: `GB02 ${actor.roles[0]} ${TAG}`, status: 'ACTIVE' },
      });
      actor.id = u.id as never;
    }

    const author = await db!.author.create({
      data: { name: `GB02 Author ${TAG}`, slug: `gb02-author-${TAG}`, role: 'Staff Writer' },
    });
    const cat = await db!.category.create({ data: { name: `GB02 Plan ${TAG}`, slug: `gb02-plan-${TAG}` } });
    const other = await db!.category.create({ data: { name: `GB02 Other ${TAG}`, slug: `gb02-other-${TAG}` } });
    const sub = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `GB02 Streaming ${TAG}`, slug: `gb02-streaming-${TAG}`, sortOrder: 1 },
    });
    const article = await db!.article.create({
      data: {
        slug: `${TAG}-article`,
        title: `GB02 Article ${TAG}`,
        excerpt: 'fixture',
        articleType: 'news',
        workflowStatus: WorkflowStatus.PUBLISHED,
        authorId: author.id,
        categoryId: cat.id,
        publishedAt: new Date(),
      },
    });

    c = {
      categoryId: cat.id,
      subcategoryId: sub.id,
      otherCategoryId: other.id,
      articleId: article.id,
      authorId: author.id,
      createdBlockIds: [],
    };
  });

  afterAll(async () => {
    await db!.articleBlock.deleteMany({ where: { articleId: c.articleId } });
    await db!.article.deleteMany({ where: { slug: { startsWith: `${TAG}-` } } });
    await db!.globalBlock.deleteMany({ where: { internalName: { startsWith: `GB02 ${TAG}` } } });
    await db!.subcategory.deleteMany({ where: { categoryId: { in: [c.categoryId, c.otherCategoryId] } } });
    await db!.category.deleteMany({ where: { id: { in: [c.categoryId, c.otherCategoryId] } } });
    await db!.author.deleteMany({ where: { id: c.authorId } });
    await db!.auditLog.deleteMany({ where: { actorId: { in: [ADMIN.id as string, AUTHOR.id as string] } } });
    await db!.user.deleteMany({ where: { id: { in: [ADMIN.id as string, AUTHOR.id as string] } } });
    await db!.$disconnect();
  });

  let n = 0;
  const newBlock = async (over: Record<string, unknown> = {}) => {
    n += 1;
    const { id } = await svc!.createGlobalBlock(ADMIN as never, {
      internalName: `GB02 ${TAG} block ${n}`,
      type: 'CTA',
      body: [heading('NFR Live Streaming'), para('Where to watch every round.'), ctaGroup()],
      ...over,
    } as never);
    c.createdBlockIds.push(id);
    return id;
  };

  /* ── Scenario A ───────────────────────────────────────────────── */

  describe('Scenario A — create, draft, preview, publish', () => {
    it('creates a DRAFT that is invisible publicly, even when enabled', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      const row = await svc!.getGlobalBlock(id);
      expect(row?.status).toBe('draft');
      // A brand-new rich block is NOT a legacy block. It has a draftBody and no
      // publishedBody, which satisfies the published-content test for "legacy"
      // while being nothing of the sort - the badge asks a different question.
      expect(row?.isLegacy).toBe(false);
      expect(row?.enabled).toBe(false);
      expect(row?.publishedBody).toEqual([]);

      // Enabling an unpublished block must not publish it.
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      expect(await svc!.getActiveBlocksForPlacement('homepage-top')).toEqual([]);
    });

    it('publishes content and placements together, and only then renders', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);

      const live = await svc!.getActiveBlocksForPlacement('homepage-top');
      const mine = live.find((b) => b.id === id);
      expect(mine).toBeDefined();
      expect(mine!.body).toHaveLength(3);
      expect(mine!.body[2]).toMatchObject({ type: 'ctaGroup' });
    });

    it('refuses to publish an empty block with an actionable message', async () => {
      const id = await newBlock({ body: [] });
      await expect(svc!.publishGlobalBlock(ADMIN as never, id)).rejects.toThrow(/no content to publish/i);
    });

    it('refuses an unsafe CTA destination at save time (Scenario H)', async () => {
      // The message comes from `ctaSchema`'s own href refinement, which runs
      // inside the body validation and names the offending field — e.g.
      // "0.buttons.0.href: Use an https:// address…". That is the primary gate;
      // the explicit sweep in `validateBody` is defence in depth behind it.
      await expect(newBlock({ body: [ctaGroup('javascript:alert(1)')] })).rejects.toThrow(/https:\/\/ address/i);
      await expect(newBlock({ body: [ctaGroup('http://example.com/x')] })).rejects.toThrow(/https:\/\/ address/i);
      // Whichever path rejects, the reference is named so an editor can find it.
      await expect(newBlock({ body: [ctaGroup('data:text/html,x')] })).rejects.toThrow(/buttons/i);
    });

    it('refuses a Global Block that contains a Global Block reference (recursion)', async () => {
      await expect(newBlock({
        body: [{ type: 'globalBlockRef', blockId: '11111111-2222-4333-8444-555555555555' }],
      })).rejects.toThrow();
    });

    it('validates the scheduling window', async () => {
      await expect(newBlock({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      })).rejects.toThrow(/after its start/i);
    });
  });

  /* ── Scenario D — draft/published isolation ───────────────────── */

  describe('Scenario D — a draft save does not touch the live block', () => {
    it('keeps the PUBLISHED content and placements until Publish is pressed', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);

      // Change the CTA destination and add a placement, in the DRAFT only.
      await svc!.saveGlobalBlockDraft(ADMIN as never, id, {
        internalName: `GB02 ${TAG} block ${n}`,
        type: 'CTA',
        body: [heading('Updated'), ctaGroup('https://example.com/changed', 'Watch Live')],
        placementRules: [{ placement: 'homepage-top' }, { placement: 'homepage-bottom' }],
      } as never);

      const live = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!;
      expect(JSON.stringify(live.body)).toContain('example.com/watch');
      expect(JSON.stringify(live.body)).not.toContain('example.com/changed');
      // The new placement has NOT leaked into the published set.
      expect((await svc!.getActiveBlocksForPlacement('homepage-bottom')).some((b) => b.id === id)).toBe(false);

      const row = await svc!.getGlobalBlock(id);
      expect(row?.hasUnpublishedChanges).toBe(true);

      // Publishing moves both, atomically.
      await svc!.publishGlobalBlock(ADMIN as never, id);
      const after = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!;
      expect(JSON.stringify(after.body)).toContain('example.com/changed');
      expect((await svc!.getActiveBlocksForPlacement('homepage-bottom')).some((b) => b.id === id)).toBe(true);
      expect((await svc!.getGlobalBlock(id))?.hasUnpublishedChanges).toBe(false);
    });
  });

  /* ── Scenario B — targeting ───────────────────────────────────── */

  describe('Scenario B — all-pages and specific-page targeting', () => {
    const publishTargeted = async (rules: unknown) => {
      const id = await newBlock({ placementRules: rules });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);
      return id;
    };

    it('renders on the SELECTED category and not on an unrelated one', async () => {
      const id = await publishTargeted([{
        placement: 'category-top',
        mode: 'specific',
        targets: [{ entityType: 'category', entityId: c.categoryId, label: 'Plan & Watch' }],
      }]);
      expect((await svc!.getActiveBlocksForPlacement('category-top', c.categoryId)).some((b) => b.id === id)).toBe(true);
      expect((await svc!.getActiveBlocksForPlacement('category-top', c.otherCategoryId)).some((b) => b.id === id)).toBe(false);
      // And not on a different placement family at all.
      expect((await svc!.getActiveBlocksForPlacement('subcategory-top', c.categoryId)).some((b) => b.id === id)).toBe(false);
    });

    it('renders on the SELECTED subcategory', async () => {
      const id = await publishTargeted([{
        placement: 'subcategory-top',
        mode: 'specific',
        targets: [{ entityType: 'subcategory', entityId: c.subcategoryId }],
      }]);
      expect((await svc!.getActiveBlocksForPlacement('subcategory-top', c.subcategoryId)).some((b) => b.id === id)).toBe(true);
      expect((await svc!.getActiveBlocksForPlacement('subcategory-top', 'some-other-sub')).some((b) => b.id === id)).toBe(false);
    });

    it('renders on EVERY page of a family in all-pages mode', async () => {
      const id = await publishTargeted([{ placement: 'category-bottom', mode: 'all', targets: [] }]);
      for (const entity of [c.categoryId, c.otherCategoryId, 'anything-at-all']) {
        expect((await svc!.getActiveBlocksForPlacement('category-bottom', entity)).some((b) => b.id === id), entity).toBe(true);
      }
    });

    it('renders NOWHERE when specific mode names no page', async () => {
      const id = await publishTargeted([{ placement: 'discipline-top', mode: 'specific', targets: [] }]);
      expect((await svc!.getActiveBlocksForPlacement('discipline-top', 'any')).some((b) => b.id === id)).toBe(false);
    });

    it('refuses an incompatible target type server-side', async () => {
      await expect(newBlock({
        placementRules: [{ placement: 'category-top', mode: 'specific', targets: [{ entityType: 'article', entityId: c.articleId }] }],
      })).rejects.toThrow(/cannot target/i);
    });
  });

  /* ── Scenario G — the three previously dead placements ─────────── */

  describe('Scenario G — previously nonfunctional placements now resolve', () => {
    it.each(['rodeo-hub-top', 'event-detail', 'edition-detail'])('%s accepts and returns a published block', async (placement) => {
      const id = await newBlock({ placementRules: [{ placement, mode: 'all', targets: [] }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);
      expect((await svc!.getActiveBlocksForPlacement(placement, 'entity-1')).some((b) => b.id === id)).toBe(true);
    });

    it('existing homepage, footer and article-end placements still work', async () => {
      for (const placement of ['homepage-top', 'homepage-bottom', 'footer-top', 'article-end']) {
        const id = await newBlock({ placementRules: [{ placement, mode: 'all', targets: [] }] });
        await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
        await svc!.publishGlobalBlock(ADMIN as never, id);
        expect((await svc!.getActiveBlocksForPlacement(placement, c.articleId)).some((b) => b.id === id), placement).toBe(true);
      }
    });
  });

  /* ── Scenario C — article references ──────────────────────────── */

  describe('Scenario C — article body references', () => {
    const publishedBlock = async () => {
      const id = await newBlock();
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);
      return id;
    };

    it('resolves a published reference in ONE batched query', async () => {
      const [a, b] = [await publishedBlock(), await publishedBlock()];
      const map = await svc!.resolveGlobalBlockRefs([a, b, a]);
      expect(map.size).toBe(2);
      expect(map.get(a)?.body).toHaveLength(3);
    });

    it('resolves NOTHING for an unpublished, disabled, archived or missing reference', async () => {
      const unpublished = await newBlock();
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, unpublished, true);

      const disabled = await publishedBlock();
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, disabled, false);

      const archived = await publishedBlock();
      await svc!.setGlobalBlockArchived(ADMIN as never, archived, true);

      const map = await svc!.resolveGlobalBlockRefs([
        unpublished, disabled, archived, '11111111-2222-4333-8444-555555555555',
      ]);
      expect(map.size).toBe(0);
    });

    it('resolves nothing OUTSIDE the scheduling window, and something inside it', async () => {
      const future = await newBlock({ startsAt: new Date(Date.now() + 86_400_000).toISOString() });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, future, true);
      await svc!.publishGlobalBlock(ADMIN as never, future);
      expect((await svc!.resolveGlobalBlockRefs([future])).size).toBe(0);

      const expired = await newBlock({ endsAt: new Date(Date.now() - 1_000).toISOString() });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, expired, true);
      await svc!.publishGlobalBlock(ADMIN as never, expired);
      expect((await svc!.resolveGlobalBlockRefs([expired])).size).toBe(0);

      const current = await publishedBlock();
      expect((await svc!.resolveGlobalBlockRefs([current])).size).toBe(1);
    });

    it('the same visibility rules govern placements and references alike', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }], endsAt: new Date(Date.now() - 1_000).toISOString() });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
      expect((await svc!.resolveGlobalBlockRefs([id])).size).toBe(0);
    });

    it('a central republish reaches every reference, because the article stores an ID', async () => {
      const id = await publishedBlock();
      // The article holds a reference, not a copy.
      await db!.articleBlock.create({
        data: { articleId: c.articleId, sortOrder: 900, blockType: 'globalBlockRef', data: { type: 'globalBlockRef', blockId: id } },
      });

      await svc!.saveGlobalBlockDraft(ADMIN as never, id, {
        internalName: `GB02 ${TAG} block republished`,
        type: 'CTA',
        body: [para('Updated centrally.'), ctaGroup('https://example.com/new-destination', 'Watch Live')],
      } as never);
      // Before publishing, the reference still resolves to the old version.
      expect(JSON.stringify((await svc!.resolveGlobalBlockRefs([id])).get(id)!.body)).toContain('example.com/watch');

      await svc!.publishGlobalBlock(ADMIN as never, id);
      const after = (await svc!.resolveGlobalBlockRefs([id])).get(id)!;
      expect(JSON.stringify(after.body)).toContain('example.com/new-destination');
      expect(JSON.stringify(after.body)).not.toContain('example.com/watch');

      await db!.articleBlock.deleteMany({ where: { articleId: c.articleId, sortOrder: 900 } });
    });
  });

  /* ── Scenario F — usage and safe deletion ─────────────────────── */

  describe('Scenario F — usage tracking and safe deletion', () => {
    it('reports placements and article references', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.publishGlobalBlock(ADMIN as never, id);
      await db!.articleBlock.create({
        data: { articleId: c.articleId, sortOrder: 901, blockType: 'globalBlockRef', data: { type: 'globalBlockRef', blockId: id } },
      });

      const usage = await svc!.getGlobalBlockUsage(id);
      expect(usage.placements.map((p) => p.placement)).toContain('homepage-top');
      expect(usage.articles.map((a) => a.id)).toContain(c.articleId);
      expect(usage.totalReferences).toBeGreaterThan(0);

      await db!.articleBlock.deleteMany({ where: { articleId: c.articleId, sortOrder: 901 } });
    });

    it('REFUSES permanent deletion while an article references the block', async () => {
      const id = await newBlock();
      await db!.articleBlock.create({
        data: { articleId: c.articleId, sortOrder: 902, blockType: 'globalBlockRef', data: { type: 'globalBlockRef', blockId: id } },
      });

      await expect(svc!.deleteGlobalBlock(ADMIN as never, id)).rejects.toThrow(/cannot be deleted/i);
      // And nothing was cascaded: the article's content is untouched.
      expect(await db!.articleBlock.count({ where: { articleId: c.articleId, sortOrder: 902 } })).toBe(1);
      expect(await svc!.getGlobalBlock(id)).not.toBeNull();

      // Once the reference is gone, deletion succeeds.
      await db!.articleBlock.deleteMany({ where: { articleId: c.articleId, sortOrder: 902 } });
      await svc!.deleteGlobalBlock(ADMIN as never, id);
      expect(await svc!.getGlobalBlock(id)).toBeNull();
    });

    it('serializes concurrent reference creation with permanent deletion', async () => {
      const id = await newBlock();
      const { lockGlobalBlockReferences } = await import('../lib/cms/globalBlockIntegrity');
      let locked!: () => void;
      let release!: () => void;
      const hasLock = new Promise<void>((resolve) => { locked = resolve; });
      const mayCommit = new Promise<void>((resolve) => { release = resolve; });

      const creatingReference = db!.$transaction(async (tx) => {
        await lockGlobalBlockReferences(tx, [id]);
        await tx.articleBlock.create({
          data: { articleId: c.articleId, sortOrder: 903, blockType: 'globalBlockRef', data: { type: 'globalBlockRef', blockId: id } },
        });
        locked();
        await mayCommit;
      });

      await hasLock;
      const deleting = svc!.deleteGlobalBlock(ADMIN as never, id);
      // Let the reference transaction commit while deletion is waiting on the
      // shared advisory lock; deletion must then observe and preserve it.
      release();
      await creatingReference;
      await expect(deleting).rejects.toThrow(/cannot be deleted/i);
      expect(await svc!.getGlobalBlock(id)).not.toBeNull();
      expect(await db!.articleBlock.count({ where: { articleId: c.articleId, sortOrder: 903 } })).toBe(1);
      await db!.articleBlock.deleteMany({ where: { articleId: c.articleId, sortOrder: 903 } });
    });

    it('duplicates as an INDEPENDENT, unpublished, disabled draft', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);

      const { id: copyId } = await svc!.duplicateGlobalBlock(ADMIN as never, id);
      c.createdBlockIds.push(copyId);
      const copy = await svc!.getGlobalBlock(copyId);
      expect(copy?.status).toBe('draft');
      expect(copy?.enabled).toBe(false);
      expect(copy?.publishedAt).toBeNull();
      expect(copy?.internalName).toContain('(copy)');
      // The copied placements exist on the DRAFT but are not live.
      expect(copy?.draftPlacements.map((p) => p.placement)).toContain('homepage-top');
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === copyId)).toBe(false);
    });

    it('archives without rendering, and restores without republishing', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(true);

      await svc!.setGlobalBlockArchived(ADMIN as never, id, true);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
      expect((await svc!.getGlobalBlock(id))?.status).toBe('archived');
      await expect(svc!.publishGlobalBlock(ADMIN as never, id)).rejects.toThrow(/archived/i);

      await svc!.setGlobalBlockArchived(ADMIN as never, id, false);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(true);
    });

    it('disable removes public rendering everywhere; re-enable restores only the published version', async () => {
      const id = await newBlock({ placementRules: [{ placement: 'homepage-top' }] });
      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      await svc!.publishGlobalBlock(ADMIN as never, id);

      // An unpublished draft change sits behind the live version.
      await svc!.saveGlobalBlockDraft(ADMIN as never, id, {
        internalName: `GB02 ${TAG} disabled test`,
        type: 'CTA',
        body: [para('Draft only.')],
      } as never);

      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, false);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
      expect((await svc!.resolveGlobalBlockRefs([id])).size).toBe(0);

      await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
      const live = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!;
      // The PUBLISHED version came back — not the draft.
      expect(JSON.stringify(live.body)).not.toContain('Draft only.');
    });
  });

  /* ── Scenario H — authorisation ───────────────────────────────── */

  describe('Scenario H — authorisation is enforced server-side', () => {
    it('refuses every mutation without system.config', async () => {
      const id = await newBlock();
      const forbidden = /system\.config|not permitted/i;
      await expect(svc!.createGlobalBlock(AUTHOR as never, { internalName: 'x', type: 'MESSAGE' } as never)).rejects.toThrow(forbidden);
      await expect(svc!.saveGlobalBlockDraft(AUTHOR as never, id, { internalName: 'x', type: 'MESSAGE' } as never)).rejects.toThrow(forbidden);
      await expect(svc!.publishGlobalBlock(AUTHOR as never, id)).rejects.toThrow(forbidden);
      await expect(svc!.duplicateGlobalBlock(AUTHOR as never, id)).rejects.toThrow(forbidden);
      await expect(svc!.toggleGlobalBlockEnabled(AUTHOR as never, id, true)).rejects.toThrow(forbidden);
      await expect(svc!.setGlobalBlockArchived(AUTHOR as never, id, true)).rejects.toThrow(forbidden);
      await expect(svc!.deleteGlobalBlock(AUTHOR as never, id)).rejects.toThrow(forbidden);
    });

    it('the article picker exposes names and status but NEVER content', async () => {
      const id = await newBlock();
      const items = await svc!.listPublishableBlocksForPicker(TAG);
      const mine = items.find((i) => i.id === id);
      expect(mine).toBeDefined();
      expect(Object.keys(mine!).sort()).toEqual(['enabled', 'id', 'internalName', 'status']);
    });

    it('excludes archived blocks from the picker', async () => {
      const id = await newBlock();
      await svc!.setGlobalBlockArchived(ADMIN as never, id, true);
      expect((await svc!.listPublishableBlocksForPicker(TAG)).some((i) => i.id === id)).toBe(false);
    });
  });

  /* ── Scenario I — legacy rows ─────────────────────────────────── */

  describe('Scenario I — legacy blocks keep working after the migration', () => {
    let legacyIds: string[] = [];

    beforeEach(() => { legacyIds = []; });

    afterAll(async () => {
      if (legacyIds.length) await db!.globalBlock.deleteMany({ where: { id: { in: legacyIds } } });
    });

    it.each(['MESSAGE', 'CTA', 'FEATURED_STORY'] as const)(
      'a pre-GB-02 %s block still renders from its old columns',
      async (type) => {
        // Written exactly as the pre-GB-02 service wrote one: a `content`
        // string, a single CTA pair, flat placements, and all six new columns
        // NULL. No publishedAt, because that column did not exist.
        const row = await db!.globalBlock.create({
          data: {
            internalName: `GB02 ${TAG} legacy ${type}`,
            type,
            enabled: true,
            content: 'Legacy promotional copy.',
            ctaLabel: 'Legacy link',
            ctaUrl: 'https://example.com/legacy',
            placements: ['homepage-top'],
            priority: 0,
          },
        });
        legacyIds.push(row.id);

        const live = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === row.id);
        expect(live, 'a legacy enabled block must still render').toBeDefined();
        expect(live!.body[0]).toEqual({ type: 'paragraph', text: 'Legacy promotional copy.' });
        expect(live!.body[1]).toMatchObject({ type: 'ctaGroup' });

        const admin = await svc!.getGlobalBlock(row.id);
        expect(admin?.isLegacy).toBe(true);
        // NOT reported as an unpublished draft, which would have been the
        // naive reading of three NULL columns.
        expect(admin?.status).toBe('published');
      },
    );

    it('a legacy DISABLED block stays hidden, as it was', async () => {
      const row = await db!.globalBlock.create({
        data: {
          internalName: `GB02 ${TAG} legacy disabled`,
          type: 'MESSAGE',
          enabled: false,
          content: 'Hidden.',
          placements: ['homepage-top'],
        },
      });
      legacyIds.push(row.id);
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === row.id)).toBe(false);
    });

    it('editing a legacy block starts from its live content, then converts on publish', async () => {
      const row = await db!.globalBlock.create({
        data: {
          internalName: `GB02 ${TAG} legacy convert`,
          type: 'MESSAGE',
          enabled: true,
          content: 'Original copy.',
          ctaUrl: 'https://example.com/legacy',
          ctaLabel: 'Go',
          placements: ['homepage-top'],
        },
      });
      legacyIds.push(row.id);

      // The editor loads the draft, which for a legacy row IS the live content.
      const before = await svc!.getGlobalBlock(row.id);
      expect(before?.draftBody).toHaveLength(2);
      expect(before?.draftPlacements.map((p) => p.placement)).toEqual(['homepage-top']);

      await svc!.saveGlobalBlockDraft(ADMIN as never, row.id, {
        internalName: row.internalName,
        type: 'MESSAGE',
        body: [heading('Converted'), para('Rich content now.')],
        placementRules: [{ placement: 'homepage-top' }],
      } as never);
      // Still legacy, still rendering the OLD content, until published.
      const mid = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === row.id)!;
      expect(JSON.stringify(mid.body)).toContain('Original copy.');

      await svc!.publishGlobalBlock(ADMIN as never, row.id);
      const after = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === row.id)!;
      expect(JSON.stringify(after.body)).toContain('Rich content now.');
      expect((await svc!.getGlobalBlock(row.id))?.isLegacy).toBe(false);
    });

    it('surfaces an insecure legacy URL to the administrator without changing it', async () => {
      const row = await db!.globalBlock.create({
        data: {
          internalName: `GB02 ${TAG} legacy http`,
          type: 'CTA',
          enabled: true,
          content: 'Watch.',
          ctaUrl: 'http://example.com/insecure',
          ctaLabel: 'Watch',
          placements: ['homepage-top'],
        },
      });
      legacyIds.push(row.id);

      const admin = await svc!.getGlobalBlock(row.id);
      expect(admin?.legacyUrlWarning).toMatch(/insecure http/i);
      // The stored value is untouched, and it still renders.
      expect(admin?.legacyCtaUrl).toBe('http://example.com/insecure');
      expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === row.id)).toBe(true);
    });
  });
});
