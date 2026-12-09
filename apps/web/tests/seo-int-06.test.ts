import { describe, expect, it } from 'vitest';
import { analyzeArticles, analyzeRodeoEntities, runAnalyzers, type ArticleInv, type Inventory } from '../lib/seo-intel/analyzers';
import { measureEditorialText } from '../lib/seo-intel/editorialText';
import { issueState, mergeFindingDetail, readHistory } from '../lib/seo-intel/issueCenter';
import { DEFAULT_THRESHOLDS } from '../lib/seo-intel/rules';

const inventory = (over: Partial<Inventory> = {}): Inventory => ({
  articles: [], articleStatusBySlug: new Map(), validPaths: new Set(), redirectSources: new Map(),
  hubs: [], events: [], editions: [], disciplines: [], venues: [], categories: [], mediaByUrl: new Map(), currentYear: 2026,
  ...over,
});

const article = (over: Partial<ArticleInv>): ArticleInv => ({
  id: 'article-1', slug: 'guide', title: 'Guide', excerpt: 'Summary', status: 'PUBLISHED', categoryId: 'cat',
  categoryName: 'News', authorName: 'Editor', createdById: 'user', heroImageUrl: '/hero.jpg', publishedAt: new Date('2026-01-01'),
  robots: 'index, follow', seoTitle: 'A useful search title for the guide', metaDescription: 'A complete description for this useful editorial guide and what it covers.',
  canonicalUrl: '/articles/guide/', ogImage: '/hero.jpg', imageAltText: 'Rider', imageSeoTitle: 'Rider', headings: [], bodyWords: 500,
  internalLinks: [], disciplineSlugs: [], hubIds: [], eventIds: [], editions: [], sourceCount: 1, relatedIds: [],
  ...over,
});

describe('SEO-INT-06 actionable diagnostics', () => {
  it('counts meaningful prose across rich block types but excludes media metadata', () => {
    const measured = measureEditorialText([
      { blockType: 'heading', data: { text: 'Main section' } },
      { blockType: 'list', data: { items: ['First useful point', 'Second point'] } },
      { blockType: 'image', data: { alt: 'many metadata words should not count', caption: 'nor this caption' } },
      { blockType: 'sourceLink', data: { title: 'Official source title', url: 'https://example.com' } },
      { blockType: 'globalBlockRef', data: { id: 'global-1' } },
    ]);
    expect(measured).toMatchObject({ words: 7, blocks: 2, headings: ['Main section'], referencedBlocks: 1, mediaBlocks: 2 });
  });

  it('separates literal empty content from short editorial guidance', () => {
    const findings = analyzeArticles(inventory({ articles: [
      article({ id: 'empty', bodyWords: 0, editorialBlocks: 0, mediaBlocks: 2 }),
      article({ id: 'short', slug: 'short', bodyWords: 12, editorialBlocks: 1 }),
    ] }), DEFAULT_THRESHOLDS);
    expect(findings.filter((f) => f.entityId === 'empty').map((f) => f.ruleCode)).toContain('ART_EMPTY_BODY');
    expect(findings.filter((f) => f.entityId === 'empty').map((f) => f.ruleCode)).not.toContain('ART_THIN_BODY');
    expect(findings.filter((f) => f.entityId === 'short').map((f) => f.ruleCode)).toContain('ART_THIN_BODY');
    expect(findings.find((f) => f.entityId === 'short' && f.ruleCode === 'ART_THIN_BODY')?.detail).toMatchObject({ guidance: true });
  });

  it('allows the same edition slug under different event parents and skips future empty coverage', () => {
    const findings = analyzeRodeoEntities(inventory({
      events: [
        { id: 'event-a', slug: 'alpha', name: 'Alpha', editionCount: 1 },
        { id: 'event-b', slug: 'beta', name: 'Beta', editionCount: 1 },
      ],
      editions: [
        { id: 'a-2026', slug: '2026', eventId: 'event-a', eventName: 'Alpha', year: 2026, venueId: 'v', articleCount: 1 },
        { id: 'b-2026', slug: '2026', eventId: 'event-b', eventName: 'Beta', year: 2026, venueId: 'v', articleCount: 1 },
        { id: 'b-2027', slug: '2027', eventId: 'event-b', eventName: 'Beta', year: 2027, venueId: 'v', articleCount: 0 },
      ],
    }));
    expect(findings.some((f) => f.ruleCode === 'RODEO_DUP_SLUG')).toBe(false);
    expect(findings.some((f) => f.entityId === 'b-2027' && f.ruleCode === 'RODEO_ORPHAN_EDITION')).toBe(false);
  });

  it('reports a real route collision and preserves manual versus verified resolution history', () => {
    const findings = analyzeRodeoEntities(inventory({
      hubs: [{ id: 'hub', slug: 'finals', title: 'Finals hub', articleCount: 1 }],
      events: [{ id: 'event', slug: 'finals', name: 'Finals event', editionCount: 1 }],
    }));
    expect(findings.find((f) => f.ruleCode === 'RODEO_DUP_SLUG')).toMatchObject({ affectedUrl: '/rodeo-events/finals/' });

    const manual = mergeFindingDetail({}, { words: 0 }, {
      append: { at: '2026-12-09T00:00:00.000Z', event: 'manually-resolved', by: 'user' },
      resolution: { mode: 'MANUAL', at: '2026-12-09T00:00:00.000Z', by: 'user' },
    });
    expect(issueState({ status: 'RESOLVED', detail: manual })).toBe('MANUALLY_RESOLVED');
    expect(readHistory(manual)).toHaveLength(1);
    const verified = mergeFindingDetail(manual, { words: 0 }, {
      append: { at: '2026-12-09T01:00:00.000Z', event: 'verified-resolved' },
      resolution: { mode: 'VERIFIED', at: '2026-12-09T01:00:00.000Z', engineVersion: '6' },
    });
    expect(issueState({ status: 'RESOLVED', detail: verified })).toBe('VERIFIED_RESOLVED');
    expect(readHistory(verified).map((entry) => entry.event)).toEqual(['manually-resolved', 'verified-resolved']);
  });

  it('bounds a finding recheck to the exact rule and resource', () => {
    const inv = inventory({ articles: [
      article({ id: 'one', bodyWords: 0, editorialBlocks: 0 }),
      article({ id: 'two', slug: 'two', bodyWords: 0, editorialBlocks: 0 }),
    ] });
    const result = runAnalyzers(inv, DEFAULT_THRESHOLDS, { kind: 'finding', ruleCode: 'ART_EMPTY_BODY', entityType: 'article', entityId: 'one' });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ ruleCode: 'ART_EMPTY_BODY', entityId: 'one' });
  });
});
