# NFRGuide.com

Independent rodeo editorial publication covering the **National Finals Rodeo (NFR)** in Las Vegas, Nevada, and premier North American ProRodeo tour stops: in-depth journalism, technical scoring breakdowns, visitor logistics and heritage storytelling.

> **Editorial independence.** NFRGuide is an independent editorial publication. It is **not** an official property of, nor affiliated with, the Professional Rodeo Cowboys Association (PRCA), the Women's Professional Rodeo Association (WPRA), the National Finals Rodeo (NFR), Las Vegas Events (LVE), any broadcast rights holder, or any commercial ticketing organization.

---

## Where the application lives

The production application is **[`apps/web`](./apps/web)** — a Next.js App Router application. Run every command from that directory unless a command below says otherwise.

```
.
├── apps/web/            ← THE PRODUCTION APPLICATION. Start here.
│   ├── app/             Next.js App Router: (public) routes, /admin, /api
│   ├── components/      Shared presentational components
│   ├── views/           Page-level compositions, including the admin workspaces
│   ├── lib/             Domain logic: cms/, seo/, seo-intel/, search-engines/,
│   │                    monetization/, auth/, media/, analytics/, monitoring/
│   ├── prisma/          Schema, 42 migrations, seed and bootstrap scripts
│   ├── tests/           248 Vitest files
│   ├── e2e/             Playwright specs
│   ├── scripts/         Operational scripts (SEO monitor, media variants, smoke)
│   ├── config/           Static route and navigation configuration
│   └── proxy.ts         Host-based request handling (replaces Next's removed
│                         `middleware` convention)
├── render.yaml          Render Blueprint — read its header before acting on it
├── docs/                Redirect-engine implementation reports
├── NFR_REQUIRMENT/      Master requirements specification (v2)
└── src/, index.html, vite.config.ts, dist/, package.json
                         ← LEGACY. See "Legacy prototype" below. Not deployed.
```

### Legacy prototype at the repository root

The root `package.json` (name: `react-example`), `src/`, `index.html`, `vite.config.ts` and the committed `dist/` directory are the **Phase 0 Vite design prototype**. They are **not** the production application, are not built or deployed by any environment, and nothing in `apps/web` imports from them. They are retained for design reference and are deliberately left in place for now; removing them is a separate, deadline-independent cleanup.

**Do not run `npm install`, `npm run dev` or `npm test` from the repository root** — those scripts drive the prototype, not the site.

---

## Technology stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router, React 19, server components and server actions) |
| Language | TypeScript, strict |
| Database | PostgreSQL via Prisma 6 (`@prisma/client`) |
| Styling | Tailwind CSS v4 with a project design-token layer |
| Editor | TipTap 3 |
| Images | `sharp`, plus a generated static variant pipeline |
| Media storage | Cloudflare R2 over the S3 API (`@aws-sdk/client-s3`) |
| Auth | Session cookies with `bcryptjs` password hashing and role-based permissions |
| Validation | Zod 4 |
| Tests | Vitest (unit and integration), Playwright (end-to-end) |
| Runtime | Node.js `>=22.23.4 <23` (pinned in `apps/web/package.json` `engines`) |

---

## Local development

### 1. Install dependencies

```bash
cd apps/web
npm ci
```

### 2. Generate the Prisma client

```bash
npm run db:generate
```

### 3. Configure the environment

Create `apps/web/.env.local`. **Variable names only are listed here — never commit values.**

Required:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for your own development database |
| `NEXT_PUBLIC_SITE_URL` | The one origin this deployment claims. **Inlined at build time** — changing it requires a rebuild, not a restart |

Commonly needed:

| Variable | Purpose |
|---|---|
| `APP_ENV` | Deployment label; guards production-only behaviour |
| `MEDIA_STORAGE_PROVIDER` | `local` or `r2` |
| `MEDIA_S3_ENDPOINT`, `MEDIA_S3_BUCKET`, `MEDIA_S3_REGION`, `MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY` | R2 credentials when `MEDIA_STORAGE_PROVIDER=r2` |
| `INTERNAL_REVALIDATE_SECRET` | Authorizes internal cache-revalidation calls |
| `INTERNAL_REVALIDATE_PEER_ORIGIN` | The other origin to invalidate; see "Deployment topology" |
| `SEARCH_EVIDENCE_STALE_DAYS` | Freshness window for stored search-engine evidence (default 30) |
| `SEARCH_OAUTH_BASE_URL` | Origin used to build provider OAuth callback URLs |
| `TEST_DATABASE_URL` | Isolated database for the test suites |

Flags that are **off by design** and must stay off unless an owner decides otherwise: `SCHEDULED_PUBLISHING`, `STAGING_NOINDEX`, `APP_MAINTENANCE`.

Never place a secret in a `NEXT_PUBLIC_*` variable — those are inlined into the client bundle.

### 4. Apply migrations and seed

```bash
npm run db:deploy      # apply migrations
npm run db:seed        # seed reference data
npm run bootstrap:admin
```

### 5. Run

```bash
npm run dev
```

---

## Build and test

```bash
cd apps/web

npm run typecheck                 # tsc --noEmit
npx prisma validate               # schema validation
npm run build                     # production build

npx vitest run tests/<file>       # a focused test file
npm test                          # the full Vitest suite (long)
npm run test:routes               # route smoke checks
npm run test:e2e                  # Playwright, builds first
```

The test suites need `TEST_DATABASE_URL` pointing at an isolated database and refuse to run against a non-test one. Some provider tests collide when parallelized — run those serially.

---

## Custom CMS

20 admin modules under `/admin` (the registry in `apps/web/components/admin/AdminSidebar.tsx`), grouped as Core, Editorial & Content, Intelligence & Quality, and Distribution & Platform, with role-based permissions throughout:

- **Articles** — authoring, editorial workflow, scheduling, validation-gated publishing, an SEO assistant, revisions.
- **Page Builder / Website** — homepage and landing-page composition from a section registry; the Editorial Hero resolves an administrator's chosen lead and secondary stories in pinned order, auto-filling only the slots left empty and reserving pinned articles so sections cannot steal each other's content.
- **Navigation & Quick Access** — database-managed header, footer and quick-access links, with a static configuration fallback.
- **Rodeo Coverage** — hubs, events, editions, schedules, results, standings, disciplines and venues.
- **Media Library** — uploads, derived image variants, rights status, accessibility ALT text.
- **Organization & Taxonomy**, **Sources & References**, **Competitors**, **Venues**, **Team & invitations**, **Readers & Comments**, **Info Pages**, **Analytics**, **Monetization**, **Settings**.

## SEO Intelligence

- A single policy resolver deciding indexing and canonical state for every route, and a route index covering the whole public surface.
- An analysis engine (`lib/seo-intel/`) with an issue centre giving each rule code a root cause, an impact statement and a remediation path.
- Link-graph and orphan diagnostics, internal-link recommendations, redirect management, sitemap evaluation and structured data.
- A URL inventory reporting per-URL indexing permission, canonical status, sitemap membership and stored provider evidence.
- Google Search Console and Bing Webmaster Tools integration: OAuth, property discovery, URL inspection, performance synchronization and sitemap submission, with encrypted credentials, bounded runs and a conservative internal request budget.

**Provider limitations are deliberately surfaced rather than smoothed over.** Bing's `GetUrlInfo` returns crawl and discovery facts only and **never** an indexing verdict, so the workspace reports Bing's verdict as unavailable instead of as zero; an indexed state is never inferred from an HTTP status, a crawl date or `IsPage`. Google's URL Inspection is per URL and is not the complete Page Indexing report, and Search Analytics returns top rows for web traffic only.

## Monetization

- **Affiliate and sponsorship management is implemented and operational**: partners with verification status, links with effective-date windows, first-party `/go/<id>` redirects resolved only from the database, correct paid-link `rel` attributes, sponsored-content relationships and FTC disclosure surfaces.
- **Advertisement delivery is NOT implemented.** There is no AdSense script, no ad unit and no publisher-id rendering anywhere in the application. The publisher id and placement settings in the admin are stored for planning only; they serve nothing to visitors and earn nothing. The admin labels this plainly, and the public site renders no advertisement container. `ads.txt` is not published and is a pending requirement of that deferred integration.

---

## Deployment topology

Two origins run the same application against **one shared cloud PostgreSQL database**, with media in **Cloudflare R2**:

- **Render** — a Node web service built from `apps/web`.
- **Contabo** — a VPS deployment of the same application.

Each origin keeps its **own independent Next.js cache**. Peer invalidation exists but is configuration-gated: set the same `INTERNAL_REVALIDATE_SECRET` on both origins and point each origin's `INTERNAL_REVALIDATE_PEER_ORIGIN` at the other. **With the peer origin unset, invalidation stays local** — an editorial publish then refreshes one origin while the other serves stale content until its own revalidation interval elapses.

`proxy.ts` decides indexing protection per request from the `Host` header: the official domain is indexable, and the Render hostname and any unknown host receive `X-Robots-Tag: noindex, nofollow`.

### `render.yaml` does not describe the live service

Read the header comment in [`render.yaml`](./render.yaml) before acting on it. It declares `name: nfrguide-staging`, `plan: free` and `autoDeploy: false`; the running service differs. **Do not rename the service in that file and do not run a Blueprint sync** — Render keys services by name during a sync, so a rename can create a second service instead of adopting the running one. Confirm the deployment policy in the Render dashboard before pushing.

### Operational safety notes

- **Treat a push to `main` as a release** until the dashboard's auto-deploy setting has been confirmed by an owner.
- Changing `NEXT_PUBLIC_SITE_URL` or any other `NEXT_PUBLIC_*` value requires a **rebuild**; a restart leaves the old value baked into already-generated HTML.
- Migrations are **not** run during the build. They are applied deliberately, with approval.
- On an ephemeral filesystem, `MEDIA_STORAGE_PROVIDER` must be `r2` — local media does not survive a redeploy.
- Exactly one deployment may own the scheduled-publishing writer. It is disabled unless `APP_ENV=production` **and** `SCHEDULED_PUBLISHING` is exactly `on`.
- SEO monitoring and scheduled publishing are currently **disabled**, deliberately.

---

## Known limitations

- **Advertisement delivery is not implemented** (see Monetization). `ads.txt` is not published.
- **Bing cannot report an indexing verdict**, and its traffic operations accept no date range — Bing chooses the reporting window.
- **Google's URL Inspection is per URL** and is not the complete Page Indexing report; Search Analytics returns top rows for web traffic only.
- **Synchronization is time-boxed.** A run that exceeds its wall-clock budget or row cap stops and is recorded as `partial`; it never reports truncated data as complete, and it does not resume. A wide date range may therefore need to be requested in narrower windows.
- **An internal, conservative provider request budget** can refuse a run before any request reaches the provider. This is deliberate and is reported distinctly from a provider's own rate limiting.
- **Peer cache invalidation is configuration-gated** (see Deployment topology).
- **Automatic failover is incomplete and deferred.** Partial development exists in a separate Cloudflare Worker workspace outside this repository; automatic switching and failback are not finished and are not active here.
- Four high-severity and one moderate dependency advisory affect the Prisma **CLI** dependency chain (`prisma`, `@prisma/config`, `deepmerge-ts`, `effect`) and `semver`. None is in the application's request path — `@prisma/client` is the runtime dependency. They are recorded, not dismissed, and are re-checked on each Prisma release.

## Deferred development

- Full AdSense integration, real ad units and `ads.txt`.
- Resumable or automatically chunked provider synchronization.
- Automatic failover switching and failback.
- Activation of SEO monitoring, scheduling and any automated writer.
- Removal of the legacy root prototype and committed `dist/`.

## Verification status

Local verification covers TypeScript, Prisma schema validation, the production build and the Vitest suites. **Production acceptance testing is a separate, owner-run activity, and nothing here asserts that it has passed.** Items still requiring production evidence include public rendering and mobile responsiveness, the media upload pipeline against R2, backup availability and a restore drill, and deployment rollback readiness.
