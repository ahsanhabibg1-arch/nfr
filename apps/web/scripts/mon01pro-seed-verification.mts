/**
 * MON-01-PRO — seed the ISOLATED test database with the banners the browser
 * verification screenshots.
 *
 * WHY THIS RUNS BEFORE THE BUILD, AND NOT INSIDE THE SPEC.
 *
 * The public layout is ISR (`revalidate = 300`) and the public pages are
 * prerendered by `next build`. A banner created from inside a Playwright spec
 * would therefore be invisible on a prerendered page for five minutes, and a
 * screenshot taken in that window would show the absence of the feature and
 * prove nothing. Seeding first means the build itself renders the banner, so
 * what the screenshot shows is the real production rendering path — the server
 * data layer, the responsive source resolution and the published body — and not
 * a client-side afterthought.
 *
 * SAFETY. Every write goes through `testDb()`, the same guard Vitest and the
 * browser suite use: it refuses any database that is not a local `*_test` /
 * `*_ci` one, so this cannot touch the development or production database. The
 * rows are deleted and recreated by `internalName`, so re-running is clean, and
 * `--clean` removes them again.
 */
import { testDb } from '../e2e/support';

const IMAGE = '/assets/images/las_vegas_rodeo_night_1793166441250.jpg';

/** The marker every row this script owns carries, so cleanup is exact. */
const PREFIX = 'MON-01-PRO verification —';

export const VERIFY_NAMES = {
  sitePromo: `${PREFIX} site promo (image background)`,
  midArticle: `${PREFIX} mid-article card`,
  editorFixture: `${PREFIX} editor fixture (draft)`,
} as const;

/**
 * A promotional banner body with media, a preset, two buttons and the
 * entire-banner link enabled — i.e. every MON-01-PRO axis at once, so one
 * screenshot can be checked against several requirements.
 *
 * Deliberately generic copy: §3 forbids hardcoded campaign dates, claims,
 * prices and offer text, and a verification fixture that shipped such text
 * would be the very thing the rule exists to prevent.
 */
function promoBody(over: Record<string, unknown> = {}) {
  return [{
    type: 'promoBanner',
    preset: 'broadcast',
    eyebrow: 'Example eyebrow',
    headline: 'Example promotional headline for layout verification',
    description: 'Example supporting sentence, long enough to show how the copy wraps beside the media.',
    highlights: ['Example point one', 'Example point two'],
    note: 'Example disclosure line.',
    size: 'large',
    surface: 'ink',
    accent: 'left',
    width: 'contained',
    media: {
      kind: 'image',
      url: IMAGE,
      alt: 'Example banner photograph',
      placement: 'background',
      fit: 'cover',
      focal: 'center',
      overlayColor: '#0F1115',
      overlayOpacity: 62,
      overlayDirection: 'to-right',
    },
    mobile: { layout: 'media-top', textScale: 'md', ctaFullWidth: true },
    ctas: [
      { label: 'Example primary action', href: 'https://example.com/primary/?ref=verification', style: 'primary', rel: 'sponsored', newTab: true },
      { label: 'Example secondary', href: '/rodeo-events/', style: 'outline-gold' },
    ],
    clickable: true,
    clickableCta: 0,
    ...over,
  }];
}

async function main(): Promise<void> {
  const clean = process.argv.includes('--clean');
  const db = testDb();
  try {
    const names = Object.values(VERIFY_NAMES);
    const removed = await db.globalBlock.deleteMany({ where: { internalName: { in: [...names] } } });
    if (removed.count) console.log(`[mon01pro-seed] removed ${removed.count} previous verification row(s)`);
    if (clean) {
      console.log('[mon01pro-seed] --clean: nothing seeded');
      return;
    }

    /* 1. A PUBLISHED banner below the navigation, on every public page. */
    await db.globalBlock.create({
      data: {
        internalName: VERIFY_NAMES.sitePromo,
        type: 'CTA',
        enabled: true,
        content: '',
        priority: 500,
        publishedBody: promoBody(),
        publishedPlacements: [{ placement: 'site-promo', mode: 'all', targets: [] }],
        placements: ['site-promo'],
        publishedAt: new Date(),
      },
    });

    /* 2. A PUBLISHED banner inside the article body, at its middle. */
    await db.globalBlock.create({
      data: {
        internalName: VERIFY_NAMES.midArticle,
        type: 'CTA',
        enabled: true,
        content: '',
        priority: 400,
        publishedBody: promoBody({ preset: 'ticket', size: 'standard', media: { kind: 'image', url: IMAGE, alt: 'Example banner photograph', placement: 'right', area: 'two-fifths', fit: 'cover', focal: 'center' } }),
        publishedPlacements: [{ placement: 'article-mid', mode: 'all', targets: [], insert: { at: 'middle' } }],
        placements: ['article-mid'],
        publishedAt: new Date(),
      },
    });

    /* 3. A DRAFT the editor screenshots open, so publishing nothing is needed. */
    await db.globalBlock.create({
      data: {
        internalName: VERIFY_NAMES.editorFixture,
        type: 'CTA',
        enabled: false,
        content: '',
        priority: 0,
        draftBody: promoBody({ preset: 'streaming' }),
        draftPlacements: [{ placement: 'homepage-bottom', mode: 'all', targets: [] }],
      },
    });

    console.log('[mon01pro-seed] seeded 3 verification banners');
  } finally {
    await db.$disconnect();
  }
}

await main();
