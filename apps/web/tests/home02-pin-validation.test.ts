import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient, WorkflowStatus } from '@prisma/client';

/**
 * HOME-02.01 — invalid article references, and the repair workflow.
 *
 * THE BALANCE THIS SUITE PINS DOWN
 *
 * The live homepage carries three references that match no article. Two
 * requirements pull in opposite directions around that fact:
 *
 *   "validate server-side before publishing a layout" and "prevent newly
 *    introduced invalid references from being silently accepted"
 *
 * against
 *
 *   "preserve the ability to open and repair existing legacy configurations"
 *   and "do not make unrelated CMS pages unusable because legacy invalid pins
 *    exist. Administrators must retain a practical repair workflow."
 *
 * The resolution is that SAVE never blocks and PUBLISH does, and both halves
 * are asserted here — including the full repair sequence, because a gate that
 * cannot be got past is not a gate, it is a wall. The three real values are
 * never referenced; the fixtures use their own nonsense id, which is the point
 * of validating against the database rather than against a pattern.
 */

let db: PrismaClient | undefined;
let svc: typeof import('../lib/cms/pageLayoutService') | undefined;
let diag: typeof import('../lib/cms/selectionDiagnostics') | undefined;
let available = false;

if (process.env.DATABASE_URL) {
  db = new PrismaClient();
  try {
    await db.$queryRaw`SELECT 1`;
    available = true;
    svc = await import('../lib/cms/pageLayoutService');
    diag = await import('../lib/cms/selectionDiagnostics');
  } catch {
    available = false;
  }
}

const suite = available && db && svc && diag ? describe : describe.skip;

const TAG = `h02v${Math.random().toString(36).slice(2, 8)}`;
const PAGE_KEY = 'homepage';
const DEAD_REF = `${TAG}-not-an-article`;

const slot = (id: string, sectionType: string, order: number, props: Record<string, unknown> = {}) => ({
  id,
  sectionType,
  visible: true,
  order,
  props,
});

interface Ctx { authorId: string; catId: string; publishedId: string; draftId: string; restore: unknown }
let c: Ctx;

suite('HOME-02.01 — invalid pin detection, validation and repair', () => {
  let actor: { id: string; roles: string[] };

  beforeAll(async () => {
    const author = await db!.author.create({
      data: { name: `H02V Author ${TAG}`, slug: `h02v-author-${TAG}`, role: 'Staff Writer' },
    });
    const cat = await db!.category.create({ data: { name: `H02V Cat ${TAG}`, slug: `h02v-cat-${TAG}` } });
    const mk = (suffix: string, status: WorkflowStatus) =>
      db!.article.create({
        data: {
          slug: `${TAG}-${suffix}`,
          title: `H02V ${suffix}`,
          excerpt: 'fixture',
          articleType: 'news',
          workflowStatus: status,
          authorId: author.id,
          categoryId: cat.id,
          publishedAt: new Date(),
        },
      });
    const published = await mk('published', WorkflowStatus.PUBLISHED);
    const draft = await mk('draft', WorkflowStatus.DRAFT);

    /**
     * `AuditLog.actorId` carries a foreign key to `User` and every mutation
     * below is audited, so the actor must be a REAL row. `roles` on the actor
     * object is the permission list the service checks, which is separate from
     * the `UserRole` relation on the record.
     */
    const user = await db!.user.create({
      data: { email: `h02v-${TAG}@example.test`, name: `H02V Admin ${TAG}`, status: 'ACTIVE' },
    });
    actor = { id: user.id, roles: ['super_admin'] };

    /**
     * The homepage layout row is SHARED with other suites and with the
     * developer's own database, so its current value is captured and restored
     * in `afterAll`. Nothing here touches the production database: the test
     * runner blanks `DATABASE_URL` unless an isolated test database is
     * configured (see vitest.config.ts), and these describes then skip.
     */
    const existing = await db!.pageLayout.findUnique({ where: { pageKey: PAGE_KEY } });
    c = {
      authorId: author.id,
      catId: cat.id,
      publishedId: published.id,
      draftId: draft.id,
      restore: existing ? { draftSections: existing.draftSections, publishedSections: existing.publishedSections } : null,
    };
  });

  afterAll(async () => {
    if (c.restore) {
      const r = c.restore as { draftSections: unknown; publishedSections: unknown };
      await db!.pageLayout.update({
        where: { pageKey: PAGE_KEY },
        data: { draftSections: r.draftSections as never, publishedSections: r.publishedSections as never },
      });
    } else {
      await db!.pageLayout.deleteMany({ where: { pageKey: PAGE_KEY } });
    }
    await db!.article.deleteMany({ where: { slug: { startsWith: `${TAG}-` } } });
    await db!.category.deleteMany({ where: { id: c.catId } });
    await db!.author.deleteMany({ where: { id: c.authorId } });
    await db!.user.deleteMany({ where: { id: actor.id } });
    await db!.$disconnect();
  });

  const save = (sections: ReturnType<typeof slot>[]) =>
    svc!.saveDraft(actor as never, { pageKey: PAGE_KEY, sections: sections as never, expectedVersion: 'unchecked' });

  /* ── Detection ───────────────────────────────────────────────────── */

  it('detects a reference that matches no article at all (requirement 1)', async () => {
    const report = await diag!.analyzeLayoutSelections(PAGE_KEY, [
      slot('hero', 'editorial-hero', 0, { featuredIds: DEAD_REF }),
    ]);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0].kind).toBe('missing');
    expect(report.statuses.find((st) => st.id === DEAD_REF)?.state).toBe('missing');
  });

  it('distinguishes a missing reference from an unpublished one (requirements 1, 2)', async () => {
    const report = await diag!.analyzeLayoutSelections(PAGE_KEY, [
      slot('hero', 'editorial-hero', 0, { featuredIds: DEAD_REF }),
      slot('pw', 'plan-and-watch', 1, { articleCount: 2, featuredIds: c.draftId }),
    ]);
    const kinds = Object.fromEntries(report.issues.map((i) => [i.articleId, i.kind]));
    expect(kinds[DEAD_REF]).toBe('missing');
    expect(kinds[c.draftId]).toBe('unpublished');
    // The unpublished one is titled, so the editor can recognise what to remove.
    const unpublished = report.issues.find((i) => i.articleId === c.draftId)!;
    expect(unpublished.articleTitle).toContain('H02V draft');
    expect(unpublished.workflowStatus).toBe('DRAFT');
  });

  it('a valid published pin produces NO issue', async () => {
    const report = await diag!.analyzeLayoutSelections(PAGE_KEY, [
      slot('pw', 'plan-and-watch', 1, { articleCount: 2, featuredIds: c.publishedId }),
    ]);
    expect(report.issues).toEqual([]);
    expect(report.blocking).toEqual([]);
  });

  /* ── Save stays open; publish does not ───────────────────────────── */

  it('SAVES a draft containing an invalid reference, so a legacy layout stays repairable (requirement 7)', async () => {
    const saved = await save([
      slot('hero', 'editorial-hero', 0, { featuredIds: `${DEAD_REF},${DEAD_REF}-2`, secondaryCount: 2 }),
      slot('pw', 'plan-and-watch', 1, { articleCount: 4 }),
    ]);
    expect(saved.pageKey).toBe(PAGE_KEY);
    // The value is kept verbatim, not silently rewritten (requirement: no
    // automatic repair) — the editor's own configuration is theirs to change.
    const back = await svc!.getDraftSections(PAGE_KEY);
    const hero = back.find((s) => s.id === 'hero')!;
    expect(hero.props.featuredIds).toBe(`${DEAD_REF},${DEAD_REF}-2`);
  });

  it('REFUSES to publish it, naming the block and the reference (requirements 5, 6, 8)', async () => {
    await save([
      slot('hero', 'editorial-hero', 0, { featuredIds: DEAD_REF, secondaryCount: 2 }),
    ]);
    await expect(svc!.publishLayout(actor as never, PAGE_KEY)).rejects.toThrow(/cannot be published yet/i);
    try {
      await svc!.publishLayout(actor as never, PAGE_KEY);
      throw new Error('expected a rejection');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      expect(msg).toContain(DEAD_REF);
      // Requirement 8: the message identifies the affected SECTION, by the
      // label the editor sees in the block library, and says where to go.
      expect(msg).toContain('Editorial Hero');
      expect(msg).toContain('Page Builder');
    }
  });

  it('a pin pointing at an UNPUBLISHED article also blocks publishing', async () => {
    await save([slot('pw', 'plan-and-watch', 1, { articleCount: 2, featuredIds: c.draftId })]);
    await expect(svc!.publishLayout(actor as never, PAGE_KEY)).rejects.toThrow(/cannot be published yet/i);
  });

  it('a stale pin inside a HIDDEN block never blocks a release', async () => {
    await save([
      { ...slot('hero', 'editorial-hero', 0, { featuredIds: DEAD_REF }), visible: false },
      slot('pw', 'plan-and-watch', 1, { articleCount: 4 }),
    ]);
    const published = await svc!.publishLayout(actor as never, PAGE_KEY);
    expect(published.publishedAt).toBeTruthy();
  });

  it('a DUPLICATE pin is reported but does not block publishing', async () => {
    await save([
      slot('pw', 'plan-and-watch', 1, { articleCount: 2, featuredIds: c.publishedId }),
      slot('ent', 'entertainment', 2, { articleCount: 2, featuredIds: c.publishedId }),
    ]);
    const published = await svc!.publishLayout(actor as never, PAGE_KEY);
    expect(published.publishedAt).toBeTruthy();
    const report = await diag!.analyzeLayoutSelections(PAGE_KEY, await svc!.getDraftSections(PAGE_KEY));
    expect(report.issues.some((i) => i.kind === 'conflict')).toBe(true);
    expect(report.blocking).toEqual([]);
  });

  /* ── The whole repair workflow, end to end ───────────────────────── */

  it('the repair workflow completes: open, see, remove, save, publish (requirements 3, 7)', async () => {
    // 1. A layout in the broken state the live site is in.
    await save([
      slot('hero', 'editorial-hero', 0, { featuredIds: `${DEAD_REF},${DEAD_REF}-b,${DEAD_REF}-c`, secondaryCount: 2 }),
      slot('pw', 'plan-and-watch', 1, { articleCount: 4 }),
    ]);

    // 2. It can be OPENED, and it says exactly what is wrong.
    const before = await svc!.getDraftSections(PAGE_KEY);
    const report = await diag!.analyzeLayoutSelections(PAGE_KEY, before);
    expect(report.blocking).toHaveLength(3);
    // Every blocking issue carries a sentence naming its block, which is what
    // the refusal message and the Builder panel are both built from.
    const described = diag!.describeBlockingSelections(report);
    for (const issue of report.blocking) expect(described).toContain(issue.articleId);

    // 3. Publishing is refused while it is broken.
    await expect(svc!.publishLayout(actor as never, PAGE_KEY)).rejects.toThrow();

    // 4. The editor clears the bad pins and saves.
    const repaired = before.map((s) => (s.id === 'hero' ? { ...s, props: { ...s.props, featuredIds: '' } } : s));
    await save(repaired as never);
    expect((await diag!.analyzeLayoutSelections(PAGE_KEY, repaired)).blocking).toEqual([]);

    // 5. Publishing now succeeds.
    const published = await svc!.publishLayout(actor as never, PAGE_KEY);
    expect(published.publishedAt).toBeTruthy();
  });

  /* ── New configuration survives save, reload and publish (B7) ────── */

  it('the new layout and taxonomy properties persist through save and publish (B7)', async () => {
    const configured = [
      slot('pw', 'plan-and-watch', 1, {
        articleCount: 5,
        layout: 'featured-sidebar',
        categoryId: c.catId,
        articleTypes: 'news',
        selectionPolicy: 'smart-fallback',
        fallbackMinimum: 1,
        featuredIds: c.publishedId,
      }),
      slot('learn', 'learning', 8, {
        articleCount: 4,
        categoryId: c.catId,
        articleTypes: 'news',
        selectionPolicy: 'strict',
      }),
    ];
    await save(configured);

    const draft = await svc!.getDraftSections(PAGE_KEY);
    const pw = draft.find((s) => s.id === 'pw')!;
    expect(pw.props.layout).toBe('featured-sidebar');
    expect(pw.props.articleCount).toBe(5);
    expect(pw.props.categoryId).toBe(c.catId);
    expect(pw.props.articleTypes).toBe('news');
    const learn = draft.find((s) => s.id === 'learn')!;
    expect(learn.props.articleTypes).toBe('news');

    await svc!.publishLayout(actor as never, PAGE_KEY);
    const live = await svc!.getPublishedSections(PAGE_KEY);
    const livePw = live.find((s) => s.id === 'pw')!;
    expect(livePw.props.layout).toBe('featured-sidebar');
    expect(livePw.props.categoryId).toBe(c.catId);
    expect(livePw.props.articleTypes).toBe('news');
  });

  /* ── Validation of the new property types ────────────────────────── */

  it('rejects an unknown layout value and accepts the declared ones', async () => {
    await expect(
      save([slot('pw', 'plan-and-watch', 1, { layout: 'three-column-magazine' })]),
    ).rejects.toThrow(/must be one of/i);
    await expect(save([slot('pw', 'plan-and-watch', 1, { layout: 'featured-sidebar' })])).resolves.toBeTruthy();
  });

  it('rejects disallowed content in a multiselect value, and accepts a plain list', async () => {
    await expect(
      save([slot('pw', 'plan-and-watch', 1, { articleTypes: '<script>alert(1)</script>' })]),
    ).rejects.toThrow();
    await expect(
      save([slot('pw', 'plan-and-watch', 1, { articleTypes: 'How to Watch,Rules & Format' })]),
    ).resolves.toBeTruthy();
  });

  it('accepts an EMPTY taxonomy filter, which is how "do not narrow" is stored', async () => {
    await expect(
      save([slot('pw', 'plan-and-watch', 1, { categoryId: '', subcategoryId: '', articleTypes: '' })]),
    ).resolves.toBeTruthy();
  });
});
