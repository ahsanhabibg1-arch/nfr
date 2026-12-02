import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';

/**
 * HOME-03.06 — the targeting matrix for the real NFR Plan & Watch surfaces.
 *
 * WHY THIS EXISTS BESIDE THE BROWSER PASS. `/plan-watch/` and
 * `/categories/nfr-plan-watch/` are two routes with two different renderers,
 * and the subcategory archive is a third. Driving four searchable target
 * pickers through one browser script proved ambiguous — several pickers are
 * open at once and a `.first()` selector can resolve to the wrong one. The
 * TARGETING RULE is better asserted here, exactly, against the database; the
 * browser pass then confirms the resulting public pages actually render it.
 *
 * Both halves are necessary and neither replaces the other: this one proves
 * which entity ids match, the browser proves the call sites are wired.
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
const TAG = `h03m${Math.random().toString(36).slice(2, 8)}`;
const ADMIN = { id: '', roles: ['super_admin'] as never };

suite('HOME-03.06 — Plan & Watch placement targeting matrix', () => {
  let blockId = '';
  let subId = '';
  let catId = '';
  let otherCatId = '';

  beforeAll(async () => {
    const u = await db!.user.create({
      data: { email: `${TAG}@example.test`, name: `H03M Admin ${TAG}`, status: 'ACTIVE' },
    });
    ADMIN.id = u.id as never;

    const cat = await db!.category.create({ data: { name: `H03M Plan ${TAG}`, slug: `h03m-plan-${TAG}` } });
    const other = await db!.category.create({ data: { name: `H03M Other ${TAG}`, slug: `h03m-other-${TAG}` } });
    const sub = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `H03M Streaming ${TAG}`, slug: `h03m-stream-${TAG}`, sortOrder: 1 },
    });
    catId = cat.id; otherCatId = other.id; subId = sub.id;

    /**
     * The acceptance block: an H2, a formatted paragraph, and two CTAs with
     * SAFE TEST destinations. No real provider is named and no promotional
     * claim is made — `example.com` is reserved for exactly this.
     */
    const { id } = await svc!.createGlobalBlock(ADMIN as never, {
      internalName: `H03M ${TAG} streaming`,
      type: 'CTA',
      body: [
        { type: 'heading', level: 2, text: 'How to watch every round' },
        { type: 'paragraph', text: 'Official broadcast and streaming options for the finals.' },
        {
          type: 'ctaGroup',
          buttons: [
            { label: 'Watch Now', href: 'https://example.com/h03-live', style: 'primary', icon: 'play' },
            { label: 'Streaming Guide', href: '/plan-watch/', style: 'outline' },
          ],
        },
      ],
      placementRules: [
        { placement: 'section-top', mode: 'specific', targets: [{ entityType: 'section', entityId: 'plan-watch', label: 'NFR Plan & Watch' }] },
        { placement: 'category-top', mode: 'specific', targets: [{ entityType: 'category', entityId: cat.id, label: 'Plan & Watch' }] },
        { placement: 'subcategory-top', mode: 'specific', targets: [{ entityType: 'subcategory', entityId: sub.id, label: 'TV & Streaming' }] },
        { placement: 'info-page-end', mode: 'specific', targets: [{ entityType: 'info-page', entityId: 'about', label: 'About' }] },
      ],
    } as never);
    blockId = id;
  });

  afterAll(async () => {
    await db!.globalBlock.deleteMany({ where: { internalName: { startsWith: `H03M ${TAG}` } } });
    await db!.subcategory.deleteMany({ where: { categoryId: { in: [catId, otherCatId] } } });
    await db!.category.deleteMany({ where: { id: { in: [catId, otherCatId] } } });
    await db!.auditLog.deleteMany({ where: { actorId: ADMIN.id as string } });
    await db!.user.deleteMany({ where: { id: ADMIN.id as string } });
    await db!.$disconnect();
  });

  const hits = async (placement: string, entityId: string) =>
    (await svc!.getActiveBlocksForPlacement(placement, entityId)).some((b) => b.id === blockId);

  /* ── E: publication isolation, before anything else ───────────── */

  it('E — an unpublished draft renders on NONE of its targeted families', async () => {
    await svc!.toggleGlobalBlockEnabled(ADMIN as never, blockId, true);
    expect(await hits('section-top', 'plan-watch')).toBe(false);
    expect(await hits('category-top', catId)).toBe(false);
    expect(await hits('subcategory-top', subId)).toBe(false);
    expect(await hits('info-page-end', 'about')).toBe(false);
  });

  /* ── A–D: the matrix, once published ─────────────────────────── */

  it('A–D — renders on every targeted page and on no other', async () => {
    await svc!.publishGlobalBlock(ADMIN as never, blockId);

    // A — the section landing, keyed by its stable section id.
    expect(await hits('section-top', 'plan-watch'), 'A: section landing').toBe(true);
    expect(await hits('section-top', 'competition'), 'A: unrelated section').toBe(false);
    expect(await hits('section-top', 'entertainment'), 'A: unrelated section').toBe(false);

    // B — the category archive, a DIFFERENT route with a different renderer.
    expect(await hits('category-top', catId), 'B: category archive').toBe(true);
    expect(await hits('category-top', otherCatId), 'B: unrelated category').toBe(false);

    // C — the subcategory, keyed by its managed id.
    expect(await hits('subcategory-top', subId), 'C: subcategory').toBe(true);
    expect(await hits('subcategory-top', 'another-subcategory-id'), 'C: unrelated subcategory').toBe(false);

    // Info / custom page, keyed by slug.
    expect(await hits('info-page-end', 'about'), 'info page').toBe(true);
    expect(await hits('info-page-end', 'privacy'), 'unrelated info page').toBe(false);
  });

  it('D — one block on four families renders ONCE per page, not repeatedly', async () => {
    /**
     * The duplication hazard is per PAGE, and a page reads one placement key.
     * `section-top` and `category-top` are different keys on different routes,
     * so a block assigned to both cannot double up on either — which is why the
     * two Plan & Watch routes were given separate keys in the first place.
     */
    for (const [placement, entity] of [
      ['section-top', 'plan-watch'],
      ['category-top', catId],
      ['subcategory-top', subId],
      ['info-page-end', 'about'],
    ] as const) {
      const found = (await svc!.getActiveBlocksForPlacement(placement, entity)).filter((b) => b.id === blockId);
      expect(found, `${placement} returned ${found.length} copies`).toHaveLength(1);
    }
  });

  it('the published block carries the H2, the paragraph and both CTAs', async () => {
    const shown = (await svc!.getActiveBlocksForPlacement('section-top', 'plan-watch')).find((b) => b.id === blockId)!;
    const kinds = shown.body.map((x) => x.type);
    expect(kinds).toEqual(['heading', 'paragraph', 'ctaGroup']);
    // The schema refuses h1, so a reusable block cannot break a page outline.
    expect((shown.body[0] as { level: number }).level).toBe(2);
    const buttons = (shown.body[2] as { buttons: { label: string; href: string }[] }).buttons;
    expect(buttons.map((b) => b.label)).toEqual(['Watch Now', 'Streaming Guide']);
    expect(buttons[0].href).toMatch(/^https:\/\//);
    expect(buttons[1].href).toMatch(/^\//);
  });

  /* ── E/F: draft isolation and central update across families ──── */

  it('E — a draft change does not reach ANY targeted family until Publish', async () => {
    await svc!.saveGlobalBlockDraft(ADMIN as never, blockId, {
      internalName: `H03M ${TAG} streaming`,
      type: 'MESSAGE',
      body: [{ type: 'paragraph', text: 'Rewritten in the draft.' }],
      placementRules: [
        // Both a content change AND a placement change, plus a presentation
        // change — the three things that must all wait together.
        { placement: 'section-top', mode: 'specific', targets: [{ entityType: 'section', entityId: 'competition' }] },
      ],
      priority: 99,
    } as never);

    for (const [placement, entity] of [
      ['section-top', 'plan-watch'],
      ['category-top', catId],
      ['subcategory-top', subId],
      ['info-page-end', 'about'],
    ] as const) {
      const shown = (await svc!.getActiveBlocksForPlacement(placement, entity)).find((b) => b.id === blockId);
      expect(shown, `${placement}: the published version must still render`).toBeDefined();
      expect(shown!.type, `${placement}: presentation leaked`).toBe('CTA');
      expect(JSON.stringify(shown!.body)).toContain('How to watch every round');
      expect(JSON.stringify(shown!.body)).not.toContain('Rewritten in the draft.');
    }
    // The draft's new target is not live either.
    expect(await hits('section-top', 'competition')).toBe(false);
  });

  it('F — publishing updates every assigned page at once', async () => {
    await svc!.publishGlobalBlock(ADMIN as never, blockId);

    // The new configuration is now the live one, everywhere it applies.
    const nowLive = (await svc!.getActiveBlocksForPlacement('section-top', 'competition')).find((b) => b.id === blockId);
    expect(nowLive, 'the newly targeted section now renders it').toBeDefined();
    expect(nowLive!.type).toBe('MESSAGE');
    expect(JSON.stringify(nowLive!.body)).toContain('Rewritten in the draft.');

    // And the families the draft dropped no longer render it.
    expect(await hits('section-top', 'plan-watch')).toBe(false);
    expect(await hits('category-top', catId)).toBe(false);
    expect(await hits('subcategory-top', subId)).toBe(false);
    expect(await hits('info-page-end', 'about')).toBe(false);
  });
});
