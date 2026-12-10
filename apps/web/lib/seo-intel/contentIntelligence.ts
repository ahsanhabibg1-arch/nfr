/**
 * SEO-INT-08 §09/§10/§11 — topic clusters, content gaps and content quality.
 *
 * Built ENTIRELY on the existing editorial taxonomy and rodeo entity
 * architecture: no second taxonomy, no graph library, no external service.
 *
 * Nothing here infers search demand, keyword volume, keyword difficulty,
 * traffic or ranking potential. Where provider evidence would be needed, the
 * field is reported as unavailable so stored Google/Bing evidence can be fed
 * in later (SEO-INT-09) without reshaping these types.
 */
import type { ArticleInv, Inventory } from './analyzers';
import type { ResolvedEdge } from './linkGraph';
import { CONTEXTUAL_PLACEMENTS } from './linkGraph';
import { terms } from './linkRecommendations';

export type ClusterKind = 'category' | 'subcategory' | 'discipline' | 'hub' | 'event' | 'edition';

export interface TopicCluster {
  kind: ClusterKind;
  id: string;
  title: string;
  /** The pillar/primary landing page for this topic, when it has one. */
  pillarPath: string | null;
  supportingPublished: number;
  supportingIndexPermitted: number;
  /** Contextual links from the pillar page down to supporting articles. */
  pillarToSupporting: number;
  /** Contextual links from supporting articles back up to the pillar. */
  supportingToPillar: number;
  /** Contextual links between supporting articles inside this cluster. */
  internalLinks: number;
  missingPillarToSupporting: { id: string; path: string; title: string }[];
  missingSupportingToPillar: { id: string; path: string; title: string }[];
  weaklyConnected: { id: string; path: string; title: string }[];
  /** Other clusters sharing articles with this one — a real, evidenced overlap. */
  crossClusterOpportunities: { kind: ClusterKind; id: string; title: string; sharedArticles: number }[];
  /** Search demand is NOT inferred. Populated only once provider evidence exists. */
  searchEvidence: null;
}

export type GapKind =
  | 'structural'          // confirmed: an eligible landing page with no supporting content
  | 'coverage'            // editorial opportunity: thin coverage of an active area
  | 'overlap'             // two articles that may cover the same ground
  | 'weak-association';   // article with no entity associations at all

export interface ContentGap {
  kind: GapKind;
  /** 'defect' only for structural gaps; everything else is an opportunity. */
  classification: 'defect' | 'opportunity';
  subjectType: string;
  subjectId: string;
  subjectTitle: string;
  subjectPath: string | null;
  evidence: string;
  recommendation: string;
  relatedIds: string[];
}

export interface QualityIssue {
  kind: 'empty' | 'thin' | 'duplicate-title' | 'overlapping-intent' | 'no-headings' | 'no-entities' | 'no-sources';
  classification: 'defect' | 'guidance';
  articleId: string;
  path: string;
  title: string;
  evidence: string;
}

const isPublished = (a: ArticleInv) => a.status === 'PUBLISHED' && !a.hiddenFixture;
const pathOf = (a: ArticleInv) => a.publicPath ?? `/articles/${a.slug}/`;
const indexPermitted = (a: ArticleInv) => a.indexing !== 'NOINDEX' && !/noindex/i.test(a.robots || '');

/** Contextual article->article pairs, the only kind that counts as cluster wiring. */
function contextualPairs(edges: readonly ResolvedEdge[]): Set<string> {
  const pairs = new Set<string>();
  for (const edge of edges) {
    if (!CONTEXTUAL_PLACEMENTS.has(edge.placement)) continue;
    if (edge.sourceType !== 'article' || edge.targetType !== 'article' || !edge.targetId) continue;
    pairs.add(`${edge.sourceId}\u0000${edge.targetId}`);
  }
  return pairs;
}

/** Contextual links whose SOURCE is a landing page, keyed by source path. */
function landingOutbound(edges: readonly ResolvedEdge[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!CONTEXTUAL_PLACEMENTS.has(edge.placement)) continue;
    if (edge.sourceType !== 'landing' || edge.targetType !== 'article' || !edge.targetId) continue;
    const set = out.get(edge.sourcePath) ?? new Set<string>();
    set.add(edge.targetId);
    out.set(edge.sourcePath, set);
  }
  return out;
}

export interface ClusterInput {
  inv: Inventory;
  edges: readonly ResolvedEdge[];
  /** Landing paths that actually exist, from the existing route index. */
  landingPath: (kind: ClusterKind, id: string) => string | null;
}

export function buildTopicClusters(input: ClusterInput): TopicCluster[] {
  const { inv, edges, landingPath } = input;
  const pairs = contextualPairs(edges);
  const fromLanding = landingOutbound(edges);
  const published = inv.articles.filter(isPublished);

  const members = new Map<string, ArticleInv[]>();
  const push = (kind: ClusterKind, id: string, article: ArticleInv) => {
    const key = `${kind}\u0000${id}`;
    members.set(key, [...(members.get(key) ?? []), article]);
  };
  for (const article of published) {
    if (article.categoryId) push('category', article.categoryId, article);
    const subcategoryId = article.subcategoryId;
    if (subcategoryId) push('subcategory', subcategoryId, article);
    for (const slug of article.disciplineSlugs) push('discipline', slug, article);
    for (const hub of article.hubIds) push('hub', hub, article);
    for (const event of article.eventIds) push('event', event, article);
    for (const edition of article.editions) push('edition', edition.id, article);
  }

  const titleFor = (kind: ClusterKind, id: string): string => {
    if (kind === 'category') return inv.categories?.find((c) => c.id === id)?.name ?? id;
    if (kind === 'discipline') return inv.disciplines.find((d) => d.slug === id)?.name ?? id;
    if (kind === 'hub') return inv.hubs.find((h) => h.id === id)?.title ?? id;
    if (kind === 'event') return inv.events.find((e) => e.id === id)?.name ?? id;
    if (kind === 'edition') {
      const edition = inv.editions.find((e) => e.id === id);
      return edition ? `${edition.eventName} ${edition.year ?? ''}`.trim() : id;
    }
    return id;
  };

  const clusters: TopicCluster[] = [];
  for (const [key, group] of members) {
    const [kind, id] = key.split('\u0000') as [ClusterKind, string];
    const pillar = landingPath(kind, id);
    const ids = new Set(group.map((a) => a.id));
    const pillarTargets = pillar ? fromLanding.get(pillar) ?? new Set<string>() : new Set<string>();

    let internal = 0;
    let toPillar = 0;
    const weak: TopicCluster['weaklyConnected'] = [];
    const missingUp: TopicCluster['missingSupportingToPillar'] = [];
    for (const article of group) {
      let inClusterLinks = 0;
      for (const other of ids) if (other !== article.id && pairs.has(`${article.id}\u0000${other}`)) inClusterLinks += 1;
      internal += inClusterLinks;
      // "Up to the pillar" is a link from the article to the pillar PATH.
      const linksUp = pillar ? edges.some((e) =>
        CONTEXTUAL_PLACEMENTS.has(e.placement) && e.sourceType === 'article'
        && e.sourceId === article.id && e.resolvedPath === pillar) : false;
      if (linksUp) toPillar += 1;
      else if (pillar) missingUp.push({ id: article.id, path: pathOf(article), title: article.title });
      if (inClusterLinks === 0 && !linksUp) weak.push({ id: article.id, path: pathOf(article), title: article.title });
    }

    const missingDown = pillar
      ? group.filter((a) => !pillarTargets.has(a.id)).map((a) => ({ id: a.id, path: pathOf(a), title: a.title }))
      : [];

    // Cross-cluster overlap, evidenced by SHARED ARTICLES, never guessed.
    const cross: TopicCluster['crossClusterOpportunities'] = [];
    for (const [otherKey, otherGroup] of members) {
      if (otherKey === key) continue;
      const [otherKind, otherId] = otherKey.split('\u0000') as [ClusterKind, string];
      const shared = otherGroup.filter((a) => ids.has(a.id)).length;
      if (shared >= 2 && shared < group.length) {
        cross.push({ kind: otherKind, id: otherId, title: titleFor(otherKind, otherId), sharedArticles: shared });
      }
    }
    cross.sort((a, b) => b.sharedArticles - a.sharedArticles);

    clusters.push({
      kind, id, title: titleFor(kind, id), pillarPath: pillar,
      supportingPublished: group.length,
      supportingIndexPermitted: group.filter(indexPermitted).length,
      pillarToSupporting: pillar ? group.length - missingDown.length : 0,
      supportingToPillar: toPillar,
      internalLinks: internal,
      missingPillarToSupporting: missingDown,
      missingSupportingToPillar: missingUp,
      weaklyConnected: weak,
      crossClusterOpportunities: cross.slice(0, 5),
      searchEvidence: null,
    });
  }
  clusters.sort((a, b) => b.supportingPublished - a.supportingPublished || a.title.localeCompare(b.title));
  return clusters;
}

export interface GapInput {
  inv: Inventory;
  clusters: readonly TopicCluster[];
  /** Coverage below this is an editorial opportunity, never a defect. */
  thinCoverageBelow?: number;
}

/**
 * Content coverage analysis.
 *
 * A future-dated edition, an intentional placeholder and a mandatory indexing
 * protection are NOT defects: only an ELIGIBLE landing page with zero
 * supporting content is reported as a confirmed structural gap.
 */
export function buildContentGaps(input: GapInput): ContentGap[] {
  const { inv, clusters } = input;
  const thin = input.thinCoverageBelow ?? 3;
  const out: ContentGap[] = [];
  const currentYear = inv.currentYear;

  for (const cluster of clusters) {
    // A future edition legitimately has no coverage yet.
    const edition = cluster.kind === 'edition' ? inv.editions.find((e) => e.id === cluster.id) : null;
    const isFuture = Boolean(edition?.year && edition.year > currentYear);
    if (isFuture) continue;

    if (cluster.supportingPublished === 0 && cluster.pillarPath) {
      out.push({
        kind: 'structural', classification: 'defect',
        subjectType: cluster.kind, subjectId: cluster.id, subjectTitle: cluster.title, subjectPath: cluster.pillarPath,
        evidence: `${cluster.pillarPath} is an eligible landing page with no published supporting article.`,
        recommendation: 'Publish at least one supporting article, or set this page to noindex until it has coverage.',
        relatedIds: [],
      });
    } else if (cluster.supportingPublished > 0 && cluster.supportingPublished < thin) {
      out.push({
        kind: 'coverage', classification: 'opportunity',
        subjectType: cluster.kind, subjectId: cluster.id, subjectTitle: cluster.title, subjectPath: cluster.pillarPath,
        evidence: `${cluster.supportingPublished} published article(s) cover this topic (${cluster.supportingIndexPermitted} index-permitted).`,
        recommendation: 'Consider additional supporting coverage for this active topic.',
        relatedIds: [],
      });
    }
  }

  const published = inv.articles.filter(isPublished);

  // Articles with no entity association at all — a weak association, not a defect.
  for (const article of published) {
    const associations = article.disciplineSlugs.length + article.hubIds.length + article.eventIds.length + article.editions.length;
    if (associations === 0) {
      out.push({
        kind: 'weak-association', classification: 'opportunity',
        subjectType: 'article', subjectId: article.id, subjectTitle: article.title, subjectPath: pathOf(article),
        evidence: 'No discipline, hub, event or edition association is recorded for this article.',
        recommendation: 'Associate the article with the rodeo entities it covers so it joins the right topic clusters.',
        relatedIds: [],
      });
    }
  }

  // Potential topic overlap — requires BOTH the same section and strong title
  // overlap. Sharing a category or a similar-sounding title alone is not enough.
  for (let i = 0; i < published.length; i += 1) {
    for (let j = i + 1; j < published.length; j += 1) {
      const a = published[i];
      const b = published[j];
      if (a.categoryId !== b.categoryId) continue;
      const ta = terms(a.title);
      const tb = terms(b.title);
      if (ta.size < 3 || tb.size < 3) continue;
      let shared = 0;
      for (const t of ta) if (tb.has(t)) shared += 1;
      const ratio = shared / Math.min(ta.size, tb.size);
      if (shared >= 3 && ratio >= 0.6) {
        out.push({
          kind: 'overlap', classification: 'opportunity',
          subjectType: 'article', subjectId: a.id, subjectTitle: a.title, subjectPath: pathOf(a),
          evidence: `Shares ${shared} meaningful title term(s) (${Math.round(ratio * 100)}% of the shorter title) and the same section as "${b.title}".`,
          recommendation: 'Check whether these cover the same search intent; if so, consolidate or differentiate and cross-link them.',
          relatedIds: [b.id],
        });
      }
    }
  }
  return out;
}

export interface QualityInput {
  inv: Inventory;
  edges: readonly ResolvedEdge[];
  minBodyWords: number;
}

/**
 * Content quality diagnostics.
 *
 * Reuses the existing editorial word measurement rather than counting raw
 * characters, and never calls two articles duplicates for sharing a category,
 * an event or a similar title: a duplicate claim needs a NORMALIZED TITLE
 * MATCH, and intent overlap is reported separately as guidance.
 */
export function buildQualityIssues(input: QualityInput): QualityIssue[] {
  const { inv, minBodyWords } = input;
  const out: QualityIssue[] = [];
  const published = inv.articles.filter(isPublished);

  const normalizedTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const byTitle = new Map<string, ArticleInv[]>();
  for (const a of published) {
    const key = normalizedTitle(a.seoTitle || a.title);
    byTitle.set(key, [...(byTitle.get(key) ?? []), a]);
  }

  for (const article of published) {
    const base = { articleId: article.id, path: pathOf(article), title: article.title };
    if (article.bodyWords === 0) {
      out.push({ ...base, kind: 'empty', classification: 'defect', evidence: 'No block carries editorial text.' });
    } else if (article.bodyWords < minBodyWords) {
      out.push({
        ...base, kind: 'thin', classification: 'guidance',
        evidence: `${article.bodyWords} editorial word(s); the configured guidance minimum is ${minBodyWords}. Guidance only.`,
      });
    }
    if (article.headings.length === 0 && article.bodyWords > minBodyWords) {
      out.push({ ...base, kind: 'no-headings', classification: 'guidance', evidence: 'A long body with no section headings.' });
    }
    if (article.sourceCount === 0) {
      out.push({ ...base, kind: 'no-sources', classification: 'guidance', evidence: 'No source reference is attached.' });
    }
  }

  for (const [key, group] of byTitle) {
    if (key && group.length > 1) {
      for (const article of group) {
        out.push({
          articleId: article.id, path: pathOf(article), title: article.title,
          kind: 'duplicate-title', classification: 'defect',
          evidence: `${group.length} published articles share the normalized search title "${key}": ${group.map((a) => pathOf(a)).join(', ')}.`,
        });
      }
    }
  }
  return out;
}
