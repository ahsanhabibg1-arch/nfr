import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';

/**
 * MON-01 — the DATABASE-BACKED half: draft isolation, publication, targeting,
 * disabling and expiry for a promotional banner.
 *
 * ISOLATED DATABASE ONLY, by the same mechanism `gb02-global-blocks.test.ts`
 * uses: `vitest.config.ts` blanks `DATABASE_URL` unless a dedicated disposable
 * test database is configured, and these describes skip when it is absent.
 * Every row is created under a random tag and removed afterwards, so the suite
 * neither depends on nor disturbs seeded data, and the production database is
 * never contacted.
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
const TAG = `mon01${Math.random().toString(36).slice(2, 8)}`;

const ADMIN = { id: '', roles: ['super_admin'] as never };
const AUTHOR = { id: '', roles: ['author'] as never };

const banner = (over: Record<string, unknown> = {}) => ({
  type: 'promoBanner',
  headline: 'Championship week',
  cta: { label: 'Watch', href: 'https://partner.example.com/live?aff=xyz' },
  ...over,
});

const created: string[] = [];

suite('MON-01 — a promotional banner through the Global Blocks lifecycle', () => {
  beforeAll(async () => {
    /*
      Fixture users, created and removed by this suite — the same pattern
      `gb02-global-blocks.test.ts` uses. The actor's ROLES are supplied in the
      literal above and are what `roleHasPermission` reads; the row exists only
      so the audit log has a real `actorId` to reference.
    */
    for (const actor of [ADMIN, AUTHOR]) {
      const u = await db!.user.create({
        data: { email: `${TAG}-${(actor.roles as unknown as string[])[0]}@example.test`, name: `MON01 ${TAG}`, status: 'ACTIVE' },
      });
      actor.id = u.id;
    }
  });

  afterAll(async () => {
    if (created.length) await db!.globalBlock.deleteMany({ where: { id: { in: created } } });
    await db!.globalBlock.deleteMany({ where: { internalName: { startsWith: TAG } } });
    await db!.auditLog.deleteMany({ where: { actorId: { in: [ADMIN.id, AUTHOR.id] } } });
    await db!.user.deleteMany({ where: { id: { in: [ADMIN.id, AUTHOR.id] } } });
    await db!.$disconnect();
  });

  const make = async (over: Record<string, unknown> = {}, rules: unknown[] = [{ placement: 'site-promo', mode: 'all', targets: [] }]) => {
    const { id } = await svc!.createGlobalBlock(ADMIN, {
      internalName: `${TAG} promo`,
      type: 'CTA',
      body: [banner(over)],
      placementRules: rules as never,
    });
    created.push(id);
    return id;
  };

  it('saves as a draft and changes nothing public', async () => {
    const id = await make();
    // Not enabled, not published: invisible by both gates.
    expect(await svc!.getActivePromoBanners()).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ id })]),
    );
    const row = await svc!.getGlobalBlock(id);
    expect(row?.status).toBe('draft');
    expect(row?.publishedBody).toEqual([]);
    // The draft is what the editor reopens, and it holds the banner.
    expect((row?.draftBody?.[0] as { type?: string })?.type).toBe('promoBanner');
  });

  it('becomes visible only once published AND enabled', async () => {
    const id = await make();
    await svc!.publishGlobalBlock(ADMIN, id);
    // Publishing deliberately does not enable: that is the separate operational switch.
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(false);

    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    const live = await svc!.getActivePromoBanners();
    const mine = live.find((b) => b.id === id);
    expect(mine).toBeTruthy();
    // Sitewide: `paths === null` is the "every page" shape.
    expect(mine!.paths).toBeNull();
    expect((mine!.body[0] as { headline?: string }).headline).toBe('Championship week');
  });

  it('keeps an edited draft out of public rendering until the next publish', async () => {
    const id = await make();
    await svc!.publishGlobalBlock(ADMIN, id);
    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);

    await svc!.saveGlobalBlockDraft(ADMIN, id, {
      internalName: `${TAG} promo`,
      type: 'CTA',
      body: [banner({ headline: 'DRAFT ONLY — not for visitors' })],
      placementRules: [{ placement: 'site-promo', mode: 'all', targets: [] }] as never,
    });

    const live = (await svc!.getActivePromoBanners()).find((b) => b.id === id);
    expect((live!.body[0] as { headline?: string }).headline).toBe('Championship week');
    const row = await svc!.getGlobalBlock(id);
    expect(row?.hasUnpublishedChanges).toBe(true);

    await svc!.publishGlobalBlock(ADMIN, id);
    const after = (await svc!.getActivePromoBanners()).find((b) => b.id === id);
    expect((after!.body[0] as { headline?: string }).headline).toBe('DRAFT ONLY — not for visitors');
  });

  it('carries homepage-only and selected-page targeting as normalised paths', async () => {
    const homepage = await make({}, [{
      placement: 'site-promo', mode: 'specific',
      targets: [{ entityType: 'page-path', entityId: '/' }],
    }]);
    const selected = await make({}, [{
      placement: 'site-promo', mode: 'specific',
      targets: [
        { entityType: 'page-path', entityId: '/plan-watch' },
        { entityType: 'page-path', entityId: '/competition/' },
      ],
    }]);
    for (const id of [homepage, selected]) {
      await svc!.publishGlobalBlock(ADMIN, id);
      await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    }
    const live = await svc!.getActivePromoBanners();
    expect(live.find((b) => b.id === homepage)!.paths).toEqual(['/']);
    expect(live.find((b) => b.id === selected)!.paths).toEqual(['/plan-watch/', '/competition/']);
  });

  it('withholds a specific rule that names no page', async () => {
    const id = await make({}, [{ placement: 'site-promo', mode: 'specific', targets: [] }]);
    await svc!.publishGlobalBlock(ADMIN, id);
    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(false);
  });

  it('removes the banner when disabled, archived or expired', async () => {
    const id = await make();
    await svc!.publishGlobalBlock(ADMIN, id);
    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(true);

    await svc!.toggleGlobalBlockEnabled(ADMIN, id, false);
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(false);

    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    await svc!.setGlobalBlockArchived(ADMIN, id, true);
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(false);
    await svc!.setGlobalBlockArchived(ADMIN, id, false);

    // Expiry is evaluated in SQL, so an expired block is never returned.
    const past = new Date(Date.now() - 60_000).toISOString();
    const earlier = new Date(Date.now() - 120_000).toISOString();
    await svc!.saveGlobalBlockDraft(ADMIN, id, {
      internalName: `${TAG} promo`, type: 'CTA', body: [banner()],
      placementRules: [{ placement: 'site-promo', mode: 'all', targets: [] }] as never,
      startsAt: earlier, endsAt: past,
    });
    await svc!.publishGlobalBlock(ADMIN, id);
    expect((await svc!.getActivePromoBanners()).some((b) => b.id === id)).toBe(false);
  });

  it('refuses an unsafe destination and an empty headline at the service boundary', async () => {
    await expect(svc!.createGlobalBlock(ADMIN, {
      internalName: `${TAG} bad`, type: 'CTA',
      body: [banner({ cta: { label: 'Go', href: 'javascript:alert(1)' } })],
    })).rejects.toThrow();

    await expect(svc!.createGlobalBlock(ADMIN, {
      internalName: `${TAG} bad`, type: 'CTA',
      body: [banner({ headline: '' })],
    })).rejects.toThrow();
  });

  it('enforces system.config server-side, not only in the admin UI', async () => {
    await expect(svc!.createGlobalBlock(AUTHOR, {
      internalName: `${TAG} forbidden`, type: 'CTA', body: [banner()],
    })).rejects.toThrow(/not permitted/i);
  });

  it('leaves a rich-content block at site-promo out of the banner read', async () => {
    const { id } = await svc!.createGlobalBlock(ADMIN, {
      internalName: `${TAG} rich`,
      type: 'MESSAGE',
      body: [{ type: 'paragraph', text: 'Ordinary reusable copy.' }],
      placementRules: [{ placement: 'site-promo', mode: 'all', targets: [] }] as never,
    });
    created.push(id);
    await svc!.publishGlobalBlock(ADMIN, id);
    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);
    // It IS returned as a candidate (the placement matched) …
    const candidate = (await svc!.getActivePromoBanners()).find((b) => b.id === id);
    expect(candidate).toBeTruthy();
    // … and `PromoBannerSlot` draws nothing for it, because its body is not a
    // banner. Asserted here at the data level: there is no promo node to find.
    expect(candidate!.body.some((n) => (n as { type?: string }).type === 'promoBanner')).toBe(false);
  });

  /**
   * MON-04 — a SECOND promotional button, end to end.
   *
   * The owner reported that adding one made the draft unsaveable and that
   * nothing became visible. Those were one fault, not two: "Add a button"
   * writes an empty row, `ctaSchema` requires a label and a safe href, so the
   * whole banner was refused and the save never happened — leaving nothing to
   * publish and nothing to render. Asserted at the real service boundary.
   */
  it('saves a draft that still has an untouched, empty button slot', async () => {
    const id = await make({
      cta: undefined,
      ctas: [
        { label: 'Watch Live', href: 'https://partner.example.com/live?aff=xyz' },
        { label: '', href: '' },
      ],
    });
    const row = await svc!.getGlobalBlock(id);
    const node = row?.draftBody?.[0] as { ctas?: unknown[] };
    // The empty slot is dropped, the real button is kept, the save succeeded.
    expect(node.ctas).toHaveLength(1);
  });

  it('saves, publishes and SHOWS two real buttons', async () => {
    const id = await make({
      cta: undefined,
      ctas: [
        { label: 'Watch Live', href: 'https://partner.example.com/live?aff=xyz', rel: 'sponsored', newTab: true },
        { label: 'TV Schedule', href: '/plan-watch/', bg: '#1E293B', fg: '#FFFFFF' },
      ],
    });
    await svc!.publishGlobalBlock(ADMIN, id);
    await svc!.toggleGlobalBlockEnabled(ADMIN, id, true);

    const live = (await svc!.getActivePromoBanners()).find((b) => b.id === id);
    expect(live).toBeTruthy();
    const node = live!.body[0] as { ctas?: Array<{ label: string; href: string }> };
    expect(node.ctas?.map((c) => c.label)).toEqual(['Watch Live', 'TV Schedule']);
    expect(node.ctas?.[1].href).toBe('/plan-watch/');
  });

  it('refuses a HALF-finished button, naming it and the missing field', async () => {
    await expect(make({
      cta: undefined,
      ctas: [{ label: 'Watch Live', href: '' }],
    })).rejects.toThrow(/button 1 .*needs a destination URL/i);

    await expect(make({
      cta: undefined,
      ctas: [{ label: '', href: '/somewhere/' }],
    })).rejects.toThrow(/button 1 needs a label/i);
  });

  it('still refuses an unsafe destination on any button in the row', async () => {
    await expect(make({
      cta: undefined,
      ctas: [
        { label: 'Good', href: '/good/' },
        { label: 'Bad', href: 'javascript:alert(1)' },
      ],
    })).rejects.toThrow();
  });

  it('still refuses a colour that is not six hex digits', async () => {
    await expect(make({
      cta: undefined,
      ctas: [{ label: 'Go', href: '/go/' }],
      surfaceColor: 'red;background:url(javascript:alert(1))',
    })).rejects.toThrow();
  });
});
