import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * SEO-INT-10 §14 — no monitoring or provider failure may block a public request.
 *
 * The strongest form of that guarantee is structural: if the public surface
 * never imports the monitoring runner, the provider adapters or the link
 * analysis service, then a dead credential, an exhausted quota or a stuck lease
 * CANNOT make a reader's page slow or broken, no matter how it fails. A
 * try/catch could be removed; an import that was never there has to be added
 * deliberately, and this test is what refuses it.
 *
 * It reads source files only — no database, no network, no build.
 */

const WEB = resolve(import.meta.dirname, '..');

/** The files that serve readers and crawlers. */
const PUBLIC_ROOTS = ['app/(public)', 'app/robots.ts', 'app/sitemap.ts', 'app/go', 'app/indexnow-key.txt', 'middleware.ts'];

/**
 * Modules whose failure modes belong to the admin side. `lib/seo/*` is
 * deliberately NOT here: the policy resolver, the route index and the sitemap
 * evaluation are shared on purpose, and sharing them is what makes §06's one
 * answer possible.
 */
const ADMIN_ONLY = [
  'lib/seo-monitor/',
  'cms/seoMonitorService',
  'cms/searchEngineIntelligenceService',
  'cms/internalLinkingService',
  'search-engines/',
  'seo-intel/orchestrator',
  'seo-intel/linkGraph',
  'seo-intel/linkRecommendations',
];

function sourceFiles(root: string): string[] {
  const absolute = join(WEB, root);
  let stat;
  try { stat = statSync(absolute); } catch { return []; }
  if (!stat.isDirectory()) return /\.(ts|tsx)$/.test(absolute) ? [absolute] : [];
  const out: string[] = [];
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...sourceFiles(join(root, entry.name)));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(join(absolute, entry.name));
  }
  return out;
}

const IMPORT = /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

describe('SEO-INT-10 §14 — the public surface is isolated from monitoring', () => {
  const files = PUBLIC_ROOTS.flatMap(sourceFiles);

  it('found the public surface to check', () => {
    // A rename that empties this list would make every assertion below vacuous.
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith('sitemap.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('robots.ts'))).toBe(true);
  });

  it('never imports the monitoring runner, the provider adapters or the link analysis service', () => {
    const offences: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(IMPORT)) {
        const specifier = match[1] ?? match[2];
        if (!specifier) continue;
        const forbidden = ADMIN_ONLY.find((needle) => specifier.includes(needle));
        if (forbidden) offences.push(`${relative(WEB, file)} → ${specifier}`);
      }
    }
    expect(offences).toEqual([]);
  });

  it('keeps robots.txt and the sitemap free of provider and monitoring reads', () => {
    for (const name of ['app/robots.ts', 'app/sitemap.ts']) {
      const source = readFileSync(join(WEB, name), 'utf8');
      // These two routes are what a crawler hits first. A database read that
      // can fail here is how a crawl stalls site-wide — the lesson of the
      // November robots.txt incident, which is why this is asserted and not
      // merely intended.
      expect(source).not.toMatch(/seoMonitor|seo-monitor|SearchProvider|providerAdapter/);
    }
  });
});
