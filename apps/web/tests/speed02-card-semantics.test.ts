import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Article, Discipline } from '../types';

/**
 * SPEED-02 (BUG-01) — article and discipline cards are REAL LINKS.
 *
 * WHAT WAS WRONG. Both PageSpeed reports flagged `<article role="link"
 * tabindex="0">`: `role="link"` is not a permitted role on `<article>`, whose
 * implicit role is `article`, so the accessibility tree described an article
 * that claimed to be a link — the failure behind the 1/2 Agentic Browsing
 * score. The discipline card was worse: `<article onClick>` with no role, no
 * `tabindex` and no key handler, so it was unreachable by keyboard entirely.
 *
 * In both cases the handler the single caller passed was
 * `router.push(<canonical url>)` — navigation re-implemented in JavaScript,
 * with no `href` for a crawler, an agent, a middle-click or a new tab.
 *
 * These tests assert on the RENDERED HTML, because "the component navigates"
 * was true the whole time; what was false was the markup it produced.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const { LatestCoverage } = await import('../components/sections/LatestCoverage');
const { CompetitionSection } = await import('../components/sections/CompetitionSection');

function article(id: string, slug: string, title: string): Article {
  return {
    id, slug, title, deck: `${title} deck`, excerpt: `${title} excerpt`,
    category: 'NFR Competition', subcategory: 'Bull Riding', readTime: '6 min read',
    publishedAt: 'Dec 1, 2026', heroImage: '/assets/images/hero_bull_riding_1793166440262.jpg',
    imageCredit: 'Credit', author: { name: 'Reporter Name', role: 'Staff Writer' },
  } as unknown as Article;
}

function discipline(id: string, slug: string, name: string): Discipline {
  return {
    id, slug, name, category: 'Roughstock', tagline: '', summary: 's',
    image: '/assets/images/hero_bull_riding_1793166440262.jpg',
    scoringBreakdown: [], rulesHighlights: [],
  } as unknown as Discipline;
}

const ARTICLES = [
  article('a1', 'first-story', 'First Story'),
  article('a2', 'second-story', 'Second Story'),
  article('a3', 'third-story', 'Third Story'),
];

const coverageHtml = renderToStaticMarkup(
  React.createElement(LatestCoverage, { articles: ARTICLES } as never),
);
const competitionHtml = renderToStaticMarkup(
  React.createElement(CompetitionSection, {
    disciplines: [discipline('d1', 'bull-riding', 'Bull Riding')],
  } as never),
);

describe('BUG-01 — no invalid ARIA on card elements', () => {
  for (const [name, html] of [['Latest Coverage', coverageHtml], ['Competition', competitionHtml]] as const) {
    it(`${name} emits no role="link", no tabindex and no click-only card`, () => {
      expect(html).not.toContain('role="link"');
      // `<article tabindex>` was the exact combination the audit named.
      expect(html).not.toMatch(/<article[^>]*tabindex/i);
      // An <article> must not carry an explicit role at all: its implicit one
      // is already `article`, and anything else is a conflict.
      expect(html).not.toMatch(/<article[^>]*\srole=/i);
    });
  }
});

describe('BUG-01 — every card navigates through a real anchor', () => {
  it('Latest Coverage cards carry the canonical article href', () => {
    for (const a of ARTICLES) {
      // No trailing slash asserted: `articleUrl` returns the bare path and
      // Next's `trailingSlash` setting normalises it at serve time.
      expect(coverageHtml).toContain(`href="/articles/${a.slug}"`);
    }
    // One anchor per card, and it is inside the <article>, not wrapping it, so
    // the article semantics survive.
    const anchors = coverageHtml.match(/<a [^>]*href="\/articles\//g) ?? [];
    expect(anchors.length).toBe(ARTICLES.length);
  });

  it('a discipline card links to its guide instead of relying on onClick', () => {
    expect(competitionHtml).toContain('href="/disciplines/bull-riding"');
    expect(competitionHtml).toMatch(/<a [^>]*aria-label="Bull Riding — rules and scoring"/);
  });

  it('keeps a single accessible name per card rather than its whole text', () => {
    // `aria-label` on the anchor preserves exactly the name the old
    // `<article role="link" aria-label>` exposed; without it the name would
    // become the concatenation of category, read time, date, deck and byline.
    for (const a of ARTICLES) expect(coverageHtml).toContain(`aria-label="${a.title}"`);
  });

  it('introduces no nested interactive elements', () => {
    for (const html of [coverageHtml, competitionHtml]) {
      expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>)[\s\S])*?<a /);
      expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>)[\s\S])*?<button/);
    }
  });
});

describe('BUG-01 — the source no longer re-implements navigation', () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

  it('the card components take no click callback', () => {
    for (const p of ['components/sections/LatestCoverage.tsx', 'components/sections/CompetitionSection.tsx']) {
      const src = read(p);
      expect(src, p).not.toMatch(/onSelectArticle[?]?[:(]/);
      expect(src, p).not.toMatch(/onSelectDiscipline[?]?[:(]/);
    }
  });

  it('a duplicate "Read" indicator is non-interactive, not a silenced anchor', () => {
    /*
      These cards expose the headline as the link. The trailing chevron pointed
      at the same href, so leaving it focusable gave every card two tab stops
      and two announced links for one destination.

      SPEED-02 collapsed that with `tabIndex={-1}` + `aria-hidden` on the
      anchor. SPEED-03 goes further: a real anchor that no assistive technology
      can reach is a worse answer than an element that was never interactive.
      The chevron is now a `<span aria-hidden>`, so the ONLY route out of the
      card is the headline link.
    */
    for (const p of ['components/editorial/RelatedArticles.tsx', 'components/editorial/EditorialArticleGrid.tsx']) {
      const src = read(p);
      const i = src.indexOf('group-hover:translate-x-1 transition-transform inline-flex');
      expect(i, p).toBeGreaterThan(-1);
      // Slice from the element's OWN opening tag rather than a fixed byte
      // window, which would swallow the explanatory comment above it.
      const before = src.slice(0, i);
      const block = before.slice(Math.max(before.lastIndexOf('<span'), before.lastIndexOf('<Link'), before.lastIndexOf('<a ')));
      expect(block, p).toMatch(/^<span/);
      expect(block, p).toContain('aria-hidden="true"');
      expect(block, p).not.toContain('tabIndex');
      // And the headline link survives as the one real destination.
      expect(src, p).toContain('<Link href={articleUrl(art)}>');
    }
  });
});

describe('PERF-03 — no runtime Google Fonts dependency', () => {
  const layout = () => readFileSync(path.join(process.cwd(), 'app/layout.tsx'), 'utf8');

  /**
   * Comment lines removed. The prose above each family explains the old Google
   * Fonts setup and names these very settings, so an assertion made against the
   * raw file would pass on the explanation rather than the configuration.
   */
  const codeOnly = (src: string) => src
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//'))
    .join('\n');

  it('the root layout self-hosts the families and preconnects to nothing', () => {
    // Only the explanatory comment may mention those origins, so comment lines
    // are stripped before asserting on the code.
    const code = layout().split('\n').filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//')).join('\n');
    expect(code).not.toContain('fonts.googleapis.com');
    expect(code).not.toContain('fonts.gstatic.com');
    expect(code).not.toContain('rel="preconnect"');
    expect(code).toContain("from 'next/font/google'");
  });

  it('keeps swap behaviour and metric-compatible fallbacks', () => {
    // Comment lines are stripped: the prose above each family mentions these
    // settings too, and the assertion is about the configuration.
    const src = codeOnly(layout());
    expect((src.match(/display: 'swap'/g) ?? []).length).toBe(2);
    expect(src).toContain("fallback: ['Georgia'");
    expect(src).toContain("fallback: ['-apple-system'");
    // Exactly one family is preloaded — see the comment on `preload: false`.
    expect((src.match(/preload: false/g) ?? []).length).toBe(1);
    expect((src.match(/preload: true/g) ?? []).length).toBe(1);
  });

  it('the stylesheet reads the generated variables, not the literal families', () => {
    const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');
    expect(css).toContain('--font-serif: var(--font-playfair)');
    expect(css).toContain('--font-sans: var(--font-jakarta)');
    // The variable already ends in the full fallback stack; repeating it here
    // produced a doubled `font-family` in the browser.
    expect(css).not.toContain('var(--font-playfair), Georgia');
  });
});
