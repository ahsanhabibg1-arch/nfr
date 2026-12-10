/**
 * SEO-INT-08 §06 — link health diagnostics over the discovered graph.
 *
 * Separates CONFIRMED TECHNICAL DEFECTS from EDITORIAL GUIDANCE, and reports
 * true orphan status separately from weak contextual linking. A page reachable
 * through navigation or a category listing is NOT an orphan merely because no
 * prose links to it; that case is reported as weak contextual linking instead.
 *
 * No HTTP request is made anywhere: every verdict comes from database route
 * resolution, and the wording never claims otherwise.
 */
import type { ArticleInv, Inventory } from './analyzers';
import type { LinkHealth, LinkPlacement, ResolvedEdge } from './linkGraph';
import { CONTEXTUAL_PLACEMENTS, STRUCTURAL_PLACEMENTS } from './linkGraph';
import { isEmptyAnchor, isNonDescriptiveAnchor } from '../seo/articleLinkInventory';

export interface GraphTotals {
  analyzedResources: number;
  discoveredLinks: number;
  healthy: number;
  broken: number;
  redirected: number;
  unpublished: number;
  protectedTargets: number;
  canonicalConflicts: number;
  unresolved: number;
  orphanResources: number;
  weakContextual: number;
  opportunities: number;
  byPlacement: Record<LinkPlacement, number>;
}

export interface OrphanReport {
  /** Not reachable by ANY discovered internal link — a confirmed structural defect. */
  trueOrphans: { id: string; path: string; title: string }[];
  /**
   * Reachable structurally (navigation, listing, related, global block) but with
   * no contextual editorial link. Editorial guidance, not a defect.
   */
  weakContextual: { id: string; path: string; title: string; structuralInbound: number }[];
}

const isPublished = (a: ArticleInv) => a.status === 'PUBLISHED' && !a.hiddenFixture;
const pathOf = (a: ArticleInv) => a.publicPath ?? `/articles/${a.slug}/`;

const EMPTY_PLACEMENTS: Record<LinkPlacement, number> = {
  EDITORIAL: 0, NAVIGATION: 0, BREADCRUMB: 0, RELATED: 0, LISTING: 0, GLOBAL_BLOCK: 0,
};

export function summarizeGraph(
  inv: Inventory,
  edges: readonly ResolvedEdge[],
  orphans: OrphanReport,
  opportunities: number,
): GraphTotals {
  const count = (health: LinkHealth) => edges.filter((e) => e.health === health).length;
  const byPlacement = { ...EMPTY_PLACEMENTS };
  for (const edge of edges) byPlacement[edge.placement] += 1;
  const sources = new Set(edges.map((e) => `${e.sourceType}:${e.sourceId}`));
  for (const a of inv.articles) if (isPublished(a)) sources.add(`article:${a.id}`);
  return {
    analyzedResources: sources.size,
    discoveredLinks: edges.length,
    healthy: count('OK'),
    broken: count('BROKEN'),
    redirected: count('REDIRECTED'),
    unpublished: count('UNPUBLISHED'),
    protectedTargets: count('PROTECTED'),
    canonicalConflicts: count('CANONICAL_CONFLICT'),
    unresolved: count('UNRESOLVED'),
    orphanResources: orphans.trueOrphans.length,
    weakContextual: orphans.weakContextual.length,
    opportunities,
    byPlacement,
  };
}

/**
 * Orphan classification.
 *
 * `trueOrphans` means no inbound link of ANY placement was discovered.
 * `weakContextual` means structurally reachable but with no editorial link —
 * reported separately, exactly as §06 requires.
 */
export function classifyOrphans(inv: Inventory, edges: readonly ResolvedEdge[]): OrphanReport {
  const contextualIn = new Map<string, number>();
  const structuralIn = new Map<string, number>();
  for (const edge of edges) {
    if (edge.targetType !== 'article' || !edge.targetId) continue;
    if (edge.health !== 'OK' && edge.health !== 'CANONICAL_CONFLICT' && edge.health !== 'REDIRECTED') continue;
    const bucket = CONTEXTUAL_PLACEMENTS.has(edge.placement) ? contextualIn
      : STRUCTURAL_PLACEMENTS.has(edge.placement) ? structuralIn : null;
    if (!bucket) continue;
    // A self-reference never makes a page reachable from elsewhere.
    if (edge.sourceType === 'article' && edge.sourceId === edge.targetId) continue;
    bucket.set(edge.targetId, (bucket.get(edge.targetId) ?? 0) + 1);
  }

  const trueOrphans: OrphanReport['trueOrphans'] = [];
  const weakContextual: OrphanReport['weakContextual'] = [];
  for (const article of inv.articles) {
    if (!isPublished(article)) continue;
    const contextual = contextualIn.get(article.id) ?? 0;
    const structural = structuralIn.get(article.id) ?? 0;
    if (contextual === 0 && structural === 0) {
      trueOrphans.push({ id: article.id, path: pathOf(article), title: article.title });
    } else if (contextual === 0) {
      weakContextual.push({ id: article.id, path: pathOf(article), title: article.title, structuralInbound: structural });
    }
  }
  return { trueOrphans, weakContextual };
}

export interface AnchorIssue {
  kind: 'empty' | 'non-descriptive' | 'repeated';
  edge: ResolvedEdge;
  detail: string;
}

/**
 * Anchor-text quality and excessive repetition, over contextual links only.
 * Navigation and template links repeat by design and are never reported here.
 */
export function anchorIssues(edges: readonly ResolvedEdge[], repeatLimit = 3): AnchorIssue[] {
  const out: AnchorIssue[] = [];
  const perSourceTarget = new Map<string, ResolvedEdge[]>();
  for (const edge of edges) {
    if (!CONTEXTUAL_PLACEMENTS.has(edge.placement)) continue;
    if (isEmptyAnchor(edge.anchorText)) {
      out.push({ kind: 'empty', edge, detail: `Link to ${edge.targetPath} has no readable anchor text.` });
    } else if (isNonDescriptiveAnchor(edge.anchorText)) {
      out.push({ kind: 'non-descriptive', edge, detail: `Anchor "${edge.anchorText}" does not describe ${edge.targetPath}.` });
    }
    const key = `${edge.sourceId}\u0000${edge.targetPath}`;
    perSourceTarget.set(key, [...(perSourceTarget.get(key) ?? []), edge]);
  }
  for (const group of perSourceTarget.values()) {
    if (group.length > repeatLimit) {
      out.push({
        kind: 'repeated', edge: group[0],
        detail: `${group.length} contextual links from this page point at ${group[0].targetPath} (guidance limit ${repeatLimit}).`,
      });
    }
  }
  return out;
}

/** Health values that are confirmed technical defects rather than guidance. */
export const DEFECT_HEALTH: ReadonlySet<LinkHealth> = new Set(['BROKEN', 'UNPUBLISHED', 'PROTECTED']);
/** Health values that are editorial guidance: they render, but deserve a look. */
export const GUIDANCE_HEALTH: ReadonlySet<LinkHealth> = new Set(['REDIRECTED', 'CANONICAL_CONFLICT', 'UNRESOLVED']);
