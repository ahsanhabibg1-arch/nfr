import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Article, ContentBlock } from '../types';

/**
 * GB-02 — public rendering of reusable blocks and in-article CTA groups.
 *
 * Asserts the RENDERED HTML, because every requirement here is about output:
 * that a reference draws the block's content, that an unavailable reference
 * draws nothing and leaks nothing, that the same block is never drawn twice on
 * one page, and that a reusable block cannot introduce a second `h1`.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const { ArticleBody } = await import('../components/editorial/ArticleBody');
const { GlobalBlockRenderer, GlobalBlockShell } = await import('../components/public/GlobalBlockRenderer');
const { GlobalBlockBody } = await import('../components/editorial/GlobalBlockBody');

const render = (el: React.ReactElement) => renderToStaticMarkup(el);
const BLOCK_ID = '11111111-2222-4333-8444-555555555555';

const article = (blocks: ContentBlock[]): Article => ({
  id: 'a1',
  slug: 'test-article',
  title: 'Test Article',
  deck: 'deck',
  excerpt: 'excerpt',
  content: ['fallback paragraph'],
  structuredBody: blocks,
  category: 'NFR Plan & Watch',
  readTime: '5 min read',
  publishedAt: 'Dec 1, 2026',
  heroImage: '/assets/images/hero.jpg',
  author: { name: 'Reporter', role: 'Staff Writer' },
} as unknown as Article);

const resolved = (over: Partial<Parameters<typeof GlobalBlockShell>[0]['block']> = {}) => new Map([[BLOCK_ID, {
  id: BLOCK_ID,
  type: 'CTA' as const,
  body: [
    { type: 'heading', level: 2, text: 'NFR 2026 Live Streaming' },
    { type: 'paragraph', text: 'Every round, every provider.' },
    { type: 'ctaGroup', buttons: [{ label: 'Watch Now', href: 'https://example.com/live', style: 'primary' }] },
  ],
  mediaUrl: null,
  mediaAlt: null,
  ...over,
} as Parameters<typeof GlobalBlockShell>[0]['block']]]);

/* ── In-article CTA groups (GB-02.04) ───────────────────────────── */

describe('a CTA group inside an article body', () => {
  const html = render(React.createElement(ArticleBody, {
    article: article([
      { type: 'paragraph', text: 'Before.' },
      { type: 'ctaGroup', buttons: [
        { label: 'Watch Now', href: 'https://example.com/live', style: 'primary', newTab: true },
        { label: 'Streaming Guide', href: '/plan-watch/', style: 'outline' },
      ] },
      { type: 'paragraph', text: 'After.' },
    ] as ContentBlock[]),
  }));

  it('renders every button in order, between the surrounding paragraphs', () => {
    expect(html).toContain('Watch Now');
    expect(html).toContain('Streaming Guide');
    expect(html.indexOf('Before.')).toBeLessThan(html.indexOf('Watch Now'));
    expect(html.indexOf('Watch Now')).toBeLessThan(html.indexOf('After.'));
  });

  it('renders real anchors with correct targets and opener protection', () => {
    expect(html).toContain('href="https://example.com/live"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // The internal, same-tab button gets neither.
    expect(html).toContain('href="/plan-watch"');
  });

  it('needs no Global Block record at all', () => {
    // Nothing in this article references one, and it renders completely.
    expect(html).not.toContain('globalBlockRef');
    expect(html).toContain('Streaming Guide');
  });

  it('leaves every other block type untouched', () => {
    const mixed = render(React.createElement(ArticleBody, {
      article: article([
        { type: 'heading', level: 2, text: 'A heading' },
        { type: 'list', items: ['one', 'two'] },
        { type: 'ctaGroup', buttons: [{ label: 'Go', href: '/x/' }] },
        { type: 'divider' },
      ] as ContentBlock[]),
    }));
    expect(mixed).toContain('A heading');
    expect(mixed).toContain('one');
    expect(mixed).toContain('Go');
    expect(mixed).toContain('<hr');
  });

  it('renders nothing for an empty group rather than an empty row', () => {
    const empty = render(React.createElement(ArticleBody, {
      article: article([{ type: 'ctaGroup', buttons: [] }] as unknown as ContentBlock[]),
    }));
    expect(empty).not.toContain('data-cta-group');
  });
});

/* ── In-article references (GB-02.05) ───────────────────────────── */

describe('a global block reference inside an article body', () => {
  const body = [
    { type: 'paragraph', text: 'Before the block.' },
    { type: 'globalBlockRef', blockId: BLOCK_ID, label: 'NFR 2026 Live Streaming' },
    { type: 'paragraph', text: 'After the block.' },
  ] as ContentBlock[];

  it('renders the RESOLVED block content at the inserted position', () => {
    const html = render(React.createElement(ArticleBody, { article: article(body), resolvedBlocks: resolved() }));
    expect(html).toContain('NFR 2026 Live Streaming');
    expect(html).toContain('Every round, every provider.');
    expect(html).toContain('Watch Now');
    expect(html.indexOf('Before the block.')).toBeLessThan(html.indexOf('NFR 2026 Live Streaming'));
    expect(html.indexOf('NFR 2026 Live Streaming')).toBeLessThan(html.indexOf('After the block.'));
  });

  it('renders NOTHING — no id, no placeholder, no error — when unresolved', () => {
    /**
     * The id is absent from the map whenever the block is missing, unpublished,
     * disabled, archived or outside its schedule. In every one of those cases
     * the correct public output is nothing at all.
     */
    const html = render(React.createElement(ArticleBody, { article: article(body), resolvedBlocks: new Map() }));
    expect(html).toContain('Before the block.');
    expect(html).toContain('After the block.');
    expect(html).not.toContain(BLOCK_ID);
    expect(html).not.toContain('globalBlockRef');
    expect(html).not.toContain('NFR 2026 Live Streaming');
  });

  it('never leaks the editor-only label when the block is unavailable', () => {
    // `label` exists so the EDITOR shows a name instead of a uuid. It is not
    // content and must not reach a reader.
    const html = render(React.createElement(ArticleBody, { article: article(body), resolvedBlocks: new Map() }));
    expect(html).not.toContain('NFR 2026 Live Streaming');
  });

  it('survives an article with no resolution map at all', () => {
    const html = render(React.createElement(ArticleBody, { article: article(body) }));
    expect(html).toContain('Before the block.');
    expect(html).toContain('After the block.');
  });
});

/* ── Duplicate precedence (GB-02.05) ────────────────────────────── */

describe('same-page duplicate handling', () => {
  it('suppresses a placement copy of a block already drawn inside the body', () => {
    const blocks = [...resolved().values()];
    const skipIds = new Set([BLOCK_ID]);
    const suppressed = render(React.createElement(GlobalBlockRenderer, { blocks, skipIds }));
    expect(suppressed).toBe('');

    // Without the skip set it renders normally, so the suppression is the
    // caller's explicit decision rather than a blanket rule.
    const shown = render(React.createElement(GlobalBlockRenderer, { blocks }));
    expect(shown).toContain('NFR 2026 Live Streaming');
  });

  it('keeps unrelated blocks in the same placement', () => {
    const blocks = [
      ...resolved().values(),
      { id: 'other-block', type: 'MESSAGE' as const, body: [{ type: 'paragraph', text: 'Unrelated notice.' }], mediaUrl: null, mediaAlt: null },
    ] as Parameters<typeof GlobalBlockRenderer>[0]['blocks'];
    const html = render(React.createElement(GlobalBlockRenderer, { blocks, skipIds: new Set([BLOCK_ID]) }));
    expect(html).not.toContain('NFR 2026 Live Streaming');
    expect(html).toContain('Unrelated notice.');
  });
});

/* ── Shells and SEO safety (GB-02.11 / GB-02.15) ────────────────── */

describe('global block shells', () => {
  it('renders each presentation with its own shell, unchanged from before GB-02', () => {
    const message = render(React.createElement(GlobalBlockShell, {
      block: { id: 'm', type: 'MESSAGE', body: [{ type: 'paragraph', text: 'Notice.' }], mediaUrl: null, mediaAlt: null } as never,
    }));
    expect(message).toContain('bg-stone-50');
    expect(message).toContain('Notice.');

    const cta = render(React.createElement(GlobalBlockShell, { block: [...resolved().values()][0] }));
    expect(cta).toContain('bg-[#0F1115]');

    const featured = render(React.createElement(GlobalBlockShell, {
      block: {
        id: 'f', type: 'FEATURED_STORY',
        body: [{ type: 'paragraph', text: 'Story.' }],
        mediaUrl: '/assets/images/hero_bull_riding_1793166440262.jpg',
        mediaAlt: 'A described photograph.',
      } as never,
    }));
    // SPEED-01's responsive delivery survives: srcset, sizes and lazy loading.
    expect(featured).toContain('srcSet=');
    expect(featured).toContain('sizes=');
    expect(featured).toContain('loading="lazy"');
    expect(featured).toContain('alt="A described photograph."');
  });

  it('NEVER emits an h1, so a reusable block cannot break a page outline', () => {
    const html = render(React.createElement(GlobalBlockBody, {
      blocks: [
        { type: 'heading', level: 2, text: 'Level two' },
        { type: 'heading', level: 3, text: 'Level three' },
      ] as never,
    }));
    expect(html).toContain('<h2');
    expect(html).toContain('<h3');
    expect(html).not.toContain('<h1');
    // And the plate uses its own rhythm rather than inheriting the article
    // column's, with no conflicting duplicate utility.
    expect(html).toContain('space-y-4');
    expect(html).not.toContain('space-y-7');
  });

  it('lifts text off the dark CTA surface without touching the buttons', () => {
    const dark = render(React.createElement(GlobalBlockBody, {
      blocks: [{ type: 'paragraph', text: 'On charcoal.' }] as never,
      tone: 'dark',
    }));
    // React escapes `&` in attribute values, so the emitted class is the
    // escaped form of the Tailwind arbitrary-variant selector.
    expect(dark).toContain('[&amp;_p]:text-stone-300');
    expect(dark).toContain('[&amp;_h2]:text-white');
    // The button colours are deliberately NOT overridden by the tone.
    expect(dark).not.toContain('[&amp;_a]:');
  });

  it('renders nothing for an empty body', () => {
    expect(render(React.createElement(GlobalBlockBody, { blocks: [] as never }))).toBe('');
    expect(render(React.createElement(GlobalBlockRenderer, { blocks: [] }))).toBe('');
  });

  it('ships no client-side JavaScript hooks in a rendered block', () => {
    const html = render(React.createElement(GlobalBlockShell, { block: [...resolved().values()][0] }));
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('<script');
  });
});
