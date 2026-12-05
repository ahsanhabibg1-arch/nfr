'use client';

/**
 * SPEED-04C — the ONE reader for `/api/account/me/`, shared by every consumer.
 *
 * WHY THIS EXISTS. `/api/account/me` is deliberately `dynamic` and `no-store`
 * so the public pages themselves can stay static/ISR, which means every call is
 * an origin round trip that no cache can absorb. It is also the request
 * PageSpeed named in the homepage's network dependency tree. There is more than
 * one consumer of it:
 *
 *   - `AccountMenu` (desktop) — mounted on every public page,
 *   - `AccountMenu` (mobile)  — mounted when the header drawer opens,
 *   - `CommentSection`        — mounted on every article page.
 *
 * MEASURED, so the claim is not larger than the fact: on the HOMEPAGE this is
 * ONE request before and after this change, because the mobile drawer (and with
 * it the second `AccountMenu`) is conditionally mounted and is not in the
 * markup until a reader opens it. Where two consumers DO mount together — an
 * article page, which renders `AccountMenu` and `CommentSection` in the same
 * commit — it was two identical concurrent round trips and is now one.
 *
 * WHAT THIS IS, PRECISELY: a shared IN-FLIGHT promise and nothing else.
 * `finally` clears it the moment the round trip settles, so no answer is ever
 * reused and there is no window in which a stale session could be served. Only
 * callers that overlap in time share a request; anything later gets a fresh
 * one. Every revalidation trigger the consumers already had — navigation,
 * `pageshow` from bfcache, window focus, the optimistic clear on logout — still
 * reaches the network unchanged, so login, logout and Back/Forward behave
 * exactly as before.
 *
 * Deliberately NOT a longer-lived cache: the note on `AccountMenu` explains why
 * that component must revalidate rather than remember, and that is unchanged.
 */

export interface MeUser {
  name: string;
  initials: string;
  isStaff: boolean;
}

let inflight: Promise<MeUser | null> | null = null;

export function readMe(): Promise<MeUser | null> {
  // Trailing slash: the app is `trailingSlash: true`, so this avoids a 308.
  inflight ??= fetch('/api/account/me/', { cache: 'no-store' })
    .then((r) => r.json())
    .then((d) => (d.user ?? null) as MeUser | null)
    .catch(() => null)
    .finally(() => { inflight = null; });
  return inflight;
}
