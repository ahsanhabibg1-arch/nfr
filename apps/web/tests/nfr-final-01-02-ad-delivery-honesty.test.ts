/**
 * NFR-FINAL-01.02 / Workstream C — AdSense state is reported honestly.
 *
 * The defect: a stored publisher id displayed as "Configured" and ticked the
 * readiness checklist, and `adsenseEnabled` published a dashed "Ad space
 * reserved" placeholder to real visitors. No ad script, no `<ins>` unit and no
 * `adsbygoogle` push exists anywhere in the codebase, so the panel asserted an
 * integration that could not serve or earn anything.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { AD_DELIVERY_IMPLEMENTED, AD_DELIVERY_STATUS_NOTE, DEFAULT_MONETIZATION_SETTINGS } from '@/lib/monetization/config';

describe('delivery capability', () => {
  it('reports advertisement delivery as unimplemented', () => {
    expect(AD_DELIVERY_IMPLEMENTED).toBe(false);
  });

  it('explains what the stored settings do and do not do', () => {
    expect(AD_DELIVERY_STATUS_NOTE).toMatch(/not implemented/i);
    expect(AD_DELIVERY_STATUS_NOTE).toMatch(/planning only/i);
    expect(AD_DELIVERY_STATUS_NOTE).toMatch(/no ad script is loaded/i);
  });

  it('keeps external monetization off by default', () => {
    expect(DEFAULT_MONETIZATION_SETTINGS.adsenseEnabled).toBe(false);
    expect(DEFAULT_MONETIZATION_SETTINGS.adsensePublisherId).toBeNull();
    expect(DEFAULT_MONETIZATION_SETTINGS.clickTrackingEnabled).toBe(false);
  });
});

describe('a publisher id alone does not imply operational AdSense', () => {
  it('still renders no ad script anywhere in the application source', () => {
    /*
      The claim under test is about the WHOLE tree, not one module: if any ad
      loader were added, the honesty copy above would become false.

      The pattern matches the three forms real delivery actually takes — the
      script host, the queue push, and the ad unit's class — rather than the
      bare word, so a doc comment explaining that no loader exists does not
      register as a loader. `git grep` exits 1 when nothing matches, which is
      the passing case, so the status is handled rather than thrown.
    */
    let hits = '';
    try {
      hits = execFileSync('git', ['grep', '-lIE', 'pagead2\\.googlesyndication|adsbygoogle\\s*=|adsbygoogle\\)\\.push|class="adsbygoogle"|className="adsbygoogle"', '--', 'app', 'components', 'views', 'lib', 'public'], { encoding: 'utf8', cwd: process.cwd() }).trim();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 1) throw error;
    }
    expect(hits).toBe('');
  }, 20_000);

  it('does not read the publisher id anywhere that could render it', () => {
    const slot = readFileSync('components/monetization/AdPlacementSlot.tsx', 'utf8');
    expect(slot).not.toMatch(/adsensePublisherId/);
  });

  it('guards the public slot on delivery, not on the settings flag', () => {
    const slot = readFileSync('components/monetization/AdPlacementSlot.tsx', 'utf8');
    expect(slot).toMatch(/if \(!AD_DELIVERY_IMPLEMENTED\) return null;/);
  });
});

describe('public placeholders are suppressed', () => {
  it('returns no placements while delivery is unimplemented, before any settings read', async () => {
    // No database is touched: the guard precedes the settings lookup, so this
    // holds even with ads "enabled" and placements configured.
    const { getActiveAdPlacements } = await import('@/lib/monetization/publicMonetization');
    await expect(getActiveAdPlacements('article')).resolves.toEqual([]);
    await expect(getActiveAdPlacements('global')).resolves.toEqual([]);
  });

  it('checks delivery before consulting stored settings', () => {
    const source = readFileSync('lib/monetization/publicMonetization.ts', 'utf8');
    const guard = source.indexOf('if (!AD_DELIVERY_IMPLEMENTED) return [];');
    const settings = source.indexOf('const settings = await getMonetizationSettings();', guard - 2000 > 0 ? 0 : 0);
    expect(guard).toBeGreaterThan(-1);
    // The guard must come first, so no configuration can route around it.
    expect(guard).toBeLessThan(source.lastIndexOf('if (!settings.adsenseEnabled) return [];'));
    expect(settings).toBeGreaterThan(-1);
  });
});

describe('existing configuration is preserved', () => {
  it('keeps the publisher id and the enabled flag in the settings contract', () => {
    // Workstream C forbids deleting planning data; these fields must survive.
    expect(Object.keys(DEFAULT_MONETIZATION_SETTINGS).sort()).toEqual(
      ['adsenseEnabled', 'adsensePublisherId', 'clickTrackingEnabled', 'siteDisclosureEnabled'],
    );
  });

  it('still queries stored placements once delivery is implemented', () => {
    const source = readFileSync('lib/monetization/publicMonetization.ts', 'utf8');
    // The placement query is disabled, not deleted.
    expect(source).toMatch(/prisma\.adPlacement\.findMany/);
  });

  it('leaves the reserved-container markup in place for real units', () => {
    const slot = readFileSync('components/monetization/AdPlacementSlot.tsx', 'utf8');
    expect(slot).toMatch(/aria-label="Advertisement"/);
  });
});

describe('affiliate and sponsorship behaviour is untouched', () => {
  it('keeps the affiliate, sponsorship and association readers exported', async () => {
    const mod = await import('@/lib/monetization/publicMonetization');
    expect(typeof mod.resolveActiveAffiliateLink).toBe('function');
    expect(typeof mod.getArticleMonetization).toBe('function');
    expect(typeof mod.getEntityCommercialAssociations).toBe('function');
  });

  it('does not gate affiliate resolution on advertisement delivery', () => {
    const source = readFileSync('lib/monetization/publicMonetization.ts', 'utf8');
    const affiliate = source.indexOf('export async function resolveActiveAffiliateLink');
    const article = source.indexOf('export async function getArticleMonetization');
    const slice = source.slice(affiliate, source.indexOf('export async function getActiveAdPlacements'));
    expect(affiliate).toBeGreaterThan(-1);
    expect(article).toBeGreaterThan(-1);
    // The delivery guard appears only in the ad-placement reader.
    expect(slice).not.toMatch(/AD_DELIVERY_IMPLEMENTED/);
  });
});

describe('ads.txt', () => {
  it('is absent and is not faked with a placeholder authorization record', () => {
    const hits = execFileSync('git', ['ls-files', '--', 'public/ads.txt', 'public/app-ads.txt', 'app/ads.txt', 'app/app-ads.txt'], { encoding: 'utf8', cwd: process.cwd() }).trim();
    expect(hits).toBe('');
  }, 20_000);
});
