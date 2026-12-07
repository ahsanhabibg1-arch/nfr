import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { CANONICAL, CANONICAL_NAV_SEED, seedCanonicalNavigation } from '../lib/cms/navCanonical';
import { NAV_LOCATIONS, type NavLocation } from '../lib/cms/navTypes';
import { QUICK_ACCESS_LINKS } from '../config/quickAccess';

/**
 * "The homepage shows Quick Links, but there is nowhere in the CMS to say where
 * they go."
 *
 * The cause was one empty array. `CANONICAL['quick-access']` was `[]`, so
 * `CANONICAL_NAV_SEED` produced no rows for that location, so neither the
 * Prisma seed nor the admin's "Restore canonical links" ever created any, so
 * `getQuickAccessLinks` fell back to `config/quickAccess.ts` forever. The five
 * cards on the live homepage were compiled into the source: no label, no URL,
 * no description reachable from any screen. The production database confirmed
 * it — 5 header rows, 5 footer-sections, 9 footer-academy, and 0 quick-access.
 *
 * The lesson generalises past this one location, so the invariant is pinned
 * rather than the symptom: a public fallback that cannot be imported is a
 * fallback that cannot be edited.
 */

const src = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

/* ── The invariant that was violated ───────────────────────────────── */

describe('every navigation location can be imported into the CMS', () => {
  it('declares canonical links for EVERY location, none left empty', () => {
    for (const loc of NAV_LOCATIONS) {
      expect(CANONICAL[loc].length, `"${loc}" declares no canonical links, so it can never be imported`)
        .toBeGreaterThan(0);
    }
  });

  it('produces seed rows for every location', () => {
    const covered = new Set(CANONICAL_NAV_SEED.map((r) => r.location));
    for (const loc of NAV_LOCATIONS) {
      expect(covered.has(loc), `no seed row would be created for "${loc}"`).toBe(true);
    }
  });

  it('gives every seed row a deterministic id, so importing twice cannot duplicate', () => {
    const ids = CANONICAL_NAV_SEED.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of CANONICAL_NAV_SEED) expect(r.id).toMatch(/^nav-[a-z-]+-\d+$/);
  });
});

/* ── Importing must not change what the public sees ────────────────── */

describe('the canonical quick-access links are the ones the homepage already shows', () => {
  it('matches the public fallback exactly — label, URL and description', () => {
    const canonical = CANONICAL['quick-access'];
    expect(canonical).toHaveLength(QUICK_ACCESS_LINKS.length);
    QUICK_ACCESS_LINKS.forEach((qa, i) => {
      expect(canonical[i].label).toBe(qa.title);
      expect(canonical[i].url).toBe(qa.targetRoute ?? '/');
      expect(canonical[i].description).toBe(qa.description);
      expect(canonical[i].isExternal).toBe(false);
    });
  });

  it('carries the description through to the seed row', () => {
    // The homepage prints a line under each card title. Dropping it on import
    // would have made "take control of these links" a visible downgrade.
    const rows = CANONICAL_NAV_SEED.filter((r) => r.location === 'quick-access');
    expect(rows).toHaveLength(QUICK_ACCESS_LINKS.length);
    for (const r of rows) expect(r.description, `${r.label} lost its description`).toBeTruthy();
  });

  it('writes the description to the database when seeding', async () => {
    const created: Record<string, unknown>[] = [];
    const db = {
      navigationItem: {
        findUnique: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data; },
      },
    } as unknown as Parameters<typeof seedCanonicalNavigation>[0];

    const result = await seedCanonicalNavigation(db);

    expect(result.created).toBe(CANONICAL_NAV_SEED.length);
    const quick = created.filter((d) => d.location === 'quick-access');
    expect(quick).toHaveLength(QUICK_ACCESS_LINKS.length);
    for (const d of quick) {
      expect(d.description, 'the description reached the create call').toBeTruthy();
      expect(d.isSystem).toBe(true);
      expect(d.visible).toBe(true);
    }
  });

  it('leaves existing rows alone — importing never overwrites an edit', async () => {
    const db = {
      navigationItem: {
        findUnique: async () => ({ id: 'already-here' }),
        create: async () => { throw new Error('must not create over an existing row'); },
      },
    } as unknown as Parameters<typeof seedCanonicalNavigation>[0];

    const result = await seedCanonicalNavigation(db);
    expect(result.created).toBe(0);
    expect(result.skipped).toBe(CANONICAL_NAV_SEED.length);
  });
});

/* ── The same shape elsewhere ──────────────────────────────────────── */

describe('one definition of each built-in menu, not a lookalike beside it [structural]', () => {
  it('the header fallback reads the canonical menu [structural]', () => {
    const header = src('components/SiteHeader.tsx');
    expect(header).toContain('CANONICAL.header');
    // The retyped copy is gone: five primary sections listed a second time
    // would follow neither an edit to PRIMARY_SECTIONS nor one to CANONICAL.
    expect(header).not.toMatch(/name: 'NFR Competition'/);
  });

  it('both footer fallbacks read the canonical menus [structural]', () => {
    const footer = src('components/SiteFooter.tsx');
    expect(footer).toContain("CANONICAL['footer-sections']");
    expect(footer).toContain("CANONICAL['footer-academy']");
    expect(footer).not.toMatch(/label: 'NFR Competition & Disciplines'/);
  });

  it('the admin shows what an empty location is actually rendering [structural]', () => {
    // "Static fallback in use for this menu" named a state without naming its
    // contents, which is how an administrator concluded there was nowhere to
    // manage the Quick Access links.
    const nav = src('views/admin/AdminWebsiteNavPage.tsx');
    expect(nav).toContain('CANONICAL[loc]');
    expect(nav).toContain('BUILT-IN');
    expect(nav).toMatch(/Import these links to edit them/);
  });
});

/* ── The location list itself ──────────────────────────────────────── */

describe('the admin screen offers every location that exists', () => {
  it('lists each NavLocation, so none is managed only in code [structural]', () => {
    const nav = src('views/admin/AdminWebsiteNavPage.tsx');
    for (const loc of NAV_LOCATIONS as readonly NavLocation[]) {
      expect(nav, `"${loc}" has no section on the navigation screen`).toContain(`'${loc}'`);
    }
  });
});
