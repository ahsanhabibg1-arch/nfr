import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient, WorkflowStatus } from '@prisma/client';

/**
 * HOME-03.03 — manual pins versus the configured content source.
 *
 * THE DEFECT. Pins were resolved by `getPublishedArticlesByIds`, which checks
 * publication and nothing else, while automatic fill went through the slot's
 * taxonomy filter. A section narrowed to a streaming subcategory therefore
 * honoured that for the articles it chose itself and ignored it entirely for
 * the ones an editor pinned — so a travel guide or a ticket guide could sit in
 * a streaming shelf purely because someone pinned it.
 *
 * The intended configuration under test is the real editorial one, expressed
 * structurally: one explicitly featured article, four related sidebar articles,
 * a category, a subcategory and an article type. No slug, id or title from
 * production appears anywhere — the fixtures build the same SHAPE.
 */

let db: PrismaClient | undefined;
let home: typeof import('../lib/cms/homepageData') | undefined;
let diag: typeof import('../lib/cms/selectionDiagnostics') | undefined;
let available = false;

if (process.env.DATABASE_URL) {
  db = new PrismaClient();
  try {
    await db.$queryRaw`SELECT 1`;
    available = true;
    home = await import('../lib/cms/homepageData');
    diag = await import('../lib/cms/selectionDiagnostics');
  } catch { available = false; }
}

const suite = available && db && home && diag ? describe : describe.skip;
const TAG = `h03p${Math.random().toString(36).slice(2, 8)}`;
const TYPE_WATCH = `H03 How to Watch ${TAG}`;
const TYPE_TRAVEL = `H03 Travel ${TAG}`;

const slot = (id: string, sectionType: string, order: number, props: Record<string, unknown> = {}) => ({
  id, sectionType, visible: true, order, props,
});

interface Ctx {
  authorId: string;
  catId: string;
  otherCatId: string;
  streamingSubId: string;
  travelSubId: string;
  featuredId: string;
  streamIds: string[];
  travelId: string;
  ticketId: string;
  unpublishedId: string;
  otherCatStreamId: string;
}
let c: Ctx;

suite('HOME-03.03 — pins respect the configured content source', () => {
  beforeAll(async () => {
    const author = await db!.author.create({
      data: { name: `H03P Author ${TAG}`, slug: `h03p-author-${TAG}`, role: 'Staff Writer' },
    });
    const cat = await db!.category.create({ data: { name: `H03P Plan ${TAG}`, slug: `h03p-plan-${TAG}` } });
    const other = await db!.category.create({ data: { name: `H03P Other ${TAG}`, slug: `h03p-other-${TAG}` } });
    const streaming = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `H03P Streaming ${TAG}`, slug: `h03p-stream-${TAG}`, sortOrder: 1 },
    });
    const travel = await db!.subcategory.create({
      data: { categoryId: cat.id, name: `H03P Travel ${TAG}`, slug: `h03p-travel-${TAG}`, sortOrder: 2 },
    });
    await db!.articleType.createMany({
      data: [
        { value: TYPE_WATCH, label: TYPE_WATCH, evergreen: false, selectable: true },
        { value: TYPE_TRAVEL, label: TYPE_TRAVEL, evergreen: false, selectable: true },
      ],
    });

    const mk = (suffix: string, o: {
      categoryId?: string; subcategoryId?: string | null; type?: string;
      status?: WorkflowStatus; minutesAgo: number;
    }) => db!.article.create({
      data: {
        slug: `${TAG}-${suffix}`,
        title: `H03P ${suffix}`,
        excerpt: 'fixture',
        articleType: o.type ?? TYPE_WATCH,
        workflowStatus: o.status ?? WorkflowStatus.PUBLISHED,
        authorId: author.id,
        categoryId: o.categoryId ?? cat.id,
        subcategoryId: o.subcategoryId ?? null,
        publishedAt: new Date(Date.now() - o.minutesAgo * 60_000),
      },
    });

    // The featured candidate: eligible, and the OLDEST so automatic selection
    // can never reach it — the property that made the real article invisible.
    const featured = await mk('featured', { subcategoryId: streaming.id, minutesAgo: 10_000 });
    const streams = [];
    for (let i = 1; i <= 6; i++) streams.push(await mk(`stream-${i}`, { subcategoryId: streaming.id, minutesAgo: i }));

    // The three kinds of article that must NOT reach a streaming shelf.
    const travelArticle = await mk('travel', { subcategoryId: travel.id, type: TYPE_TRAVEL, minutesAgo: 2 });
    const ticketArticle = await mk('ticket', { subcategoryId: travel.id, type: TYPE_TRAVEL, minutesAgo: 3 });
    const unpublished = await mk('unpublished', { subcategoryId: streaming.id, status: WorkflowStatus.DRAFT, minutesAgo: 1 });
    // Right subcategory name, wrong CATEGORY — caught by id, not by name.
    const otherStream = await mk('other-cat-stream', { categoryId: other.id, minutesAgo: 4 });

    c = {
      authorId: author.id,
      catId: cat.id,
      otherCatId: other.id,
      streamingSubId: streaming.id,
      travelSubId: travel.id,
      featuredId: featured.id,
      streamIds: streams.map((s) => s.id),
      travelId: travelArticle.id,
      ticketId: ticketArticle.id,
      unpublishedId: unpublished.id,
      otherCatStreamId: otherStream.id,
    };
  });

  afterAll(async () => {
    await db!.article.deleteMany({ where: { slug: { startsWith: `${TAG}-` } } });
    await db!.subcategory.deleteMany({ where: { categoryId: { in: [c.catId, c.otherCatId] } } });
    await db!.category.deleteMany({ where: { id: { in: [c.catId, c.otherCatId] } } });
    await db!.articleType.deleteMany({ where: { value: { in: [TYPE_WATCH, TYPE_TRAVEL] } } });
    await db!.author.deleteMany({ where: { id: c.authorId } });
    await db!.$disconnect();
  });

  const ids = (out: Awaited<ReturnType<NonNullable<typeof home>['resolveHomepageSlots']>>, slotId: string) =>
    (out.find((r) => r.slot.id === slotId)?.data.articles ?? []).map((a) => a.id);

  /** The intended configuration: featured + 4 sidebar, filtered to streaming. */
  const configured = (over: Record<string, unknown> = {}) => slot('pw', 'plan-and-watch', 1, {
    layout: 'featured-sidebar',
    articleCount: 5,
    categoryId: c.catId,
    subcategoryId: c.streamingSubId,
    articleTypes: TYPE_WATCH,
    featuredIds: c.featuredId,
    ...over,
  });

  /* ── 1, 2, 10 ─────────────────────────────────────────────────── */

  it('keeps the explicitly selected featured article featured, and out of its own sidebar (1, 2)', async () => {
    const out = await home!.resolveHomepageSlots([configured()]);
    const got = ids(out, 'pw');
    expect(got[0], 'the pinned article must be first, i.e. featured').toBe(c.featuredId);
    expect(got).toHaveLength(5);
    expect(got.filter((id) => id === c.featuredId), 'featured must appear exactly once').toHaveLength(1);
    expect(got.slice(1)).not.toContain(c.featuredId);
  });

  it('renders a graceful smaller layout when eligible content runs short (10)', async () => {
    const out = await home!.resolveHomepageSlots([configured({
      subcategoryId: c.travelSubId,
      articleTypes: TYPE_TRAVEL,
      featuredIds: c.travelId,
    })]);
    // Two eligible articles exist for that source; five were asked for.
    const got = ids(out, 'pw');
    expect(got[0]).toBe(c.travelId);
    expect(got).toHaveLength(2);
  });

  /* ── 3, 4: pins AND automatic fill respect the source ─────────── */

  it('DROPS a pinned sidebar article that is outside the configured source (3)', async () => {
    /**
     * This is the defect, minimally. The travel and ticket articles are
     * published, newer than most of the streaming set, and explicitly pinned —
     * and before this correction all three facts together put them in a
     * streaming shelf.
     */
    const out = await home!.resolveHomepageSlots([configured({
      featuredIds: `${c.featuredId},${c.travelId},${c.ticketId}`,
    })]);
    const got = ids(out, 'pw');
    expect(got[0]).toBe(c.featuredId);
    expect(got, 'a travel guide must not reach a streaming shelf').not.toContain(c.travelId);
    expect(got, 'a ticket guide must not reach a streaming shelf').not.toContain(c.ticketId);
    // The positions they would have taken are filled from the configured source.
    expect(got).toHaveLength(5);
    for (const id of got.slice(1)) expect(c.streamIds).toContain(id);
  });

  it('keeps automatic fill inside the configured source (4)', async () => {
    const out = await home!.resolveHomepageSlots([configured({ featuredIds: '' })]);
    for (const id of ids(out, 'pw')) {
      expect([...c.streamIds, c.featuredId], `${id} is outside the source`).toContain(id);
    }
  });

  it('matches by STABLE ID, so a same-named subcategory in another category is refused', async () => {
    const out = await home!.resolveHomepageSlots([configured({
      featuredIds: `${c.featuredId},${c.otherCatStreamId}`,
    })]);
    expect(ids(out, 'pw')).not.toContain(c.otherCatStreamId);
  });

  it('honours an ARTICLE TYPE filter on pins as well as on automatic fill', async () => {
    const out = await home!.resolveHomepageSlots([configured({
      subcategoryId: '',
      articleTypes: TYPE_TRAVEL,
      featuredIds: `${c.featuredId},${c.travelId}`,
    })]);
    const got = ids(out, 'pw');
    // The featured pin is a How-to-Watch article, so it no longer matches.
    expect(got).not.toContain(c.featuredId);
    expect(got[0]).toBe(c.travelId);
  });

  it('leaves pins UNFILTERED when no source is configured (backward compatibility)', async () => {
    // The pre-existing behaviour for an unconfigured section must not change.
    const out = await home!.resolveHomepageSlots([slot('pw', 'plan-and-watch', 1, {
      articleCount: 3,
      categoryId: c.catId,
      featuredIds: `${c.travelId},${c.ticketId}`,
    })]);
    const got = ids(out, 'pw');
    expect(got.slice(0, 2)).toEqual([c.travelId, c.ticketId]);
  });

  /* ── 5: unpublished and missing ───────────────────────────────── */

  it('never renders an unpublished or missing pin (5)', async () => {
    const out = await home!.resolveHomepageSlots([configured({
      featuredIds: `${c.unpublishedId},not-a-real-id,${c.featuredId}`,
    })]);
    const got = ids(out, 'pw');
    expect(got).not.toContain(c.unpublishedId);
    expect(got).not.toContain('not-a-real-id');
    // The featured article is still featured: dead pins do not shift it out.
    expect(got[0]).toBe(c.featuredId);
  });

  /* ── 6: actionable diagnostics ────────────────────────────────── */

  it('reports an INCOMPATIBLE pin to the administrator, so the drop is never silent (6)', async () => {
    const sections = [configured({ featuredIds: `${c.featuredId},${c.travelId}` })];
    const report = await diag!.analyzeLayoutSelections('homepage', sections as never);

    const incompatible = report.issues.filter((i) => i.kind === 'incompatible-source');
    expect(incompatible.map((i) => i.articleId)).toEqual([c.travelId]);
    expect(incompatible[0].message).toMatch(/content source/i);
    expect(incompatible[0].blockLabel.length).toBeGreaterThan(3);
    // It does not block publishing: the outcome is defined and harmless —
    // automatic fill takes the position.
    expect(report.blocking).toEqual([]);
  });

  it('reports missing and unpublished pins as blocking, unchanged', async () => {
    const report = await diag!.analyzeLayoutSelections('homepage', [
      configured({ featuredIds: `nope,${c.unpublishedId}` }),
    ] as never);
    expect(report.blocking).toHaveLength(2);
    expect(report.issues.map((i) => i.kind).sort()).toEqual(['missing', 'unpublished']);
  });

  it('reports NOTHING for a compatible pin', async () => {
    const report = await diag!.analyzeLayoutSelections('homepage', [configured()] as never);
    expect(report.issues).toEqual([]);
  });

  it('the resolver and the diagnostics agree about eligibility', async () => {
    // The guarantee that makes the warning trustworthy: both use `matchesSource`.
    const sections = [configured({ featuredIds: `${c.featuredId},${c.ticketId}` })];
    const rendered = ids(await home!.resolveHomepageSlots(sections), 'pw');
    const report = await diag!.analyzeLayoutSelections('homepage', sections as never);
    const flagged = report.issues.filter((i) => i.kind === 'incompatible-source').map((i) => i.articleId);
    for (const id of flagged) expect(rendered, `${id} was flagged but still rendered`).not.toContain(id);
  });

  /* ── 7, 8, 9: reservation and fallback ───────────────────────── */

  it('keeps cross-section editorial reservation deterministic (7)', async () => {
    const sections = [
      slot('lc', 'latest-coverage', 0, { articleCount: 6 }),
      configured(),
    ];
    const first = await home!.resolveHomepageSlots(sections);
    const second = await home!.resolveHomepageSlots(sections);
    expect(ids(first, 'pw')[0], 'the pin survives an earlier generic feed').toBe(c.featuredId);
    expect(ids(first, 'lc')).not.toContain(c.featuredId);
    expect(ids(second, 'pw')).toEqual(ids(first, 'pw'));
    expect(ids(second, 'lc')).toEqual(ids(first, 'lc'));
  });

  it('behaves as configured under Strict and Smart fallback (8)', async () => {
    const starve = slot('ent', 'entertainment', 0, { articleCount: 8, categoryId: c.otherCatId });

    const strict = await home!.resolveHomepageSlots([
      starve,
      slot('learn', 'learning', 8, { articleCount: 2, categoryId: c.otherCatId, selectionPolicy: 'strict' }),
    ]);
    expect(ids(strict, 'learn')).toEqual([]);

    const smart = await home!.resolveHomepageSlots([
      starve,
      slot('learn', 'learning', 8, {
        articleCount: 2, categoryId: c.otherCatId, selectionPolicy: 'smart-fallback', fallbackMinimum: 1,
      }),
    ]);
    expect(ids(smart, 'learn')).toEqual([c.otherCatStreamId]);
  });

  it('Smart fallback does NOT widen the configured taxonomy source (9)', async () => {
    /**
     * The borrow is the dangerous moment: it exists to avoid a misleading empty
     * section, and the easy wrong implementation widens the query to find
     * something to borrow. It must borrow only from the SAME source.
     */
    const out = await home!.resolveHomepageSlots([
      slot('pw1', 'plan-and-watch', 1, {
        articleCount: 8, categoryId: c.catId, subcategoryId: c.travelSubId, articleTypes: TYPE_TRAVEL,
      }),
      slot('ent', 'entertainment', 2, {
        articleCount: 4,
        categoryId: c.catId,
        subcategoryId: c.travelSubId,
        articleTypes: TYPE_TRAVEL,
        selectionPolicy: 'smart-fallback',
        fallbackMinimum: 2,
      }),
    ]);
    // Everything eligible was taken by the first section, so the second borrows.
    const borrowed = ids(out, 'ent');
    expect(borrowed.length).toBeGreaterThan(0);
    for (const id of borrowed) {
      expect([c.travelId, c.ticketId], `${id} came from outside the configured source`).toContain(id);
    }
    expect(borrowed).not.toContain(c.featuredId);
    for (const id of c.streamIds) expect(borrowed).not.toContain(id);
  });
});
