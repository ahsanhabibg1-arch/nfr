/**
 * AUTH-01A — in-place author identity correction.
 *
 * WHAT IT DOES, and nothing else: corrects the public SLUG of the six approved
 * editorial desks, classifies them as ORGANIZATION, and gives each its approved
 * MONOGRAM. Optionally (`--publish`) it opens their public profile pages.
 *
 * WHAT IT DELIBERATELY NEVER TOUCHES
 *
 *   - `Author.id`           — `Article.authorId` references it. Changing an id
 *                             would silently re-attribute or orphan articles.
 *   - `Author.name`         — §2 preserves owner-managed names. The mapping
 *     `Author.role`           table below carries the EXPECTED name only so a
 *     `Author.bio`            divergence can be REPORTED; a mismatch is printed,
 *     `Author.credentials`    never corrected. Production is the authority on
 *     `Author.editorialBeat`  this content, not this file.
 *   - every Article row     — no article is written, so no article URL, slug,
 *                             category or publication state can move.
 *
 * IDEMPOTENT. Every write is conditional on the stored value differing from the
 * approved one, so a second run reports "already correct" for all six and
 * performs zero writes. Safe to re-run after a partial failure.
 *
 * CONFLICT DETECTION. Before writing, it checks that each approved slug is
 * either free or already held by the author it belongs to. If some OTHER row
 * holds it, the whole run is refused with the offending pair named — rather
 * than failing halfway through on the unique index and leaving three desks
 * renamed and three not.
 *
 * TRANSACTIONAL. All six updates happen in one transaction. Either every slug
 * is corrected or none is.
 *
 * RELATIONSHIP PROOF. The article id set for each author is captured BEFORE and
 * AFTER inside the same run and compared element by element. A difference fails
 * the run loudly; §11 asks for exactly this evidence and this is where it comes
 * from.
 *
 * USAGE
 *
 *   # report only, no writes (always do this first)
 *   npx tsx scripts/auth01-author-identity.mts --dry-run
 *
 *   # apply identity corrections
 *   npx tsx scripts/auth01-author-identity.mts
 *
 *   # apply, and open the six public profile pages
 *   npx tsx scripts/auth01-author-identity.mts --publish
 *
 * DATABASE TARGETING IS EXPLICIT, BY DESIGN. It reads the connection string
 * from ONE named env file (`--env-file`, default `.env`) instead of Next's
 * dotenv chain, because in this repository `.env.development.local` overrides
 * `.env` and points at the production cloud database. A data-update script that
 * silently inherited that precedence is precisely the accident §2 forbids. The
 * resolved host is printed before any work, and `--i-know-this-is-production`
 * is required for a non-local host.
 */

import { readFileSync } from 'node:fs';
import { PrismaClient, Prisma } from '@prisma/client';

/* ── The approved identity table (AUTH-01A §3) ─────────────────────────── */

interface ApprovedDesk {
  /** The slug the row has TODAY, and the only safe way to find it. */
  legacySlug: string;
  approvedSlug: string;
  monogram: string;
  /** Expected display name. Reported on mismatch, never written. */
  expectedName: string;
}

const APPROVED: readonly ApprovedDesk[] = [
  { legacySlug: 'elena-morales', approvedSlug: 'competition-desk', monogram: 'CD', expectedName: 'NFRGuide Competition Desk' },
  { legacySlug: 'cache-probe-desk', approvedSlug: 'editorial-team', monogram: 'ET', expectedName: 'NFRGuide Editorial Team' },
  { legacySlug: 'media-http-desk', approvedSlug: 'entertainment-desk', monogram: 'ED', expectedName: 'NFRGuide Entertainment Desk' },
  { legacySlug: 'clayton-vance', approvedSlug: 'events-culture-desk', monogram: 'EC', expectedName: 'NFRGuide Events & Culture Desk' },
  { legacySlug: 'sarah-jenkins', approvedSlug: 'rodeo-research-desk', monogram: 'RR', expectedName: 'NFRGuide Rodeo Research Desk' },
  { legacySlug: 'marcus-sterling', approvedSlug: 'visitor-information-desk', monogram: 'VI', expectedName: 'NFRGuide Visitor Information Desk' },
];

/* ── Argument and target resolution ────────────────────────────────────── */

const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const valueOf = (f: string) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};

const dryRun = has('--dry-run');
const publishProfiles = has('--publish');
const envFile = valueOf('--env-file') ?? '.env';
const allowRemote = has('--i-know-this-is-production');

function resolveDatabaseUrl(file: string): string {
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l) => /^\s*DATABASE_URL\s*=/.test(l));
  if (!line) throw new Error(`No DATABASE_URL assignment in ${file}`);
  return line.replace(/^\s*DATABASE_URL\s*=\s*/, '').replace(/^["']|["']$/g, '').trim();
}

/** Host and database name only — never the credentials. */
function describeTarget(url: string): string {
  return url.replace(/^[^@]*@/, '').replace(/\?.*$/, '');
}

function isLocal(url: string): boolean {
  return /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
}

/* ── Reporting helpers ─────────────────────────────────────────────────── */

const line = (s = '') => console.log(s);
const rule = () => line('─'.repeat(78));

type Snapshot = Map<string, { id: string; slug: string; name: string; articleIds: string[] }>;

async function snapshot(db: PrismaClient | Prisma.TransactionClient): Promise<Snapshot> {
  const authors = await db.author.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, slug: true, name: true, articles: { select: { id: true }, orderBy: { id: 'asc' } } },
  });
  return new Map(
    authors.map((a) => [a.id, { id: a.id, slug: a.slug, name: a.name, articleIds: a.articles.map((x) => x.id) }]),
  );
}

function diffRelationships(before: Snapshot, after: Snapshot): string[] {
  const problems: string[] = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) {
      problems.push(`author ${id} (${b.slug}) DISAPPEARED — ${b.articleIds.length} article(s) affected`);
      continue;
    }
    if (a.articleIds.length !== b.articleIds.length || a.articleIds.some((x, i) => x !== b.articleIds[i])) {
      problems.push(
        `author ${id} article set CHANGED\n      before (${b.articleIds.length}): ${b.articleIds.join(',') || '(none)'}\n      after  (${a.articleIds.length}): ${a.articleIds.join(',') || '(none)'}`,
      );
    }
    if (a.name !== b.name) problems.push(`author ${id} name CHANGED: ${JSON.stringify(b.name)} → ${JSON.stringify(a.name)}`);
  }
  for (const id of after.keys()) {
    if (!before.has(id)) problems.push(`author ${id} APPEARED — this script must never create an author`);
  }
  return problems;
}

/* ── Main ──────────────────────────────────────────────────────────────── */

async function main(): Promise<number> {
  const url = resolveDatabaseUrl(envFile);
  const target = describeTarget(url);

  rule();
  line('AUTH-01A — author identity correction');
  rule();
  line(`  env file : ${envFile}`);
  line(`  target   : ${target}`);
  line(`  mode     : ${dryRun ? 'DRY RUN (no writes)' : 'APPLY'}${publishProfiles ? ' + publish profiles' : ''}`);
  line();

  if (!isLocal(url) && !allowRemote) {
    line('REFUSED: the resolved DATABASE_URL is not a local host.');
    line('');
    line('  AUTH-01 §2 forbids modifying production records during development.');
    line('  If this really is the intended production rollout, re-run with:');
    line('    --i-know-this-is-production');
    return 2;
  }

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const before = await snapshot(prisma);
    const rows = await prisma.author.findMany({
      orderBy: { slug: 'asc' },
      select: { id: true, slug: true, name: true, role: true, entityType: true, monogram: true, profileStatus: true },
    });
    const bySlug = new Map(rows.map((r) => [r.slug, r]));

    line(`authors in database: ${rows.length}`);
    line();

    /* 1. Resolve each approved desk to a row, by approved slug first (a
          completed previous run) then by legacy slug (a fresh one). */
    interface Resolved { desk: ApprovedDesk; row: (typeof rows)[number] }
    const resolved: Resolved[] = [];
    const unresolved: ApprovedDesk[] = [];
    for (const desk of APPROVED) {
      const row = bySlug.get(desk.approvedSlug) ?? bySlug.get(desk.legacySlug);
      if (row) resolved.push({ desk, row });
      else unresolved.push(desk);
    }

    if (unresolved.length) {
      line('REFUSED: these approved desks match no row, by approved slug or legacy slug:');
      for (const d of unresolved) line(`  - ${d.expectedName}  (expected ${d.legacySlug} or ${d.approvedSlug})`);
      line();
      line('  Nothing was written. This database does not hold the six approved');
      line('  editorial desks, so the identity table does not apply to it.');
      return 2;
    }

    /* 2. Conflict detection: an approved slug held by the WRONG row. */
    const conflicts: string[] = [];
    for (const { desk, row } of resolved) {
      const holder = bySlug.get(desk.approvedSlug);
      if (holder && holder.id !== row.id) {
        conflicts.push(`  - "${desk.approvedSlug}" is held by ${holder.id} (${holder.name}), but belongs to ${row.id} (${row.name})`);
      }
    }
    const seen = new Set<string>();
    for (const { desk } of resolved) {
      if (seen.has(desk.approvedSlug)) conflicts.push(`  - "${desk.approvedSlug}" appears twice in the approved table`);
      seen.add(desk.approvedSlug);
    }
    if (conflicts.length) {
      line('REFUSED: target slug conflicts. Nothing was written.');
      conflicts.forEach(line);
      return 2;
    }

    /* 3. Plan. */
    interface Change { id: string; field: string; from: string; to: string }
    const changes: Change[] = [];
    const nameDivergences: string[] = [];

    for (const { desk, row } of resolved) {
      if (row.slug !== desk.approvedSlug) changes.push({ id: row.id, field: 'slug', from: row.slug, to: desk.approvedSlug });
      if (row.entityType !== 'ORGANIZATION') changes.push({ id: row.id, field: 'entityType', from: row.entityType, to: 'ORGANIZATION' });
      if ((row.monogram ?? '') !== desk.monogram) changes.push({ id: row.id, field: 'monogram', from: row.monogram ?? '(unset)', to: desk.monogram });
      if (publishProfiles && row.profileStatus !== 'PUBLISHED') {
        changes.push({ id: row.id, field: 'profileStatus', from: row.profileStatus, to: 'PUBLISHED' });
      }
      if (row.name !== desk.expectedName) {
        nameDivergences.push(`  - ${row.id}: stored ${JSON.stringify(row.name)} ≠ approved-table ${JSON.stringify(desk.expectedName)}`);
      }
    }

    line('PLAN');
    rule();
    for (const { desk, row } of resolved) {
      const mine = changes.filter((c) => c.id === row.id);
      line(`  ${row.id}`);
      line(`    name (unchanged) : ${row.name}`);
      line(`    role (unchanged) : ${row.role}`);
      if (mine.length === 0) line('    → already correct, no write');
      for (const c of mine) line(`    → ${c.field}: ${c.from}  ⇒  ${c.to}`);
      line(`    profile URL      : /authors/${desk.approvedSlug}/`);
      line(`    articles         : ${before.get(row.id)?.articleIds.length ?? 0}`);
    }
    rule();
    line(`  ${changes.length} field write(s) across ${new Set(changes.map((c) => c.id)).size} author(s)`);
    line();

    if (nameDivergences.length) {
      line('NAME DIVERGENCE — reported, NOT corrected (§2 preserves owner-managed names):');
      nameDivergences.forEach(line);
      line();
      line('  This is expected on a database whose author content predates the');
      line('  owner\'s desk rename. The slug mapping is keyed by the legacy slug,');
      line('  which is unambiguous, so the correction is still exact.');
      line();
    }

    if (dryRun) {
      line('DRY RUN — nothing written.');
      return 0;
    }
    if (changes.length === 0) {
      line('Nothing to do. All six desks already carry their approved identity.');
      return 0;
    }

    /* 4. Apply, in one transaction. */
    await prisma.$transaction(async (tx) => {
      for (const { desk, row } of resolved) {
        const data: Prisma.AuthorUpdateInput = {};
        if (row.slug !== desk.approvedSlug) data.slug = desk.approvedSlug;
        if (row.entityType !== 'ORGANIZATION') data.entityType = 'ORGANIZATION';
        if ((row.monogram ?? '') !== desk.monogram) data.monogram = desk.monogram;
        if (publishProfiles && row.profileStatus !== 'PUBLISHED') {
          data.profileStatus = 'PUBLISHED';
          data.profilePublishedAt = new Date();
          data.archivedAt = null;
        }
        if (Object.keys(data).length) await tx.author.update({ where: { id: row.id }, data });
      }
    });

    /* 5. Prove the relationships survived. */
    const after = await snapshot(prisma);
    const problems = diffRelationships(before, after);

    line('APPLIED');
    rule();
    for (const { desk } of resolved) {
      const row = await prisma.author.findUnique({ where: { slug: desk.approvedSlug }, select: { id: true, slug: true, name: true, monogram: true, entityType: true, profileStatus: true } });
      if (!row) { line(`  !! ${desk.approvedSlug} not found after write`); continue; }
      line(`  ${row.id}  slug=${row.slug}  monogram=${row.monogram}  type=${row.entityType}  profile=${row.profileStatus}`);
    }
    rule();
    if (problems.length) {
      line('RELATIONSHIP VERIFICATION FAILED:');
      problems.forEach((p) => line(`    ${p}`));
      line();
      line('ROLLBACK — restore the previous slugs (ids are stable, so this is exact):');
      for (const { desk, row } of resolved) line(`  UPDATE "Author" SET "slug" = '${row.slug}' WHERE "id" = '${row.id}';`);
      return 1;
    }
    line(`relationship verification: PASS — ${before.size} author(s), every article id set identical before and after.`);
    line();
    line('ROLLBACK, if the identity correction must be undone:');
    for (const { row } of resolved) {
      line(`  UPDATE "Author" SET "slug" = '${row.slug}', "monogram" = NULL, "profileStatus" = '${row.profileStatus}' WHERE "id" = '${row.id}';`);
    }
    line();
    line('  Reverting the APPLICATION needs none of the above: the new columns');
    line('  simply stop being read. Run these only to undo the data change.');
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error('\nAUTH-01A failed, nothing partially applied (all writes are in one transaction):\n');
    console.error(error);
    process.exit(1);
  });
