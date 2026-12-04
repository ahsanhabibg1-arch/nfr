import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * MON-02 — the SERVER-SIDE contract for the two new property types.
 *
 * Same harness as `stage04-property-validation.test.ts`: the real `saveDraft`
 * service driven against a mocked Prisma client, so these assert the service's
 * actual accept/reject behaviour rather than its source text. A control that
 * the Page Builder offers and the server does not enforce is the defect class
 * this file exists to close.
 */

const { createMock, updateManyMock, findUniqueMock, warnMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  updateManyMock: vi.fn(),
  findUniqueMock: vi.fn(),
  warnMock: vi.fn(),
}));

vi.mock('../lib/db', () => ({
  prisma: {
    pageLayout: {
      create: createMock,
      updateMany: updateManyMock,
      upsert: vi.fn(),
      findUnique: findUniqueMock,
      findMany: vi.fn(),
    },
    auditLog: { create: vi.fn() },
    user: { findUnique: vi.fn().mockResolvedValue({ name: 'Tester' }) },
  },
}));

vi.mock('../lib/logger', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: warnMock, error: vi.fn() },
  report: vi.fn(),
  newCorrelationId: () => 't', correlationIdFrom: () => 't', redact: (x: unknown) => x, monitoringEnabled: () => false,
}));

const svc = await import('../lib/cms/pageLayoutService');
import type { SectionSlot } from '../lib/cms/sectionRegistry';

const ADMIN = { id: 'mon02-actor', roles: ['super_admin'] as never };
const AUTHOR = { id: 'mon02-author', roles: ['author'] as never };

const hero = (props: Record<string, unknown>): SectionSlot =>
  ({ id: 'hero-1', sectionType: 'editorial-hero', visible: true, order: 0, props } as SectionSlot);

beforeEach(() => {
  findUniqueMock.mockReset();
  findUniqueMock.mockResolvedValue(null);
  createMock.mockReset();
  createMock.mockResolvedValue({ id: 'layout-1', pageKey: 'homepage', version: 1 });
  updateManyMock.mockReset();
  updateManyMock.mockResolvedValue({ count: 1 });
  warnMock.mockReset();
});

/** Attempt a save; resolve to null on success or the error message on rejection. */
async function trySave(slots: SectionSlot[], actor = ADMIN): Promise<string | null> {
  try {
    await svc.saveDraft(actor, { pageKey: 'homepage', sections: slots, expectedVersion: 'unchecked' });
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

describe('MON-02 — `infoItems` at the save boundary', () => {
  it('accepts up to four well-formed items', async () => {
    expect(await trySave([hero({
      infoPanelEnabled: true,
      infoItems: [
        { label: 'EVENT DATES', value: 'Dec 3-12, 2026' },
        { label: 'NIGHTLY START TIME', value: '5:45 PM PT / 8:45 PM ET', icon: 'calendar' },
      ],
    })])).toBeNull();
    expect(createMock).toHaveBeenCalled();
  });

  it('accepts the registry default of an empty list', async () => {
    expect(await trySave([hero({ infoItems: [] })])).toBeNull();
  });

  it('REJECTS a fifth item', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));
    expect(await trySave([hero({ infoItems: items })])).toMatch(/more than 4/i);
    expect(createMock, 'nothing may be written when validation fails').not.toHaveBeenCalled();
  });

  it('REJECTS an item missing its value, and an item with an unknown icon', async () => {
    expect(await trySave([hero({ infoItems: [{ label: 'L' }] })])).toMatch(/invalid/i);
    expect(await trySave([hero({ infoItems: [{ label: 'L', value: 'V', icon: 'skull' }] })])).toMatch(/invalid/i);
  });

  it('REJECTS an item carrying an undeclared key, so no styling can be injected', async () => {
    expect(await trySave([hero({ infoItems: [{ label: 'L', value: 'V', className: 'absolute' }] })])).toMatch(/invalid/i);
  });

  it('REJECTS markup in a label or a value', async () => {
    expect(await trySave([hero({ infoItems: [{ label: '<script>x</script>', value: 'V' }] })])).toBeTruthy();
    expect(await trySave([hero({ infoItems: [{ label: 'L', value: '<iframe src=x>' }] })])).toBeTruthy();
  });

  it('REJECTS a non-list value', async () => {
    expect(await trySave([hero({ infoItems: 'EVENT DATES' })])).toMatch(/list of information items/i);
  });
});

describe('MON-02 — `heroActions` at the save boundary', () => {
  it('accepts two fully configured buttons', async () => {
    expect(await trySave([hero({
      heroActions: [
        { label: 'WATCH LIVE', href: 'https://partner.example.com/live?aff=xyz', style: 'primary', icon: 'play', newTab: true, rel: 'sponsored' },
        { label: 'TV SCHEDULE', href: '/plan-watch/', style: 'secondary', enabled: false },
      ],
    })])).toBeNull();
  });

  it('REJECTS a third button', async () => {
    expect(await trySave([hero({
      heroActions: [
        { label: 'A', href: '/a/' }, { label: 'B', href: '/b/' }, { label: 'C', href: '/c/' },
      ],
    })])).toMatch(/more than 2/i);
  });

  it('REJECTS an executable, protocol-relative or plaintext destination', async () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', '//evil.example.com/x', 'http://insecure.example.com']) {
      const err = await trySave([hero({ heroActions: [{ label: 'Go', href }] })]);
      expect(err, href).toBeTruthy();
    }
  });

  it('REJECTS a button with no destination at all', async () => {
    expect(await trySave([hero({ heroActions: [{ label: 'Go', href: '' }] })])).toBeTruthy();
  });

  it('REJECTS an undeclared key on a button', async () => {
    expect(await trySave([hero({ heroActions: [{ label: 'Go', href: '/a/', onClick: 'x' }] })])).toMatch(/invalid/i);
  });
});

describe('MON-02 — the surrounding controls are enforced too', () => {
  it('accepts every declared option and the empty "not configured" value', async () => {
    for (const value of ['', 'top', 'center', 'bottom']) {
      expect(await trySave([hero({ contentAlign: value })]), value).toBeNull();
    }
    for (const value of ['', 'translucent', 'ink', 'outline']) {
      expect(await trySave([hero({ infoPanelSurface: value })]), value).toBeNull();
    }
  });

  it('REJECTS an arbitrary appearance value, so no CSS can reach the page', async () => {
    expect(await trySave([hero({ infoPanelSurface: 'bg-[url(https://x/y)]' })])).toMatch(/must be one of/i);
    expect(await trySave([hero({ contentAlign: 'absolute' })])).toMatch(/must be one of/i);
  });

  it('REJECTS a non-boolean visibility switch', async () => {
    expect(await trySave([hero({ showReadMore: 'maybe' })])).toMatch(/true or false/i);
  });

  it('requires system.config, enforced in the service and not only in the UI', async () => {
    expect(await trySave([hero({ infoPanelEnabled: true })], AUTHOR)).toMatch(/not permitted/i);
    expect(createMock).not.toHaveBeenCalled();
  });
});

/**
 * MON-03A ISSUE 02 — the "invisible invalid button" the owner hit.
 *
 * Reproduces the exact reported failure and pins the corrected behaviour on
 * both sides of the boundary: the editor's reader must SHOW the row it created,
 * and the service must treat an untouched row as zero buttons rather than as an
 * error. The two halves together are what made the state unrecoverable — the
 * row could not be seen, so it could not be removed, so no hero edit could be
 * saved again.
 */
describe('MON-03A — empty and unfinished hero action buttons', () => {
  it('shows a freshly added, still-empty button instead of silently dropping it', async () => {
    const { readHeroActionDrafts } = await import('../lib/cms/heroPanel');
    // Exactly what the panel's "Add a button" control writes.
    const drafts = readHeroActionDrafts([{ label: '', href: '' }]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ label: '', href: '' });
  });

  it('keeps a half-finished button so the operator can finish typing it', async () => {
    const { readHeroActionDrafts } = await import('../lib/cms/heroPanel');
    expect(readHeroActionDrafts([{ label: 'Watch', href: '' }])).toHaveLength(1);
    expect(readHeroActionDrafts([{ label: '', href: '/plan-watch/' }])).toHaveLength(1);
  });

  it('preserves every configured field through the editor reader', async () => {
    const { readHeroActionDrafts } = await import('../lib/cms/heroPanel');
    const [b] = readHeroActionDrafts([{
      label: 'Watch Live', href: 'https://example.com/w?utm_source=nfrguide&aff=1',
      style: 'primary', icon: 'play', rel: 'sponsored', newTab: true, enabled: false,
    }]);
    expect(b).toMatchObject({
      label: 'Watch Live', href: 'https://example.com/w?utm_source=nfrguide&aff=1',
      style: 'primary', icon: 'play', rel: 'sponsored', newTab: true, enabled: false,
    });
  });

  it('discards an unrecognised style/icon/rel rather than binding a control to it', async () => {
    const { readHeroActionDrafts } = await import('../lib/cms/heroPanel');
    const [b] = readHeroActionDrafts([{ label: 'X', href: '/x/', style: 'neon', icon: 'skull', rel: 'evil' }]);
    expect(b.style).toBeUndefined();
    expect(b.icon).toBeUndefined();
    expect(b.rel).toBeUndefined();
  });

  it('REGRESSION: the reported save failure no longer occurs', async () => {
    // The literal message was:
    //   Block "editorial-hero" property "heroActions": button 0.label is
    //   invalid: Too small: expected string to have >=1 characters.
    expect(await trySave([hero({ infoPanelEnabled: true, heroActions: [{ label: '', href: '' }] })])).toBeNull();
  });

  it('treats zero buttons and an empty slot as the same valid configuration', async () => {
    expect(await trySave([hero({ heroActions: [] })])).toBeNull();
    expect(await trySave([hero({ heroActions: [{ label: '', href: '' }, { label: '', href: '' }] })])).toBeNull();
  });

  it('does not let an empty slot block an unrelated hero edit', async () => {
    expect(await trySave([hero({
      showAuthor: false, contentAlign: 'center',
      infoItems: [{ label: 'VENUE', value: 'Thomas & Mack Center' }],
      heroActions: [{ label: '', href: '' }],
    })])).toBeNull();
  });

  it('still refuses an unfinished button, naming the button and the missing field', async () => {
    const noHref = await trySave([hero({ heroActions: [{ label: 'Watch Live', href: '' }] })]);
    expect(noHref).toMatch(/button 1 needs a destination URL/i);
    expect(noHref).not.toMatch(/Too small/i);
    expect(noHref).not.toMatch(/button 0/);

    const noLabel = await trySave([hero({ heroActions: [{ label: '', href: '/plan-watch/' }] })]);
    expect(noLabel).toMatch(/button 1 needs a label/i);
  });

  it('numbers the offending button as the panel numbers it', async () => {
    const msg = await trySave([hero({
      heroActions: [{ label: 'Watch Live', href: '/watch/' }, { label: 'TV', href: '' }],
    })]);
    expect(msg).toMatch(/button 2 needs a destination URL/i);
  });

  it('does NOT weaken URL or link security', async () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x']) {
      expect(await trySave([hero({ heroActions: [{ label: 'Go', href }] })])).toBeTruthy();
    }
    // A blank slot alongside a hostile one must not launder the hostile one.
    expect(await trySave([hero({
      heroActions: [{ label: '', href: '' }, { label: 'Go', href: 'javascript:alert(1)' }],
    })])).toBeTruthy();
  });

  it('still enforces the two-button cap, counting only meaningful rows', async () => {
    expect(await trySave([hero({
      heroActions: [
        { label: 'A', href: '/a/' }, { label: 'B', href: '/b/' }, { label: 'C', href: '/c/' },
      ],
    })])).toMatch(/more than 2/i);
  });

  it('renders nothing for an empty slot, so no blank button can reach the page', async () => {
    const { readHeroActions } = await import('../lib/cms/heroPanel');
    expect(readHeroActions([{ label: '', href: '' }])).toHaveLength(0);
    expect(readHeroActions([{ label: 'Off', href: '/off/', enabled: false }])).toHaveLength(0);
    expect(readHeroActions([{ label: 'On', href: '/on/' }])).toHaveLength(1);
  });

  it('accepts a valid pair of buttons, preserving affiliate tracking exactly', async () => {
    expect(await trySave([hero({
      infoPanelEnabled: true,
      heroActions: [
        { label: 'Watch Live', href: 'https://example.com/watch?utm_source=nfrguide&aff=abc123', rel: 'sponsored', newTab: true },
        { label: 'TV Schedule', href: '/plan-watch/', style: 'secondary' },
      ],
    })])).toBeNull();
  });
});
