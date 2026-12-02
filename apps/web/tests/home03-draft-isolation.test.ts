import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';

/**
 * HOME-03.01 — complete draft isolation for a Global Block's public-facing
 * configuration.
 *
 * THE DEFECT. GB-02 separated draft and published CONTENT and PLACEMENTS, then
 * wrote presentation type, media, the article reference, priority and both
 * schedule bounds straight to the scalar columns on every draft save. All seven
 * took effect on the LIVE block at once: shortening a campaign window or
 * swapping a promotional image published that change with nobody pressing
 * Publish.
 *
 * Every assertion below is the SAME SHAPE: change the setting in the draft,
 * prove the live block is untouched, publish, prove it moved. The four
 * immediate operational controls — enable, disable, archive, restore — are
 * asserted to have stayed immediate, because the requirement keeps them so.
 *
 * ISOLATED DATABASE ONLY; `vitest.config.ts` blanks `DATABASE_URL` otherwise
 * and these describes skip. Production is never contacted.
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
  } catch { available = false; }
}

const suite = available && db && svc ? describe : describe.skip;
const TAG = `h03${Math.random().toString(36).slice(2, 8)}`;
const ADMIN = { id: '', roles: ['super_admin'] as never };

const para = (text: string) => ({ type: 'paragraph', text });
const cta = (href: string, label: string) => ({
  type: 'ctaGroup',
  buttons: [{ label, href, style: 'primary' }],
});

/** The known-good published starting point every test below departs from. */
const BASE = {
  type: 'MESSAGE' as const,
  body: [para('Published copy.'), cta('https://example.com/published', 'Published CTA')],
  placementRules: [{ placement: 'homepage-top', mode: 'all' as const, targets: [] }],
  mediaUrl: '/assets/images/published.jpg',
  mediaAlt: 'Published image',
  priority: 10,
  startsAt: null,
  endsAt: null,
};

suite('HOME-03.01 — draft isolation of public-facing configuration', () => {
  let n = 0;

  beforeAll(async () => {
    const u = await db!.user.create({
      data: { email: `${TAG}@example.test`, name: `H03 Admin ${TAG}`, status: 'ACTIVE' },
    });
    ADMIN.id = u.id as never;
  });

  afterAll(async () => {
    await db!.globalBlock.deleteMany({ where: { internalName: { startsWith: `H03 ${TAG}` } } });
    await db!.auditLog.deleteMany({ where: { actorId: ADMIN.id as string } });
    await db!.user.deleteMany({ where: { id: ADMIN.id as string } });
    await db!.$disconnect();
  });

  /** A block published with `BASE`, enabled, and visible at `homepage-top`. */
  const publishedBlock = async (over: Record<string, unknown> = {}) => {
    n += 1;
    const name = `H03 ${TAG} ${n}`;
    const { id } = await svc!.createGlobalBlock(ADMIN as never, { internalName: name, ...BASE, ...over } as never);
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
    await svc!.publishGlobalBlock(ADMIN as never, id);
    return { id, name };
  };

  /** Save a draft that differs from `BASE` in exactly the given ways. */
  const saveDraft = (id: string, name: string, over: Record<string, unknown>) =>
    svc!.saveGlobalBlockDraft(ADMIN as never, id, { internalName: name, ...BASE, ...over } as never);

  /** What the database actually holds for the published side. */
  const live = (id: string) => db!.globalBlock.findUniqueOrThrow({
    where: { id },
    select: {
      type: true, mediaUrl: true, mediaAlt: true, priority: true,
      startsAt: true, endsAt: true, publishedBody: true, publishedPlacements: true,
    },
  });

  /* ── The seven fields that used to leak ───────────────────────── */

  it('PRIORITY does not reach the live block on a draft save', async () => {
    const { id, name } = await publishedBlock();
    expect((await live(id)).priority).toBe(10);

    await saveDraft(id, name, { priority: 99 });
    expect((await live(id)).priority, 'priority leaked to the published row').toBe(10);
    expect((await svc!.getGlobalBlock(id))?.priority, 'the editor should show the draft value').toBe(99);
    expect((await svc!.getGlobalBlock(id))?.publishedPriority).toBe(10);
    expect((await svc!.getGlobalBlock(id))?.hasUnpublishedChanges).toBe(true);

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect((await live(id)).priority).toBe(99);
  });

  it('SCHEDULING does not reach the live block on a draft save', async () => {
    const { id, name } = await publishedBlock();
    expect((await live(id)).startsAt).toBeNull();
    expect((await live(id)).endsAt).toBeNull();

    // The original failure, concretely: an editor shortens a campaign window
    // and the block disappears from the site before anyone publishes.
    const past = new Date(Date.now() - 60_000).toISOString();
    await saveDraft(id, name, { endsAt: past });

    const afterSave = await live(id);
    expect(afterSave.endsAt, 'the end of the schedule leaked').toBeNull();
    // And the proof that matters: it is still rendering.
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(true);

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect((await live(id)).endsAt).not.toBeNull();
    // Now the window has closed, so it is gone — on publish, not on save.
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
  });

  it('PRESENTATION TYPE does not reach the live block on a draft save', async () => {
    const { id, name } = await publishedBlock();
    expect((await live(id)).type).toBe('MESSAGE');

    await saveDraft(id, name, { type: 'CTA' });
    expect((await live(id)).type, 'presentation leaked').toBe('MESSAGE');
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)?.type).toBe('MESSAGE');

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect((await live(id)).type).toBe('CTA');
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)?.type).toBe('CTA');
  });

  it('MEDIA does not reach the live block on a draft save', async () => {
    const { id, name } = await publishedBlock({ type: 'FEATURED_STORY' });
    await saveDraft(id, name, { type: 'FEATURED_STORY', mediaUrl: '/assets/images/draft.jpg', mediaAlt: 'Draft image' });

    const afterSave = await live(id);
    expect(afterSave.mediaUrl, 'media URL leaked').toBe('/assets/images/published.jpg');
    expect(afterSave.mediaAlt, 'media alt leaked').toBe('Published image');
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)?.mediaUrl)
      .toBe('/assets/images/published.jpg');

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect((await live(id)).mediaUrl).toBe('/assets/images/draft.jpg');
  });

  it('CONTENT, CTA DESTINATIONS and PLACEMENTS stay isolated (GB-02, re-asserted)', async () => {
    const { id, name } = await publishedBlock();
    await saveDraft(id, name, {
      body: [para('Draft copy.'), cta('https://example.com/draft', 'Draft CTA')],
      placementRules: [
        { placement: 'homepage-top', mode: 'all', targets: [] },
        { placement: 'footer-top', mode: 'all', targets: [] },
      ],
    });

    const shown = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!;
    const json = JSON.stringify(shown.body);
    expect(json).toContain('Published copy.');
    expect(json).toContain('example.com/published');
    expect(json).not.toContain('example.com/draft');
    expect((await svc!.getActiveBlocksForPlacement('footer-top')).some((b) => b.id === id)).toBe(false);

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect(JSON.stringify((await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!.body))
      .toContain('example.com/draft');
    expect((await svc!.getActiveBlocksForPlacement('footer-top')).some((b) => b.id === id)).toBe(true);
  });

  it('publishes the WHOLE configuration atomically, in one update', async () => {
    const { id, name } = await publishedBlock();
    await saveDraft(id, name, {
      type: 'CTA',
      priority: 42,
      mediaUrl: '/assets/images/new.jpg',
      mediaAlt: 'New',
      body: [para('All new.')],
      placementRules: [{ placement: 'category-top', mode: 'all', targets: [] }],
    });

    // Nothing moved.
    const before = await live(id);
    expect([before.type, before.priority, before.mediaUrl])
      .toEqual(['MESSAGE', 10, '/assets/images/published.jpg']);

    await svc!.publishGlobalBlock(ADMIN as never, id);

    // Everything moved together.
    const after = await live(id);
    expect([after.type, after.priority, after.mediaUrl, after.mediaAlt])
      .toEqual(['CTA', 42, '/assets/images/new.jpg', 'New']);
    expect(JSON.stringify(after.publishedBody)).toContain('All new.');
    expect(JSON.stringify(after.publishedPlacements)).toContain('category-top');
    expect((await svc!.getGlobalBlock(id))?.hasUnpublishedChanges).toBe(false);
  });

  it('isolates configuration for ARTICLE-BODY REFERENCES as well as placements', async () => {
    const { id, name } = await publishedBlock();
    expect((await svc!.resolveGlobalBlockRefs([id])).get(id)?.type).toBe('MESSAGE');

    // A draft that would both restyle the block and expire it.
    await saveDraft(id, name, { type: 'CTA', endsAt: new Date(Date.now() - 60_000).toISOString() });

    const refStill = (await svc!.resolveGlobalBlockRefs([id])).get(id);
    expect(refStill, 'an expired DRAFT must not hide a published reference').toBeDefined();
    expect(refStill!.type).toBe('MESSAGE');

    await svc!.publishGlobalBlock(ADMIN as never, id);
    expect((await svc!.resolveGlobalBlockRefs([id])).size, 'now genuinely expired').toBe(0);
  });

  it('refuses to publish an invalid draft schedule', async () => {
    const { id, name } = await publishedBlock();
    // A draft can be saved half-finished; publishing is where that stops.
    await db!.globalBlock.update({
      where: { id },
      data: {
        draftConfig: {
          type: 'MESSAGE', mediaUrl: null, mediaAlt: null, articleId: null, priority: 0,
          startsAt: new Date(Date.now() + 86_400_000).toISOString(),
          endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      },
    });
    await expect(svc!.publishGlobalBlock(ADMIN as never, id)).rejects.toThrow(/after its start/i);
    // And the live block is unharmed by the refusal.
    expect((await live(id)).priority).toBe(10);
  });

  /* ── The controls that must STAY immediate ───────────────────── */

  it('ENABLE, DISABLE, ARCHIVE and RESTORE remain immediate', async () => {
    const { id } = await publishedBlock();
    const visible = async () => (await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id);
    expect(await visible()).toBe(true);

    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, false);
    expect(await visible(), 'disable must take effect at once').toBe(false);
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);
    expect(await visible(), 're-enable must take effect at once').toBe(true);

    await svc!.setGlobalBlockArchived(ADMIN as never, id, true);
    expect(await visible(), 'archive must take effect at once').toBe(false);
    await svc!.setGlobalBlockArchived(ADMIN as never, id, false);
    expect(await visible(), 'restore must take effect at once').toBe(true);
  });

  it('publishing does NOT enable a disabled block', async () => {
    const { id, name } = await publishedBlock();
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, false);
    await saveDraft(id, name, { priority: 77 });
    await svc!.publishGlobalBlock(ADMIN as never, id);

    expect((await svc!.getGlobalBlock(id))?.enabled, 'publish must not re-enable').toBe(false);
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
    // The publish itself still happened.
    expect((await live(id)).priority).toBe(77);
  });

  it('re-enabling restores only the PUBLISHED version, never a draft', async () => {
    const { id, name } = await publishedBlock();
    await saveDraft(id, name, { type: 'CTA', priority: 55, body: [para('Draft only.')] });
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, false);
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);

    const shown = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === id)!;
    expect(shown.type).toBe('MESSAGE');
    expect(JSON.stringify(shown.body)).not.toContain('Draft only.');
    expect((await live(id)).priority).toBe(10);
  });

  /* ── Legacy rows ─────────────────────────────────────────────── */

  it('a legacy block opens showing its LIVE configuration, and still renders', async () => {
    // Written exactly as the pre-GB-02 service wrote one: no draft columns at
    // all, including no `draftConfig`.
    const row = await db!.globalBlock.create({
      data: {
        internalName: `H03 ${TAG} legacy`,
        type: 'FEATURED_STORY',
        enabled: true,
        content: 'Legacy copy.',
        ctaLabel: 'Legacy link',
        ctaUrl: 'https://example.com/legacy',
        mediaUrl: '/assets/images/legacy.jpg',
        mediaAlt: 'Legacy image',
        placements: ['homepage-top'],
        priority: 7,
      },
    });

    const admin = await svc!.getGlobalBlock(row.id);
    // The draft view falls back to the live values, so the editor opens on what
    // is actually on the site rather than an empty presentation.
    expect(admin?.type).toBe('FEATURED_STORY');
    expect(admin?.priority).toBe(7);
    expect(admin?.mediaUrl).toBe('/assets/images/legacy.jpg');
    expect(admin?.hasUnpublishedChanges, 'an untouched legacy row has no pending changes').toBe(false);
    expect(admin?.isLegacy).toBe(true);

    const shown = (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === row.id);
    expect(shown, 'a legacy enabled block must still render').toBeDefined();
    expect(shown!.type).toBe('FEATURED_STORY');
  });

  it('editing a legacy block isolates its configuration too', async () => {
    const row = await db!.globalBlock.create({
      data: {
        internalName: `H03 ${TAG} legacy edit`,
        type: 'MESSAGE',
        enabled: true,
        content: 'Legacy copy.',
        placements: ['homepage-top'],
        priority: 3,
      },
    });

    await svc!.saveGlobalBlockDraft(ADMIN as never, row.id, {
      internalName: `H03 ${TAG} legacy edit`,
      type: 'CTA',
      body: [para('Converted.')],
      placementRules: [{ placement: 'homepage-top', mode: 'all', targets: [] }],
      priority: 50,
    } as never);

    const stillLive = await live(row.id);
    expect(stillLive.type, 'a legacy row must be isolated like any other').toBe('MESSAGE');
    expect(stillLive.priority).toBe(3);
    expect(JSON.stringify(
      (await svc!.getActiveBlocksForPlacement('homepage-top')).find((b) => b.id === row.id)!.body,
    )).toContain('Legacy copy.');

    await svc!.publishGlobalBlock(ADMIN as never, row.id);
    const after = await live(row.id);
    expect([after.type, after.priority]).toEqual(['CTA', 50]);
  });

  it('a block created and never published has NO live configuration', async () => {
    n += 1;
    const { id } = await svc!.createGlobalBlock(ADMIN as never, {
      internalName: `H03 ${TAG} unpublished ${n}`,
      ...BASE,
      priority: 88,
    } as never);
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, id, true);

    // The configuration is in the draft; the scalar columns keep their defaults.
    const row = await live(id);
    expect(row.priority, 'an unpublished block must not carry live priority').toBe(0);
    expect(row.mediaUrl).toBeNull();
    expect((await svc!.getGlobalBlock(id))?.priority).toBe(88);
    // And it renders nowhere, enabled or not.
    expect((await svc!.getActiveBlocksForPlacement('homepage-top')).some((b) => b.id === id)).toBe(false);
  });
});
