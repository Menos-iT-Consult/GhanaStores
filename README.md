# DiDwa

Multi-tenant e-commerce platform and seller Progressive Web App (PWA) built for
the Ghanaian and West African market. All money values are Ghana Cedi (GHS).

Non-technical merchants register in seconds, receive a 14-day free trial, launch
a storefront on a subdomain or custom domain, manage multi-variant inventory,
sell in-store or online, accept Mobile Money and cash, and cash out instantly
via MTN, Telecel/Vodafone or AT Money.

- `db/schema.sql` is the canonical platform schema; `db/migrations/` contains additive program migrations.
- `npm run db:reset` is destructive and refuses to run unless `RESET_DATABASE=yes` is set.
- Apply the schema to a new Neon database, then run `npm run db:migrate` to seed the 25 curated theme templates.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime / API | Node.js, Express.js (ESM, modular routers) |
| Database | Neon PostgreSQL (row-level multi-tenancy via `store_id`) |
| Frontend | React 18 + Vite PWA, Tailwind CSS, Recharts |
| Icons | Pure inline SVG components + Lucide-style strokes (zero emojis) |
| Payments | 2-way: MTN MoMo API first for MTN numbers (collections + disbursements, status polling), Hubtel for Telecel/AT + one-time fallback (dry-run fallback per provider) |
| SMS | mNotify API (transactional + alerts, dry-run fallback) |
| PDF | PDFKit receipts with QR verification codes |
| Scheduler | node-cron (Africa/Accra timezone) |

## Quick Start

```bash
npm install            # install all dependencies
cp .env.example .env   # then edit values (see below)
# Fresh database (destructive):
RESET_DATABASE=yes npm run db:reset
npm run db:init        # optional: applies db/schema.sql and records its checksum (the app also self-applies)
node scripts/applyAffiliateMigration.js # applies affiliate and strategic-partner program migrations
npm run db:migrate     # add/seed the 25 curated theme templates
npm run db:seed        # optional demo store + catalog + orders
node server.js         # API on http://localhost:4000
npm run dev            # seller PWA on http://localhost:5173
```

Demo login after seeding: `demo@didwa.com` / `didwa1`

## Storefront Theme Catalog

The 25 selectable storefront themes are defined in `scripts/themeCatalog.js`,
the shared catalog source used by the API and database seeder. Five themes are
curated for each retail category. Their IDs are selected from the existing
stable-ID catalog; a deterministic map keeps retired IDs compatible. The
curated designs define distinct header, hero, product presentation, typography,
and section order, with an additional theme-ID-scoped art direction for all 25
individual designs in `src/components/storefront/templates/themeCompositions.css`.
The generated `Theme01.jsx`–`Theme25.jsx` files are compatibility wrappers; the
live storefront and theme-market preview use the catalog-driven renderer.
Shared accessible components continue to own commerce behavior, and the
individual visual treatments use storefront container queries for narrow layouts.

`npm run test:theme-catalog` validates the catalog and server-rendered previews
without connecting to a database. `npm run test:theme-migration` validates the
legacy assignment plan without connecting to a database.
`node scripts/gen-theme-data.js` regenerates the checked-in frontend catalog; the
wrapper and registry generators update only generated files.

The theme market and activation API expose only the 25 curated designs.
Existing stores keep rendering their saved theme until an assignment
migration is approved. Retired database template rows are retained for
compatibility. Run `npm run themes:migrate-assignments` for a read-only dry
run; applying changes requires both `--apply` and
`--confirm-theme-assignment-migration`:
`npm run themes:migrate-assignments -- --apply --confirm-theme-assignment-migration`.
It leaves merchant customizer overrides untouched and refuses to apply if it
encounters unknown theme IDs. Do not run any database-writing command against
production without an independently reviewed and approved operational change.

## Environment Variables (.env)

| Key | Purpose | Fallback behaviour |
| --- | --- | --- |
| `DATABASE_URL` | Neon/Postgres connection string | Local PG via PGHOST/PGUSER/... |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional shared, atomic rate-limit counters for multi-instance/Vercel deployments | Bounded in-process limits (per server instance) |
| `JWT_SECRET` | Token signing for sellers/admins | Dev default (change in production) |
| `MTN_MOMO_SUBSCRIPTION_KEY` / `MTN_MOMO_COLLECTION_USER_ID` / `MTN_MOMO_COLLECTION_API_KEY` | MTN MoMo collections + disbursements (primary for MTN numbers) | MTN dry-run mode (simulated success) |
| `MTN_MOMO_TARGET_ENVIRONMENT` | `sandbox` vs `mtn-ghana` | `sandbox` |
| `PAYMENT_FALLBACK_ENABLED` | Retry failed MTN legs once via Hubtel | `true` |
| `HUBTEL_CLIENT_ID` / `HUBTEL_CLIENT_SECRET` | Hubtel fallback + Telecel/AT traffic | Dry-run mode (simulated success) |
| `HUBTEL_MOMO_DISBURSEMENT_MERCHANT_ACCOUNT` | Payout merchant account number | Required for live payouts |
| `MNOTIFY_API_KEY` | mNotify transactional SMS | Dry-run mode (logged, not sent) |
| `RISK_THRESHOLD_GHS` | Payouts at/above this need admin review | `5000` |
| `PORT` | API port | `4000` |
| `PLATFORM_DOMAIN` | Platform apex domain for subdomains | `didwaghana.com` (falls back to `ROOT_DOMAIN`, then `didwaghana.com`) |
| `PLATFORM_URL` | Public origin for PDF/QR verification links | `https://didwaghana.com` |
| `ROOT_DOMAIN` | Apex used by the Host resolver (dev: `localhost:5173`) | `didwaghana.com` |
| `DOMAIN_FALLBACK_ORIGIN` | Cloudflare for SaaS fallback origin that sellers point **both** `@` and `www` at with a CNAME (or ALIAS/ANAME) | `fallback.<PLATFORM_DOMAIN>` (`fallback.didwaghana.com`) |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ZONE_ID` | Cloudflare for SaaS custom-hostname registration (BYOD) | dry-run when unset |
| `VERCEL_AUTH_TOKEN` / `VERCEL_PROJECT_ID` | Registers the merchant hostname on the Vercel project so the Edge Network completes the SSL handshake. **Optional** - unset skips the leg with a warning | dry-run when unset |
| `VERCEL_TEAM_ID` | Only for team-owned Vercel projects (sent as `?teamId=`) | empty |
| `VERCEL_API_VERSION` | Vercel REST API version. `v10` is retired and answers 404 | `13` |
| `CNAME_TARGET` | Self-hosted / Caddy target only - no longer the record shown to sellers | Vercel project CNAME, e.g. `01c53a14e266ef4f.vercel-dns-017.com`; else `cname.<PLATFORM_DOMAIN>` |

### Storefront payment providers

Merchants configure their own Paystack, Hubtel or Moolre credentials under
Payment Settings; these are encrypted at rest and are separate from the
platform's managed Paystack account. Moolre uses its hosted checkout in the
selected sandbox/live environment. Set the wallet callback URL in Moolre to
`https://<your-api-origin>/api/webhooks/moolre` and provide its callback signing
secret in the merchant settings. Moolre orders are only marked paid after the
signed callback matches the order reference, wallet account and GHS amount.

### SEO and sitemaps

- `https://<PLATFORM_DOMAIN>/sitemap.xml` lists the public marketing pages and
  active stores that use platform subdomains. A store's own
  `/sitemap.xml` lists its public storefront pages and active products; custom
  domains therefore publish their sitemap on their own host.
- `/robots.txt` is generated for the requested host and points crawlers to the
  matching sitemap. The Vercel rewrites forward both SEO files to the Express
  routes in `routes/seoRoutes.js`.
- Marketing-page canonical, title, description, and social-card metadata live
  with each page. Seller/admin routes and private storefront flows are marked
  `noindex`; cart, checkout, and order-tracking URLs are excluded from store
  sitemaps.
- Platform contact details, public social links, WhatsApp support visibility,
  and separate seller/affiliate group invite links are managed by super admins
  under **Configuration → Platform contact & links**. The public marketing
  footer and support links read these settings from the API.
- Run `npm run test:seo` to validate sitemap generation rules and the SEO route
  configuration.

### API rate limits

The API has a global per-IP limit, stricter limits for sign-in and verification,
and dedicated limits for public orders, contact submissions, domain searches,
and affiliate/partner payouts. Partner application and sign-in endpoints also
use the authentication limit. The limiter uses Express's resolved client IP rather
than trusting a raw `X-Forwarded-For` value. Configure both
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production to share
counters across Vercel/server instances; without them, limits are process-local
and do not aggregate across instances. If the configured shared store is
unavailable, requests fail closed. Run `npm run test:rate-limit` to exercise
the limiter.

### Strategic partner program

The ambassador and strategic partner program is separate from the single-tier
affiliate program. It is implemented in the existing React/Vite SPA and Express
API (not Next.js middleware): `partner.<PLATFORM_DOMAIN>` is classified as a
reserved platform host and displays the partner portal, while Central Admin
manages applications, individual override rates, network views, and MoMo payout
decisions under **Configuration > Strategic partners**.

The partner dashboard's active-merchant count includes both merchants directly
attributed to the partner and merchants referred by affiliates recruited into
the partner's network.

Apply the canonical base schema and affiliate migrations before the partner
migration. In production, run `db:partners` once with `DATABASE_URL` set to the
same production database used by the API; do not rely on the app's automatic
base-schema setup to apply program migrations.

```bash
npm run db:init
node scripts/applyAffiliateMigration.js
npm run db:partners
```

`npm run db:partners` checks that the base and affiliate tables exist before
applying migrations 004 through 007, then verifies all four partner tables.
Migration 006 enforces unique non-reversed affiliate commission transaction
references, which is required for idempotent subscription commission settlement.
It stops with an explicit error if duplicate active transaction references need
review before the unique index can be created. Migration 007 also credits
already-paid subscriptions to directly referred merchants using each partner's
current merchant override rate, then records future paid subscriptions
automatically. If the
partner application endpoint returns `relation "partners" does not exist`,
apply these migrations to the API's configured production database and retry
the request.

Tier 1 accrues on each paid subscription and paid order's gross amount for a
merchant directly attributed to an approved partner. Tier 2 accrues on the
earned commission amount in `affiliate_commissions` for affiliates recruited
by that partner. Database triggers create idempotent ledger entries for paid
subscriptions, orders, and affiliate commissions; affiliate commission reversals
reverse the matching partner entry, and partial managed-payment refunds
proportionally reduce the merchant GMV override. Partner payout requests
reserve available earnings and remain pending until an administrator records
the completed MoMo transfer reference or rejects the request with a reason.
The payout is a manual admin release; no MoMo transfer is sent automatically.
Applications start pending and partner login becomes available only after
Central Admin approval.

Partner applicants must choose a unique 3-20 character alphanumeric referral
code; codes are normalized to uppercase. Merchant and affiliate referral links
carry the partner's code as `?ref=...&source=partner`. Both signup forms prefill
a referral-code field, and merchant signup uses the source marker to apply the
correct partner or affiliate attribution when referral codes overlap.

Partner codes and landing-page slugs are created at application time. Direct
merchant links use `https://<PLATFORM_DOMAIN>/p/<partner-slug>`; affiliate
recruitment links use `https://affiliate.<PLATFORM_DOMAIN>/affiliate/signup?ref=<partner-code>`.
Merchant signup attribution is retained in an HTTP-only, 30-day cookie shared
across the platform apex. The most recently clicked partner or affiliate link
replaces the other attribution cookie, preventing a merchant from being counted
as both a direct tier-1 referral and an affiliate referral.

`npm run test:partners` checks routing, attribution, ledger, admin, payout,
migration, and outreach-template wiring without connecting to a database.

### Responsive behaviour

Three tiers, one definition, shared by the app shell and the storefront
(`src/lib/responsive.js`):

| Tier | Width | Storefront grid | Footer |
| --- | --- | --- | --- |
| Mobile | `< 480px` | 2 columns | 1 column |
| Tablet | `480 - 768px` (inclusive) | 3 columns | 2 columns |
| Desktop | `> 768px` | 4 columns | 4 columns |

Two different mechanisms drive them, and the distinction matters:

- **The shell** (dashboard, admin, marketing) uses Tailwind `sm:` / `md:` /
  `lg:`. Those measure the browser window, which is correct for chrome that
  always fills it.
- **The storefront** measures its own container with a `ResizeObserver`
  (`useContainerTier`). It renders both full-bleed on a phone *and* inside the
  fixed 375/768/1024px device frames in the theme customizer, so a media query
  there would report the host window and preview the wrong layout.

Pinch-to-zoom is disabled. This needs **both** halves: the viewport meta tag
(`maximum-scale=1, user-scalable=no`), which iOS Safari ignores, and
`touch-action: manipulation` in `src/index.css`, which is what actually works
on a phone. Removing only the meta tag silently re-enables zoom on iOS.
Mobile form fields are floored at 16px to stop iOS zooming a form when an input
is focused, and `safe-area-inset-*` keeps fixed bars clear of the notch.
| `VITE_PLATFORM_DOMAIN` | Browser-side apex for seller storefront URLs - **fallback only**, the API's own apex wins (see `src/config.js`) | `VITE_`-prefixed mirror of `PLATFORM_DOMAIN` (`didwaghana.com`) |
| `VITE_PLATFORM_PHONE` | Legacy variable; public platform contact details are managed at `/admin/platform-settings` | `+233 20 123 4567` |
| `VITE_PREVIEW_HOSTS` | Host suffixes treated as platform traffic (preview URLs) | empty - nothing is exempt by default |
| `ENABLE_CRON` | Start the billing scheduler | `false` |
| `CLIENT_URL` | CORS origin for the PWA | `*` |

Without gateway keys the platform runs fully in dry-run: payments simulate
success, SMS is logged to the server console. Perfect for local development.

## Project Structure

```
config/database.js            Neon pool, withTransaction(), pingDb()
middleware/authMiddleware.js  JWT seller/admin guards
routes/
  billingRoutes.js            Registration, login, trial status, plans
  analyticsRoutes.js          KPIs + 6-month Recharts series
  posRoutes.js                POS sales, loyalty, rider COD reconciliation
  payoutRoutes.js             Instant MoMo cashout + admin review
  whatsappInvoiceRoutes.js    Buyer checkout, order lifecycle, PDF receipts
  inventoryRoutes.js          Products, variants, stock, low-stock SMS
  domainRoutes.js             Host resolution, custom domains, Caddy ask
services/
  mtnMomoService.js           MTN MoMo collections + disbursements (status polling)
  paymentRouter.js            2-way routing: MTN-first, one Hubtel retry on failure
  hubtelService.js            Telecel/AT traffic + Hubtel fallback leg
  smsService.js               mNotify templates (welcome, trial, payout, stock)
  pdfService.js               PDFKit receipt with QR code
jobs/billingCron.js           Day 11 reminder / Day 14 PAST_DUE / Day 17 suspend
db/schema.sql                Single canonical schema, tables, indexes, trigger
db/applySchema.js            Automatic, idempotent schema applier (runs on first query)
scripts/dbInit.js             Manual schema applier (npm run db:init)
scripts/dbReset.js            Guarded destructive reset (npm run db:reset)
scripts/dbSeed.js             Demo data (npm run db:seed)
scripts/e2eTest.js            Full 37-assertion end-to-end suite
src/                          React PWA (pages, components, SVG icons)
public/                       manifest.webmanifest, sw.js, favicon.svg
```

## Platform Modules

| # | Module | Where | Highlights |
| --- | --- | --- | --- |
| 1 | 14-day free trial | `routes/billingRoutes.js`, `jobs/billingCron.js`, DB trigger | Auto `trial_ends_at` on register, mNotify welcome SMS, Day 11 reminder, Day 14 PAST_DUE, Day 17 suspend |
| 2 | Analytics & loyalty | `routes/analyticsRoutes.js`, `src/pages/SellerAnalytics.jsx`, `LoyaltyCheckout.jsx` | Revenue/AOV/paid-orders KPIs, 6-month Recharts trend, points per GHS with checkout redemption |
| 3 | Instant payouts | `routes/payoutRoutes.js`, `paymentRouter.js`, `mtnMomoService.js`, `hubtelService.js` | `available_balance` vs `pending_balance`, `SELECT ... FOR UPDATE` locking, MTN-first disbursement under GHS 5,000 with one Hubtel retry on failure, `provider`/`fallback_used` recorded per payout, admin review above |
| 4 | Offline POS & COD | `routes/posRoutes.js`, `SellerPOS.jsx`, `POSCart.jsx` | Cash/MoMo register sales (MoMo collections are MTN-first with Hubtel fallback), atomic stock decrement, Rider Transit Balance with one-click reconciliation |
| 5 | WhatsApp & PDF invoices | `routes/whatsappInvoiceRoutes.js`, `pdfService.js` | Cart-to-`wa.me` structured payload, stock reservation, cancel-restock, PDFKit receipts with QR verification tokens |
| 6 | Variants & low-stock SMS | `routes/inventoryRoutes.js`, `SellerInventory.jsx` | Required product category with existing-category suggestions, multi-option variants (size/colour/SKU), custom thresholds, alert latch prevents duplicate SMS, re-arms after restock |
| 7 | Domains & SSL | `routes/domainRoutes.js` | Host-header tenant resolution (`custom_domain` or `subdomain_slug`), CNAME instructions, Caddy on-demand TLS `/api/domains/caddy-ask` |
| 8 | Affiliate portal | `routes/affiliateApiRoutes.js`, `src/pages/affiliate/` | Reserved `affiliate.<PLATFORM_DOMAIN>` host, affiliate-only sign-in/signup, referral dashboard and cookie-based attribution; transactional email/SMS for account, referral, commission and payout events; audited admin payout review |
| 9 | Seller assistant | `routes/didwaAiRoutes.js`, `services/didwaAiService.js`, `services/didwaAiContextService.js`, `src/components/ai/`, `mobile/src/components/ai/` | Seven allowlisted seller actions; local order parsing/product copy; inventory, sales, and order summaries; bounded tenant-scoped context readiness; no external AI API |

## API Surface

```
POST   /api/billing/register          Register store (trial auto-starts)
POST   /api/billing/login             Seller login -> JWT
POST   /api/affiliate/signup          Create an affiliate account
POST   /api/affiliate/login           Affiliate login -> affiliate-scoped JWT
GET    /api/admin/affiliate-payouts   Admin list of affiliate payout requests
PATCH  /api/admin/affiliate-payouts/:id  Admin marks a pending payout paid or rejected
GET    /api/billing/status            Trial countdown + lifecycle state
GET    /api/analytics/dashboard       KPIs, monthlyTrend, recentOrders, operations
GET    /api/pos/loyalty/:phone        Points balance + redeemable GHS value
POST   /api/pos/sales                 Log POS sale (CASH/MOMO) - decrements stock
POST   /api/pos/riders/dispatch       Hand COD orders to a rider
POST   /api/pos/riders/:id/reconcile  Move transit cash into wallet
GET    /api/payouts/summary           Wallet balances + payout stats
POST   /api/payouts/request           Instant MoMo cashout (row-locked)
POST   /api/orders/storefront/checkout Buyer cart -> order + WhatsApp deep link
PATCH  /api/orders/:id/status         PAID (wallet+loyalty) / CANCELLED (restock)
GET    /api/orders/:id/receipt        PDF receipt (seller JWT or ?token= HMAC share link)
GET    /api/inventory/products        Catalog with variants
POST   /api/inventory/products        Create product; every variant requires a whole-number stockQuantity (0 is valid)
GET    /api/ai/products               Active products for a seller's copy action
POST   /api/ai/gateway                Allowlisted system-generated seller actions only
PATCH  /api/inventory/variants/:id/stock  Adjust stock (delta or absolute)
GET    /api/inventory/low-stock       Below-threshold report
GET    /api/public/orders/:orderIdOrNumber  Track by order ID or order number
GET    /api/public/orders/track?phone=&slug=  Track latest store order by checkout phone
GET    /api/domains/my                Subdomain, custom domain, DNS + Caddyfile
PUT    /api/domains/my                Attach/remove custom domain
GET    /api/domains/caddy-ask?domain= On-demand TLS gate for Caddy
GET    /health                        Liveness + DB connectivity probe
```

All seller/admin routes require `Authorization: Bearer <jwt>`. Every query is
scoped by `store_id` from the token - cross-tenant reads are impossible by
construction (verified in the e2e suite).

### DiDwa system-generated seller assistant

`/api/ai/products` and `/api/ai/gateway` require a seller JWT and a
non-suspended store; phone verification is not required. The gateway accepts
only the seven action IDs in `config/didwaAiActions.js`. WhatsApp text is
accepted only for order parsing; off-script text receives the DiDwa Support
notice using the support email and phone configured in the admin platform
settings. Order parsing and product copy use local deterministic code and
templates; no external AI API or model is called. Inventory, paid-sales, and
order-status summaries use store-scoped aggregates and omit buyer personal
details. Balance data is read from the managed-payment ledger, and payout
requests reuse the verified-wallet, balance-locked manual-review flow.

`services/didwaAiContextService.js` prepares bounded, server-only context for a
future conversational model. It combines the current seller's catalog,
inventory and business aggregates with an explicit allowlist of public platform
contact details, Ghana delivery regions, and managed-payment policy. It excludes
customer records, payout destinations, admin credentials, and other stores'
data. The context is not exposed through an API endpoint or sent to a model.
DiDwa currently has no LLM runtime; conversational LLM responses remain
unavailable until a local or internal runtime is provisioned and reviewed.

## Testing

```bash
node scripts/e2eTest.js     # 37 assertions across all 7 modules
node scripts/routeTest.js   # 44 route-table assertions (no server, no DB)
npm run test:didwa-ai       # seller gate, action whitelist, parser, and copy templates
npm run test:uploads        # storage guards, signed-URL contract, bucket CORS policy
npm run test:domain-dns     # the DNS records sellers are told to create (no A records)
npm run r2:cors             # live R2 probe: bucket policy + browser preflight + PUT
```

The suite registers two fresh stores and asserts: trial trigger + welcome SMS,
catalog creation, POS sale with loyalty redemption, oversell rejection (409),
instant payout with balance debit, large-payout review queue, WhatsApp checkout
to PAID with wallet credit, cancellation restock, PDF receipt magic bytes,
custom-domain attach plus Caddy ask 204/403, and strict tenant isolation.

## Production Notes

- **Vercel + Cloudflare (current setup):** `didwaghana.com`, `www` and
  `*.didwaghana.com` are added to the Vercel project, while the zone stays on
  Cloudflare with the wildcard proxied. The Vercel wildcard entry is mandatory:
  without it every storefront subdomain fails with Cloudflare error 525.
  See "Domain, DNS and customer domains" below for the record table.
- **Self-hosted alternative:** serve the API behind Caddy with
  `on_demand_tls { ask ... }` pointed at `/api/domains/caddy-ask`; wildcard
  `*.didwaghana.com` plus per-store custom domains then receive certificates
  automatically.
- Set `ENABLE_CRON=true` on exactly one instance so billing jobs run once.
  On Vercel this is unnecessary - the platform Cron hits `/api/cron/billing`.
- `CRON_SECRET` must be set in production. Without it Vercel sends no auth
  header *and* the handler skips verification, so `/api/cron/billing` becomes a
  public endpoint that can trigger the whole billing cycle on demand.
- Swap the dry-run gateway modes for live keys in `.env` when ready
  (MTN MoMo for MTN numbers, Hubtel for Telecel/AT + fallback);
  no code changes are needed.

## Deploy on Vercel

The repo ships with Vercel configuration in place - no scaffolding needed:

| Concern | File / mechanism |
| --- | --- |
| Frontend (PWA) | `npm run build` emits `dist/`, served from Vercel's edge |
| Backend (Express) | `api/index.js` wraps the whole modular app in one Node function |
| API routing | `vercel.json` rewrites `/api/(.*)` and `/health` to that function |
| SPA fallback | `/(.*)` rewrites to `/index.html`; static assets in `dist/` win first |
| Billing cron | Vercel Cron calls `/api/cron/billing` daily (`0 8 * * *` per `vercel.json` - Vercel Cron is always UTC and Ghana is GMT+0, so this fires at 08:00 Accra; `ENABLE_CRON=true` only matters when self-hosting) |
| DB pool | `config/database.js` auto-tunes for Vercel (`PGPOOL_MAX=3`, smaller gateway timeouts) |

### 1. Push the repo to GitHub and import it in Vercel

Vercel auto-detects the framework (Other), the build command (`npm run build`)
and the output directory (`dist`). No code changes required.

### 2. Set environment variables (Project Settings -> Environment Variables)

| Key | Value |
| --- | --- |
| `DATABASE_URL` | **Neon pooled** connection string (`-pooler`) so many serverless instances share the connection budget |
| `JWT_SECRET` | Long random string (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) |
| `CRON_SECRET` | Long random string - Vercel sends it as `Authorization: Bearer` on cron hits |
| `HUBTEL_CLIENT_ID` / `HUBTEL_CLIENT_SECRET` / `HUBTEL_MERCHANT_ACCOUNT` | Live MoMo keys (omit to stay in dry-run) |
| `MTN_MOMO_SUBSCRIPTION_KEY` / `MTN_MOMO_COLLECTION_USER_ID` / `MTN_MOMO_COLLECTION_API_KEY` | Live MTN MoMo keys (omit to keep MTN in dry-run) |
| `MTN_MOMO_TARGET_ENVIRONMENT` | `sandbox` for testing, `mtn-ghana` for live traffic |
| `MNOTIFY_API_KEY` | Live SMS key (omit to stay in dry-run) |
| `PLATFORM_DOMAIN` | Platform apex domain, `didwaghana.com` (no protocol). Falls back to `ROOT_DOMAIN`, then to `didwaghana.com`, so a missing value never declassifies the apex |
| `VITE_PLATFORM_DOMAIN` | Same value. Baked into the bundle at build time, so redeploy after changing it. It is only the fallback: the client adopts the apex reported by `GET /api/domains/resolve`, so a stale value here can no longer show a wrong storefront URL in the dashboard |
| `VITE_PREVIEW_HOSTS` | Optional comma separated host suffixes treated as platform traffic (e.g. `vercel.app` on Preview deployments); those hosts render the marketing site instead of a storefront |
| `PLATFORM_URL` | `https://didwaghana.com` (used for PDF verification links) |
| `ROOT_DOMAIN` | `didwaghana.com` (apex used by the Host-header resolver) |
| `CNAME_TARGET` | The project-specific CNAME from your Vercel domain card - only for self-hosted/Caddy setups |
| `DOMAIN_FALLBACK_ORIGIN` | The Cloudflare for SaaS fallback origin shown to sellers in the DNS table (`fallback.didwaghana.com`). Add it to the Vercel project domains if you self-host, or leave it unset to derive it from `PLATFORM_DOMAIN` |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET` | Cloudflare R2 credentials + bucket (`didwa-media`) for seller photos and store logos. The access key can stay Object Read & Write; the bucket CORS policy is applied separately, see "Media uploads (Cloudflare R2)" below |
| `R2_PUBLIC_URL` | The bucket's public custom domain, `https://media.didwaghana.com`. Must be Cloudflare-proxied, because delivery goes through `/cdn-cgi/image/...`. Image Transformations must be enabled on the zone, or set `R2_IMAGE_RESIZE=off` |
| `R2_ALLOWED_ORIGINS` | Optional. Comma-separated browser origins allowed to upload, or `*` (default). `R2_CHECK_ORIGIN` picks the origin `npm run r2:cors` probes with |

### 3. Cron job & auth

`vercel.json` declares the cron under `crons: [{ path: "/api/billing/cron", schedule: "0 8 * * *" }]`.
Vercel includes `Authorization: Bearer <CRON_SECRET>` automatically **when the
`CRON_SECRET` variable exists on the project**, and the endpoint rejects
requests without the correct secret. The daily run executes the full billing
cycle: day-11 renewal reminders, day-14 `PAST_DUE`, and day-17 suspension.

### 4. Domain, DNS and customer domains (didwaghana.com on Cloudflare + Vercel)

Add the apex, `www` and the wildcard to the Vercel project (Project -> Settings ->
Domains): `didwaghana.com`, `www.didwaghana.com` and `*.didwaghana.com`. The
wildcard entry is what makes every seller subdomain resolve, so do not skip it.

Vercel issues a **project-specific CNAME** (for example
`01c53a14e266ef4f.vercel-dns-017.com`) rather than the legacy
`cname.vercel-dns.com`, and marks it as "DNS Change Recommended" until you
create the record. Copy the exact value from the Vercel domain card - it is
unique per project. Then create these records in the Cloudflare zone, all pointed
at the value Vercel gave you:

| Type | Name | Content | Proxy | Why |
| --- | --- | --- | --- | --- |
| CNAME | `@` | `01c53a14e266ef4f.vercel-dns-017.com` (your value) | Proxied | Cloudflare flattens the apex, so no A record is needed |
| CNAME | `www` | same value | Proxied | Vercel provisions the certificate |
| CNAME | `*` | same value | **Proxied (orange cloud)** | Storefront subdomains (`slug.didwaghana.com`) |

Using a CNAME at the apex is only possible because Cloudflare performs CNAME
flattening. It also means you never have to maintain Vercel's apex IPs
(`76.76.21.x`), which change without notice. If you would rather not rely on
flattening, Vercel's domain card will also show the A-record values it accepts.

Two ways to get SSL on the wildcard, and they are mutually exclusive:

- **Cloudflare proxy (recommended here).** Keep the zone's nameservers at
  Cloudflare and leave the `*` record proxied. Cloudflare Universal SSL covers
  `didwaghana.com` and `*.didwaghana.com` (one level), so storefront subdomains
  are served over HTTPS. Remove any `AAAA` records for the apex and never use
  the "Flexible" mode - it causes redirect loops against Vercel.
- **Vercel nameservers.** Vercel issues its own wildcard certificates only when
  the zone is delegated to `ns1.vercel-dns.com` / `ns2.vercel-dns.com`, because
  wildcard certificates need the DNS-01 challenge and Vercel cannot create that
  record in a zone it does not control. Domains registered through Cloudflare
  Registrar cannot change nameservers, so this needs a registrar transfer.

Origin-leg TLS is the subtle part. With external DNS Vercel cannot present a
certificate matching `slug.didwaghana.com`, so `Full (strict)` can fail with
**526**, while `Full` accepts the origin without validating it. Start with
`Full` (still encrypted), or give the wildcard a Cloudflare-for-SaaS custom
hostname whose fallback origin is `didwaghana.vercel.app` - then Cloudflare
validates a real origin certificate and `Full (strict)` works.

Notes:

- Seller custom domains are pointed at the **Cloudflare for SaaS fallback
  origin** (`DOMAIN_FALLBACK_ORIGIN`, default `fallback.<PLATFORM_DOMAIN>`), not
  at a Vercel CNAME: both `@` and `www` get a CNAME (or ALIAS/ANAME) to that
  host. An A record to a Cloudflare edge address is what produced Error 1000
  ("DNS points to prohibited IP"), so the platform emits no A record at all - see
  `npm run test:domain-dns`, which pins the table, the `/api/domains/verify`
  instructions and the accepted target together.
- The verification endpoint recognises the fallback origin, the self-hosted
  `CNAME_TARGET`, the project-scoped Vercel targets, the legacy
  `cname.vercel-dns.com`, Vercel's apex IPs and Cloudflare-proxied records, so
  verification keeps working whichever shape a merchant's registrar produces.
- The tenant resolver (`middleware/domainMiddleware.js`) maps the `Host` header
  to `stores.custom_domain` or `stores.subdomain_slug`, so storefronts work the
  same behind Cloudflare or Vercel - both preserve the `Host` header.
- The Cloudflare-for-SaaS flow in `services/domainService.js`
  (`CLOUDFLARE_ZONE_ID` + `CLOUDFLARE_API_TOKEN`) targets the real
  `didwaghana.com` zone, so keep the zone on Cloudflare if you want that
  automated custom-hostname provisioning.

Domain purchases and the Scale annual domain benefit use live OpenProvider
availability; if OpenProvider is not configured or cannot verify a name, the
search fails closed rather than displaying simulated availability. Registrar
orders also require an existing OpenProvider contact handle in
`OPENPROVIDER_OWNER_HANDLE` (the admin, technical, and billing roles default to
that handle). In the super-admin **Domain pricing** page, refresh the
OpenProvider TLD quotes, set the USD/GHS rate, and configure markup or fixed
retail prices. An optional GHS wholesale cost overrides conversion of the live
quote. Quotes are stored with their original currency and timestamp.

Annual Scale subscribers can claim an eligible standard-priced domain in the
domain manager after payment settles. Registration count, term, USD price cap,
renewal availability, and per-TLD eligibility are configurable in the same
super-admin page. Domain registrar auto-renew remains off: after manually
renewing Scale, the seller must request the included domain renewal from the
domain manager. If Scale lapses, the included renewal is unavailable.

### 5. Serverless caveats (already handled)

- **Balance safety** - wallet rows are locked with `SELECT ... FOR UPDATE`, and
  gateway failures are handled inside the same transaction, so double-spend is
  impossible even on concurrent invocations.
- **Timeout budget** - live Hubtel and mNotify calls get an 8s cap inside
  Vercel (Hobby functions die at 10s), while local runs keep the full 15-25s.
- **Local manifest** - `public/sw.js` + `public/manifest.webmanifest` are
  copied verbatim into `dist/`, so the installed PWA works identically on the
  Vercel deployment URL.
- On a Pro plan you may raise the ceiling via
  `vercel.json` -> `"functions": { "api/index.js": { "maxDuration": 30 } }`.

### 6. Media uploads (Cloudflare R2)

Seller photos and store logos are uploaded straight from the browser to R2 with a
short-lived presigned PUT, so image bytes never pass through the serverless
function. Two things must be true, and only the first is a credential:

| Requirement | Why |
| --- | --- |
| An **Object Read & Write** R2 API token plus the bucket name in the env vars | The server signs the PUT and re-checks (`HeadObject`) what actually landed |
| A **CORS policy on the bucket** | The browser PUTs to `<bucket>.<account>.r2.cloudflarestorage.com`, a different origin from the storefront, so it sends an OPTIONS preflight first. R2 returns no `Access-Control-Allow-Origin` header without a bucket rule, so the PUT is never sent: the seller gets a generic upload error, the console shows `blocked by CORS policy` / `net::ERR_FAILED`, and nothing at all reaches the bucket |

The policy lives in `services/storage.js` (origins, methods and headers) and is
applied with a script, so it cannot drift from what the uploader actually sends:

```bash
npm run r2:cors -- --apply    # write the policy the app expects to R2_BUCKET
npm run r2:cors               # diagnose: preflight + real PUT/DELETE round trip
npm run r2:cors -- --show     # print the policy currently on the bucket
```

The diagnostic signs a real PUT with the same code the API uses, sends the
preflight a browser would send, performs the upload, and deletes the probe
object afterwards. If the key cannot write bucket configuration, it prints the
JSON to paste into Cloudflare dashboard -> R2 -> bucket -> Settings -> CORS
Policy instead.

`R2_ALLOWED_ORIGINS` narrows the policy (for example
`https://didwaghana.com,https://*.didwaghana.com,http://localhost:5173`); the
default is `*`. That is deliberate: the origin is not what grants write access -
a valid 15-minute presigned URL is, and one can only be obtained by a signed-in
seller - while sellers reach their dashboard through custom domains that no
fixed origin list can enumerate in advance.

Delivery is public and read-only through `media.didwaghana.com` (the bucket's
custom domain, set as `R2_PUBLIC_URL`), so one stored key serves the product
card, the hero image, the logo and the browser-tab icon:

```bash
# what services/storage.js builds for a stored key
https://media.didwaghana.com/cdn-cgi/image/width=640,height=640,fit=scale-down,quality=75,format=auto/stores/<store>/products/<id>.jpg
https://media.didwaghana.com/stores/<store>/products/<id>.jpg   # original, no options
```

Two things to know about that first URL:

- The options are `key=value`, comma separated. A colon form (`width:640`) is
  not parsed by Cloudflare and 404s - so it is asserted in `npm run test:uploads`,
  not left to chance.
- **Image Transformations must be enabled for the zone** (Cloudflare dashboard ->
  Images -> Transformations). `npm run r2:cors` checks the real rendition URL and
  says so if it 404s. If you would rather not enable it, set
  `R2_IMAGE_RESIZE=off` and delivery serves the originals instead - images keep
  working, at the cost of bandwidth.

Reads need no CORS policy (`<img>`/`<link rel="icon">` are not CORS-checked), and
the public host answers `200` with `access-control-allow-origin: *` anyway;
writes are the only half that needs the bucket rule above.

> Tip: run `npx vercel` locally for a preview deployment; every push to your
> git branch redeploys automatically.
