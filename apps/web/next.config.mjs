/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pin the workspace root to this app (the repo root also has a package-lock.json
  // from the preserved Vite reference app, which Next would otherwise warn about).
  turbopack: {
    root: import.meta.dirname,
  },

  // Canonical URL policy (Master Requirements v2.0 §2.2): one resolved public
  // path per entity, enforced with a consistent trailing slash.
  trailingSlash: true,

  // Harden against accidental leakage of unfinished/demo content indexing.
  // (Deployment-level noindex is still required on non-production — see docs.)
  reactStrictMode: true,

  // The media storage adapter loads the AWS SDK lazily only when a cloud
  // provider (R2/S3) is selected. Treat it as an optional external package so
  // the bundler does not try to resolve it at build time when it is not
  // installed (the local foundation needs no cloud SDK). See STORAGE_PROVIDER_DECISION.md.
  serverExternalPackages: ['@aws-sdk/client-s3'],

  /**
   * Build-time database concurrency cap.
   *
   * WHY. Eight routes pre-render through `generateStaticParams`, and the public
   * layout queries the search index, so `next build` talks to PostgreSQL while
   * it generates pages. By default Next starts one worker per available core —
   * on Render's build machine that was **47 workers**, each with its own Prisma
   * pool. The managed database could not accept them:
   *
   *     FATAL: sorry, too many clients already   (Prisma P2037)
   *
   * Measured against the deployment database: `max_connections` 20, of which 3
   * are reserved for superusers and ~13 are held by the provider's own internal
   * processes (management agent, failover slots, pg_cron, background workers),
   * leaving roughly 3-4 for the application. No environment variable can cap
   * Next's worker count — `experimental.cpus` is the only control — so it is
   * set here rather than in the deploy configuration.
   *
   * Pair this with a bounded pool on the connection string itself
   * (`?connection_limit=1`), which caps the sockets each worker opens.
   *
   * COST. A single worker makes the build slower (59 static pages), which is an
   * acceptable trade for a build that completes. Raise `cpus` only after the
   * database's connection ceiling is raised (a larger plan, or a PgBouncer
   * connection pool in front of it).
   */
  experimental: {
    cpus: 1,
    staticGenerationMaxConcurrency: 1,
  },

  async redirects() {
    // Server-level HTTP 308 permanent redirects replacing the Phase 0
    // client-side <Navigate> compatibility routes (ROUTES.md §1).
    const map = [
      ['/nfr-competition', '/competition/'],
      ['/nfr-entertainment', '/entertainment/'],
      ['/nfr-events-and-shopping', '/events-shopping/'],
      ['/nfr-plan-and-watch', '/plan-watch/'],
      ['/more-rodeo', '/rodeo-events/'],
    ];
    const rules = [];
    for (const [from, to] of map) {
      rules.push({ source: from, destination: to, permanent: true });
      // Preserve the Phase 0 `/legacy/*` catch-all behaviour.
      rules.push({ source: `${from}/:path*`, destination: to, permanent: true });
    }
    return rules;
  },

  // Baseline security headers (Batch 13 §12). Hosting-independent; HSTS is ignored over
  // plain HTTP (local dev) and takes effect only under HTTPS in production. Admin routes
  // additionally forbid shared/browser caching of private pages.
  async headers() {
    // Content Security Policy — Batch 17 §B. Shipped as REPORT-ONLY first: it never
    // blocks a request, only reports violations, so it cannot break Next.js hydration,
    // the rich-block editor, Google Fonts or gated media while the policy is tuned.
    // 'unsafe-inline' is tolerated for scripts/styles ONLY because Next injects an inline
    // bootstrap and Tailwind emits inline styles; the enforcing follow-up should move to a
    // nonce-based script-src and drop 'unsafe-inline' for scripts (documented as a phased
    // rollout — do NOT flip to the enforcing header until the report stream is clean).
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      // 'self', not 'none' — Stage 06. The Page Builder canvas embeds our own
      // draft pages in an iframe on our own admin origin, so a blanket refusal
      // makes a visual builder impossible. 'self' still refuses EVERY
      // third-party framing attempt, so clickjacking protection is unchanged;
      // what it permits is exactly one case: our origin framing our origin.
      // Do not widen this to a host list or a wildcard.
      "frame-ancestors 'self'",
      "form-action 'self'",
      "img-src 'self' data: blob:",
      "font-src 'self' https://fonts.gstatic.com data:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      // 'self' — the admin Builder frames the draft-preview route (Stage 06).
      // Same reasoning and same limit as frame-ancestors above.
      "frame-src 'self'",
      // First-party violation receiver (Batch 21 §D). report-uri is deprecated but still
      // the most broadly supported directive for report-only collection today.
      'report-uri /api/csp-report/',
    ].join('; ');

    const security = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      /**
       * SAMEORIGIN, not DENY — Stage 06.
       *
       * This was the header that actually blocked the Builder canvas. The CSP
       * above is report-only, so its `frame-ancestors` denial only logged;
       * `X-Frame-Options: DENY` is enforcing, and it made the public pages
       * refuse to render inside the admin's own iframe. Browser verification
       * caught it — the canvas was blank in Chromium while every unit test
       * passed.
       *
       * SAMEORIGIN still blocks all cross-origin framing, which is the entire
       * clickjacking threat this header addresses: an attacker's page cannot
       * frame ours either way. The only behaviour it adds is our own origin
       * framing itself. `tests/stage06-frame-headers.test.ts` pins both values
       * so this cannot quietly drift to a weaker setting.
       */
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' },
      // HSTS without `preload` on purpose (Batch 17 §B3): preload is an irreversible,
      // apex+subdomain commitment that must be verified at deploy time, not enabled here.
      { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
      { key: 'Content-Security-Policy-Report-Only', value: csp },
    ];
    return [
      { source: '/:path*', headers: security },
      /**
       * SPEED-04B — the static ORIGINALS, which are NOT content-addressed.
       *
       * Measured on production: `/assets/images/*.jpg` came back with
       * `Cache-Control: public, max-age=14400` — the four-hour TTL PageSpeed
       * reported. That value is not written anywhere in this application; it is
       * Cloudflare's default Browser Cache TTL, which it applies precisely
       * BECAUSE the origin sent no `max-age` of its own (Next's `public/`
       * default is `max-age=0`). An origin header is therefore the one
       * application-level lever here, and it is enough: the variant rule above
       * already proves Cloudflare honours what this origin states.
       *
       * NOT `immutable`, and not a year. These filenames carry no content hash,
       * so an editor replacing `hero_bull_riding.jpg` must be able to supersede
       * a cached copy — which an immutable year would make impossible for a
       * returning visitor. A day of freshness with a week of
       * `stale-while-revalidate` gives a repeat visit an instant cache hit and
       * refreshes in the background, while a replaced file still propagates
       * within a day. The generated `responsive/` variants keep the immutable
       * rule above, because their names DO change with their bytes.
       *
       * This rule is listed before the `responsive/` one would be shadowed:
       * `/assets/images/responsive/*` also matches this source, so the
       * immutable rule must come AFTER it to win. See the ordering test in
       * `tests/speed04-delivery.test.ts`.
       */
      {
        source: '/assets/images/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
      /**
       * SPEED-01 — the generated responsive variants of the static editorial
       * images are CONTENT-ADDRESSED: `<name>.<width>.<hash8>.webp`, where the
       * hash is of the source image. Replacing a source therefore produces
       * different filenames rather than new bytes behind an old one, so these
       * files can never go stale and a one-year immutable cache is safe.
       *
       * Without this they inherited Next's `public/` default of
       * `max-age=0`, which revalidates every variant on every navigation —
       * cheap per request but exactly the repeated work SPEED-01 §9 asks to
       * avoid, and it leaves a returning visitor paying latency for images
       * that cannot have changed.
       *
       * It MUST stay after the broad `/assets/images/:path*` rule above, which
       * also matches these paths: for one header key the LAST matching rule
       * wins, so reversing the two would silently drop every variant from a
       * year to a day.
       */
      {
        source: '/assets/images/responsive/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      { source: '/admin/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }] },
      /**
       * SPEED-04B — THE BLANKET API RULE, AND THE ONE ROUTE IT MUST NOT REACH.
       *
       * `/api/:path*` with `no-store` is the right default for an API surface:
       * it is the safety net that stops an authenticated or personalised
       * response from ever being stored by a browser or a shared cache, and a
       * route added later inherits it instead of having to remember.
       *
       * But it also matched `/api/media/*`, which is not an API in any useful
       * sense — it is how EVERY image in the Media Library is delivered. That
       * route sets `public, max-age=31536000, immutable` for a PUBLIC asset
       * (its keys are content-addressed by an immutable asset UUID plus variant
       * name, so the bytes behind one can never change), and a `headers()` rule
       * overrides whatever the handler set. Measured on production before this
       * change:
       *
       *     /api/media/<key>.webp  ->  Cache-Control: no-store
       *                                cf-cache-status: BYPASS
       *
       * So every CMS image was re-downloaded from the origin on every page
       * view, by every visitor, and Cloudflare was forbidden from holding a
       * single one of them — on hosting this project caps at one build worker
       * because the database cannot afford more connections.
       *
       * THE EXCLUSION IS A PATH NEGATION, NOT A SECOND VALUE, and that is the
       * whole safety argument. A static `immutable` rule for `/api/media/*`
       * would have been the obvious fix and would have been a LEAK: the same
       * route serves DRAFT and ARCHIVED assets to an authenticated editor with
       * `private, no-store`, and a config rule cannot tell the two apart. By
       * removing media from this rule entirely, the per-asset decision stays
       * where the visibility check already lives — in the handler.
       *
       * `tests/speed04-delivery.test.ts` pins the regex against the four cases
       * that matter (public media, draft media, a personalised API, a health
       * probe), because a `source` pattern that fails to match is silently
       * ignored rather than rejected — the same trap the variant rule above
       * fell into twice.
       */
      { source: '/api/:path((?!media/).*)', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};

export default nextConfig;
