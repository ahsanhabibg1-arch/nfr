import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient, WorkflowStatus } from '@prisma/client';

/**
 * HOME-02 — editorial reservation, content-source filtering, and the
 * diagnostics the Page Builder shows for a selection it cannot honour.
 *
 * WHAT IS REPRODUCED HERE, and why structurally rather than by name.
 *
 * HOME-01 proved three things on the live site, and all three are failures of
 * the SELECTION pipeline rather than of any one section:
 *
 *   1. the editorial hero stored three ids that match no article, so it fell
 *      through to "newest article on the site" and consumed the three newest
 *      articles of the category section configured below it;
 *   2. automatic fill excluded only what had already been CLAIMED, so a feed
 *      resolving earlier could take an article a later section had explicitly
 *      PINNED, and the pin was then dropped as "already shown";
 *   3. a section filtered by category alone could not be narrowed to a
 *      subcategory or an article type, so a streaming shelf drew in ticket,
 *      travel and venue articles.
 *
 * None of those depends on the identity of NFR Plan & Watch, on the
 * `nfr-2026-live-stream` article, or on any slug or year. So the fixtures build
 * an equivalent shape from scratch under a unique tag: one category, two
 * subcategories, two article types, and an article that is the OLDEST of its
 * category — which is the single property that made the real article
 * unreachable by automatic selection.
 *
 * Every row is created under a random prefix and deleted afterwards, so the
 * suite neither depends on nor disturbs seeded data, and it runs only against
 * the isolated test database (`vitest.config.ts` blanks `DATABASE_URL`
 * otherwise, and these describes then skip).
 */

let db: PrismaClient | undefined;
let home: typeof import('../lib/cms/homepageData') | undefined;
let diag: typeof import('../lib/cms/selectionDiagnostics') | undefined;
let slots: typeof import('../lib/cms/articleSlots') | undefined;
let available = false;

if (process.env.DATABASE_URL) {
  db = new PrismaClient();
  try {
    await db.$queryRaw`SELECT 1`;
    available = true;
    home = await import('../lib/cms/homepageData');
    diag = await import('../lib/cms/selectionDiagnostics');
    slots = await import('../lib/cms/articleSlots');
  } catch {
    available = false;
  }
}

const suite = available && db && home && diag && slots ? describe : describe.skip;

const TAG = `h02${Math.random().toString(36).slice(2, 8)}`;
const TYPE_WATCH = `H02 How to Watch ${TAG}`;
const TYPE_RULES = `H02 Rules ${TAG}`;

/** A visible slot, which is the only kind the resolver considers. */
const slot = (id: string, sectionType: string, order: number, props: Record<string, unknown> = {}) => ({
  id,
  sectionType,
  visible: true,
  order,
  props,
});

interface Ctx {
  authorId: string;
  catId: string;
  otherCatId: string;
  streamingSubId: string;
  travelSubId: string;
  /** The OLDEST article in `catId` — the structural equivalent of the real one. */
  oldestId: string;
  /** Newest-first ids of the streaming-subcategory articles. */
  streamingIds: string[];
  travelId: string;
  /** Published in `otherCatId`, for cross-source assertions. */
  otherId: string;
  draftId: string;
  archivedId: string;
}
let c: Ctx;

suite('HOME-02 — editorial reservation and content-source filtering', () => {
  beforeAll(async () => {
    const author = await db!.author.create({
      data: { name: `H02 Author ${TAG}`, slug: `h02-author-${TAG}`, role: 'Staff Writer' },
    });
    const cat = await db!.category.create({ data: { name: `H02 Plan ${TAG}`, slug: `h02-plan-${TAG}` } });
    const other = await db!.category.create({ data: { name: `H02 Other ${TAG}`, slug: `h02-other-${TAG}` } });
    const streaming = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `H02 Streaming ${TAG}`, slug: `h02-streaming-${TAG}`, sortOrder: 1 },
    });
    const travel = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `H02 Travel ${TAG}`, slug: `h02-travel-${TAG}`, sortOrder: 2 },
    });

    /**
     * Two managed article types, so an article-type filter can be asserted
     * without touching the shared `ArticleType.evergreen` flags — which
     * HOME-02.06 forbids changing, and which other suites depend on.
     */
    await db!.articleType.createMany({
      data: [
        { value: TYPE_WATCH, label: TYPE_WATCH, evergreen: false, selectable: true },
        { value: TYPE_RULES, label: TYPE_RULES, evergreen: false, selectable: true },
      ],
    });

    const mk = (
      suffix: string,
      opts: {
        categoryId?: string;
        subcategoryId?: string | null;
        type?: string;
        status?: WorkflowStatus;
        minutesAgo: number;
      },
    ) =>
      db!.article.create({
        data: {
          slug: `${TAG}-${suffix}`,
          title: `H02 ${suffix}`,
          excerpt: 'fixture',
          articleType: opts.type ?? TYPE_WATCH,
          workflowStatus: opts.status ?? WorkflowStatus.PUBLISHED,
          authorId: author.id,
          categoryId: opts.categoryId ?? cat.id,
          subcategoryId: opts.subcategoryId ?? null,
          publishedAt: new Date(Date.now() - opts.minutesAgo * 60_000),
        },
      });

    // Six streaming articles, newest first, plus the OLDEST one last.
    const streamingRows = [];
    for (let i = 1; i <= 6; i++) {
      streamingRows.push(await mk(`stream-${i}`, { subcategoryId: streaming.id, minutesAgo: i }));
    }
    // The equivalent of the real target: same category, same subcategory, same
    // type, but the oldest publication date in the category — so newest-first
    // automatic selection can never reach it.
    const oldest = await mk('oldest-stream', { subcategoryId: streaming.id, minutesAgo: 10_000 });
    const travelArticle = await mk('travel-1', { subcategoryId: travel.id, type: TYPE_RULES, minutesAgo: 2 });
    const otherArticle = await mk('other-1', { categoryId: other.id, type: TYPE_RULES, minutesAgo: 3 });
    const draft = await mk('draft-1', { subcategoryId: streaming.id, status: WorkflowStatus.DRAFT, minutesAgo: 1 });
    const archived = await mk('archived-1', { subcategoryId: streaming.id, status: WorkflowStatus.ARCHIVED, minutesAgo: 1 });

    c = {
      authorId: author.id,
      catId: cat.id,
      otherCatId: other.id,
      streamingSubId: streaming.id,
      travelSubId: travel.id,
      oldestId: oldest.id,
      streamingIds: streamingRows.map((r) => r.id),
      travelId: travelArticle.id,
      otherId: otherArticle.id,
      draftId: draft.id,
      archivedId: archived.id,
    };
  });

  afterAll(async () => {
    await db!.article.deleteMany({ where: { slug: { startsWith: `${TAG}-` } } });
    await db!.subcategory.deleteMany({ where: { categoryId: { in: [c.catId, c.otherCatId] } } });
    await db!.category.deleteMany({ where: { id: { in: [c.catId, c.otherCatId] } } });
    await db!.articleType.deleteMany({ where: { value: { in: [TYPE_WATCH, TYPE_RULES] } } });
    await db!.author.deleteMany({ where: { id: c.authorId } });
    await db!.$disconnect();
  });

  const idsOf = (out: Awaited<ReturnType<NonNullable<typeof home>['resolveHomepageSlots']>>, slotId: string) =>
    (out.find((r) => r.slot.id === slotId)?.data.articles ?? []).map((a) => a.id);

  /* ── A1. A valid manual pick survives an earlier automatic feed ───── */

  /**
   * THE EDITORIAL HERO'S SECONDARY CARDS ARE CHOOSABLE.
   *
   * Before this, `featuredIds[0]` became the lead and every later pin was
   * discarded, so the secondary row was whatever the automatic query returned
   * and no Page Builder setting could change it. These pin the corrected rule:
   * pins after the first ARE the secondary cards, in order, and only the slots
   * left over fill automatically.
   */
  it('uses pins after the first as the hero SECONDARY cards, in order', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, {
        featuredIds: `${c.streamingIds[0]},${c.travelId},${c.oldestId}`,
        secondaryCount: 2,
      }),
    ]);
    const hero = out.find((r) => r.slot.id === 'hero')!.data;
    expect(hero.lead?.id).toBe(c.streamingIds[0]);
    expect((hero.secondary ?? []).map((a) => a.id)).toEqual([c.travelId, c.oldestId]);
  });

  it('fills only the secondary slots the administrator did not choose', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, {
        featuredIds: `${c.streamingIds[0]},${c.travelId}`,
        secondaryCount: 2,
      }),
    ]);
    const hero = out.find((r) => r.slot.id === 'hero')!.data;
    const ids = (hero.secondary ?? []).map((a) => a.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(c.travelId);          // the chosen one keeps its place
    expect(ids[1]).not.toBe(c.travelId);      // the rest is automatic
    expect(ids).not.toContain(hero.lead?.id); // and never repeats the lead
  });

  it('honours secondaryCount as the cap on chosen cards', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, {
        featuredIds: `${c.streamingIds[0]},${c.travelId},${c.oldestId}`,
        secondaryCount: 1,
      }),
    ]);
    const hero = out.find((r) => r.slot.id === 'hero')!.data;
    expect((hero.secondary ?? []).map((a) => a.id)).toEqual([c.travelId]);
  });

  it('draws no secondary cards at all when the count is zero', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, {
        featuredIds: `${c.streamingIds[0]},${c.travelId}`,
        secondaryCount: 0,
      }),
    ]);
    expect(out.find((r) => r.slot.id === 'hero')!.data.secondary ?? []).toEqual([]);
  });

  it('never prints the lead again among the secondary cards', async () => {
    // The same article pinned as lead AND as a secondary pick.
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, {
        featuredIds: `${c.streamingIds[0]},${c.streamingIds[0]},${c.travelId}`,
        secondaryCount: 2,
      }),
    ]);
    const hero = out.find((r) => r.slot.id === 'hero')!.data;
    const ids = (hero.secondary ?? []).map((a) => a.id);
    expect(ids).not.toContain(hero.lead?.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('reserves a pinned article against an EARLIER generic feed (A1, A2)', async () => {
    /**
     * This is the defect, minimally. `latest-coverage` sits ABOVE the category
     * section and draws from every category, so before HOME-02 it took the
     * newest articles site-wide and the pin below it was then dropped as
     * "already shown". The pin must win.
     */
    const out = await home!.resolveHomepageSlots([
      slot('lc', 'latest-coverage', 0, { articleCount: 6 }),
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 2,
        categoryId: c.catId,
        featuredIds: c.streamingIds[0],
      }),
    ]);

    expect(idsOf(out, 'pw')[0]).toBe(c.streamingIds[0]);
    // And the generic feed did not take it, so nothing appears twice.
    expect(idsOf(out, 'lc')).not.toContain(c.streamingIds[0]);
  });

  it('reserves against the editorial hero, including when the hero has NO valid pin', async () => {
    /**
     * The live failure exactly: the hero's stored pins resolve to nothing, so
     * it falls through to "newest published article", which was also the
     * article the section below had been configured around. An unresolvable
     * pin must not be able to consume another section's reservation as a side
     * effect.
     */
    const out = await home!.resolveHomepageSlots([
      slot('hero', 'editorial-hero', 0, { featuredIds: 'no-such-id-1,no-such-id-2', secondaryCount: 2 }),
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 1,
        categoryId: c.catId,
        featuredIds: c.streamingIds[0],
      }),
    ]);

    const hero = out.find((r) => r.slot.id === 'hero')!.data;
    expect(hero.lead?.id).not.toBe(c.streamingIds[0]);
    expect((hero.secondary ?? []).map((a) => a.id)).not.toContain(c.streamingIds[0]);
    expect(idsOf(out, 'pw')).toEqual([c.streamingIds[0]]);
  });

  /* ── A3. A duplicate pin is deterministic and diagnosed ──────────── */

  it('gives a duplicated pin to the earlier section, deterministically (A3)', async () => {
    const sections = [
      slot('pw', 'plan-and-watch', 1, { articleCount: 1, categoryId: c.catId, featuredIds: c.streamingIds[0] }),
      slot('ent', 'entertainment', 2, { articleCount: 1, categoryId: c.catId, featuredIds: c.streamingIds[0] }),
    ];
    const first = await home!.resolveHomepageSlots(sections);
    const second = await home!.resolveHomepageSlots(sections);

    expect(idsOf(first, 'pw')).toEqual([c.streamingIds[0]]);
    // The later section falls through to automatic fill rather than repeating it.
    expect(idsOf(first, 'ent')).not.toContain(c.streamingIds[0]);
    // Deterministic: same configuration, same data, same outcome.
    expect(idsOf(second, 'pw')).toEqual(idsOf(first, 'pw'));
    expect(idsOf(second, 'ent')).toEqual(idsOf(first, 'ent'));

    // And it is REPORTED, not silently resolved.
    const report = await diag!.analyzeLayoutSelections('homepage', sections);
    const conflict = report.issues.find((i) => i.kind === 'conflict');
    expect(conflict?.articleId).toBe(c.streamingIds[0]);
    expect(conflict?.slotId).toBe('ent');
    expect(conflict?.keptBySlotId).toBe('pw');
    // A conflict has a defined, harmless outcome, so it must not block a publish.
    expect(report.blocking).toEqual([]);
  });

  /* ── A4. Hidden sections reserve nothing ─────────────────────────── */

  it('a HIDDEN section reserves nothing (A4)', async () => {
    const out = await home!.resolveHomepageSlots([
      { ...slot('pwHidden', 'plan-and-watch', 1, { articleCount: 1, categoryId: c.catId, featuredIds: c.streamingIds[0] }), visible: false },
      slot('lc', 'latest-coverage', 2, { articleCount: 6 }),
    ]);
    // The hidden slot resolved nothing at all...
    expect(out.find((r) => r.slot.id === 'pwHidden')).toBeUndefined();
    // ...and did not withhold its pin from the feed that is actually rendering.
    expect(idsOf(out, 'lc')).toContain(c.streamingIds[0]);

    // The diagnostics agree, so an editor is never warned about a hidden block.
    const report = await diag!.analyzeLayoutSelections('homepage', [
      { ...slot('pwHidden', 'plan-and-watch', 1, { featuredIds: 'no-such-id' }), visible: false },
    ]);
    expect(report.issues).toEqual([]);
  });

  /* ── A5 / A6. Invalid and non-public pins ────────────────────────── */

  it('reports a missing pin, an unpublished pin and an archived pin, and blocks publish on them (A5, A6)', async () => {
    const report = await diag!.analyzeLayoutSelections('homepage', [
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 4,
        categoryId: c.catId,
        featuredIds: `definitely-not-an-id,${c.draftId},${c.archivedId}`,
      }),
    ]);

    const byKind = (k: string) => report.issues.filter((i) => i.kind === k);
    expect(byKind('missing').map((i) => i.articleId)).toEqual(['definitely-not-an-id']);
    expect(byKind('unpublished').map((i) => i.articleId).sort()).toEqual([c.draftId, c.archivedId].sort());
    // All three can never render, so all three stop a publish.
    expect(report.blocking).toHaveLength(3);
    // Every message names the block, which is what makes it actionable.
    for (const issue of report.issues) expect(issue.blockLabel.length).toBeGreaterThan(3);
    // And it names the reference itself for the one that resolves to nothing.
    expect(byKind('missing')[0].message).toContain('definitely-not-an-id');
  });

  it('a draft or archived pin NEVER renders publicly, and does not block automatic fallback (A6, A7)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 2,
        categoryId: c.catId,
        featuredIds: `${c.draftId},${c.archivedId}`,
      }),
    ]);
    const ids = idsOf(out, 'pw');
    expect(ids).not.toContain(c.draftId);
    expect(ids).not.toContain(c.archivedId);
    // "Invalid selections do not block automatic fallback": the positions the
    // dead pins would have taken are filled from eligible content instead.
    expect(ids).toHaveLength(2);
  });

  /* ── A8. Within-section duplicates ───────────────────────────────── */

  it('never repeats an article within one section, however it is pinned (A8)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 3,
        categoryId: c.catId,
        featuredIds: `${c.streamingIds[0]},${c.streamingIds[0]},${c.streamingIds[1]}`,
      }),
    ]);
    const ids = idsOf(out, 'pw');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 2)).toEqual([c.streamingIds[0], c.streamingIds[1]]);
  });

  it('reports a pin beyond the block count without blocking publish', async () => {
    const sections = [
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 1,
        categoryId: c.catId,
        featuredIds: `${c.streamingIds[0]},${c.streamingIds[1]}`,
      }),
    ];
    const report = await diag!.analyzeLayoutSelections('homepage', sections);
    const beyond = report.issues.filter((i) => i.kind === 'beyond-count');
    expect(beyond.map((i) => i.articleId)).toEqual([c.streamingIds[1]]);
    expect(report.blocking).toEqual([]);
    // The second pin is not reserved, so it stays available to other sections.
    const out = await home!.resolveHomepageSlots([
      ...sections,
      slot('lc', 'latest-coverage', 2, { articleCount: 6 }),
    ]);
    expect(idsOf(out, 'lc')).toContain(c.streamingIds[1]);
  });

  /**
   * CHANGED BEHAVIOUR — the hero now honours its pins beyond the first as the
   * SECONDARY cards, so a second pin inside the card count is no longer
   * "beyond count". It only overflows once there are more pins than the hero
   * can draw (lead + `secondaryCount`).
   */
  it('the editorial hero reserves its lead AND its secondary picks', async () => {
    const within = await diag!.analyzeLayoutSelections('homepage', [
      slot('hero', 'editorial-hero', 0, { featuredIds: `${c.streamingIds[0]},${c.streamingIds[1]}`, secondaryCount: 2 }),
    ]);
    expect(within.issues.filter((i) => i.kind === 'beyond-count')).toEqual([]);
  });

  it('reports a hero pin that exceeds the lead plus its secondary cards', async () => {
    const report = await diag!.analyzeLayoutSelections('homepage', [
      // One lead + zero secondary cards = capacity 1, so the second pin cannot draw.
      slot('hero', 'editorial-hero', 0, { featuredIds: `${c.streamingIds[0]},${c.streamingIds[1]}`, secondaryCount: 0 }),
    ]);
    const beyond = report.issues.filter((i) => i.kind === 'beyond-count');
    expect(beyond.map((i) => i.articleId)).toEqual([c.streamingIds[1]]);
    expect(beyond[0].message).toContain('Secondary stories');
  });

  /* ── B4 / B5. Content-source filtering ───────────────────────────── */

  it('honours a subcategory filter and keeps unrelated content OUT (B4, B5)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 8,
        categoryId: c.catId,
        subcategoryId: c.streamingSubId,
      }),
    ]);
    const ids = idsOf(out, 'pw');
    expect(ids.length).toBeGreaterThan(0);
    // The travel article is in the same category and is newer than most of the
    // streaming set, and it must still not appear.
    expect(ids).not.toContain(c.travelId);
    expect(ids).not.toContain(c.otherId);
    for (const id of ids) expect([...c.streamingIds, c.oldestId]).toContain(id);
  });

  it('honours an article-type filter (B4)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, { articleCount: 8, categoryId: c.catId, articleTypes: TYPE_RULES }),
    ]);
    expect(idsOf(out, 'pw')).toEqual([c.travelId]);
  });

  it('does NOT widen a filter to reach the requested count (B6)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 8,
        categoryId: c.catId,
        subcategoryId: c.travelSubId,
      }),
    ]);
    // One eligible article exists for this filter. Eight were asked for.
    expect(idsOf(out, 'pw')).toEqual([c.travelId]);
  });

  it('an unresolvable subcategory empties the section and reports invalid-source, never widening', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 4,
        categoryId: c.catId,
        subcategoryId: '00000000-0000-4000-8000-000000000000',
      }),
    ]);
    const data = out.find((r) => r.slot.id === 'pw')!.data;
    expect(data.articles).toEqual([]);
    expect(data.emptyReason).toBe('invalid-source');
  });

  it('a subcategory belonging to ANOTHER category is a broken source, not a narrower one', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 4,
        categoryId: c.otherCatId,
        subcategoryId: c.streamingSubId,
      }),
    ]);
    const data = out.find((r) => r.slot.id === 'pw')!.data;
    expect(data.articles).toEqual([]);
    expect(data.emptyReason).toBe('invalid-source');
  });

  /* ── The target article's one real obstacle ──────────────────────── */

  it('the OLDEST article in a category is unreachable automatically, and reachable by pinning', async () => {
    /**
     * HOME-01's finding H02, as a property rather than as a slug: newest-first
     * selection with a count of four cannot reach the eleventh-newest article,
     * and `featuredIds` is the control that makes it the first one shown.
     */
    const auto = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, { articleCount: 4, categoryId: c.catId, subcategoryId: c.streamingSubId }),
    ]);
    expect(idsOf(auto, 'pw')).not.toContain(c.oldestId);

    const pinned = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 5,
        categoryId: c.catId,
        subcategoryId: c.streamingSubId,
        featuredIds: c.oldestId,
      }),
    ]);
    const ids = idsOf(pinned, 'pw');
    expect(ids[0]).toBe(c.oldestId);
    expect(ids).toHaveLength(5);
    // The featured article appears exactly once, and the other four are all
    // from the configured source.
    expect(ids.filter((id) => id === c.oldestId)).toHaveLength(1);
    for (const id of ids.slice(1)) expect(c.streamingIds).toContain(id);
  });

  /* ── C. Rodeo 101 ────────────────────────────────────────────────── */

  it('Rodeo 101 honours explicit article-type and category filters (C1, C2)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 8, categoryId: c.catId, articleTypes: TYPE_RULES }),
    ]);
    expect(idsOf(out, 'learn')).toEqual([c.travelId]);

    const byCategory = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 8, categoryId: c.otherCatId }),
    ]);
    expect(idsOf(byCategory, 'learn')).toEqual([c.otherId]);
  });

  it('Rodeo 101 keeps the evergreen source when NO filter is configured (C3)', async () => {
    /**
     * Backward compatibility, asserted at the boundary that matters: the two
     * fixture article types are deliberately `evergreen: false`, so an
     * unconfigured Rodeo 101 must not select any of them however new they are.
     * That is only true if it is still querying the evergreen registry.
     */
    const out = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 8 }),
    ]);
    const ids = idsOf(out, 'learn');
    for (const id of [...c.streamingIds, c.oldestId, c.travelId, c.otherId]) {
      expect(ids).not.toContain(id);
    }
  });

  it('Rodeo 101 honours pins and its new selection policy (C4, C5)', async () => {
    const pinned = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 2, categoryId: c.catId, featuredIds: c.oldestId }),
    ]);
    expect(idsOf(pinned, 'learn')[0]).toBe(c.oldestId);

    /**
     * Smart fallback, in the starvation case this module is most exposed to:
     * it resolves LAST, so a section above it can take its only eligible
     * article. `strict` correctly leaves it empty; `smart-fallback` re-shows
     * the minimum rather than claiming nothing is published.
     */
    const strict = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, { articleCount: 8, categoryId: c.otherCatId }),
      slot('learn', 'learning', 8, { articleCount: 2, categoryId: c.otherCatId }),
    ]);
    expect(idsOf(strict, 'learn')).toEqual([]);
    expect(strict.find((r) => r.slot.id === 'learn')!.data.emptyReason).toBe('allocated-elsewhere');

    const fallback = await home!.resolveHomepageSlots([
      slot('pw', 'plan-and-watch', 1, { articleCount: 8, categoryId: c.otherCatId }),
      slot('learn', 'learning', 8, {
        articleCount: 2,
        categoryId: c.otherCatId,
        selectionPolicy: 'smart-fallback',
        fallbackMinimum: 1,
      }),
    ]);
    expect(idsOf(fallback, 'learn')).toEqual([c.otherId]);
    expect(fallback.find((r) => r.slot.id === 'learn')!.data.reusedAllocation).toBe(true);
  });

  it('Rodeo 101 stays SILENT when it is empty and unconfigured, and explains itself when configured (C7)', async () => {
    /**
     * The public behaviour of an optional module on automatic is to disappear,
     * and HOME-02 does not change that — `LearningSection` returns null with no
     * reason. But an editor who configured a filter that matches nothing needs
     * to be told, so a configured module reports.
     */
    const unconfigured = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 0 }),
    ]);
    expect(unconfigured.find((r) => r.slot.id === 'learn')!.data.emptyReason).toBeUndefined();

    const configured = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 0, categoryId: c.catId, articleTypes: TYPE_RULES }),
    ]);
    expect(configured.find((r) => r.slot.id === 'learn')!.data.emptyReason).toBe('limited-by-configuration');
  });

  it('Rodeo 101 reports its configured source for the link label and destination (C6)', async () => {
    const out = await home!.resolveHomepageSlots([
      slot('learn', 'learning', 8, { articleCount: 4, categoryId: c.catId, subcategoryId: c.streamingSubId }),
    ]);
    const data = out.find((r) => r.slot.id === 'learn')!.data;
    // The subcategory is the most specific configured source, so it wins.
    expect(data.sourceLabel).toContain('H02 Streaming');
    expect(data.sourceHref).toBe(`/h02-streaming-${TAG}/`);

    // With nothing configured there is no source, and the component falls back
    // to the site-wide archive rather than to `/competition/`.
    const bare = await home!.resolveHomepageSlots([slot('learn', 'learning', 8, { articleCount: 4 })]);
    expect(bare.find((r) => r.slot.id === 'learn')!.data.sourceHref).toBeUndefined();
  });

  it('global evergreen flags are untouched by any of this (C8)', async () => {
    const rows = await db!.articleType.findMany({
      where: { value: { in: [TYPE_WATCH, TYPE_RULES] } },
      select: { value: true, evergreen: true },
    });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.evergreen).toBe(false);
  });

  /* ── The shared rule is ONE rule ─────────────────────────────────── */

  it('the resolver and the diagnostics apply the SAME reservation rule', async () => {
    /**
     * The guarantee that makes the Builder's warnings trustworthy. Both call
     * `planPinReservations`; this asserts they reach the same conclusion about
     * the same layout rather than trusting that they share an import.
     */
    const sections = [
      slot('hero', 'editorial-hero', 0, { featuredIds: `${c.streamingIds[0]},${c.streamingIds[1]}` }),
      slot('pw', 'plan-and-watch', 1, { articleCount: 2, categoryId: c.catId, featuredIds: c.streamingIds[1] }),
    ];
    const plan = slots!.planPinReservations(
      slots!.orderPinSlots(sections),
      (id) => [...c.streamingIds, c.oldestId, c.travelId, c.otherId].includes(id),
    );
    /**
     * CHANGED BEHAVIOUR — the hero now keeps BOTH pins, because the second is
     * its secondary card rather than a discarded extra. The section below had
     * pinned the same article, so that is a real conflict: it is RECORDED and
     * `pw` falls back to automatic fill, which is the documented first-
     * reservation-wins rule. Previously the hero released the article silently,
     * which is exactly why an administrator could not choose a secondary story.
     */
    expect(plan.perSlot.get('hero')).toEqual([c.streamingIds[0], c.streamingIds[1]]);
    expect(plan.perSlot.get('pw')).toEqual([]);
    expect(plan.conflicts).toEqual([
      { articleId: c.streamingIds[1], keptBy: 'hero', requestedBy: 'pw' },
    ]);

    const out = await home!.resolveHomepageSlots(sections);
    expect(out.find((r) => r.slot.id === 'hero')!.data.lead?.id).toBe(c.streamingIds[0]);
    // The hero draws it as a secondary CARD (its own shape, not `articles`),
    // and `pw` does not repeat it.
    const heroSecondary = out.find((r) => r.slot.id === 'hero')!.data.secondary ?? [];
    expect(heroSecondary.map((a) => a.id)).toContain(c.streamingIds[1]);
    expect(idsOf(out, 'pw')).not.toContain(c.streamingIds[1]);
  });
});
