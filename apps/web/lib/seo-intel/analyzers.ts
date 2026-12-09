import { unexpectedIndexing } from './indexingOverview';
import { RawFinding, AuditScope } from './types';
import { SITE_URL } from '../seo';
import { classifyStoredCanonical, resolveArticleCanonical } from '../seo/canonical';
import { resolveSeoPolicy, type UnifiedPolicySubject } from '../seo/policy';
import { robotsToString } from '../seo/robots';
import { type RouteIndex, type RouteInfo, resolveRoute, classifyLink, safeNormalizePath, RENDERS_PUBLICLY } from '../seo/routeIndex';
import { isEmptyAnchor, isNonDescriptiveAnchor, type ArticleLink, type ArticleLinkCounts } from '../seo/articleLinkInventory';
import { Thresholds } from './rules';
import { effectiveAlt } from '../media/imageMeta';

/**
 * SEO analyzers (Batch 06 §6-§12). Pure functions over an Inventory built from
 * the database (no network, no fabrication). Each returns explainable findings
 * with concrete evidence. The orchestrator builds the Inventory and persists.
 */

export interface MediaInv {
  id: string; url: string; visibility: string; rightsConfirmed: boolean; storageProvider: string;
  altText: string | null; seoTitle: string | null; width: number | null; height: number | null;
}
export interface ArticleInv {
  id: string; slug: string; title: string; excerpt: string | null; status: string;
  categoryId: string | null; categoryName: string | null; authorName: string | null; createdById: string | null;
  publicPath?: string; indexing?: UnifiedPolicySubject['indexing']; following?: UnifiedPolicySubject['following'];
  heroImageUrl: string | null; publishedAt: Date | null; robots: string; seoTitle: string | null;
  metaDescription: string | null; canonicalUrl: string | null; ogImage: string | null;
  imageAltText: string | null; imageSeoTitle: string | null;
  /**
   * SEO-INT-06: `bodyWords` is EDITORIAL words — prose from every prose block
   * type, with media metadata, source links, disclosures, embeds and CTAs
   * excluded (`lib/seo-intel/editorialText.ts`). It used to count `paragraph`
   * blocks alone, which is why bodies written as lists or tables measured 0.
   */
  headings: string[]; bodyWords: number; internalLinks: string[];
  /** How many blocks carried editorial text. Optional for hand-built inventories. */
  editorialBlocks?: number;
  /** `globalBlockRef` blocks: body content stored centrally rather than inline. */
  referencedBlocks?: number;
  /** Media / embed / CTA / disclosure blocks present (never editorial text). */
  mediaBlocks?: number;
  /**
   * Batch 06 — every link in the body, with its anchor text and the block it
   * came from. Read from the fields that carry links rather than scraped from
   * block strings, so anchors and provenance exist and a path merely mentioned
   * in prose is not mistaken for a link.
   *
   * OPTIONAL so existing constructors of this type (and tests) keep compiling;
   * the analyzer treats an absent inventory as "no links found".
   */
  bodyLinks?: ArticleLink[]; linkCounts?: ArticleLinkCounts;
  disciplineSlugs: string[]; hubIds: string[]; eventIds: string[]; editions: { id: string; eventId: string }[];
  sourceCount: number; relatedIds: string[];
  /** Fixture slug hidden from public reads in production (Batch S6). */
  hiddenFixture?: boolean;
}
export interface Inventory {
  articles: ArticleInv[];
  articleStatusBySlug: Map<string, string>;
  /** Paths that render a public page (derived from `routes` when present). */
  validPaths: Set<string>;
  redirectSources: Map<string, string>;
  /** Batch S6: public route index (S4 evaluation + other valid routes). Optional for hand-built inventories. */
  routes?: RouteIndex;
  /** Batch S6: actual sitemap state from evaluateSitemap (S4 authority). */
  sitemap?: { urls: Set<string>; duplicates: { path: string; family: string }[] };
  hubs: { id: string; slug: string; title: string; articleCount: number }[];
  events: { id: string; slug: string; name: string; editionCount: number }[];
  editions: { id: string; slug: string; eventId: string; eventName: string; year: number | null; venueId: string | null; articleCount: number }[];
  disciplines: { id: string; slug: string; name: string }[];
  venues: { id: string; slug: string; name: string }[];
  categories: { id: string; slug: string; name: string }[];
  mediaByUrl: Map<string, MediaInv>;
  currentYear: number;
}

const norm = (p: string) => { let s = p.split('#')[0].split('?')[0].trim(); if (!s.startsWith('/')) return s; if (!s.endsWith('/')) s += '/'; return s; };

/**
 * Route outcome for a site path. Uses the S6 route index when the inventory has one;
 * otherwise falls back to the legacy validPaths/articleStatusBySlug data (hand-built inventories).
 */
export function routeFor(inv: Inventory, path: string): RouteInfo {
  if (inv.routes) return resolveRoute(inv.routes, path);
  const p = safeNormalizePath(path);
  if (!p) return { status: 'invalid', family: 'unknown', detail: 'malformed percent-encoding' };
  const art = /^\/articles\/([^/]+)\/$/.exec(p);
  if (art) {
    const st = inv.articleStatusBySlug.get(art[1]);
    if (st && st !== 'PUBLISHED') return { status: 'unpublished', family: 'article', detail: `article is ${st.toLowerCase()} (404)` };
    if (st === 'PUBLISHED') return { status: 'indexable', family: 'article' };
  }
  if (inv.redirectSources.has(p)) return { status: 'redirect', family: 'redirect', redirectTo: inv.redirectSources.get(p) };
  if (inv.validPaths.has(p)) return { status: 'indexable', family: 'known' };
  return { status: 'not-found', family: 'unknown', detail: 'no public route matches' };
}
const isPublished = (a: ArticleInv) => a.status === 'PUBLISHED';
const wordish = (s: string | null | undefined) => (s || '').trim();

// ---------------- Article metadata (§6) ----------------
export function analyzeArticles(inv: Inventory, t: Thresholds): RawFinding[] {
  const out: RawFinding[] = [];
  const seoTitleMap = new Map<string, string[]>();
  const metaDescMap = new Map<string, string[]>();
  for (const a of inv.articles) {
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string, extra: Partial<RawFinding> = {}): RawFinding =>
      ({ ruleCode, entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: url, evidence, ...extra });
    if (!wordish(a.title)) out.push(F('ART_NO_HEADLINE', 'Article has no headline.'));
    if (!wordish(a.seoTitle)) out.push(F('ART_NO_SEO_TITLE', 'No SEO title set.'));
    else {
      const len = a.seoTitle!.trim().length;
      if (len < t.seoTitleMin || len > t.seoTitleMax) out.push(F('ART_TITLE_LEN', `SEO title is ${len} characters (guidance ${t.seoTitleMin}–${t.seoTitleMax}).`, { detail: { len } }));
      const key = a.seoTitle!.trim().toLowerCase();
      seoTitleMap.set(key, [...(seoTitleMap.get(key) || []), a.id]);
    }
    if (!wordish(a.metaDescription)) out.push(F('ART_NO_META_DESC', 'No meta description set.'));
    else {
      const len = a.metaDescription!.trim().length;
      if (len < t.metaDescMin || len > t.metaDescMax) out.push(F('ART_META_DESC_LEN', `Meta description is ${len} characters (guidance ${t.metaDescMin}–${t.metaDescMax}).`, { detail: { len } }));
      const key = a.metaDescription!.trim().toLowerCase();
      metaDescMap.set(key, [...(metaDescMap.get(key) || []), a.id]);
    }
    if (!wordish(a.excerpt)) out.push(F('ART_NO_EXCERPT', 'No editorial excerpt/summary.'));
    if (!a.categoryId) out.push(F('ART_NO_CATEGORY', 'No primary category assigned.'));
    /**
     * SEO-INT-06 Task 02 — EMPTY and SHORT are different findings.
     *
     * `bodyWords` now counts editorial prose from every prose block type
     * (lib/seo-intel/editorialText.ts), not just `paragraph`, so a body
     * written as headings, lists, callouts, quotes, tables, FAQs or footnotes
     * is no longer measured as zero. Image captions, credits, source links,
     * disclosures, embeds and CTA blocks are excluded: they are markup and
     * metadata, not the piece.
     *
     * Zero editorial words IS a defect — there is nothing to index. Fewer
     * words than the HOUSE GUIDANCE minimum is a recommendation about a short
     * piece, and it is reported as such rather than as a confirmed failure.
     */
    const editorialBlocks = a.editorialBlocks ?? (a.bodyWords > 0 ? 1 : 0);
    if (a.bodyWords === 0) {
      out.push(F('ART_EMPTY_BODY',
        a.referencedBlocks
          ? `No block carries editorial text. ${a.referencedBlocks} Global Block reference(s) are present, so some body content may be stored centrally — open the article to confirm what a reader sees.`
          : `No block carries editorial text${a.mediaBlocks ? ` (${a.mediaBlocks} media/embed block(s) present, which are not counted as editorial text)` : ''}.`,
        { detail: { words: 0, editorialBlocks: 0, referencedBlocks: a.referencedBlocks ?? 0, mediaBlocks: a.mediaBlocks ?? 0 } }));
    } else if (a.bodyWords < t.minBodyWords) {
      out.push(F('ART_THIN_BODY',
        `Body has ${a.bodyWords} editorial word(s) across ${editorialBlocks} block(s); the configured guidance minimum is ${t.minBodyWords}. Guidance only — this is not a confirmed indexing failure.`,
        { detail: { words: a.bodyWords, editorialBlocks, threshold: t.minBodyWords, guidance: true } }));
    }
    if (a.headings.length === 0 && a.bodyWords > t.minBodyWords) out.push(F('ART_HEADING_HIERARCHY', 'Body has no section headings.'));
    const dupHead = a.headings.map((h) => h.trim().toLowerCase()).filter((h, i, arr) => h && arr.indexOf(h) !== i);
    if (dupHead.length) out.push(F('ART_DUP_HEADINGS', `Duplicate heading text: "${dupHead[0]}".`));
    if (isPublished(a) && a.publishedAt && a.publishedAt.getTime() > Date.now()) out.push(F('ART_FUTURE_PUBDATE', `Published article is dated in the future (${a.publishedAt.toISOString().slice(0, 10)}).`));
    if (isPublished(a) && !a.heroImageUrl) out.push(F('ART_NO_FEATURED_IMAGE', 'Published article has no featured image.'));
  }
  // Duplicate SEO title / meta description across articles.
  for (const [val, ids] of seoTitleMap) if (ids.length > 1) for (const id of ids)
    out.push({ ruleCode: 'ART_DUP_SEO_TITLE', entityType: 'article', entityId: id, articleId: id, affectedUrl: `/articles/${inv.articles.find((x) => x.id === id)?.slug}/`, evidence: `SEO title shared by ${ids.length} articles: "${val.slice(0, 60)}".`, discriminator: val });
  for (const [val, ids] of metaDescMap) if (ids.length > 1) for (const id of ids)
    out.push({ ruleCode: 'ART_DUP_META_DESC', entityType: 'article', entityId: id, articleId: id, affectedUrl: `/articles/${inv.articles.find((x) => x.id === id)?.slug}/`, evidence: `Meta description shared by ${ids.length} articles.`, discriminator: val });
  return out;
}

// ---------------- Editorial quality (§7) ----------------
export function analyzeEditorial(inv: Inventory): RawFinding[] {
  const out: RawFinding[] = [];
  for (const a of inv.articles) {
    if (a.status !== 'PUBLISHED' && a.status !== 'IN_REVIEW') continue;
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string): RawFinding => ({ ruleCode, entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: url, evidence });
    if (a.sourceCount === 0) out.push(F('ED_NO_SOURCES', 'Article cites no sources.'));
    if (a.disciplineSlugs.length === 0 && a.hubIds.length === 0 && a.eventIds.length === 0 && a.editions.length === 0) out.push(F('ED_NO_RODEO_ENTITY', 'Article is not associated with any discipline, hub, event or edition.'));
    for (const ed of a.editions) {
      const edition = inv.editions.find((e) => e.id === ed.id);
      if (edition?.year && edition.year < inv.currentYear) { out.push(F('ED_STALE_EDITION', `References the ${edition.year} edition (a past year); verify currency.`)); break; }
    }
  }
  return out;
}

// ---------------- Technical SEO (§8, DB/static) ----------------
export function analyzeTechnical(inv: Inventory, siteUrl: string = SITE_URL): RawFinding[] {
  const out: RawFinding[] = [];
  for (const a of inv.articles) {
    if (!isPublished(a)) continue;
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string): RawFinding => ({ ruleCode, entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: url, evidence });
    // Batch S5: same classifier as rendering/sitemap (lib/seo/canonical.ts), on SITE_URL —
    // no hard-coded host. Stored production URLs count as this site in every environment.
    const canonical = resolveArticleCanonical(a.canonicalUrl, url, a.slug, siteUrl);
    const storedCanonical = classifyStoredCanonical(a.canonicalUrl, url, siteUrl);
    const canon = storedCanonical === 'same-site-other' && !canonical ? 'self' : storedCanonical;
    if (canon === 'absent') out.push(F('TECH_NO_CANONICAL', 'Published article has no canonical URL recorded.'));
    else if (canon === 'same-site-other') out.push(F('TECH_CANONICAL_MISMATCH', `Canonical "${a.canonicalUrl}" points to another page; the page renders it as its canonical (canonical-away, excluded from the sitemap).`));
    else if (canon === 'ignored-off-site') out.push(F('TECH_CANONICAL_MISMATCH', `Stored canonical "${a.canonicalUrl}" is off-site and is ignored; the page renders its own URL (${url}).`));
    else if (canon === 'ignored-malformed') out.push(F('TECH_CANONICAL_MISMATCH', `Stored canonical "${a.canonicalUrl}" is malformed and is ignored; the page renders its own URL (${url}).`));
    const originNoindex = process.env.STAGING_NOINDEX === 'true';
    const subject: UnifiedPolicySubject = {
      path: url, published: !a.hiddenFixture, storedRobots: a.robots, indexing: a.indexing, following: a.following,
      canonical,
      ...(originNoindex ? { protection: 'non-production', protectionKeepsFollow: false } : {}),
    };
    const { robots, sitemapExclusionReason: reason } = resolveSeoPolicy(subject, siteUrl);
    if (unexpectedIndexing(subject, siteUrl, inv.routes?.get(url))) {
      out.push(F('TECH_PUBLISHED_NOINDEX', 'The article route reports noindex despite its indexing policy.'));
    }
    // Batch S6: sitemap consistency against the S4 authority. The audit's own article data is
    // evaluated with the S4 policy and compared with the ACTUAL evaluateSitemap output, both
    // ways. Correctly excluded articles (noindex, canonical-away, hidden) produce no finding.
    if (inv.sitemap) {
      const listed = inv.sitemap.urls.has(url);
      const state = `robots ${robotsToString(robots)}; canonical ${canon}; expected ${reason ? `excluded (${reason})` : 'listed'}; actual ${listed ? 'listed' : 'not listed'}`;
      if (!reason && !listed) out.push({ ...F('TECH_SITEMAP_EXCLUDED', `Published, indexable, self-canonical article is missing from the sitemap (${state}).`), detail: { contentType: 'article', expected: 'listed', actual: 'not listed', reason: null } });
      if (reason && listed) out.push({ ...F('TECH_SITEMAP_EXCLUDED', `Article is listed in the sitemap but the page policy excludes it (${state}).`), detail: { contentType: 'article', expected: 'excluded', actual: 'listed', reason } });
    }
  }
  for (const [path, route] of inv.routes ?? []) {
    if (route.family === 'article' || !route.subject || !unexpectedIndexing(route.subject, siteUrl, route)) continue;
    out.push({
      ruleCode: 'TECH_PUBLISHED_NOINDEX', entityType: 'route', entityId: path, affectedUrl: path,
      evidence: `The ${route.family} landing route reports noindex despite its indexing eligibility or preference.`,
    });
  }
  // Two sitemap candidates resolving to one URL (S4 keeps the first; the other is shadowed).
  for (const d of inv.sitemap?.duplicates ?? []) {
    out.push({ ruleCode: 'TECH_SITEMAP_EXCLUDED', entityType: 'route', entityId: d.path, affectedUrl: d.path, discriminator: `duplicate:${d.family}`, evidence: `Duplicate sitemap URL ${d.path}: a ${d.family} candidate resolves to a URL already listed by another entity (only the first is listed).`, detail: { contentType: d.family, reason: 'duplicate-url' } });
  }
  // Redirect loops/chains + unknown targets.
  for (const [source, target] of inv.redirectSources) {
    const tgt = norm(target);
    const F = (ruleCode: string, evidence: string): RawFinding => ({ ruleCode, entityType: 'route', entityId: source, affectedUrl: source, evidence });
    if (inv.redirectSources.has(tgt) || inv.redirectSources.has(target)) out.push(F('TECH_REDIRECT_LOOP', `Redirect ${source} → ${target}, whose target is itself a redirect source.`));
    else if (tgt.startsWith('/') && !RENDERS_PUBLICLY.has(routeFor(inv, tgt).status)) out.push(F('TECH_REDIRECT_TARGET_UNKNOWN', `Redirect ${source} → ${target} does not resolve to a public page (${routeFor(inv, tgt).detail ?? routeFor(inv, tgt).status}).`));
  }
  return out;
}

// ---------------- Structured data (§9) ----------------
export function analyzeStructuredData(inv: Inventory, siteUrl: string = SITE_URL): RawFinding[] {
  const out: RawFinding[] = [];
  for (const a of inv.articles) {
    if (!isPublished(a)) continue;
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string): RawFinding => ({ ruleCode, entityType: 'structured_data', entityId: a.id, articleId: a.id, affectedUrl: url, evidence });
    if (!wordish(a.title)) out.push(F('SD_ARTICLE_NO_HEADLINE', 'Article JSON-LD would have no headline (no title).'));
    if (!a.publishedAt) out.push(F('SD_ARTICLE_NO_DATE', 'Article JSON-LD would have no datePublished.'));
    if (!a.heroImageUrl) out.push(F('SD_ARTICLE_NO_IMAGE', 'Article JSON-LD has no image.'));
    // JSON-LD mainEntityOfPage is always the article's own URL; it disagrees with the
    // rendered canonical only when a same-site canonical points elsewhere (Batch S5).
    if (classifyStoredCanonical(a.canonicalUrl, url, siteUrl) === 'same-site-other') out.push(F('SD_CANONICAL_MISMATCH', 'Structured-data URL would not match the canonical URL.'));
  }
  return out;
}

// ---------------- Internal links (§10) ----------------
export function analyzeInternalLinks(inv: Inventory, siteUrl: string = SITE_URL): RawFinding[] {
  const out: RawFinding[] = [];
  const inbound = new Map<string, number>(); // articleId -> inbound count
  const slugToId = new Map<string, string>();
  for (const a of inv.articles) slugToId.set(a.slug, a.id);
  const bump = (id: string) => inbound.set(id, (inbound.get(id) || 0) + 1);
  for (const a of inv.articles) for (const rid of a.relatedIds) if (slugToId.has(inv.articles.find((x) => x.id === rid)?.slug || '')) bump(rid);

  for (const a of inv.articles) {
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string, target?: string): RawFinding =>
      ({ ruleCode, entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: url, evidence, discriminator: target, detail: target ? { target } : undefined });
    // Batch S6: classify each link (S5 same-site hosts — no network), then resolve internal
    // paths against the route index. Valid noindex / canonical-away / non-sitemap pages are
    // valid destinations; only genuinely missing, non-public or malformed targets are broken.
    for (const raw of a.internalLinks) {
      const c = classifyLink(raw, siteUrl);
      if (c.kind === 'external' || c.kind === 'non-web') continue; // not verified (no network requests)
      if (c.kind === 'unsafe') { out.push(F('LINK_BROKEN', `Unsafe link "${raw}" (${c.scheme}: scheme is rendered as "#").`, raw)); continue; }
      if (c.kind === 'invalid') { out.push(F('LINK_BROKEN', `Invalid link "${raw}": ${c.reason}.`, raw)); continue; }
      const p = c.path;
      const r = routeFor(inv, p);
      if (RENDERS_PUBLICLY.has(r.status)) {
        const m = /^\/articles\/([^/]+)\/$/.exec(p);
        if (m && slugToId.has(m[1])) bump(slugToId.get(m[1])!);
      } else if (r.status === 'redirect') {
        out.push(F('LINK_REDIRECTED', `Links to redirect source ${p} → ${r.redirectTo}.`, p));
      } else if (r.status === 'unpublished') {
        out.push(F('LINK_TO_UNPUBLISHED', `Internal link to a non-public page: ${p} (${r.detail}).`, p));
      } else if (r.status !== 'protected') {
        out.push(F('LINK_BROKEN', `Internal link to ${p} does not resolve (${r.detail ?? r.status}).`, p));
      }
    }
    /**
     * Batch 06 — findings from the DELIBERATE link inventory.
     *
     * NO THRESHOLDS ARE INTRODUCED. The counts are reported as evidence on an
     * informational finding so an editor can see them; no number is required
     * for publication, and the publication gate does not read these findings
     * at all (`assertPublishable` uses `validateArticle`).
     */
    const c = a.linkCounts ?? { internalEditorial: 0, externalEditorial: 0, citations: 0, unrenderable: 0, distinctInternalTargets: 0 };
    if (c.internalEditorial + c.externalEditorial + c.citations > 0) {
      out.push(F(
        'LINK_INVENTORY',
        `Body links: ${c.internalEditorial} internal, ${c.externalEditorial} external, ` +
        `${c.citations} citation(s); ${c.distinctInternalTargets} distinct internal target(s).`,
      ));
    }

    for (const l of a.bodyLinks ?? []) {
      const where = l.field === 'itemRuns' && l.itemIndex !== undefined
        ? `block ${l.blockIndex + 1} (${l.blockType}), item ${l.itemIndex + 1}`
        : `block ${l.blockIndex + 1} (${l.blockType})`;

      /**
       * A stored href the renderer will refuse is SKIPPED here, not reported.
       *
       * It is already covered: such an href can only reach storage on a
       * `sourceLink`, whose `url` flows through `internalLinks` above and is
       * reported there as LINK_BROKEN. (An inline run cannot carry one —
       * `normalizeRuns` strips an unsafe href while keeping the text.)
       *
       * Emitting it again produced TWO LINK_BROKEN findings for one unsafe
       * link, which `tests/seo-audit-routes.test.ts` caught. The count still
       * records it as `unrenderable`.
       */
      if (!l.renderable) continue;

      const cls = classifyLink(l.href, siteUrl);

      /**
       * EXTERNAL DESTINATIONS ARE NOT VERIFIED, and that is said explicitly.
       *
       * The audit makes no network requests, so it cannot know whether an
       * off-site URL resolves. Previously such links were skipped silently,
       * which reads in the UI as "nothing wrong" — a false pass. This states
       * the limitation instead of implying a result.
       */
      if (cls.kind === 'external' || cls.kind === 'non-web') {
        if (l.role === 'editorial') {
          out.push(F('LINK_EXTERNAL_NOT_VERIFIED', `External link "${l.href}" in ${where} was not checked (the audit makes no network requests).`, l.href));
        }
        continue;
      }

      // Anchor quality. Empty is a defect; a context-free phrase is advice.
      if (isEmptyAnchor(l.anchor)) {
        out.push(F('LINK_ANCHOR_EMPTY', `A link in ${where} has no readable anchor text (target "${l.href}").`, l.href));
      } else if (isNonDescriptiveAnchor(l.anchor)) {
        out.push(F('LINK_ANCHOR_NONDESCRIPTIVE', `Anchor text "${l.anchor}" in ${where} does not describe its destination.`, `${l.href}|${l.anchor}`));
      }
    }
  }
  // Orphans (published articles with no inbound links/relations).
  for (const a of inv.articles) if (isPublished(a) && !(inbound.get(a.id))) out.push({ ruleCode: 'LINK_ORPHAN', entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: `/articles/${a.slug}/`, evidence: 'Published article has no inbound internal links or related-article relationships.' });
  // Opportunities: one strongest candidate per published article (shared discipline, not already related).
  for (const a of inv.articles) {
    if (!isPublished(a) || a.disciplineSlugs.length === 0) continue;
    const cand = inv.articles.find((b) => b.id !== a.id && isPublished(b) && !a.relatedIds.includes(b.id) && b.disciplineSlugs.some((d) => a.disciplineSlugs.includes(d)));
    if (cand) out.push({ ruleCode: 'LINK_OPPORTUNITY', entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: `/articles/${a.slug}/`, evidence: `Shares a discipline with "${cand.title}" but is not linked to it.`, recommendation: `Consider linking to /articles/${cand.slug}/ where contextually relevant.`, discriminator: cand.id, detail: { target: `/articles/${cand.slug}/`, reason: 'shared discipline' } });
  }
  return out;
}

// ---------------- Rodeo entity (§11) ----------------
export function analyzeRodeoEntities(inv: Inventory): RawFinding[] {
  const out: RawFinding[] = [];
  // Route conflicts are about complete public URLs, not bare slugs. Editions
  // are scoped by their parent event, and disciplines/venues have namespaces.
  const eventSlug = new Map(inv.events.map((event) => [event.id, event.slug]));
  const routeOwners = new Map<string, string[]>();
  const add = (path: string, owner: string) => routeOwners.set(path, [...(routeOwners.get(path) ?? []), owner]);
  for (const h of inv.hubs) add(`/rodeo-events/${h.slug}/`, `hub:${h.id}`);
  for (const e of inv.events) add(`/rodeo-events/${e.slug}/`, `event:${e.id}`);
  for (const ed of inv.editions) {
    const parent = eventSlug.get(ed.eventId);
    if (parent) add(`/rodeo-events/${parent}/${ed.slug}/`, `edition:${ed.id}`);
  }
  for (const d of inv.disciplines) add(`/disciplines/${d.slug}/`, `discipline:${d.id}`);
  for (const v of inv.venues) add(`/venues/${v.slug}/`, `venue:${v.id}`);
  for (const [path, owners] of routeOwners) if (owners.length > 1) out.push({
    ruleCode: 'RODEO_DUP_SLUG', entityType: 'rodeo_entity', entityId: path, affectedUrl: path,
    evidence: `Public route "${path}" is claimed by ${owners.length} entities: ${owners.join(', ')}.`,
    discriminator: path, detail: { path, owners },
  });
  for (const e of inv.events) if (e.editionCount === 0) out.push({ ruleCode: 'RODEO_EVENT_NO_EDITION', entityType: 'rodeo_event', entityId: e.id, evidence: `Recurring event "${e.name}" has no editions.` });
  for (const ed of inv.editions) {
    if (ed.articleCount === 0 && (!ed.year || ed.year <= inv.currentYear)) out.push({ ruleCode: 'RODEO_ORPHAN_EDITION', entityType: 'rodeo_edition', entityId: ed.id, evidence: `Edition "${ed.slug}" of ${ed.eventName} has no articles.` });
    if (!ed.venueId && !ed.year) out.push({ ruleCode: 'RODEO_EDITION_NO_VENUE_DATE', entityType: 'rodeo_edition', entityId: ed.id, evidence: `Edition "${ed.slug}" of ${ed.eventName} has no venue or year.` });
  }
  // Article edition/event mismatch: article linked to an edition whose event isn't among the article's events.
  const editionEvent = new Map(inv.editions.map((e) => [e.id, e.eventId]));
  for (const a of inv.articles) for (const ed of a.editions) {
    const parent = editionEvent.get(ed.id);
    if (parent && a.eventIds.length > 0 && !a.eventIds.includes(parent)) out.push({ ruleCode: 'RODEO_ARTICLE_EDITION_MISMATCH', entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: `/articles/${a.slug}/`, evidence: `Linked to an edition whose parent event is not among the article's linked events.`, discriminator: ed.id });
  }
  return out;
}

// ---------------- Image SEO & accessibility (§12) ----------------
export function analyzeImages(inv: Inventory): RawFinding[] {
  const out: RawFinding[] = [];
  for (const a of inv.articles) {
    if (!isPublished(a) || !a.heroImageUrl) continue;
    const url = a.publicPath ?? `/articles/${a.slug}/`;
    const F = (ruleCode: string, evidence: string): RawFinding => ({ ruleCode, entityType: 'article', entityId: a.id, articleId: a.id, affectedUrl: url, evidence });
    const media = inv.mediaByUrl.get(a.heroImageUrl);

    /**
     * MED-01B — judge the ALT text the PAGE WILL ACTUALLY RENDER, not whether a
     * column happens to be populated.
     *
     * This check used to pass whenever `Article.imageAltText` or
     * `MediaAsset.altText` held words — while `ArticleHeader` rendered
     * `alt={article.title}` and used neither. The engine called the page healthy
     * at the same moment its HTML shipped the headline as ALT text. It now calls
     * `effectiveAlt`, the same resolver `toArticle` feeds the renderer, so the
     * two cannot disagree again.
     *
     * Two consequences worth stating:
     *  - `source === 'fallback'` means nothing was set anywhere and the headline
     *    is standing in. That is the finding — a fallback is a real gap, even
     *    though an `alt` attribute will be present in the HTML.
     *  - a DECORATIVE image (an editor deliberately saved an empty ALT) is
     *    correct markup, not a defect, and raises nothing. Reporting it would
     *    train editors to ignore this panel.
     */
    const alt = effectiveAlt({
      // `|| null`: an empty article-level field is emptiness, not a decorative
      // decision — `saveArticle` collapses '' to null, so '' only ever reaches
      // here from a direct write. Decorative is expressible on the ASSET (and
      // per-usage), where the save path preserves an empty string. Same
      // reasoning as `heroImageMeta` in lib/mappers.ts.
      article: a.imageAltText || null,
      media: media?.altText,
      fallback: a.title,
    });
    if (alt.source === 'fallback') {
      out.push(F('IMG_NO_ALT', 'Featured image has no ALT text (article-level or asset-level); the headline is standing in.'));
    }
    if (!wordish(a.imageSeoTitle) && !wordish(media?.seoTitle)) out.push(F('IMG_GENERIC_SEO_TITLE', 'Featured image has no image SEO title.'));
    // Managed media checks (DAM-served URLs only).
    if (a.heroImageUrl.startsWith('/api/media/')) {
      if (!media) out.push(F('IMG_BROKEN_REF', `Featured image ${a.heroImageUrl} does not resolve to a media asset.`));
      else {
        if (media.visibility !== 'PUBLIC') out.push(F('IMG_PRIVATE_ON_PUBLISHED', `Featured image is ${media.visibility} and would 404 for readers.`));
        if (!media.rightsConfirmed && media.storageProvider !== 'legacy-local') out.push(F('IMG_RIGHTS_UNCONFIRMED', 'Featured image usage rights are unconfirmed.'));
        if (!media.width || !media.height) out.push(F('IMG_NO_DIMENSIONS', 'Featured image has no recorded dimensions.'));
      }
    }
  }
  return out;
}

export function runAnalyzers(inv: Inventory, t: Thresholds, scope: AuditScope): RawFinding[] {
  if (scope.kind === 'article') {
    // Single-article scope: only the per-article analyzers (duplicates still need the full set, but we bound to the one article's findings).
    const one = inv.articles;
    return [...analyzeArticles({ ...inv, articles: one }, t), ...analyzeEditorial(inv), ...analyzeTechnical(inv), ...analyzeStructuredData(inv), ...analyzeInternalLinks(inv), ...analyzeImages(inv)]
      .filter((f) => f.articleId === scope.articleId);
  }
  if (scope.kind === 'rodeo') return analyzeRodeoEntities(inv);
  if (scope.kind === 'technical') return [...analyzeTechnical(inv), ...analyzeStructuredData(inv)];
  const all = [
    ...analyzeArticles(inv, t), ...analyzeEditorial(inv), ...analyzeTechnical(inv),
    ...analyzeStructuredData(inv), ...analyzeInternalLinks(inv), ...analyzeRodeoEntities(inv), ...analyzeImages(inv),
  ];
  if (scope.kind === 'finding') return all.filter((finding) =>
    finding.ruleCode === scope.ruleCode && finding.entityType === scope.entityType &&
    (finding.entityId ?? null) === (scope.entityId ?? null));
  return all;
}
