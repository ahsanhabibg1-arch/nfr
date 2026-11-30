import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { selectLogo, selectPrimaryLogo } from '../lib/cms/brandingShared';
import {
  DEFAULT_PREFERENCE, STORAGE_KEYS, THEME_ATTRIBUTE, THEME_BOOT_SCRIPT,
  isThemePreference, resolveTheme, scopeForPath,
} from '../lib/theme/themeShared';

const root = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

/* Distinct fixtures, so "the right one" is provable rather than coincidental.
   Nothing here touches the database or any uploaded asset. */
const LIGHT = '/api/media/fixtures/logo-for-light-surfaces.png';
const DARK = '/api/media/fixtures/logo-for-dark-surfaces.png';
const PRIMARY = '/api/media/fixtures/logo-primary.png';

describe('TH-01 — branding is chosen by SURFACE, not by active theme', () => {
  const full = { logoUrl: PRIMARY, logoLightUrl: LIGHT, logoDarkUrl: DARK };

  it('gives a light surface the light-background logo', () => {
    expect(selectLogo(full, 'light').logoUrl).toBe(LIGHT);
  });

  it('gives a dark surface the dark-background logo', () => {
    expect(selectLogo(full, 'dark').logoUrl).toBe(DARK);
  });

  it('falls back to the primary when the surface has no override', () => {
    expect(selectLogo({ logoUrl: PRIMARY, logoDarkUrl: DARK }, 'light').logoUrl).toBe(PRIMARY);
    expect(selectLogo({ logoUrl: PRIMARY, logoLightUrl: LIGHT }, 'dark').logoUrl).toBe(PRIMARY);
  });

  it('falls back to the wordmark when there is no usable logo at all', () => {
    expect(selectLogo({}, 'dark').usesFallback).toBe(true);
    expect(selectLogo({ logoUrl: 'https://evil.example/x.png' }, 'light').usesFallback).toBe(true);
  });

  /*
    THE WORKAROUND THIS REMOVES. The public masthead and footer are #0F1115 in
    both themes, but the layout asked for the 'light' surface, so a genuine
    light-surface logo would have been painted on near-black. The owner worked
    around it by putting one dark-compatible file in all three slots. With the
    surface stated correctly, three DISTINCT files resolve correctly.
  */
  it('serves the public chrome from the dark surface, in either theme', () => {
    const layout = read('app/(public)/layout.tsx');
    expect(layout).toContain("resolveBranding('dark')");
    expect(layout).not.toContain("resolveBranding('light')");

    const notFound = read('app/not-found.tsx');
    expect(notFound).toContain("resolveBranding('dark')");
    expect(notFound).not.toContain("resolveBranding('light')");
  });

  it('keeps the CMS chrome on the dark surface it actually has', () => {
    expect(read('app/admin/(dashboard)/layout.tsx')).toContain("resolveBranding('dark')");
    expect(read('app/admin/login/page.tsx')).toContain("resolveBranding('dark')");
  });

  it('keeps the publisher logo in structured data independent of any surface', () => {
    // `selectPrimaryLogo` ignores both overrides by construction.
    expect(selectPrimaryLogo(full)).toBe(PRIMARY);
    expect(selectPrimaryLogo({ logoLightUrl: LIGHT, logoDarkUrl: DARK })).toBeNull();
    expect(selectPrimaryLogo({ logoUrl: 'javascript:alert(1)' })).toBeNull();

    for (const f of ['views/ArticlePageBody.tsx', 'app/(public)/disciplines/[slug]/page.tsx']) {
      expect(read(f), `${f} must not pick a publisher logo by theme`).toContain('resolvePublisherLogo');
    }
  });
});

describe('TH-01 — theme preferences', () => {
  it('keeps the public site and the CMS on separate keys', () => {
    expect(STORAGE_KEYS.public).not.toBe(STORAGE_KEYS.admin);
  });

  it('routes a path to the scope that owns it', () => {
    expect(scopeForPath('/admin')).toBe('admin');
    expect(scopeForPath('/admin/website/')).toBe('admin');
    expect(scopeForPath('/')).toBe('public');
    expect(scopeForPath('/competition/')).toBe('public');
    // Not a prefix match on the word: a public page may legitimately be named this.
    expect(scopeForPath('/administration-of-rodeo/')).toBe('public');
    expect(scopeForPath(null)).toBe('public');
  });

  it('resolves system against the OS, and the explicit choices regardless of it', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('defaults to the appearance existing visitors already have', () => {
    // TH-01 §4: someone who never chose must not be switched on by an OS setting.
    expect(DEFAULT_PREFERENCE).toBe('light');
  });

  it('rejects anything that is not a preference', () => {
    for (const bad of ['', 'Dark', null, undefined, 0, {}]) expect(isThemePreference(bad)).toBe(false);
    for (const ok of ['light', 'dark', 'system']) expect(isThemePreference(ok)).toBe(true);
  });
});

describe('TH-01 — the boot script cannot flash or break the page', () => {
  it('reads the same keys and writes the same attribute as the provider', () => {
    expect(THEME_BOOT_SCRIPT).toContain(STORAGE_KEYS.public);
    expect(THEME_BOOT_SCRIPT).toContain(STORAGE_KEYS.admin);
    expect(THEME_BOOT_SCRIPT).toContain(THEME_ATTRIBUTE);
  });

  it('is swallowed whole if anything in it throws', () => {
    // Storage throws outright in some privacy modes; a theme is never worth a
    // blank page, so every access is guarded.
    expect(THEME_BOOT_SCRIPT).toMatch(/try\{/);
    expect(THEME_BOOT_SCRIPT).toMatch(/catch\(e\)\{\}/);
  });

  it('runs inline in <head>, before the first paint', () => {
    const layout = read('app/layout.tsx');
    expect(layout).toContain('THEME_BOOT_SCRIPT');
    // A deferred module would run after paint, which is the flash it exists to stop.
    expect(layout).toContain('dangerouslySetInnerHTML');
    // The attribute it sets differs from the server markup by design.
    expect(layout).toContain('suppressHydrationWarning');
  });
});

describe('TH-01 — the dark layer leaves fixed surfaces alone', () => {
  const css = read('app/globals.css');

  it('excludes every fixed-surface subtree from the remap', () => {
    const remaps = css.split('\n').filter((l) => l.includes("[data-nfr-theme='dark'] :where(."));
    expect(remaps.length, 'the compatibility layer must exist').toBeGreaterThan(5);
    for (const line of remaps) {
      expect(line, `unguarded remap: ${line.trim()}`).toContain('data-nfr-fixed-surface');
    }
  });

  it('marks the charcoal bands that must never invert', () => {
    for (const f of [
      'components/SiteHeader.tsx',
      'components/SiteFooter.tsx',
      'components/admin/AdminSidebar.tsx',
      'components/editorial/SectionLandingHero.tsx',
      'views/SubcategoryArchiveView.tsx',
    ]) {
      expect(read(f), `${f} is a fixed surface`).toContain('data-nfr-fixed-surface');
    }
  });

  it('respects reduced motion', () => {
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});
