import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Article } from '../types';

/**
 * HOME-02.03 / HOME-02.04 — the shared featured-plus-sidebar layout.
 *
 * TWO THINGS ARE BEING PROVED, and the second is the reason the first matters.
 *
 *  1. NFR Plan & Watch can present one featured article beside a column of
 *     related ones, responsively, with the featured article never repeated in
 *     the sidebar — and `grid` remains what a layout that stores no `layout`
 *     value renders, which is every layout saved before this shipped.
 *
 *  2. LATEST COVERAGE DID NOT CHANGE. Its markup was moved into
 *     `FeaturedWithSidebar`, which is the kind of refactor that silently loses
 *     a tuned detail: the Stage 07 height distribution, the Stage 06-R fixed
 *     16:9 that stopped `object-cover` cropping the photograph, the SPEED-01
 *     `srcSet`/`sizes`, the SPEED-02 single real `<Link>` and absent
 *     `role="link"`. Each of those is asserted here on the RENDERED HTML of
 *     both consumers, because "the component still works" was never the
 *     question — the question is whether the attributes survived the move.
 *
 * These are component-level assertions on static markup, which is also why
 * `useFittedClamp` is not asserted here: it measures a real layout box and
 * deliberately returns `undefined` on the server, so the server-rendered
 * markup carries the CSS clamp and the measured value replaces it on the
 * client. The CSS clamp classes ARE asserted, since they are what the
 * server renders and what mobile keeps.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const { LatestCoverage } = await import('../components/sections/LatestCoverage');
const { PlanAndWatchSection } = await import('../components/sections/PlanAndWatchSection');
const { FeaturedWithSidebar } = await import('../components/sections/FeaturedWithSidebar');

function article(id: string, slug: string, title: string, over: Partial<Article> = {}): Article {
  return {
    id,
    slug,
    title,
    deck: `${title} deck`,
    excerpt: `${title} excerpt`,
    content: [],
    category: 'NFR Plan & Watch',
    subcategory: 'NFR TV & Streaming',
    readTime: '6 min read',
    publishedAt: 'Dec 1, 2026',
    heroImage: '/assets/images/hero_bull_riding_1793166440262.jpg',
    heroImageSrcSet: '/assets/images/hero-sm.webp 640w, /assets/images/hero-md.webp 1024w',
    heroImageWidth: 1600,
    heroImageHeight: 900,
    imageCredit: 'Credit',
    author: { name: 'Reporter Name', role: 'Staff Writer' },
    ...over,
  } as unknown as Article;
}

const FIVE = [
  article('a1', 'featured-story', 'Featured Story'),
  article('a2', 'second-story', 'Second Story'),
  article('a3', 'third-story', 'Third Story'),
  article('a4', 'fourth-story', 'Fourth Story'),
  article('a5', 'fifth-story', 'Fifth Story'),
];

const render = (el: React.ReactElement) => renderToStaticMarkup(el);

const planWatch = (props: Record<string, unknown>) =>
  render(React.createElement(PlanAndWatchSection, props as never));

/* ── 1. Backward compatibility of the stored layout ─────────────────── */

describe('HOME-02.04 — grid stays the default (B1)', () => {
  it('a slot with NO layout property renders the four-across card grid', () => {
    const html = planWatch({ articles: FIVE });
    expect(html).toContain('lg:grid-cols-4');
    expect(html).not.toContain('lg:grid-cols-12');
  });

  it('an explicit "grid" renders exactly the same markup as no value at all', () => {
    expect(planWatch({ articles: FIVE, layout: 'grid' })).toBe(planWatch({ articles: FIVE }));
  });

  it('the grid layout keeps its honest empty state and its archive link', () => {
    const html = planWatch({ articles: [], emptyReason: 'allocated-elsewhere' });
    expect(html).toContain('already featured elsewhere on this page');
    expect(html).toContain('/plan-watch');
  });
});

/* ── 2. Featured + sidebar ──────────────────────────────────────────── */

describe('HOME-02.04 — featured + sidebar (B2, B3, B6)', () => {
  const html = planWatch({ articles: FIVE, layout: 'featured-sidebar' });

  it('renders one featured article and the remaining four beside it (B2)', () => {
    expect(html).toContain('lg:grid-cols-12');
    expect(html).toContain('lg:col-span-7');
    expect(html).toContain('lg:col-span-5');
    // Five articles in, a real canonical href and a headline for each one out.
    for (const a of FIVE) {
      expect(html).toContain(`href="/articles/${a.slug}"`);
      expect(html).toContain(a.title);
    }
  });

  it('EXCLUDES the featured article from the sidebar (B3)', () => {
    /**
     * The structural guarantee, asserted by counting. The featured card and a
     * sidebar card both link to the article, so a duplicate would show as two
     * links to the same slug — which is exactly what a `slice()` off by one
     * would produce.
     */
    const occurrences = (needle: string) => html.split(needle).length - 1;
    expect(occurrences('>Featured Story</h3>')).toBe(1);
    // And it is the FEATURED one (an <h3>), not a sidebar card (an <h4>).
    expect(occurrences('>Featured Story</h4>')).toBe(0);
    for (const a of FIVE.slice(1)) expect(occurrences(`>${a.title}</h4>`)).toBe(1);
  });

  it('renders a featured-only card with NO empty sidebar container when one article is eligible (B6)', () => {
    const one = planWatch({ articles: [FIVE[0]], layout: 'featured-sidebar' });
    expect(one).toContain('lg:col-span-7');
    // No sidebar column, so no empty container and no blank card.
    expect(one).not.toContain('lg:col-span-5');
    expect(one).toContain('Featured Story');
  });

  it('falls back to the grid branch, with its empty state, when nothing is eligible', () => {
    const none = planWatch({ articles: [], layout: 'featured-sidebar', emptyReason: 'no-eligible-content' });
    expect(none).not.toContain('lg:grid-cols-12');
    expect(none).toContain('have been published yet');
  });

  it('keeps the archive link in the featured layout too', () => {
    expect(html).toContain('More from NFR Plan');
    expect(html).toContain('/plan-watch');
  });
});

/* ── 3. The preserved details ───────────────────────────────────────── */

describe('HOME-02.03 — the tuned details survived the extraction', () => {
  const pw = planWatch({ articles: FIVE, layout: 'featured-sidebar' });
  const lc = render(React.createElement(LatestCoverage, { articles: FIVE } as never));

  for (const [name, html] of [['Plan & Watch', pw], ['Latest Coverage', lc]] as const) {
    describe(name, () => {
      it('SPEED-02: no role="link" anywhere, and the card is one real anchor', () => {
        expect(html).not.toContain('role="link"');
        expect(html).not.toContain('tabindex="0"');
        expect(html).toContain('<article');
        expect(html).toContain('href="/');
      });

      it('SPEED-02: no nested interactive elements inside a card link', () => {
        /**
         * A nested anchor or button inside the card's anchor is invalid HTML and
         * breaks keyboard navigation. Asserted by checking that no `<a` opens
         * before the previous one closes.
         */
        let depth = 0;
        let maxDepth = 0;
        for (const token of html.split(/(<a\b|<\/a>|<button\b|<\/button>)/)) {
          if (token === '<a' || token === '<button') { depth += 1; maxDepth = Math.max(maxDepth, depth); }
          else if (token === '</a>' || token === '</button>') depth -= 1;
        }
        // Latest Coverage legitimately renders standalone <button> filter tabs
        // OUTSIDE every card, so the depth must still never exceed one.
        expect(maxDepth).toBeLessThanOrEqual(1);
      });

      it('SPEED-01: the featured image advertises srcSet, sizes and its intrinsic size', () => {
        expect(html).toContain('srcSet="/assets/images/hero-sm.webp 640w');
        expect(html).toContain('sizes=');
        expect(html).toContain('width="1600"');
        expect(html).toContain('height="900"');
      });

      it('Stage 06-R: the featured photograph keeps a FIXED 16/9 box, so object-cover crops nothing', () => {
        expect(html).toContain('aspect-[16/9]');
        expect(html).not.toContain('lg:aspect-auto');
      });

      it('Stage 07 UI-01: the row stretches and the featured card distributes the height', () => {
        expect(html).toContain('lg:items-stretch');
        expect(html).toContain('lg:h-full');
        expect(html).toContain('lg:min-h-0');
        // The byline is pinned to the bottom edge, which is what closed the gap.
        expect(html).toContain('lg:mt-auto');
      });

      it('the CSS line clamp — what the server renders and mobile keeps — is intact', () => {
        expect(html).toContain('line-clamp-4');
        expect(html).toContain('lg:line-clamp-6');
      });

      it('responsive stacking: one column by default, twelve only from lg', () => {
        expect(html).toContain('grid-cols-1 lg:grid-cols-12');
        // The sidebar card itself reflows rather than staying a fixed shape.
        expect(html).toContain('flex-col sm:flex-row lg:flex-col');
      });

      it('the image credit is rendered', () => {
        expect(html).toContain('Credit');
      });
    });
  }

  it('Latest Coverage keeps its category tabs, its filtering control and its CTA', () => {
    expect(lc).toContain('NFR Plan &amp; Watch');
    expect(lc).toContain('>All<');
    expect(lc).toContain('View All Coverage');
    expect(lc).toContain('/coverage');
    expect(lc).toContain('id="latest-coverage"');
  });

  it('Latest Coverage keeps its article ORDER: first article featured, rest in order', () => {
    expect(lc.indexOf('Featured Story')).toBeLessThan(lc.indexOf('Second Story'));
    expect(lc.indexOf('Second Story')).toBeLessThan(lc.indexOf('Third Story'));
    expect(lc.indexOf('Third Story')).toBeLessThan(lc.indexOf('Fourth Story'));
  });

  it('Latest Coverage keeps its single-article note, which Plan & Watch deliberately omits', () => {
    const lcOne = render(React.createElement(LatestCoverage, { articles: [FIVE[0]] } as never));
    expect(lcOne).toContain('Showing single featured dispatch for All.');
    const pwOne = planWatch({ articles: [FIVE[0]], layout: 'featured-sidebar' });
    expect(pwOne).not.toContain('Showing single featured dispatch');
  });
});

/* ── 4. The shared component's own contract ─────────────────────────── */

describe('HOME-02.03 — FeaturedWithSidebar in isolation', () => {
  it('renders nothing at all without a featured article', () => {
    expect(render(React.createElement(FeaturedWithSidebar, { featured: null, related: [] } as never))).toBe('');
  });

  it('renders no sidebar column when there is nothing to put in it and no note', () => {
    const html = render(React.createElement(FeaturedWithSidebar, { featured: FIVE[0], related: [] } as never));
    expect(html).toContain('lg:col-span-7');
    expect(html).not.toContain('lg:col-span-5');
  });

  it('renders the sidebar column for a note even with no related articles', () => {
    const html = render(
      React.createElement(FeaturedWithSidebar, { featured: FIVE[0], related: [], emptyRelatedNote: 'Nothing else yet.' } as never),
    );
    expect(html).toContain('lg:col-span-5');
    expect(html).toContain('Nothing else yet.');
  });

  it('builds the featured lead from deck and excerpt, without repeating one in the other', () => {
    const same = article('x1', 'same', 'Same', { deck: 'One sentence.', excerpt: 'One sentence.' });
    const html = render(React.createElement(FeaturedWithSidebar, { featured: same, related: [] } as never));
    expect(html.split('One sentence.').length - 1).toBe(1);
  });

  it('includes a bounded body opening when the resolver supplied one', () => {
    const withBody = article('x2', 'body', 'Body', { content: ['An opening paragraph the resolver attached.'] } as Partial<Article>);
    const html = render(React.createElement(FeaturedWithSidebar, { featured: withBody, related: [] } as never));
    expect(html).toContain('An opening paragraph the resolver attached.');
  });

  it('falls back through the alt-text chain rather than using the headline first', () => {
    const withAlt = article('x3', 'alt', 'Headline', { heroImageAlt: 'A described photograph.' } as Partial<Article>);
    const html = render(React.createElement(FeaturedWithSidebar, { featured: withAlt, related: [] } as never));
    expect(html).toContain('alt="A described photograph."');
  });
});
