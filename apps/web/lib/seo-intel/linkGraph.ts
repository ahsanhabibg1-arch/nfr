/**
 * SEO-INT-08 §04/§06 — internal link discovery, normalization and health.
 *
 * PURE: no database access and no network access. The caller supplies the
 * existing audit `Inventory` plus the few extra published sources the audit
 * inventory does not model (navigation, landing introductions/FAQs, global
 * blocks). Health is therefore DATABASE ROUTE RESOLUTION, never an HTTP check,
 * and the `UNRESOLVED` status says so rather than implying a 404.
 */
import { createHash } from 'node:crypto';
import { classifyLink, RENDERS_PUBLICLY, safeNormalizePath } from '../seo/routeIndex';
import type { ArticleLink } from '../seo/articleLinkInventory';
import { routeFor, type Inventory } from './analyzers';
import { SITE_URL } from '../seo';

export type LinkSourceType = 'article' | 'landing' | 'navigation' | 'global_block';
/**
 * SEO-INT-10 §08 — INTENTIONALLY UNSUPPORTED DISCOVERY SOURCE: `BREADCRUMB`.
 *
 * The placement exists in the enum because breadcrumbs ARE real links on the
 * page, but `discoverEdges` never emits one. Breadcrumb trails are derived from
 * the route hierarchy at render time and are stored nowhere, so discovering them
 * would mean re-deriving the hierarchy here — a second copy of a rule that
 * `routeIndex` already owns, and one that could disagree with it. They are also
 * never an editorial decision, so no recommendation would ever act on them.
 * A controlled analysis therefore reports `BREADCRUMB: 0` by design, not by
 * omission.
 */
export type LinkPlacement = 'EDITORIAL' | 'NAVIGATION' | 'BREADCRUMB' | 'RELATED' | 'LISTING' | 'GLOBAL_BLOCK';
export type LinkHealth = 'OK' | 'BROKEN' | 'REDIRECTED' | 'UNPUBLISHED' | 'PROTECTED' | 'CANONICAL_CONFLICT' | 'UNRESOLVED';

/** Sources the audit `Inventory` does not carry, loaded by the service. */
export interface GraphExtras {
  navigation: { id: string; location: string; label: string; url: string; isExternal: boolean; visible: boolean }[];
  /** `EntitySeo.intro` and enabled `EntityFaq.answer` text, per landing page. */
  landings: { entityType: string; entityId: string; path: string; title: string; texts: { field: string; text: string }[] }[];
  /** Enabled global blocks: structured `publishedBody` links plus the legacy CTA. */
  globalBlocks: { id: string; internalName: string; links: ArticleLink[]; legacyCtaUrl: string | null; legacyCtaLabel: string | null }[];
  /** Where each published article is listed (category / subcategory landing pages). */
  listings: { fromPath: string; fromType: string; fromId: string; fromTitle: string; toPath: string; anchor: string }[];
}

export interface DiscoveredEdge {
  sourceType: LinkSourceType;
  sourceId: string;
  sourcePath: string;
  /** The href exactly as authored. */
  declaredHref: string;
  placement: LinkPlacement;
  anchorText: string;
  contextExcerpt: string | null;
  blockIndex: number | null;
  itemIndex: number | null;
  occurrenceIndex: number;
}

export interface ResolvedEdge extends DiscoveredEdge {
  edgeFingerprint: string;
  /** Normalized internal path of `declaredHref`, before redirect resolution. */
  targetPath: string;
  /** Final destination after following redirects. NULL when it cannot be resolved. */
  resolvedPath: string | null;
  targetType: string | null;
  targetId: string | null;
  health: LinkHealth;
  redirectTo: string | null;
  targetPublication: string | null;
  targetIndexing: string | null;
  /** Set when the redirect chain exceeded the hop budget or looped. */
  redirectProblem: 'chain' | 'loop' | null;
}

const MAX_REDIRECT_HOPS = 5;
const EXCERPT_LIMIT = 240;

/** Stable identity of ONE link occurrence, including its placement and position. */
export function edgeFingerprint(edge: DiscoveredEdge): string {
  return createHash('sha1').update(JSON.stringify([
    edge.sourceType, edge.sourceId, edge.placement, edge.declaredHref,
    edge.anchorText, edge.blockIndex ?? -1, edge.itemIndex ?? -1, edge.occurrenceIndex,
  ])).digest('hex');
}

/**
 * Normalizes an internal href to a comparable path: absolute same-site URLs,
 * relative paths, trailing-slash variants, queries and fragments all collapse
 * to one canonical form. Returns null for anything that is not an internal
 * web path (external, mailto/tel, unsafe scheme, malformed).
 */
export function normalizeInternalPath(href: string, siteUrl: string = SITE_URL): string | null {
  const cls = classifyLink(href, siteUrl);
  if (cls.kind !== 'internal') return null;
  const normalized = safeNormalizePath(cls.path);
  return normalized ?? null;
}

/** Follows the redirect map, reporting a loop or an over-long chain explicitly. */
export function resolveRedirects(
  inv: Inventory,
  path: string,
): { finalPath: string; hops: number; problem: 'chain' | 'loop' | null; firstTarget: string | null } {
  const seen = new Set<string>([path]);
  let current = path;
  let hops = 0;
  let firstTarget: string | null = null;
  while (inv.redirectSources.has(current)) {
    const next = inv.redirectSources.get(current)!;
    if (hops === 0) firstTarget = next;
    if (seen.has(next)) return { finalPath: current, hops, problem: 'loop', firstTarget };
    if (hops >= MAX_REDIRECT_HOPS) return { finalPath: current, hops, problem: 'chain', firstTarget };
    seen.add(next);
    current = next;
    hops += 1;
  }
  return { finalPath: current, hops, problem: null, firstTarget };
}

/** Health from route resolution only. Valid noindex pages are NOT errors. */
export function resolveEdge(inv: Inventory, edge: DiscoveredEdge, siteUrl: string = SITE_URL): ResolvedEdge | null {
  const fingerprint = edgeFingerprint(edge);
  const cls = classifyLink(edge.declaredHref, siteUrl);
  if (cls.kind === 'external' || cls.kind === 'non-web') return null; // off-site: never verified here

  const base = { ...edge, edgeFingerprint: fingerprint, targetType: null as string | null, targetId: null as string | null };

  if (cls.kind === 'unsafe' || cls.kind === 'invalid') {
    return {
      ...base, targetPath: edge.declaredHref.slice(0, 500), resolvedPath: null,
      health: 'BROKEN', redirectTo: null, targetPublication: null, targetIndexing: null, redirectProblem: null,
    };
  }

  const targetPath = safeNormalizePath(cls.path);
  if (!targetPath) {
    return {
      ...base, targetPath: cls.path.slice(0, 500), resolvedPath: null,
      health: 'UNRESOLVED', redirectTo: null, targetPublication: null, targetIndexing: null, redirectProblem: null,
    };
  }

  const direct = routeFor(inv, targetPath);
  const articleAt = (p: string) => {
    const m = /^\/articles\/([^/]+)\/$/.exec(p);
    return m ? inv.articles.find((a) => a.slug === m[1]) ?? null : null;
  };
  const identify = (p: string) => {
    const article = articleAt(p);
    if (article) return { targetType: 'article', targetId: article.id };
    const info = routeFor(inv, p);
    return { targetType: info.family ?? null, targetId: null };
  };

  // Redirect source: report the redirect, and where it actually lands.
  if (direct.status === 'redirect') {
    const chain = resolveRedirects(inv, targetPath);
    const finalInfo = routeFor(inv, chain.finalPath);
    const landsPublicly = RENDERS_PUBLICLY.has(finalInfo.status);
    return {
      ...base, ...identify(chain.finalPath), targetPath,
      resolvedPath: landsPublicly ? chain.finalPath : null,
      health: chain.problem ? 'BROKEN' : 'REDIRECTED',
      redirectTo: chain.firstTarget ?? direct.redirectTo ?? null,
      targetPublication: landsPublicly ? 'Public' : finalInfo.status,
      targetIndexing: finalInfo.status === 'noindex' ? 'noindex' : landsPublicly ? 'permitted' : null,
      redirectProblem: chain.problem,
    };
  }

  const identified = identify(targetPath);
  const common = { ...base, ...identified, targetPath, redirectTo: null, redirectProblem: null as 'chain' | 'loop' | null };

  if (RENDERS_PUBLICLY.has(direct.status)) {
    return {
      ...common,
      resolvedPath: targetPath,
      // A canonical that points elsewhere is a real conflict for a contextual
      // link, but it still renders — it is not "broken".
      health: direct.status === 'canonical-away' ? 'CANONICAL_CONFLICT' : 'OK',
      targetPublication: 'Public',
      targetIndexing: direct.status === 'noindex' ? 'noindex' : 'permitted',
    };
  }
  if (direct.status === 'unpublished') {
    return { ...common, resolvedPath: null, health: 'UNPUBLISHED', targetPublication: direct.detail ?? 'Not public', targetIndexing: null };
  }
  if (direct.status === 'protected' || direct.status === 'not-public') {
    return { ...common, resolvedPath: null, health: 'PROTECTED', targetPublication: direct.status, targetIndexing: null };
  }
  return { ...common, resolvedPath: null, health: 'BROKEN', targetPublication: direct.detail ?? direct.status, targetIndexing: null };
}

const excerpt = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat ? flat.slice(0, EXCERPT_LIMIT) : null;
};

/** Markdown links and raw anchors in a plain-text editorial field. */
export function extractTextLinks(text: string): { href: string; anchor: string }[] {
  const out: { href: string; anchor: string }[] = [];
  const markdown = /\[([^\]]{0,200})\]\(([^)\s]{1,500})\)/g;
  for (let m = markdown.exec(text); m; m = markdown.exec(text)) out.push({ anchor: m[1].trim(), href: m[2].trim() });
  const anchorTag = /<a\s[^>]*href\s*=\s*["']([^"']{1,500})["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
  for (let m = anchorTag.exec(text); m; m = anchorTag.exec(text)) {
    out.push({ href: m[1].trim(), anchor: m[2].replace(/<[^>]*>/g, '').trim() });
  }
  return out;
}

/**
 * Every discovered internal link occurrence, with placement preserved.
 *
 * A repeated navigation link is NOT recorded as an editorial recommendation:
 * placement is stored, and the inventory keeps repeated occurrences distinct
 * through `occurrenceIndex`.
 */
export function discoverEdges(inv: Inventory, extras: GraphExtras, siteUrl: string = SITE_URL): ResolvedEdge[] {
  const edges: DiscoveredEdge[] = [];
  const counter = new Map<string, number>();
  const nextOccurrence = (key: string) => {
    const n = counter.get(key) ?? 0;
    counter.set(key, n + 1);
    return n;
  };
  const push = (edge: Omit<DiscoveredEdge, 'occurrenceIndex'>) => {
    const key = `${edge.sourceType}\u0000${edge.sourceId}\u0000${edge.placement}\u0000${edge.declaredHref}\u0000${edge.anchorText}\u0000${edge.blockIndex ?? -1}\u0000${edge.itemIndex ?? -1}`;
    edges.push({ ...edge, occurrenceIndex: nextOccurrence(key) });
  };

  const articleById = new Map(inv.articles.map((a) => [a.id, a]));
  const pathOf = (id: string) => {
    const a = articleById.get(id);
    return a ? a.publicPath ?? `/articles/${a.slug}/` : null;
  };

  // 1. Article body links — EDITORIAL, with block provenance and anchor text.
  for (const article of inv.articles) {
    const sourcePath = article.publicPath ?? `/articles/${article.slug}/`;
    for (const link of article.bodyLinks ?? []) {
      if (!link.renderable) continue; // the renderer refuses it; reported elsewhere as broken
      push({
        sourceType: 'article', sourceId: article.id, sourcePath,
        declaredHref: link.href, placement: 'EDITORIAL', anchorText: link.anchor,
        contextExcerpt: excerpt(`block ${link.blockIndex + 1} (${link.blockType}${link.itemIndex !== undefined ? `, item ${link.itemIndex + 1}` : ''}) — "${link.anchor}"`),
        blockIndex: link.blockIndex, itemIndex: link.itemIndex ?? null,
      });
    }
    // 2. Curated related-article relationships — RELATED, never contextual prose.
    for (const relatedId of article.relatedIds) {
      const target = pathOf(relatedId);
      if (!target) continue;
      push({
        sourceType: 'article', sourceId: article.id, sourcePath,
        declaredHref: target, placement: 'RELATED',
        anchorText: articleById.get(relatedId)?.title ?? '',
        contextExcerpt: 'Curated related-article relationship (Related content component).',
        blockIndex: null, itemIndex: null,
      });
    }
  }

  // 3. Published navigation — NAVIGATION. Repeated site-wide by design.
  for (const item of extras.navigation) {
    if (!item.visible || item.isExternal) continue;
    push({
      sourceType: 'navigation', sourceId: item.id, sourcePath: `navigation:${item.location}`,
      declaredHref: item.url, placement: 'NAVIGATION', anchorText: item.label,
      contextExcerpt: `Navigation (${item.location}).`, blockIndex: null, itemIndex: null,
    });
  }

  // 4. Landing introductions and FAQ answers — EDITORIAL on a landing page.
  for (const landing of extras.landings) {
    for (const field of landing.texts) {
      for (const found of extractTextLinks(field.text)) {
        push({
          sourceType: 'landing', sourceId: `${landing.entityType}:${landing.entityId}`, sourcePath: landing.path,
          declaredHref: found.href, placement: 'EDITORIAL', anchorText: found.anchor,
          contextExcerpt: excerpt(`${field.field}: ${field.text}`), blockIndex: null, itemIndex: null,
        });
      }
    }
  }

  // 5. Global blocks — GLOBAL_BLOCK, repeated template content.
  for (const block of extras.globalBlocks) {
    for (const link of block.links) {
      if (!link.renderable) continue;
      push({
        sourceType: 'global_block', sourceId: block.id, sourcePath: `global-block:${block.id}`,
        declaredHref: link.href, placement: 'GLOBAL_BLOCK', anchorText: link.anchor,
        contextExcerpt: `Global block "${block.internalName}", block ${link.blockIndex + 1} (${link.blockType}).`,
        blockIndex: link.blockIndex, itemIndex: link.itemIndex ?? null,
      });
    }
    if (block.legacyCtaUrl) {
      push({
        sourceType: 'global_block', sourceId: block.id, sourcePath: `global-block:${block.id}`,
        declaredHref: block.legacyCtaUrl, placement: 'GLOBAL_BLOCK', anchorText: block.legacyCtaLabel ?? '',
        contextExcerpt: `Global block "${block.internalName}" legacy CTA.`, blockIndex: null, itemIndex: null,
      });
    }
  }

  // 6. Structural listings — LISTING. Discovery, not editorial recommendation.
  for (const listing of extras.listings) {
    push({
      sourceType: 'landing', sourceId: `${listing.fromType}:${listing.fromId}`, sourcePath: listing.fromPath,
      declaredHref: listing.toPath, placement: 'LISTING', anchorText: listing.anchor,
      contextExcerpt: `Listed on ${listing.fromTitle}.`, blockIndex: null, itemIndex: null,
    });
  }

  const resolved: ResolvedEdge[] = [];
  for (const edge of edges) {
    const r = resolveEdge(inv, edge, siteUrl);
    if (r) resolved.push(r);
  }
  return resolved;
}

/** Placements that count as a contextual editorial recommendation. */
export const CONTEXTUAL_PLACEMENTS: ReadonlySet<LinkPlacement> = new Set(['EDITORIAL']);
/** Placements that prove a page is reachable, without being contextual. */
export const STRUCTURAL_PLACEMENTS: ReadonlySet<LinkPlacement> = new Set(['NAVIGATION', 'BREADCRUMB', 'LISTING', 'RELATED', 'GLOBAL_BLOCK']);
