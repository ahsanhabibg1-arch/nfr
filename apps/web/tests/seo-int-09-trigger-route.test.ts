import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../app/api/internal/seo-monitor/route';

/**
 * SEO-INT-09 §06 — the execution endpoint's guard, asserted directly.
 *
 * No job is ever reached here: every case stops at the guard. The point is that
 * the endpoint is OFF unless a secret is configured, and rejects a wrong one.
 */

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/internal/seo-monitor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));

const ORIGINAL = process.env.SEO_MONITOR_TRIGGER_SECRET;
beforeEach(() => { delete process.env.SEO_MONITOR_TRIGGER_SECRET; });
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.SEO_MONITOR_TRIGGER_SECRET;
  else process.env.SEO_MONITOR_TRIGGER_SECRET = ORIGINAL;
});

describe('SEO-INT-09 monitoring trigger endpoint', () => {
  it('is disabled, not weakened, when no secret is configured', async () => {
    const res = await post({ secret: 'anything' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'not_configured' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('refuses an empty configured secret as unconfigured', async () => {
    process.env.SEO_MONITOR_TRIGGER_SECRET = '';
    expect((await post({ secret: '' })).status).toBe(503);
  });

  it('rejects a wrong, missing or non-string secret', async () => {
    process.env.SEO_MONITOR_TRIGGER_SECRET = 'correct-horse-battery-staple';
    for (const body of [{ secret: 'wrong' }, {}, { secret: 42 }, { secret: null }, 'not-an-object']) {
      const res = await post(body);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
    }
  });

  it('never echoes the configured secret back to the caller', async () => {
    process.env.SEO_MONITOR_TRIGGER_SECRET = 'correct-horse-battery-staple';
    const res = await post({ secret: 'wrong' });
    expect(JSON.stringify(await res.json())).not.toContain('correct-horse');
  });
});
