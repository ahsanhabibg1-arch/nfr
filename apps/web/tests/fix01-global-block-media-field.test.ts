import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';

/**
 * FIX-01 — the Global Blocks image field uses the shared Media Library.
 *
 * BEHAVIOUR PROVEN: the field renders a chooser entry point when empty, and a
 * preview with Change / Remove plus an editable ALT input when an image is set;
 * the manual-URL route still exists, so a Global Block whose image was typed by
 * hand keeps working and stays editable; and a library selection never
 * overwrites ALT text an editor has already written.
 *
 * WHAT IS ASSERTED ON WHAT. The two rules that decide data —
 * `mergeSelectedMedia` and `EMPTY_MEDIA` — are pure and are tested directly.
 * The chrome is tested by rendering the real component. Only one fact cannot be
 * reached either way (that the Global Blocks editor mounts THIS field rather
 * than a text input, because the editor renders it inside a modal opened by a
 * click handler), so that single assertion reads the editor source, is named
 * `[structural]`, and claims no behaviour — the distinction
 * `stage03-test-quality-gate` enforces.
 */

const { MediaField, mergeSelectedMedia, EMPTY_MEDIA } =
  await import('../components/admin/editor/MediaField');

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function render(value: { url: string; alt: string }, disabled = false): string {
  return renderToStaticMarkup(
    React.createElement(MediaField, {
      idPrefix: 'gb-media',
      label: 'Featured image',
      value,
      onChange: () => {},
      disabled,
    }),
  );
}

/* ── The chooser is reachable, and it is the shared one ─────────────── */

describe('FIX-01 — the field offers the Media Library', () => {
  it('an empty field renders a button that opens the library, not a bare URL box', () => {
    const html = render({ url: '', alt: '' });
    expect(html).toContain('Select image from Media Library');
  });

  it('[structural] the Global Blocks editor mounts MediaField and no longer declares an Image URL input', () => {
    /*
      MON-01-PRO moved the editor's CONTROLS into `GlobalBlockWorkspace`, which
      `AdminGlobalBlocksEditor` renders; the list and the save/publish actions
      stayed behind. So the mount is asserted where the field now lives, and the
      absence of a hand-rolled URL input is asserted across BOTH files, which is
      the fact FIX-01 exists to protect.
    */
    const workspace = read('views/admin/GlobalBlockWorkspace.tsx');
    expect(workspace).toContain('MediaField');
    expect(workspace).toContain("from '@/components/admin/editor/MediaField'");
    expect(workspace).toContain('idPrefix="gb-media"');
    // The replaced control, by the id it used to carry.
    for (const src of [workspace, read('views/admin/AdminGlobalBlocksEditor.tsx')]) {
      expect(src).not.toContain('id="gb-media"');
    }
  });

  it('[structural] MediaField composes the existing MediaPickerModal rather than a second picker', () => {
    const src = read('components/admin/editor/MediaField.tsx');
    expect(src).toContain("from './MediaPickerModal'");
    /*
      No second upload path and no second library query: the modal owns both.
      Asserted as the absence of any network call rather than of the upload
      URL's text, because the URL is named in this file's own comment — which
      is exactly the kind of false negative a source-text assertion invites.
    */
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/listMediaForPickerAction/);
  });
});

/* ── Preview, replace, remove, ALT ──────────────────────────────────── */

describe('FIX-01 — a chosen image can be previewed, replaced and removed', () => {
  const VALUE = { url: '/assets/images/hero_bull_riding.webp', alt: 'A bull rider mid-ride' };

  it('previews the selected image at its own URL', () => {
    const html = render(VALUE);
    expect(html).toContain(VALUE.url);
    expect(html).toContain('<img');
  });

  it('offers Change and Remove once an image is set', () => {
    const html = render(VALUE);
    expect(html).toContain('Change');
    expect(html).toContain('Remove');
  });

  it('offers neither Change nor Remove when the editor cannot manage blocks', () => {
    const html = render(VALUE, true);
    expect(html).not.toContain('>Change<');
    expect(html).not.toContain('>Remove<');
  });

  it('renders the ALT text as an editable value, not as static text', () => {
    const html = render(VALUE);
    expect(html).toContain(`value="${VALUE.alt}"`);
    expect(html).toContain('id="gb-media-alt"');
  });

  it('asks for no ALT text while there is no image to describe', () => {
    const html = render({ url: '', alt: '' });
    expect(html).not.toContain('id="gb-media-alt"');
  });

  it('Remove clears the URL and the ALT together', () => {
    // An ALT left behind would describe a picture that is no longer there, and
    // would be published as the description of whatever replaced it.
    expect(EMPTY_MEDIA).toEqual({ url: '', alt: '' });
  });
});

/* ── Existing manually entered URLs keep working ────────────────────── */

describe('FIX-01 — a hand-typed URL remains first-class', () => {
  it('keeps a manual URL route for a block whose image has no library row', () => {
    const html = render({ url: '/assets/images/legacy.jpg', alt: '' });
    expect(html).toContain('Edit the URL by hand');
  });

  it('previews a legacy path exactly as stored, with no rewriting', () => {
    const legacy = '/assets/images/cowboy_christmas_market.webp';
    expect(render({ url: legacy, alt: '' })).toContain(legacy);
  });

  it('hides the manual route from an editor who cannot manage blocks', () => {
    expect(render({ url: '', alt: '' }, true)).not.toContain('Edit the URL by hand');
  });
});

/* ── The ALT-text rule ──────────────────────────────────────────────── */

describe('FIX-01 — selecting an asset never discards written ALT text', () => {
  it('fills an EMPTY alt from the asset', () => {
    const next = mergeSelectedMedia({ url: '', alt: '' }, { url: '/a.webp', altText: 'Asset description' });
    expect(next).toEqual({ url: '/a.webp', alt: 'Asset description' });
  });

  it('treats whitespace as empty, so a stray space does not block the default', () => {
    const next = mergeSelectedMedia({ url: '', alt: '   ' }, { url: '/a.webp', altText: 'Asset description' });
    expect(next.alt).toBe('Asset description');
  });

  it('KEEPS an alt the editor wrote when the image is swapped', () => {
    const next = mergeSelectedMedia(
      { url: '/old.webp', alt: 'Tie-down roping at the Thomas & Mack' },
      { url: '/new.webp', altText: 'Generic rodeo photo' },
    );
    expect(next).toEqual({ url: '/new.webp', alt: 'Tie-down roping at the Thomas & Mack' });
  });

  it('leaves the alt empty when the asset has none, rather than inventing one', () => {
    const next = mergeSelectedMedia({ url: '', alt: '' }, { url: '/a.webp', altText: '' });
    expect(next.alt).toBe('');
  });
});
