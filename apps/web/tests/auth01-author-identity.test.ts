import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import type { Actor } from '@/lib/cms/guard';
import {
  AUTHORS_DIRECTORY_PATH, DEFAULT_AUTHOR_PRESENTATION, MONOGRAM_RE, RESERVED_AUTHOR_SLUGS,
  authorProfilePath, authorVocabulary, isProfilePublic, isProfileSubstantive,
  resolveAuthorPresentation, resolveMonogram,
} from '@/lib/cms/authorProfile';
import { authorEntityId, authorEntityNode, authorProfileJsonLd, authorsDirectoryJsonLd, buildMetadata } from '@/lib/seo';
import { RESERVED_SUBCATEGORY_SLUGS, ROUTES } from '@/config/routes';
import { STATIC_PUBLIC_ROUTES } from '@/lib/seo/routeIndex';
import { AuthorIdentityCard } from '@/components/editorial/AuthorIdentityCard';
import type { Author } from '@/types';

/**
 * AUTH-01 — author identity, public profiles and author SEO.
 *
 * Split in two deliberately: everything that can be proved without a database
 * is proved without one, so the pure rules keep being checked on a machine with
 * no Postgres. The DB section then proves the things only a database can —
 * slug uniqueness, the three-state write, featured-article eligibility, the
 * redirect on a rename, and that none of it moves an article.
 */

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

/**
 * The file with its COMMENTS STRIPPED.
 *
 * Every "must not contain" assertion below reads through this, because the
 * files it checks document what they replaced — `AuthorBio.tsx` quotes the
 * fabricated biography it removed, and `authorCachePaths.ts` explains the
 * `revalidatePath('/', 'layout')` flush it exists to avoid. Asserting over the
 * raw text would fail on the explanation of the defect rather than on the
 * defect, and the only way to make such a test pass would be to delete the
 * comment that says why the code is the way it is.
 */
const code = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const author = (over: Partial<Author> = {}): Author => ({
  id: 'author-competition-desk',
  slug: 'competition-desk',
  name: 'NFRGuide Competition Desk',
  role: 'Competition Analysis Desk',
  entityType: 'ORGANIZATION',
  monogram: 'CD',
  ...over,
});

/* ════════════════════ A — identity vocabulary ════════════════════ */

describe('AUTH-01A — the monogram is resolved in exactly one place', () => {
  it('prefers the configured monogram', () => {
    expect(resolveMonogram({ name: 'NFRGuide Competition Desk', monogram: 'CD' })).toBe('CD');
    expect(resolveMonogram({ name: 'Anything', monogram: 'xy' })).toBe('XY');
  });

  /**
   * The six approved monograms must fall out of derivation too, so a future
   * author needs no manual value to look right. "NFRGuide" and the structural
   * desk words are dropped, because every desk shares them and they therefore
   * distinguish nothing — deriving from the raw words would give NC for
   * "NFRGuide Competition Desk".
   */
  it('derives the approved initials from the desk names when unset', () => {
    const cases: [string, string][] = [
      ['NFRGuide Competition Desk', 'C'],
      ['NFRGuide Entertainment Desk', 'E'],
      ['NFRGuide Events & Culture Desk', 'EC'],
      ['NFRGuide Rodeo Research Desk', 'RR'],
      ['NFRGuide Visitor Information Desk', 'V'],
      ['NFRGuide Editorial Team', 'E'],
    ];
    for (const [name, expected] of cases) {
      expect(resolveMonogram({ name }), name).toBe(expected);
    }
  });

  it('derives a person’s initials', () => {
    expect(resolveMonogram({ name: 'Clayton Vance' })).toBe('CV');
  });

  it('always returns something drawable, never an empty plate', () => {
    expect(resolveMonogram({ name: 'the' })).toBe('T');
    expect(resolveMonogram({ name: '  ' })).toBe('?');
    // A punctuation-only name must not be DRAWN as that punctuation.
    expect(resolveMonogram({ name: '—' })).toBe('?');
    expect(resolveMonogram({ name: '· — ·' })).toBe('?');
  });

  it('caps at the width a small circle can carry', () => {
    expect(resolveMonogram({ name: 'One Two Three Four' }).length).toBeLessThanOrEqual(2);
    expect(resolveMonogram({ name: 'x', monogram: 'ABCDEF' }).length).toBeLessThanOrEqual(3);
  });

  it('accepts only one to three letters as a configured monogram', () => {
    for (const ok of ['A', 'CD', 'ABC']) expect(MONOGRAM_RE.test(ok), ok).toBe(true);
    for (const bad of ['', 'ABCD', 'C1', 'C-D', 'C D']) expect(MONOGRAM_RE.test(bad), bad).toBe(false);
  });
});

describe('AUTH-01A — entity type drives the vocabulary, not a second setting', () => {
  it('labels a desk and a person differently', () => {
    expect(authorVocabulary('ORGANIZATION').cardEyebrow).toBe('ABOUT THE EDITORIAL DESK');
    expect(authorVocabulary('PERSON').cardEyebrow).toBe('ABOUT THE AUTHOR');
    expect(authorVocabulary('ORGANIZATION').aboutHeading).toBe('About the Editorial Desk');
    expect(authorVocabulary('PERSON').aboutHeading).toBe('About the Author');
  });
});

/* ════════════════════ eligibility ════════════════════ */

describe('AUTH-01D — only a PUBLISHED, unarchived profile is public', () => {
  it('accepts exactly one state', () => {
    expect(isProfilePublic({ profileStatus: 'PUBLISHED', archivedAt: null })).toBe(true);
    expect(isProfilePublic({ profileStatus: 'PUBLISHED', archivedAt: new Date() })).toBe(false);
    for (const s of ['DRAFT', 'IN_REVIEW', 'APPROVED', 'SCHEDULED', 'ARCHIVED']) {
      expect(isProfilePublic({ profileStatus: s, archivedAt: null }), s).toBe(false);
    }
  });
});

describe('AUTH-01F — a thin profile is not offered to the index', () => {
  const base = { bio: null, profileBody: null, credentials: null, editorialBeat: null, publishedArticleCount: 0 };

  it('needs published work AND some substance', () => {
    expect(isProfileSubstantive(base)).toBe(false);
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 3 })).toBe(false);
    expect(isProfileSubstantive({ ...base, bio: 'Real biography.' })).toBe(false);
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 3, bio: 'Real biography.' })).toBe(true);
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 1, credentials: 'Expertise.' })).toBe(true);
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 1, editorialBeat: 'Beat.' })).toBe(true);
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 1, profileBody: 'Long form.' })).toBe(true);
  });

  it('treats whitespace as absent', () => {
    expect(isProfileSubstantive({ ...base, publishedArticleCount: 2, bio: '   \n ' })).toBe(false);
  });
});

/* ════════════════════ presentation ════════════════════ */

describe('AUTH-01B Group 05 — presentation never throws on a public page', () => {
  it('falls back completely for junk', () => {
    for (const junk of [null, undefined, 42, 'nope', [], true]) {
      expect(resolveAuthorPresentation(junk)).toEqual(DEFAULT_AUTHOR_PRESENTATION);
    }
  });

  it('keeps the valid keys when one key is wrong', () => {
    const out = resolveAuthorPresentation({ profileLayout: 'feature', avatarShape: 'triangle', showExpertise: false });
    expect(out.profileLayout, 'a valid value survives its neighbour being invalid').toBe('feature');
    expect(out.showExpertise).toBe(false);
    expect(out.avatarShape, 'an invalid value falls back to the default').toBe('circle');
  });

  it('defaults to showing everything, so a new author looks finished', () => {
    const d = DEFAULT_AUTHOR_PRESENTATION;
    expect(d.showExpertise && d.showEditorialBeat && d.showFeaturedArticles && d.showEditorialCommitment).toBe(true);
  });
});

/* ════════════════════ routes ════════════════════ */

describe('AUTH-01D/E — the routes are registered everywhere they must be', () => {
  it('uses one trailing-slash path builder', () => {
    expect(authorProfilePath('competition-desk')).toBe('/authors/competition-desk/');
    expect(AUTHORS_DIRECTORY_PATH).toBe('/authors/');
    expect(ROUTES.AUTHORS).toBe('/authors/');
    expect(ROUTES.AUTHOR('editorial-team')).toBe('/authors/editorial-team/');
  });

  /**
   * `/authors/` is a depth-1 static route, so a subcategory slugged `authors`
   * would be matched by the static segment first and be permanently
   * unreachable. The repository's own guard for that is this reserved set.
   */
  it('reserves `authors` against the flat subcategory namespace', () => {
    expect(RESERVED_SUBCATEGORY_SLUGS.has('authors')).toBe(true);
  });

  it('is registered in the SEO route index as indexable', () => {
    const entry = STATIC_PUBLIC_ROUTES.find((r) => r.path === '/authors/');
    expect(entry).toBeTruthy();
    expect(entry!.status).toBe('indexable');
  });

  it('reserves the names that would collide INSIDE /authors/', () => {
    for (const s of ['page', 'index', 'api', 'admin']) expect(RESERVED_AUTHOR_SLUGS.has(s), s).toBe(true);
    // And does NOT borrow the subcategory reservations — /authors/search/ is fine.
    expect(RESERVED_AUTHOR_SLUGS.has('search')).toBe(true);
    expect(RESERVED_AUTHOR_SLUGS.has('venues')).toBe(false);
  });

  it('serves the six approved profile URLs', () => {
    const approved = [
      'competition-desk', 'editorial-team', 'entertainment-desk',
      'events-culture-desk', 'rodeo-research-desk', 'visitor-information-desk',
    ];
    for (const slug of approved) {
      expect(authorProfilePath(slug)).toBe(`/authors/${slug}/`);
    }
  });
});

/* ════════════════════ structured data ════════════════════ */

describe('AUTH-01F — the author entity node', () => {
  it('types a desk as Organization and a person as Person', () => {
    expect(authorEntityNode(author())['@type']).toBe('Organization');
    expect(authorEntityNode(author({ entityType: 'PERSON' }))['@type']).toBe('Person');
  });

  it('gives a person a jobTitle and a desk a description', () => {
    expect(authorEntityNode(author({ entityType: 'PERSON' })).jobTitle).toBe('Competition Analysis Desk');
    expect(authorEntityNode(author()).description).toBe('Competition Analysis Desk');
  });

  it('publishes a url only for a public profile', () => {
    expect(authorEntityNode(author()).url).toBeUndefined();
    expect(String(authorEntityNode(author({ profilePath: '/authors/competition-desk/' })).url))
      .toMatch(/\/authors\/competition-desk\/$/);
  });

  /**
   * §8 — "a consistent author entity identifier strategy that avoids
   * unnecessary identity changes when the display name changes".
   */
  it('keys the @id to the slug, so a rename does not re-identify the desk', () => {
    const before = authorEntityId(author({ profilePath: '/authors/competition-desk/' }));
    const after = authorEntityId(author({ name: 'Something Else Entirely', profilePath: '/authors/competition-desk/' }));
    expect(after).toBe(before);
    expect(before).toMatch(/\/authors\/competition-desk\/#identity$/);
  });

  it('uses a non-page identifier when there is no public profile', () => {
    const id = authorEntityId(author());
    expect(id).toMatch(/#author-competition-desk$/);
    expect(id, 'must not look like a profile URL that does not exist').not.toMatch(/\/authors\//);
  });

  it('fabricates no sameAs', () => {
    expect(authorEntityNode(author()).sameAs).toBeUndefined();
    expect(authorEntityNode(author({ sameAs: [] })).sameAs).toBeUndefined();
    expect(authorEntityNode(author({ sameAs: ['  '] })).sameAs).toBeUndefined();
    expect(authorEntityNode(author({ sameAs: ['https://example.org/x'] })).sameAs).toEqual(['https://example.org/x']);
  });
});

describe('AUTH-01F — ProfilePage and CollectionPage', () => {
  it('emits nothing for a profile that is not public', () => {
    expect(authorProfileJsonLd({ author: author() })).toBeNull();
  });

  it('shares the article markup’s @id, so both describe ONE entity', () => {
    const a = author({ profilePath: '/authors/competition-desk/' });
    const profile = authorProfileJsonLd({ author: a })!;
    expect((profile.mainEntity as Record<string, unknown>)['@id']).toBe(authorEntityNode(a)['@id']);
  });

  it('describes only what the page shows', () => {
    const a = author({ profilePath: '/authors/competition-desk/' });
    const bare = authorProfileJsonLd({ author: a })!;
    expect(bare.description, 'no description is invented').toBeUndefined();
    expect((bare.mainEntity as Record<string, unknown>).image, 'no image is invented').toBeUndefined();

    const full = authorProfileJsonLd({ author: { ...a, avatar: '/api/media/x' }, description: 'Shown on the page.' })!;
    expect(full.description).toBe('Shown on the page.');
    expect(String((full.mainEntity as Record<string, unknown>).image)).toMatch(/^https?:\/\//);
  });

  it('counts only what the archive lists', () => {
    const ld = authorProfileJsonLd({
      author: author({ profilePath: '/authors/competition-desk/' }),
      publishedArticleCount: 7,
    })!;
    expect((ld.interactionStatistic as Record<string, unknown>).userInteractionCount).toBe(7);
  });

  it('lists the directory as a CollectionPage of identified entities', () => {
    const ld = authorsDirectoryJsonLd({
      authors: [author({ profilePath: '/authors/competition-desk/' })],
      name: 'Desks',
      description: 'The desks.',
      path: AUTHORS_DIRECTORY_PATH,
    });
    expect(ld['@type']).toBe('CollectionPage');
    const list = ld.mainEntity as { numberOfItems: number; itemListElement: { item: Record<string, unknown> }[] };
    expect(list.numberOfItems).toBe(1);
    expect(list.itemListElement[0].item['@id']).toMatch(/#identity$/);
  });
});

/* ════════════════════ metadata ════════════════════ */

describe('AUTH-01F — Open Graph overrides fall back rather than blank out', () => {
  const base = { title: 'T', description: 'D', path: '/authors/x/' };

  it('leaves every existing caller byte-identical', () => {
    const m = buildMetadata(base);
    expect(m.openGraph!.title).toBe('T — NFRGuide');
    expect(m.openGraph!.description).toBe('D');
  });

  it('uses the override when given, without appending the brand twice', () => {
    const m = buildMetadata({ ...base, ogTitle: 'Social title', ogDescription: 'Social description' });
    expect(m.openGraph!.title).toBe('Social title');
    expect(m.openGraph!.description).toBe('Social description');
    // The search title is untouched by the social override.
    expect((m.title as { absolute: string }).absolute).toBe('T — NFRGuide');
  });

  it('treats whitespace as absent', () => {
    const m = buildMetadata({ ...base, ogTitle: '   ' });
    expect(m.openGraph!.title).toBe('T — NFRGuide');
  });
});

/* ════════════════════ the shared components ════════════════════ */

describe('AUTH-01C — one avatar, no per-author mapping, no light-only colour', () => {
  it('the byline and the card both delegate to AuthorAvatar', () => {
    for (const f of ['components/editorial/AuthorByline.tsx', 'components/editorial/AuthorBio.tsx', 'components/editorial/AuthorProfileHeader.tsx']) {
      expect(read(f), `${f} must use the shared avatar`).toContain('AuthorAvatar');
      expect(code(f), `${f} must not re-derive initials`).not.toMatch(/name\.charAt\(0\)/);
    }
  });

  it('no component maps a specific author to a monogram', () => {
    for (const slug of ['competition-desk', 'editorial-team', 'entertainment-desk', 'events-culture-desk', 'rodeo-research-desk', 'visitor-information-desk']) {
      for (const f of ['components/editorial/AuthorAvatar.tsx', 'components/editorial/AuthorByline.tsx', 'components/editorial/AuthorBio.tsx']) {
        expect(code(f), `${f} must not hardcode ${slug}`).not.toContain(slug);
      }
    }
  });

  /**
   * §5 — "no hardcoded light-only colors". The brand plate is the one exception
   * and marks itself with `data-nfr-fixed-surface`, which is the attribute the
   * global dark-theme compatibility layer excludes.
   */
  it('the card and the byline use semantic theme tokens', () => {
    for (const f of ['components/editorial/AuthorByline.tsx', 'components/editorial/AuthorBio.tsx']) {
      const src = code(f);
      expect(src, `${f} must not paint a light-only surface`).not.toMatch(/bg-\[#FFFFFF\]|bg-white/);
      expect(src, `${f} must not use the stone text ramp`).not.toMatch(/text-stone-\d00/);
      expect(src).toMatch(/text-content|border-line|bg-surface/);
    }
  });

  it('the avatar reserves its box, so nothing shifts when an image loads', () => {
    const src = read('components/editorial/AuthorAvatar.tsx');
    expect(src).toMatch(/width=\{s\.px\}/);
    expect(src).toMatch(/height=\{s\.px\}/);
  });

  /**
   * §2 — "do not introduce fictional journalists or unsupported editorial
   * authority claims". The old card printed a generated biography for any
   * author that had none.
   */
  it('the card invents no biography for an author who has none', () => {
    const src = code('components/editorial/AuthorBio.tsx');
    expect(src).not.toContain('Veteran rodeo journalist');
    expect(src, 'a missing bio must render nothing, not a fallback sentence')
      .not.toMatch(/author\.bio\s*\|\|\s*['"]/);
  });

  /** §4 Group 05 — the policy links are mandatory and outside the flag. */
  it('the policy links cannot be switched off', () => {
    const src = read('components/editorial/AuthorBio.tsx');
    const footer = src.slice(src.indexOf('showCommitment &&'));
    expect(footer).toContain('/editorial-policy/');
    expect(footer).toContain('/corrections/');
    // They are siblings of the gated block, not children of it.
    expect(src).toMatch(/\{showCommitment && \(\s*<p/);
  });
});

/**
 * AUTH-01E — the document outline, pinned after a MEASURED skip.
 *
 * Browser-measured on a production build: the directory read
 * `H1 H3 H3 H3 H3 H3 H3` because the card hardcoded `<h3>` while sitting
 * directly under the page `<h1>`. The same class of fault
 * `tests/batchB.test.ts` guards for the footer and the author card.
 */
describe('AUTH-01E — headings do not skip a level', () => {
  it('the card takes its level from the caller, not from a constant', () => {
    const src = read('components/editorial/AuthorIdentityCard.tsx');
    expect(src).toContain('headingLevel?: 2 | 3');
    expect(src, 'the level must not be hardcoded in the markup')
      .not.toMatch(/<h3 className="text-base font-serif/);
  });

  /**
   * RENDERED, not read. `tests/stage03-test-quality-gate.test.ts` refuses a
   * behavioural claim proved by source text, and it is right to: a test that
   * greps for `headingLevel={2}` keeps passing if the prop stops being honoured.
   * This renders the real component and reads the real tag.
   */
  it('the card renders the heading level it is given', () => {
    const a: Author = author({ profilePath: '/authors/competition-desk/' });
    const atTwo = renderToStaticMarkup(
      React.createElement(AuthorIdentityCard, { author: a, publishedArticleCount: 3, headingLevel: 2 }),
    );
    expect(atTwo).toMatch(/<h2[\s>]/);
    expect(atTwo).not.toMatch(/<h3[\s>]/);

    const atThree = renderToStaticMarkup(
      React.createElement(AuthorIdentityCard, { author: a, publishedArticleCount: 3, headingLevel: 3 }),
    );
    expect(atThree).toMatch(/<h3[\s>]/);
    expect(atThree).not.toMatch(/<h2[\s>]/);

    // The default is the nested level, which is what the profile page relies on.
    const byDefault = renderToStaticMarkup(
      React.createElement(AuthorIdentityCard, { author: a, publishedArticleCount: 3 }),
    );
    expect(byDefault).toMatch(/<h3[\s>]/);
  });

  it('[structural] the directory asks for H2, so its cards sit under the page H1', () => {
    expect(read('app/(public)/authors/page.tsx')).toContain('headingLevel={2}');
  });

  it('the profile keeps related desks at H3, under their H2 section', () => {
    const src = read('app/(public)/authors/[slug]/page.tsx');
    const related = src.slice(src.indexOf('author-related'));
    expect(related, 'the default is 3, so no prop is needed here')
      .not.toContain('headingLevel');
  });

  /** §6 — "exactly one appropriate H1", and it is the author's name. */
  it('the profile page has one H1 and it is the identity header', () => {
    // Through `code`, and OPENING tags only. Two traps, both hit while writing
    // this: `/<h1/` also matches the closing `</h1>`, counting one element as
    // two; and the component's own doc comment says "<h1>", so the raw text
    // matches even where the markup does not.
    const header = code('components/editorial/AuthorProfileHeader.tsx');
    expect((header.match(/<h1[\s>]/g) ?? []).length).toBe(1);
    expect(code('app/(public)/authors/[slug]/page.tsx'), 'the page must not add a second H1')
      .not.toMatch(/<h1[\s>]/);
  });
});

describe('AUTH-01B — the workspace layout rules', () => {
  const src = () => read('views/admin/AuthorWorkspace.tsx');

  it('has the seven approved groups and no duplicated control', () => {
    const s = src();
    for (const key of ['identity', 'profile', 'media', 'coverage', 'presentation', 'seo', 'publishing']) {
      expect(s, `group ${key}`).toContain(`'${key}'`);
    }
    // Each panel is rendered exactly once — a field in two groups would be two
    // inputs writing one key.
    for (const panel of ['IdentityPanel', 'ProfilePanel', 'MediaPanel', 'CoveragePanel', 'PresentationPanel', 'SeoPanel', 'PublishingPanel']) {
      // Whitespace-tolerant: a panel with many props is written across several
      // lines, so `<CoveragePanel` is followed by a newline rather than a space.
      const uses = (s.match(new RegExp(`<${panel}[\\s/>]`, 'g')) ?? []).length;
      expect(uses, `${panel} must be rendered exactly once`).toBe(1);
    }
  });

  /**
   * §4 — "the editor must be fully usable at 1366×768" and "preview content
   * cannot dictate the width of the settings panel". The preview track only
   * exists at 2xl (1536px); below that it sits under the settings panel.
   *
   * FIX-01 moved the shell into `AdminModal`, so the grid now lives on that
   * dialog's `bodyClassName` rather than on a bare div. The rule is unchanged
   * and so is this assertion's subject.
   */
  it('keeps the preview out of the settings column below 2xl', () => {
    const s = src();
    expect(s).toMatch(/2xl:grid-cols-\[13rem_minmax\(0,1fr\)_30rem\]/);
    expect(s).toMatch(/2xl:hidden/);
    expect(s).toMatch(/hidden[^"]*2xl:block/);
    expect(s, 'the settings column must be allowed to shrink').toContain('min-w-0');
  });

  it('has independent scroll areas and a sticky action bar', () => {
    const s = src();
    expect((s.match(/overflow-y-auto/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // FIX-01 — the sticky bar is now `AdminModal`'s footer, which is outside
    // every scroll area by construction.
    expect(s).toContain('footerActions=');
  });

  it('protects unsaved changes by value comparison, not a flag', () => {
    const s = src();
    expect(s).toContain('JSON.stringify(form) !== JSON.stringify(initial)');
    expect(s).toMatch(/window\.confirm\(/);
  });

  /** §4 — validation badges must come from the same functions the service uses. */
  it('validates with the shared functions rather than a second copy of the rules', () => {
    const s = src();
    for (const fn of ['slugShapeError', 'RESERVED_AUTHOR_SLUGS', 'MONOGRAM_RE', 'normalizeSlug']) {
      expect(s, `must reuse ${fn}`).toContain(fn);
    }
  });

  it('never disables Save on client-side validity', () => {
    const s = src();
    // Disabled only by permission or an in-flight save — never by `issueCount`.
    expect(s).not.toMatch(/disabled=\{[^}]*issueCount/);
  });

  it('previews through the real public components', () => {
    const s = src();
    for (const c of ['AuthorByline', 'AuthorBio', 'AuthorProfileHeader', 'AuthorIdentityCard']) {
      expect(s, `preview must render the real ${c}`).toContain(`<${c}`);
    }
    expect(s, 'both themes').toContain('data-nfr-theme={theme}');
    expect(s, 'device widths').toMatch(/desktop: 980|mobile: 390/);
  });
});

describe('AUTH-01G — invalidation is scoped, not site-wide', () => {
  it('the author paths do not include the root layout flush', () => {
    // The module COLLECTS paths; it must not call the invalidator itself, and it
    // must never hand back the root layout, which is the site-wide flush.
    expect(code('lib/cms/authorCachePaths.ts')).not.toMatch(/revalidatePath/);
    expect(read('lib/cms/authorCachePaths.ts')).toContain('AUTHORS_DIRECTORY_PATH');
    expect(read('lib/cms/authorCachePaths.ts')).toContain('/sitemap.xml');
    expect(code('lib/cms/authorCachePaths.ts')).not.toMatch(/'layout'\s*\)/);
  });

  it('the author actions use the scoped helper instead of rev()', () => {
    const s = code('app/admin/taxonomy-actions.ts');
    const authorBlock = s.slice(s.indexOf('createAuthorAction'));
    expect(authorBlock, 'an author save must not flush the whole site').not.toMatch(/\brev\(\)/);
    expect(authorBlock).toContain('revAuthor(');
  });

  it('invalidates the article pages that carry the byline, not the route pattern', () => {
    expect(code('lib/cms/authorCachePaths.ts'), 'a route pattern would fan out to every article on the site')
      .not.toContain('/articles/[slug]');
    expect(read('lib/cms/authorCachePaths.ts')).toContain('`/articles/${a.slug}/`');
  });
});

/* ════════════════════ DB-backed ════════════════════ */

const prisma = new PrismaClient();
const RID = `auth01-${Date.now()}`;
let hasDb = true;
let actor: Actor = { id: '', roles: ['super_admin'] };
const createdAuthors: string[] = [];
const createdArticles: string[] = [];
let categoryId = '';

beforeAll(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { hasDb = false; return; }
  const user = await prisma.user.create({
    data: { email: `${RID}@example.com`, name: 'AUTH-01 fixture', status: 'ACTIVE' },
    select: { id: true },
  });
  actor = { id: user.id, roles: ['super_admin'] };
  const cat = await prisma.category.findFirst({ select: { id: true } });
  categoryId = cat?.id ?? '';
});

afterAll(async () => {
  if (hasDb) {
    await prisma.authorFeaturedArticle.deleteMany({ where: { authorId: { in: createdAuthors } } });
    await prisma.articleBlock.deleteMany({ where: { articleId: { in: createdArticles } } });
    await prisma.article.deleteMany({ where: { id: { in: createdArticles } } });
    await prisma.articleRedirect.deleteMany({ where: { sourcePath: { contains: RID } } });
    await prisma.entitySeo.deleteMany({ where: { entityType: 'AUTHOR', entityId: { in: createdAuthors } } });
    await prisma.author.deleteMany({ where: { id: { in: createdAuthors } } });
    if (actor.id) {
      await prisma.auditLog.deleteMany({ where: { actorId: actor.id } });
      await prisma.user.deleteMany({ where: { id: actor.id } });
    }
  }
  await prisma.$disconnect();
});

describe('AUTH-01B (db) — the write path', () => {
  it('generates a slug on create and refuses a duplicate', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');

    const a = await tax.createAuthor(actor, { name: `${RID} Alpha Desk`, role: 'Desk' });
    createdAuthors.push(a.id);
    const row = (await tax.getAuthor(a.id))!;
    expect(row.slug).toBe(`${RID}-alpha-desk`.toLowerCase());
    expect(row.entityType, 'a desk by default').toBe('ORGANIZATION');
    expect(row.profileStatus, 'never public until somebody says so').toBe('DRAFT');
    expect(row.profilePath).toBeNull();

    await expect(
      tax.createAuthor(actor, { name: `${RID} Beta Desk`, role: 'Desk', slug: row.slug }),
    ).rejects.toThrow(/already used by another author/i);
  });

  it('refuses a slug reserved inside /authors/', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    await expect(
      tax.createAuthor(actor, { name: `${RID} Page`, role: 'Desk', slug: 'page' }),
    ).rejects.toThrow(/reserved inside \/authors\//i);
  });

  /** §3 — a rename must never move the public URL. */
  it('a rename that sends no slug leaves the slug alone', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const a = await tax.createAuthor(actor, { name: `${RID} Gamma Desk`, role: 'Desk' });
    createdAuthors.push(a.id);
    const before = (await tax.getAuthor(a.id))!.slug;

    const r = await tax.updateAuthor(actor, a.id, { name: `${RID} Totally Renamed Desk`, role: 'Senior Desk' });
    expect(r.slug).toBe(before);
    expect(r.redirectWritten).toBe(false);
    expect((await tax.getAuthor(a.id))!.name).toBe(`${RID} Totally Renamed Desk`);
  });

  it('keeps the three-state rule for every new text field', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const a = await tax.createAuthor(actor, {
      name: `${RID} Delta Desk`, role: 'Desk',
      profileIntro: 'An intro.', profileBody: 'A long body.', avatarAlt: 'Alt text.',
    });
    createdAuthors.push(a.id);

    // Absent ⇒ untouched.
    await tax.updateAuthor(actor, a.id, { name: `${RID} Delta Desk`, role: 'Desk' });
    let row = (await tax.getAuthor(a.id))!;
    expect(row.profileIntro).toBe('An intro.');
    expect(row.profileBody).toBe('A long body.');

    // Empty ⇒ cleared. Whitespace is also empty.
    await tax.updateAuthor(actor, a.id, { name: `${RID} Delta Desk`, role: 'Desk', profileIntro: '', profileBody: '  \n ' });
    row = (await tax.getAuthor(a.id))!;
    expect(row.profileIntro).toBeNull();
    expect(row.profileBody).toBeNull();
  });

  it('stores a monogram upper-cased and refuses a bad one', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const a = await tax.createAuthor(actor, { name: `${RID} Epsilon Desk`, role: 'Desk', monogram: 'ep' });
    createdAuthors.push(a.id);
    expect((await tax.getAuthor(a.id))!.monogram).toBe('EP');
    await expect(
      tax.updateAuthor(actor, a.id, { name: `${RID} Epsilon Desk`, role: 'Desk', monogram: 'ABCD' }),
    ).rejects.toThrow();
  });

  it('refuses an external profile URL that is not one', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const a = await tax.createAuthor(actor, { name: `${RID} Zeta Desk`, role: 'Desk' });
    createdAuthors.push(a.id);
    await expect(
      tax.updateAuthor(actor, a.id, { name: `${RID} Zeta Desk`, role: 'Desk', sameAs: ['javascript:alert(1)'] }),
    ).rejects.toThrow();
    await tax.updateAuthor(actor, a.id, { name: `${RID} Zeta Desk`, role: 'Desk', sameAs: ['https://example.org/desk'] });
    expect((await tax.getAuthor(a.id))!.sameAs).toEqual(['https://example.org/desk']);
  });

  /**
   * §8 — a slug change writes a 308 only when the OLD path was really public.
   * Writing one for a never-published profile would be fabricating a historical
   * URL, which §8 forbids by name.
   */
  it('writes a permanent redirect only for a slug that was public', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');

    const draft = await tax.createAuthor(actor, { name: `${RID} Eta Desk`, role: 'Desk' });
    createdAuthors.push(draft.id);
    const moved = await tax.updateAuthor(actor, draft.id, { name: `${RID} Eta Desk`, role: 'Desk', slug: `${RID}-eta-moved` });
    expect(moved.redirectWritten, 'a draft profile has no old URL to preserve').toBe(false);

    const live = await tax.createAuthor(actor, { name: `${RID} Theta Desk`, role: 'Desk', profileStatus: 'PUBLISHED' });
    createdAuthors.push(live.id);
    const liveRow = (await tax.getAuthor(live.id))!;
    expect(liveRow.profilePath).toBe(`/authors/${liveRow.slug}/`);

    const r = await tax.updateAuthor(actor, live.id, { name: `${RID} Theta Desk`, role: 'Desk', slug: `${RID}-theta-moved` });
    expect(r.redirectWritten).toBe(true);
    const redirect = await prisma.articleRedirect.findUnique({ where: { sourcePath: `/authors/${liveRow.slug}/` } });
    expect(redirect).toBeTruthy();
    expect(redirect!.targetPath).toBe(`/authors/${RID}-theta-moved/`);
    expect(redirect!.statusCode).toBe(308);
  });

  it('refuses a featured article that is not this author’s published work', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const a = await tax.createAuthor(actor, { name: `${RID} Iota Desk`, role: 'Desk' });
    createdAuthors.push(a.id);
    const other = await tax.createAuthor(actor, { name: `${RID} Kappa Desk`, role: 'Desk' });
    createdAuthors.push(other.id);

    const art = await prisma.article.create({
      data: {
        slug: `${RID}-other-article`, title: 'Someone else’s article',
        excerpt: 'An excerpt.', articleType: 'General Information',
        workflowStatus: 'PUBLISHED', publishedAt: new Date(),
        authorId: other.id, categoryId,
      },
      select: { id: true },
    });
    createdArticles.push(art.id);

    await expect(
      tax.updateAuthor(actor, a.id, { name: `${RID} Iota Desk`, role: 'Desk', featuredArticleIds: [art.id] }),
    ).rejects.toThrow(/published articles assigned to this author/i);

    // And it IS accepted for the author it belongs to, in the given order.
    await tax.updateAuthor(actor, other.id, { name: `${RID} Kappa Desk`, role: 'Desk', featuredArticleIds: [art.id] });
    expect((await tax.getAuthor(other.id))!.featuredArticleIds).toEqual([art.id]);
  });
});

describe('AUTH-01D (db) — the public read path', () => {
  it('shows a profile only when it is published, and never a draft', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Lambda Desk`, role: 'Desk' });
    createdAuthors.push(a.id);
    const slug = (await tax.getAuthor(a.id))!.slug;

    expect(await content.getPublicAuthorBySlug(slug), 'a draft profile is not public').toBeNull();

    /*
      FIX-01 — publishing is its own operation now. `updateAuthor` saves the
      draft and deliberately ignores `profileStatus`, so a test that published
      by passing that field was testing a behaviour that has been removed on
      purpose (§3: a save must never change what the public sees).
    */
    await tax.publishAuthorProfile(actor, a.id);
    const live = await content.getPublicAuthorBySlug(slug);
    expect(live).toBeTruthy();
    expect(live!.profilePath).toBe(`/authors/${slug}/`);

    // Archiving withdraws the PAGE.
    await tax.setAuthorArchived(actor, a.id, true);
    expect(await content.getPublicAuthorBySlug(slug)).toBeNull();

    /**
     * …but the BYLINE IDENTITY survives it, which is the §4 Group 07 rule that
     * hiding a profile must not strip an article's author.
     */
    const identity = await content.getAuthorIdentityById(a.id);
    expect(identity, 'the author record is still there').toBeTruthy();
    expect(identity!.name).toBe(`${RID} Lambda Desk`);
    expect(identity!.profilePath, 'it simply stops linking').toBeNull();
  });

  it('paginates deterministically and clamps a page out of range', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Mu Desk`, role: 'Desk', profileStatus: 'PUBLISHED' });
    createdAuthors.push(a.id);

    // Three articles published in the SAME second — the case a `publishedAt`-only
    // sort cannot order totally, and therefore the case that duplicates rows
    // across pages.
    const at = new Date('2026-12-05T00:00:00.000Z');
    for (let i = 0; i < 3; i += 1) {
      const art = await prisma.article.create({
        data: {
          slug: `${RID}-mu-${i}`, title: `Mu article ${i}`, excerpt: 'An excerpt.',
          articleType: 'General Information', workflowStatus: 'PUBLISHED',
          publishedAt: at, authorId: a.id, categoryId,
        },
        select: { id: true },
      });
      createdArticles.push(art.id);
    }

    const all = await content.getAuthorArchive(a.id, { page: 1 });
    expect(all.total).toBe(3);
    const again = await content.getAuthorArchive(a.id, { page: 1 });
    expect(again.articles.map((x) => x.id), 'the order must be stable across requests')
      .toEqual(all.articles.map((x) => x.id));

    const clamped = await content.getAuthorArchive(a.id, { page: 9999 });
    expect(clamped.page, 'an out-of-range page serves the last one').toBe(clamped.pageCount);
    const nonsense = await content.getAuthorArchive(a.id, { page: Number.NaN });
    expect(nonsense.page).toBe(1);
  });

  it('derives coverage from published work only', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Nu Desk`, role: 'Desk', profileStatus: 'PUBLISHED' });
    createdAuthors.push(a.id);

    const draft = await prisma.article.create({
      data: {
        slug: `${RID}-nu-draft`, title: 'A draft', excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'DRAFT',
        authorId: a.id, categoryId,
      },
      select: { id: true },
    });
    createdArticles.push(draft.id);

    const coverage = await content.getAuthorCoverage(a.id);
    expect(coverage.categories, 'a draft claims no coverage').toEqual([]);

    const published = await prisma.article.create({
      data: {
        slug: `${RID}-nu-live`, title: 'Published', excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'PUBLISHED',
        publishedAt: new Date(), authorId: a.id, categoryId,
      },
      select: { id: true },
    });
    createdArticles.push(published.id);

    const after = await content.getAuthorCoverage(a.id);
    expect(after.categories.length).toBe(1);
    expect(after.categories[0].count).toBe(1);
    expect(after.categories[0].path).toMatch(/^\/categories\/.+\/$/);
  });

  it('lists a published profile in the directory and never a draft', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const live = await tax.createAuthor(actor, { name: `${RID} Xi Desk`, role: 'Desk', profileStatus: 'PUBLISHED' });
    createdAuthors.push(live.id);
    // A create may still seed a published author; it writes the snapshot too.
    const draft = await tax.createAuthor(actor, { name: `${RID} Omicron Desk`, role: 'Desk' });
    createdAuthors.push(draft.id);

    const ids = (await content.listPublicAuthors()).map((x) => x.id);
    expect(ids).toContain(live.id);
    expect(ids).not.toContain(draft.id);

    const slugs = await content.getPublicAuthorSlugs();
    expect(slugs).toContain((await tax.getAuthor(live.id))!.slug);
  });
});

describe('AUTH-01A (db) — the six approved desks', () => {
  /**
   * The identity correction is the data update's job, not a migration's. This
   * asserts the OUTCOME on whichever database the suite is pointed at, and
   * skips when that database does not hold the six desks (an isolated test
   * database seeded with fixtures does not).
   */
  it('each approved slug, where present, is an ORGANIZATION with a monogram', async () => {
    if (!hasDb) return;
    const approved = [
      ['competition-desk', 'CD'], ['editorial-team', 'ET'], ['entertainment-desk', 'ED'],
      ['events-culture-desk', 'EC'], ['rodeo-research-desk', 'RR'], ['visitor-information-desk', 'VI'],
    ] as const;
    let found = 0;
    for (const [slug, monogram] of approved) {
      const row = await prisma.author.findUnique({
        where: { slug },
        select: { id: true, entityType: true, monogram: true },
      });
      if (!row) continue;
      found += 1;
      expect(row.entityType, slug).toBe('ORGANIZATION');
      expect(row.monogram, slug).toBe(monogram);
    }
    expect(found === 0 || found === 6, `expected none or all six approved desks, found ${found}`).toBe(true);
  });

  it('the data-update script never writes a name, a role or an article', () => {
    const src = read('scripts/auth01-author-identity.mts');
    // The only fields the transaction may assign.
    const assigned = [...src.matchAll(/data\.(\w+)\s*=/g)].map((m) => m[1]);
    expect(new Set(assigned)).toEqual(new Set(['slug', 'entityType', 'monogram', 'profileStatus', 'profilePublishedAt', 'archivedAt']));
    expect(src, 'it must never touch an article').not.toMatch(/\.article\.(update|create|delete|upsert)/);
    expect(src, 'and never delete an author').not.toMatch(/\.author\.(delete|create)/);
  });

  it('the script refuses a non-local database unless told explicitly', () => {
    const src = read('scripts/auth01-author-identity.mts');
    expect(src).toContain('--i-know-this-is-production');
    expect(src).toMatch(/if \(!isLocal\(url\) && !allowRemote\)/);
    // It reads ONE named env file rather than Next's dotenv chain, whose
    // `.env.development.local` points at the cloud database in this repository.
    expect(src, 'it resolves the connection string from ONE named env file')
      .toContain("--env-file");
    expect(src).toContain('resolveDatabaseUrl');
    // Never Next's dotenv chain, whose `.env.development.local` overrides
    // `.env` and points at the production cloud database in this repository.
    expect(src).not.toContain('loadEnvConfig');
  });
});

/**
 * AUTH-01D — the not-found status, and the structural property that produces it.
 *
 * MEASURED HISTORY, kept because it explains why the route is shaped this way.
 * The profile page used to read `searchParams` for its filters and pagination,
 * which marks a route dynamic. A dynamic route under this group's
 * `loading.tsx` streams, and this version of Next is explicit:
 *
 *   "Before streaming starts, Next.js returns a 404 status code. After
 *    streaming starts, the status code remains 200."
 *
 * So `/authors/<unknown>/` served the not-found UI under HTTP 200 — a soft 404
 * — while `/competitors/<unknown>/` returned a real 404 under the SAME
 * boundary, purely because it is prerendered.
 *
 * Release preparation moved the query-string surface to `./articles/`. The
 * profile is prerenderable again and an unknown slug now returns a real 404,
 * measured on a production build:
 *
 *     /authors/nonexistent-desk/   → 404
 *     /authors/<published>/        → 200
 *     /authors/<published-after-the-build>/ → 200   (dynamicParams)
 *
 * These tests pin the two structural facts that produce that, because either
 * one quietly coming back would restore the soft 404 without any test noticing.
 */
describe('AUTH-01D — the profile returns a real 404', () => {
  it('[structural] the profile page reads no searchParams', () => {
    const src = code('app/(public)/authors/[slug]/page.tsx');
    expect(src, 'reading searchParams would make the route dynamic, and dynamic routes stream')
      .not.toMatch(/searchParams/);
  });

  it('[structural] it is prerenderable, and still resolves a new author', () => {
    const src = code('app/(public)/authors/[slug]/page.tsx');
    expect(src).toContain('generateStaticParams');
    expect(src, 'a profile published after the build must not 404 until a rebuild')
      .toContain('export const dynamicParams = true');
  });

  it('[structural] the filtered and paginated views live on their own route', () => {
    const archive = code('app/(public)/authors/[slug]/articles/page.tsx');
    expect(archive).toContain('searchParams');
    // §7 — self-canonical per view, never collapsed onto page one.
    expect(archive).toContain('path: viewPath(slug, sp)');
    expect(archive).toMatch(/if \(page > 1\) q\.set\('page', String\(page\)\)/);
    /*
      Withheld from the index, links still crawlable.

      SEO-INT-02 restated this as a PAGE-TYPE DEFAULT (`typeDefaultIndex: false`
      with promotion unavailable) instead of an editorial thin-content noindex,
      because the two are not the same thing once owner preferences exist: an
      INDEX preference may lift a thin-content restriction, and must not be able
      to turn a paginated duplicate of the profile into an indexable URL. The
      emitted directive is unchanged — `noindex, follow`.
    */
    expect(archive).toContain('typeDefaultIndex: false');
    expect(archive).toContain('overridable: false');
    expect(archive).toContain('derivedNoindexKeepsFollow: true');
  });

  it('[structural] pagination is real anchors a crawler can follow', () => {
    const archive = code('app/(public)/authors/[slug]/articles/page.tsx');
    expect(archive).toMatch(/rel="prev"/);
    expect(archive).toMatch(/rel="next"/);
    expect(archive, 'a button is not a crawlable link')
      .not.toMatch(/<button[^>]*onClick=\{\(\) => set(Page|Query)/);
  });

  it('[structural] the profile still shows its first page of articles inline', () => {
    const src = code('app/(public)/authors/[slug]/page.tsx');
    expect(src).toContain('getAuthorArchive(author.id, { page: 1 })');
    expect(src).toContain('EditorialArticleGrid');
  });
});


describe('AUTH-01 — the migration is additive', () => {
  it('drops nothing, renames nothing and rewrites no row', () => {
    const sql = read('prisma/migrations/20261205120000_auth01_author_identity_profile/migration.sql');
    const statements = sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(statements).not.toMatch(/DROP\s+(COLUMN|TABLE)/i);
    expect(statements).not.toMatch(/RENAME/i);
    expect(statements).not.toMatch(/\bUPDATE\s+"/i);
    expect(statements).not.toMatch(/\bDELETE\s+FROM/i);
    // Every added column is nullable or carries a DEFAULT.
    for (const m of statements.matchAll(/ADD COLUMN\s+"(\w+)"\s+([^,;]+)/g)) {
      const [, column, rest] = m;
      const nullable = !/NOT NULL/i.test(rest);
      expect(nullable || /DEFAULT/i.test(rest), `${column} must be nullable or defaulted`).toBe(true);
    }
  });
});
