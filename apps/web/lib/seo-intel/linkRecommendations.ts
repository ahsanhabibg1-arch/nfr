/**
 * SEO-INT-08 §07 — contextual internal linking recommendations.
 *
 * DETERMINISTIC and EXPLAINABLE: every suggestion carries the signals that
 * produced it and a human-readable reason. The score is an INTERNAL editorial
 * priority heuristic computed from this CMS's own data — it is not a search
 * ranking, a traffic estimate or a keyword metric, and nothing here calls an
 * external service.
 */
import { createHash } from 'node:crypto';
import type { ArticleInv, Inventory } from './analyzers';
import type { ResolvedEdge } from './linkGraph';
import { CONTEXTUAL_PLACEMENTS } from './linkGraph';

export interface RecommendationSignal {
  key: string;
  label: string;
  points: number;
}

export interface LinkRecommendation {
  sourceType: 'article';
  sourceId: string;
  sourcePath: string;
  sourceTitle: string;
  targetType: 'article';
  targetId: string;
  targetPath: string;
  targetTitle: string;
  suggestedAnchor: string;
  reason: string;
  signals: RecommendationSignal[];
  score: number;
  /** Block that already mentions the anchor words, when one was found. */
  blockIndex: number | null;
  insertionContext: string | null;
  sourceContentHash: string;
}

/** Weights are explicit so a reviewer can audit why one suggestion outranks another. */
export const SIGNAL_WEIGHTS = {
  sharedSubcategory: 30,
  sharedEdition: 20,
  sharedDiscipline: 22,
  sharedCategory: 18,
  sharedEvent: 14,
  sharedHub: 12,
  titleOverlap: 20,
  bodyOverlap: 14,
  sameArticleType: 6,
  targetUnderLinked: 8,
  targetFresh: 5,
} as const;

/** Minimum score a suggestion needs before it is worth an editor's attention. */
export const RECOMMENDATION_SCORE_FLOOR = 30;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'where', 'how', 'why', 'who',
  'your', 'you', 'are', 'was', 'were', 'has', 'have', 'had', 'will', 'can', 'all', 'any', 'into',
  'about', 'after', 'before', 'guide', 'best', 'top', 'new', 'nfr', 'rodeo', 'las', 'vegas', '2026',
]);

/** Meaningful lowercase terms, stop-words and short tokens removed. */
export function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 4 || STOP_WORDS.has(raw)) continue;
    out.add(raw);
  }
  return out;
}

const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const t of a) if (b.has(t)) n += 1;
  return n;
};

/** Stable hash of the source body, so a later edit invalidates the suggestion. */
export function contentHash(article: ArticleInv): string {
  return createHash('sha1').update(JSON.stringify([
    article.id, article.title, article.bodyWords, article.headings,
    (article.bodyLinks ?? []).map((l) => [l.blockIndex, l.itemIndex ?? -1, l.href, l.anchor]),
  ])).digest('hex');
}

const isPublished = (a: ArticleInv) => a.status === 'PUBLISHED';
const pathOf = (a: ArticleInv) => a.publicPath ?? `/articles/${a.slug}/`;

/** A target an editor must never be told to link to. */
export function targetExclusion(target: ArticleInv): string | null {
  if (!isPublished(target)) return 'target is not published';
  if (target.hiddenFixture) return 'target is a hidden fixture';
  if (target.indexing === 'NOINDEX') return 'target is set to noindex';
  if (/noindex/i.test(target.robots || '')) return 'target robots is noindex';
  if (target.canonicalUrl && !target.canonicalUrl.endsWith(pathOf(target))) return 'target canonical points elsewhere';
  return null;
}

export interface RecommendationInput {
  inv: Inventory;
  edges: readonly ResolvedEdge[];
  /** Hard cap per source article, so one article cannot flood the queue. */
  maxPerSource?: number;
}

/**
 * Builds suggestions for every published source article.
 *
 * Excludes self-links, destinations already linked contextually or already
 * curated as related, unpublished / noindex / canonical-conflicting targets,
 * and reciprocal pairs where the target already links back contextually.
 */
export function buildRecommendations(input: RecommendationInput): LinkRecommendation[] {
  const { inv, edges } = input;
  const maxPerSource = input.maxPerSource ?? 5;

  const contextual = edges.filter((e) => CONTEXTUAL_PLACEMENTS.has(e.placement));
  // Existing contextual source -> target article pairs.
  const linkedPairs = new Set<string>();
  const inboundContextual = new Map<string, number>();
  for (const edge of contextual) {
    if (edge.targetType === 'article' && edge.targetId) {
      if (edge.sourceType === 'article') linkedPairs.add(`${edge.sourceId}\u0000${edge.targetId}`);
      inboundContextual.set(edge.targetId, (inboundContextual.get(edge.targetId) ?? 0) + 1);
    }
  }

  const published = inv.articles.filter((a) => isPublished(a) && !a.hiddenFixture);
  const termCache = new Map<string, { title: Set<string>; body: Set<string> }>();
  const termsFor = (a: ArticleInv) => {
    let cached = termCache.get(a.id);
    if (!cached) {
      cached = { title: terms(`${a.title} ${a.headings.join(' ')}`), body: terms(`${a.excerpt} ${a.headings.join(' ')}`) };
      termCache.set(a.id, cached);
    }
    return cached;
  };

  const out: LinkRecommendation[] = [];
  const freshCutoff = Date.now() - 180 * 86400000;

  for (const source of published) {
    const sourceTerms = termsFor(source);
    const scored: LinkRecommendation[] = [];

    for (const target of published) {
      if (target.id === source.id) continue;                                  // no self-links
      if (linkedPairs.has(`${source.id}\u0000${target.id}`)) continue;         // already linked
      if (source.relatedIds.includes(target.id)) continue;                     // already curated
      if (linkedPairs.has(`${target.id}\u0000${source.id}`)) continue;         // avoid reciprocal pairs
      if (targetExclusion(target)) continue;                                   // inappropriate target

      const signals: RecommendationSignal[] = [];
      const add = (key: keyof typeof SIGNAL_WEIGHTS, label: string, factor = 1) => {
        signals.push({ key, label, points: Math.round(SIGNAL_WEIGHTS[key] * factor) });
      };

      const sharedDisciplines = target.disciplineSlugs.filter((d) => source.disciplineSlugs.includes(d));
      const sharedHubs = target.hubIds.filter((h) => source.hubIds.includes(h));
      const sharedEvents = target.eventIds.filter((e) => source.eventIds.includes(e));
      const sharedEditions = target.editions.filter((e) => source.editions.some((s) => s.id === e.id));

      if (source.subcategoryId && target.subcategoryId && source.subcategoryId === target.subcategoryId) {
        add('sharedSubcategory', 'Same managed subcategory');
      } else if (source.categoryId === target.categoryId) {
        add('sharedCategory', `Same primary section${source.categoryName ? ` (${source.categoryName})` : ''}`);
      }
      if (sharedEditions.length) add('sharedEdition', 'Covers the same event edition');
      if (sharedDisciplines.length) add('sharedDiscipline', `Shares discipline: ${sharedDisciplines.join(', ')}`, Math.min(1, sharedDisciplines.length / 2 + 0.5));
      if (sharedEvents.length && !sharedEditions.length) add('sharedEvent', 'Covers the same recurring event');
      if (sharedHubs.length) add('sharedHub', 'Belongs to the same hub');
      if (source.articleType && source.articleType === target.articleType) add('sameArticleType', `Both are ${target.articleType} pieces`);

      const targetTerms = termsFor(target);
      const titleHits = overlap(sourceTerms.title, targetTerms.title);
      if (titleHits >= 1) add('titleOverlap', `${titleHits} shared title/heading term(s)`, Math.min(1, titleHits / 3));
      const bodyHits = overlap(sourceTerms.body, targetTerms.title);
      if (bodyHits >= 2) add('bodyOverlap', `${bodyHits} target term(s) already appear in this article`, Math.min(1, bodyHits / 4));

      if ((inboundContextual.get(target.id) ?? 0) === 0) add('targetUnderLinked', 'Target has no contextual inbound links yet');
      if (target.publishedAt && target.publishedAt.getTime() >= freshCutoff) add('targetFresh', 'Target is recent coverage');

      const score = signals.reduce((sum, s) => sum + s.points, 0);
      if (score < RECOMMENDATION_SCORE_FLOOR) continue;
      // A relationship alone is not enough: require either textual relevance or
      // a shared edition/discipline, so "same category" never stands by itself.
      const hasSubstance = signals.some((s) => ['titleOverlap', 'bodyOverlap', 'sharedDiscipline', 'sharedEdition', 'sharedSubcategory'].includes(s.key));
      if (!hasSubstance) continue;

      const anchor = suggestAnchor(target);
      const site = findInsertionBlock(source, targetTerms.title);

      scored.push({
        sourceType: 'article', sourceId: source.id, sourcePath: pathOf(source), sourceTitle: source.title,
        targetType: 'article', targetId: target.id, targetPath: pathOf(target), targetTitle: target.title,
        suggestedAnchor: anchor,
        reason: signals.map((s) => s.label).join('; ') + '.',
        signals, score,
        blockIndex: site?.blockIndex ?? null,
        insertionContext: site?.excerpt ?? null,
        sourceContentHash: contentHash(source),
      });
    }

    scored.sort((a, b) => b.score - a.score || a.targetPath.localeCompare(b.targetPath));
    out.push(...scored.slice(0, maxPerSource));
  }
  return out;
}

/** A descriptive anchor: the target's own search title, never "click here". */
export function suggestAnchor(target: ArticleInv): string {
  const base = (target.seoTitle || target.title || '').replace(/\s*[|–—-]\s*NFRGuide.*$/i, '').trim();
  return base.length > 80 ? `${base.slice(0, 77).trimEnd()}…` : base;
}

/**
 * The block that already mentions the target's words, so insertion is
 * contextual rather than bolted on. Returns null when no block matches — the
 * UI then offers the guided workflow instead of claiming a position.
 */
export function findInsertionBlock(source: ArticleInv, targetTerms: Set<string>): { blockIndex: number; excerpt: string } | null {
  const headings = source.headings;
  let best: { blockIndex: number; excerpt: string; hits: number } | null = null;
  for (let i = 0; i < headings.length; i += 1) {
    const hits = overlap(terms(headings[i]), targetTerms);
    if (hits > 0 && (!best || hits > best.hits)) best = { blockIndex: i, excerpt: headings[i], hits };
  }
  return best ? { blockIndex: best.blockIndex, excerpt: best.excerpt } : null;
}
