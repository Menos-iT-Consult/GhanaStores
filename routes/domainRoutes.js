/**
 * DiDwa - Custom Subdomain & Custom Domain Routing
 * MODULE 7:
 *  - Host-header middleware maps incoming requests to a tenant via
 *    stores.custom_domain OR stores.subdomain_slug.
 *  - Sellers attach custom domains; DNS (CNAME) instructions and dynamic
 *    SSL provisioning guidance (Caddy on-demand TLS) are returned inline.
 *  - Exposes the standard ACME/Caddy "ask" endpoint used to decide whether
 *    a certificate should be issued on demand.
 */
import { Router } from 'express';
import { promises as dns } from 'node:dns';
import { query, withTransaction } from '../config/database.js';
import { requireSeller } from '../middleware/authMiddleware.js';
import { adminDomain, classifyHost, resolveTenantStore, platformDomain } from '../middleware/domainMiddleware.js';
import { RENDITIONS, buildDeliveryUrl, productImageUrl } from '../services/storage.js';
import { loadPricingCatalog, priceDomainForPurchase, tldOf } from '../services/domainPricing.js';
import { normalizeSubdomain, subdomainProblem } from '../services/subdomainSlug.js';
import * as domainService from '../services/domainService.js';

/** Lowercase, strip scheme/path/whitespace - the canonical form of a domain. */
function cleanDomainName(value) {
  return String(value || '')
    .toLowerCase().trim()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/\.$/, '');
}

const router = Router();

// Backward-compatible re-export: the resolution logic now lives in
// middleware/domainMiddleware.js (per the module spec).
export const resolveStoreFromHost = resolveTenantStore;

// Shares the Host classifier's apex resolution (PLATFORM_DOMAIN -> ROOT_DOMAIN
// -> platform default) so seller-facing DNS instructions never degrade to a
// bare `cname.` when the environment variable is missing.
const PLATFORM_DOMAIN = platformDomain();
const ROOT_DOMAIN = (process.env.ROOT_DOMAIN || 'localhost:5173').split(':')[0];
// Falls back to a subdomain OF THE PLATFORM DOMAIN so white-label deploys
// only need to set PLATFORM_DOMAIN (override with an explicit CNAME_TARGET).
const CNAME_TARGET = process.env.CNAME_TARGET || `cname.${PLATFORM_DOMAIN}`;
/* Sellers point BOTH their root and www at the Cloudflare for SaaS fallback
   origin - a hostname this platform owns. The record contract itself lives in
   services/domainService.js so the instructions the UI renders, the payload the
   API returns and the target the verifier accepts cannot drift apart. An A
   record to a Cloudflare edge IP is what produced Error 1000 ("DNS points to
   prohibited IP"), so nothing in the platform emits one any more. */
const FALLBACK_ORIGIN = domainService.fallbackOrigin;
const DNS_RECORDS = domainService.dnsRecordsFor(FALLBACK_ORIGIN);
const ROOT_CNAME_NOTE = domainService.ROOT_CNAME_NOTE;
// Vercel's DNS targets. Vercel now issues a project-specific CNAME such as
// `01c53a14e266ef4f.vercel-dns-017.com`; `cname.vercel-dns.com` is the legacy
// target and still works. Every shape must be recognised, otherwise custom-domain
// verification rejects domains that Vercel has told the seller to point here.
const VERCEL_CNAME = 'cname.vercel-dns.com';
/** True when a resolved CNAME target belongs to Vercel's DNS estate. */
function isVercelCnameTarget(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (h === VERCEL_CNAME || h.endsWith(`.${VERCEL_CNAME}`)) return true;
  // Project-scoped targets: <hash>.vercel-dns-NNN[.cname.vercel-dns.com]
  if (/^(?:[a-z0-9-]+\.)*vercel-dns-\d{2,4}\.(com|net)$/.test(h)) return true;
  if (h.endsWith('.vercel-dns.com')) return true;
  return false;
}

/**
 * True when a resolved CNAME target is a host this platform actually tells
 * merchants to use: the Cloudflare for SaaS fallback origin, the self-hosted
 * CNAME_TARGET, or a Vercel target (kept so a deployment that is still
 * instructed by Vercel keeps verifying).
 */
function isPlatformDnsTarget(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  return h === FALLBACK_ORIGIN
    || h === String(CNAME_TARGET).toLowerCase()
    || isVercelCnameTarget(h);
}
const VERCEL_APEX_IPS = new Set(['76.76.21.21', '76.76.21.22', '76.76.21.61', '76.76.21.98', '76.76.21.241', '76.76.21.242']);
// Cloudflare returns its anycast edge addresses when a record is orange-clouded,
// so a proxied record cannot be matched to a real target by IP alone.
const CNAME_PROXY_IP_RANGES = ['104.16.', '104.17.', '104.18.', '104.19.', '104.20.', '104.21.', '104.22.', '104.24.', '172.64.', '173.245.', '103.21.', '103.22.', '103.31.', '141.101.', '190.93.240.'];

const DOMAIN_RE = /^(?!-)(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;

function normalizeDomain(value) {
  // Delegates to the service so the value stored, the value compared and the
  // host the resolver matches on can never disagree - that disagreement is what
  // produced a connected domain that rendered "Store Not Found".
  return domainService.canonicalDomain(value);
}

/** The apex plus its www. spelling - the two forms one domain can be stored as. */
function domainCandidates(value) {
  const apex = normalizeDomain(value);
  return apex ? [apex, `www.${apex}`] : [''];
}

function domainUrl(domain) {
  return domain ? `https://${domain}` : null;
}

/* ------------------------------ Public resolution ---------------------------- */
// Lets the SPA ask "who owns the domain I am browsing?" (storefront header).
router.get('/resolve', async (req, res, next) => {
  try {
    if (!req.tenantStore) {
      return res.json({
        tenant: null,
        platformDomain: req.platformDomain,
        // The admin host is platform traffic, not a tenant, so it answers here.
        isAdminHost: Boolean(req.isAdminHost),
        isPartnerHost: classifyHost(req.headers.host).host === `partner.${platformDomain()}`,
        adminDomain: adminDomain(),
        ...req.tenantInfo,
      });
    }
    const s = req.tenantStore;
    /* The active theme's template config, fetched HERE rather than left to the
       client's separate /api/store/theme/public call. That call only finishes
       after this response, so a storefront that waits for it has nothing to
       paint in between - the browser showed a blank screen before the splash.
       Returning the same two layers this endpoint already returns them in
       (template tokens, seller overrides) means resolveStorefrontTheme consumes
       them unchanged. Best-effort: a theme lookup failure must not fail host
       resolution, it just falls back to the schema defaults.
       A store with no active theme costs no query at all. */
    const template = s.active_theme_id
      ? await query(
        'SELECT name, config FROM theme_templates WHERE id = $1 LIMIT 1',
        [s.active_theme_id],
      ).then((r) => ({ name: r.rows[0]?.name || '', config: r.rows[0]?.config || {} })).catch(() => ({ name: '', config: {} }))
      : { name: '', config: {} };
    res.json({
      platformDomain: req.platformDomain,
      tenant: {
        id: s.id,
        name: s.name,
        subdomainSlug: s.subdomain_slug,
        customDomain: s.custom_domain,
        whatsappNumber: s.whatsapp_number,
        phone: s.phone,
        currency: s.currency,
        // Pre-resized URLs, so the client can set the browser tab icon before
        // the theme (and therefore the storefront render) has finished loading.
        logoUrl: buildDeliveryUrl(s.logo_url, RENDITIONS.logo),
        faviconUrl: buildDeliveryUrl(s.logo_url, RENDITIONS.favicon),
        /* Same shape as GET /api/store/theme/public, so the storefront can paint
           its splash in the seller's colours the instant this lands. */
        theme: {
          name: template.name,
          templateConfig: template.config || {},
          overrides: s.custom_theme_config || {},
        },
      },
      // A tenant host is never the admin host, but the client still needs the
      // canonical admin URL to redirect /admin to.
      isAdminHost: Boolean(req.isAdminHost),
      isPartnerHost: classifyHost(req.headers.host).host === `partner.${platformDomain()}`,
      adminDomain: adminDomain(),
      ...req.tenantInfo,
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------- Subdomain availability (signup) ----------------- */
/**
 * GET /api/domains/subdomain-available?slug=acme
 *
 * Public by necessity: a seller picks their address on the signup form, before
 * any session exists. It exposes only whether ONE slug is taken, which is the
 * same information the registration attempt itself would reveal.
 *
 * Returns { available, reason, slug } where reason is 'ok' | 'invalid' |
 * 'reserved' | 'taken'.
 */
router.get('/subdomain-available', async (req, res, next) => {
  try {
    const slug = normalizeSubdomain(req.query.slug);
    if (!slug) return res.json({ available: false, reason: 'invalid', slug: '' });
    /* Well-formedness and the reserved list are decided locally, so a nonsense
       slug costs no query. */
    const problem = subdomainProblem(slug);
    if (problem) return res.json({ available: false, reason: problem, slug });
    const { rows } = await query(
      'SELECT 1 FROM stores WHERE subdomain_slug = $1 LIMIT 1',
      [slug],
    );
    res.json({
      available: rows.length === 0,
      reason: rows.length === 0 ? 'ok' : 'taken',
      slug,
    });
  } catch (err) {
    next(err);
  }
});

/* --------------------- Public storefront catalog by slug --------------------- */
router.get('/storefront/:slug/products', async (req, res, next) => {
  try {
    // Matched on the same candidates the resolver uses (slug, or the apex and
    // its www. spelling). A case-sensitive `custom_domain = $1` here 404'd the
    // catalogue for a store the host resolver had just successfully matched,
    // which rendered as an empty shop on a perfectly working domain.
    const key = normalizeDomain(req.params.slug);
    const s = await query(
      `SELECT id, name, subdomain_slug, whatsapp_number, phone, momo_number, currency, status,
              public_email, public_phone, store_description, business_address, logo_url
         FROM stores
        WHERE LOWER(subdomain_slug) = LOWER($1)
           OR LOWER(custom_domain) = ANY ($2::text[])
        LIMIT 1`,
      [key, domainCandidates(key)],
    );
    const store = s.rows[0];
    if (!store || store.status === 'SUSPENDED') {
      return res.status(404).json({ error: 'Storefront not found.' });
    }
    const products = await query(
      `SELECT p.id, p.name, p.description, p.category, p.image_url, p.image_key,
              COALESCE(json_agg(json_build_object(
                'id', v.id, 'optionName', v.option_name, 'optionValue', v.option_value,
                'price', COALESCE(v.price_override, p.price),
                'stockQuantity', v.stock_quantity
              ) ORDER BY v.option_name, v.option_value)
              FILTER (WHERE v.id IS NOT NULL), '[]') AS variants
         FROM products p
         LEFT JOIN product_variants v ON v.product_id = p.id
        WHERE p.store_id = $1 AND p.is_active = TRUE
        GROUP BY p.id
        ORDER BY p.created_at DESC`,
      [store.id],
    );
    res.json({
      store: {
        name: store.name, slug: store.subdomain_slug, currency: store.currency,
        whatsappNumber: store.whatsapp_number, momoNumber: store.momo_number,
        publicEmail: store.public_email,
        publicPhone: store.public_phone || store.whatsapp_number || null,
        description: store.store_description,
        address: store.business_address,
        logoUrl: buildDeliveryUrl(store.logo_url, RENDITIONS.logo),
      },
      products: products.rows.map((p) => ({
        ...p,
        // The storefront renders `img` in preference to image_url (see
        // toDisplayProduct), so a resized-on-read URL wins here while image_url
        // stays the absolute original for anything needing the full size.
        img: productImageUrl({ imageKey: p.image_key, imageUrl: p.image_url }),
        variants: p.variants.map((v) => ({ ...v, inStock: Number(v.stockQuantity) > 0 })),
      })),
    });
  } catch (err) {
    next(err);
  }
});

/* --------------------- Seller: view own domain configuration ----------------- */
router.get('/my', requireSeller, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT subdomain_slug, custom_domain FROM stores WHERE id = $1',
      [req.auth.sub],
    );
    const store = rows[0];
    // Never emit a literal "undefined" host: the subdomain is only renderable
    // when PLATFORM_DOMAIN is actually configured on this instance.
    const platformHost = PLATFORM_DOMAIN.replace(/:\d+$/, '');
    const subdomainHost = store.subdomain_slug && platformHost
      ? `${store.subdomain_slug}.${platformHost}`
      : null;
    res.json({
      subdomain: subdomainHost,
      subdomainSlug: store.subdomain_slug,
      customDomain: store.custom_domain,
      dns: {
        // The two records a merchant creates, exactly as the table shows them.
        records: DNS_RECORDS,
        fallbackOrigin: FALLBACK_ORIGIN,
        target: FALLBACK_ORIGIN,
        ttl: 3600,
        note: ROOT_CNAME_NOTE,
      },
      ssl: {
        mode: 'Automatic (Caddy on-demand TLS / NGINX certbot)',
        note: 'SSL is provisioned automatically once your CNAME resolves. Allow up to 10 minutes.',
      },
      caddyfile: [
        `${CNAME_TARGET}:443 {`,
        '  tls {',
        `    ask http://localhost:${process.env.PORT || 4000}/api/domains/caddy-ask`,
        '  }',
        '}',
      ].join('\n'),
    });
  } catch (err) {
    next(err);
  }
});

/* ---------------------- Seller: attach a custom domain ----------------------- */
router.put('/my', requireSeller, async (req, res, next) => {
  try {
    const domain = normalizeDomain(req.body?.customDomain);
    if (!domain) {
      // Clearing the domain.
      await query('UPDATE stores SET custom_domain = NULL WHERE id = $1', [req.auth.sub]);
      return res.json({ message: 'Custom domain removed.', customDomain: null });
    }
    if (!DOMAIN_RE.test(domain)) {
      return res.status(400).json({ error: 'Enter a valid domain, e.g. shop.mybrand.com' });
    }
    return res.status(400).json({ error: 'Configure and verify the domain through /api/domains/connect-existing and /api/domains/verify-status before attaching it.' });
  } catch (err) {
    next(err);
  }
});

/* ----------- Verify DNS (CNAME/apex) and assign a custom domain ----------- */
// Real DNS verification: resolves live CNAME + A records and only persists
// the domain once it demonstrably points at Vercel (or the self-hosted
// CNAME target). Prevents the storefront from silently 404ing on an
// unattached domain.
router.post('/verify', requireSeller, async (req, res, next) => {
  try {
    const domain = normalizeDomain(req.body?.customDomain);
    if (!domain) return res.status(400).json({ error: 'customDomain is required.' });
    if (!DOMAIN_RE.test(domain)) {
      return res.status(400).json({ error: 'Enter a valid domain, e.g. shop.mybrand.com' });
    }
    if (domain.endsWith(`.${PLATFORM_DOMAIN}`)) {
      return res.status(400).json({ error: 'Platform subdomains are generated automatically. Use the subdomain field.' });
    }

    /* ---- Live DNS lookups (each wrapped: a lookup failure is just "not detected") ---- */
    let cnameRecords = [];
    try { cnameRecords = (await dns.resolveCname(domain)).map((r) => r.toLowerCase().replace(/\.$/, '')); } catch { /* none */ }

    let aRecords = [];
    try { aRecords = await dns.resolve4(domain); } catch { /* none */ }

    /* A target can appear as the fallback origin CNAME we instruct, as the
       self-hosted CNAME_TARGET, as a Vercel target (project-scoped CNAME or the
       legacy cname.vercel-dns.com), or as an ALIAS. */
    const cnameOk = cnameRecords.some(isPlatformDnsTarget);
    const apexOk = aRecords.some((ip) => VERCEL_APEX_IPS.has(ip));
    // A CNAME to the fallback origin resolves to Cloudflare's anycast addresses,
    // which hide the real target - so the proxied shape is the EXPECTED shape
    // here, not a fallback. Accepting it is what lets a correctly configured
    // merchant pass verification at all.
    const cloudflareProxied = aRecords.some((ip) =>
      CNAME_PROXY_IP_RANGES.some((range) => ip.startsWith(range)));
    const platformIsVercel = isVercelCnameTarget(CNAME_TARGET);
    const platformIsCloudflare = FALLBACK_ORIGIN.endsWith(`.${PLATFORM_DOMAIN}`)
      || String(CNAME_TARGET).toLowerCase().endsWith(`.${PLATFORM_DOMAIN}`);
    const pointsAtPlatform = cnameOk || apexOk
      || (cloudflareProxied && (platformIsVercel || platformIsCloudflare));

    const records = {
      cname: cnameRecords,
      a: aRecords,
      match: cnameOk ? 'cname' : (apexOk ? 'apex' : (cloudflareProxied ? 'cloudflare_proxied' : null)),
    };

    if (!pointsAtPlatform) {
      return res.status(400).json({
        verified: false,
        error: 'DNS record not detected yet. Point your domain at DiDwa, then retry.',
        records,
        instructions: {
          // The same two records the table shows - no A record, ever.
          records: DNS_RECORDS,
          fallbackOrigin: FALLBACK_ORIGIN,
          note: ROOT_CNAME_NOTE,
          ttl: '3600 seconds (provisioning can take a few minutes).',
        },
      });
    }

    // Records verified - make sure no other tenant owns the domain. LOWER() on
    // both sides: a plain `=` is case-sensitive, so a store that saved
    // "MyBrand.com" would slip past this check and two stores would end up
    // fighting over one hostname.
    const taken = await query(
      'SELECT 1 FROM stores WHERE LOWER(custom_domain) = LOWER($1) AND id <> $2 LIMIT 1',
      [domain, req.auth.sub],
    );
    if (taken.rows.length > 0) {
      return res.status(409).json({ error: 'This domain is already connected to another store.' });
    }
    // Canonical (lowercase apex) so the resolver's LOWER() comparison matches.
    await query('UPDATE stores SET custom_domain = $2 WHERE id = $1', [req.auth.sub, domain]);

    return res.json({
      verified: true,
      customDomain: domain,
      records,
      message: 'Domain verified and connected. SSL is provisioned automatically by Cloudflare for SaaS.',
    });
  } catch (err) {
    next(err);
  }
});

/* ------------- Caddy on-demand TLS "ask" endpoint (infra hook) --------------- */
// Caddy calls this before issuing a certificate for an unknown domain.
router.get('/caddy-ask', async (req, res) => {
  try {
    const domain = normalizeDomain(req.query.domain);
    if (!DOMAIN_RE.test(domain)) return res.sendStatus(403);
    const { rows } = await query(
      'SELECT 1 FROM stores WHERE LOWER(custom_domain) = $1 LIMIT 1',
      [domain],
    );
    // 200 -> issue cert ; non-200 -> refuse.
    return res.sendStatus(rows.length > 0 ? 204 : 403);
  } catch {
    return res.sendStatus(503);
  }
});

/* =========================================================================
 * Unified Domain Acquisition Routes (Flow A + Flow B)
 * ========================================================================= */

/* --- Flow A: Connect Existing Domain (BYOD) --- */

router.post('/connect-existing', requireSeller, async (req, res, next) => {
  try {
    const domainName = normalizeDomain(req.body?.domainName);
    if (!domainName) {
      return res.status(400).json({ error: 'domainName is required.' });
    }
    if (!DOMAIN_RE.test(domainName)) {
      return res.status(400).json({ error: 'Enter a valid domain name, e.g. mybrand.com' });
    }

    const existing = await query(
      `SELECT store_id FROM store_domains
        WHERE LOWER(domain_name) = ANY ($1::text[]) LIMIT 1`,
      [domainCandidates(domainName)],
    );
    if (existing.rows[0] && String(existing.rows[0].store_id) !== String(req.auth.sub)) {
      return res.status(409).json({ error: 'That domain is already connected to another store.' });
    }

    const result = await domainService.connectExistingDomain({
      storeId: req.auth.sub,
      domainName,
    });

    await query(
      `INSERT INTO store_domains (store_id, domain_name, provider, status, custom_hostname_id, dns_target_a, dns_target_cname, verification_errors)
       VALUES ($1, $2, 'EXTERNAL', $3, $4, $5, $6, $7)
       ON CONFLICT (LOWER(domain_name)) DO UPDATE SET
         status = EXCLUDED.status,
         custom_hostname_id = EXCLUDED.custom_hostname_id,
         updated_at = NOW()
       WHERE store_domains.store_id = EXCLUDED.store_id
       RETURNING id`,
      [
        req.auth.sub,
        result.domainName,
        result.status,
        result.customHostnameId || null,
        result.dnsTarget?.aRecord || null,
        result.dnsTarget?.cnameRecord || null,
        JSON.stringify(result.verificationErrors || []),
      ],
    );

    return res.json({
      success: true,
      domainName: result.domainName,
      status: result.status,
      customHostnameId: result.customHostnameId,
      dnsTarget: result.dnsTarget,
      verificationErrors: result.verificationErrors,
      dryRun: result.dryRun || false,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Add a custom domain (BYOD): provision with Vercel + Cloudflare, then persist.
 *
 * This is the merchant-facing entry point for the full automatic flow. It is a
 * superset of /connect-existing, which registers only the Cloudflare hostname.
 *
 * The domain is persisted with status PENDING_DNS: nothing is ACTIVE until the
 * merchant points their DNS at the fallback origin and /verify-status confirms
 * it. Attaching it to stores.custom_domain happens in /verify, deliberately -
 * claiming a domain before it resolves would let one merchant squat a hostname
 * and point a half-built storefront at it.
 */
router.post('/add', requireSeller, async (req, res, next) => {
  let provisioned = null;
  try {
    const domainName = normalizeDomain(req.body?.domainName ?? req.body?.domain);
    if (!domainName) {
      return res.status(400).json({ error: 'domainName is required.' });
    }
    if (!DOMAIN_RE.test(domainName)) {
      return res.status(400).json({ error: 'Enter a valid domain name, e.g. mybrand.com' });
    }

    // A hostname may belong to exactly one storefront, ever. Both the apex and
    // its www. spelling are checked: a merchant who typed `www.mybrand.com`
    // would otherwise slip past a check that only knows the apex form and
    // silently re-point a domain another store is already serving.
    const { rows: claimed } = await query(
      `SELECT store_id FROM store_domains
        WHERE LOWER(domain_name) = ANY ($1::text[])`,
      [domainCandidates(domainName)],
    );
    if (claimed.length && claimed[0].store_id !== req.auth.sub) {
      return res.status(409).json({ error: 'That domain is already connected to another store.' });
    }

    provisioned = await domainService.provisionCustomDomain(domainName, req.auth.sub);

    // The status enum is UPPER_CASE and CHECK-constrained in the schema, so
    // 'pending_dns' from the API contract would be rejected by Postgres.
    const status = String(provisioned.status || 'PENDING_DNS').toUpperCase();

    await query(
      `INSERT INTO store_domains (store_id, domain_name, provider, status, custom_hostname_id, ssl_status, dns_target_cname, verification_errors)
       VALUES ($1, $2, 'EXTERNAL', $3, $4, $5, $6, $7)
       ON CONFLICT (LOWER(domain_name)) DO UPDATE SET
         store_id = EXCLUDED.store_id,
         status = EXCLUDED.status,
         custom_hostname_id = EXCLUDED.custom_hostname_id,
         ssl_status = EXCLUDED.ssl_status,
         verification_errors = EXCLUDED.verification_errors,
         updated_at = NOW()
       WHERE store_domains.store_id = EXCLUDED.store_id`,
      [
        req.auth.sub,
        provisioned.domainName,
        status,
        provisioned.customHostnameId || null,
        provisioned.cloudflare?.sslStatus || 'pending',
        FALLBACK_ORIGIN,
        JSON.stringify(provisioned.verificationErrors || []),
      ],
    );

    // The `value` key is what the dashboard's DNS table renders; `pointsTo` is
    // the historical name the other domain endpoints emit. Both are sent so no
    // consumer has to be updated in the same deploy as this endpoint.
    const dnsRecords = DNS_RECORDS.map((r) => ({ ...r, value: r.pointsTo }));

    return res.status(201).json({
      success: true,
      domain: provisioned.domainName,
      domainName: provisioned.domainName,
      status,
      // Lowercase alias matching the documented response contract.
      statusLower: status.toLowerCase(),
      dnsRecords,
      dnsTarget: {
        fallbackOrigin: FALLBACK_ORIGIN,
        target: FALLBACK_ORIGIN,
        ttl: 3600,
        records: DNS_RECORDS,
        note: ROOT_CNAME_NOTE,
      },
      ssl: {
        status: provisioned.cloudflare?.sslStatus || 'pending',
        note: 'SSL is issued automatically once your DNS points at us. This can take up to 15 minutes.',
      },
      customHostnameId: provisioned.customHostnameId || null,
      vercel: provisioned.vercel || null,
      verificationErrors: provisioned.verificationErrors || [],
      nextStep: `Point both DNS records at ${FALLBACK_ORIGIN}, then confirm from the Domain page.`,
      dryRun: provisioned.dryRun || false,
    });
  } catch (err) {
    // The service already rolls back the Vercel leg when Cloudflare fails. Here
    // we only have to report it: the normalized middleware turns this into a
    // safe message plus a reference id, and logs the provider detail.
    next(err);
  }
});

/* --- Flow A: Verify Status & List --- */

router.get('/verify-status', requireSeller, async (req, res, next) => {
  try {
    const domainName = normalizeDomain(req.query.domain);
    if (!domainName) {
      return res.status(400).json({ error: 'domain query parameter is required.' });
    }
    const ownedDomain = await query(
      `SELECT id FROM store_domains
        WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2)
        LIMIT 1`,
      [req.auth.sub, domainName],
    );
    if (!ownedDomain.rows[0]) {
      return res.status(404).json({ error: 'Domain was not found in your account.' });
    }

    const result = await domainService.verifyDomainStatus(domainName);

    if (result.status === 'ACTIVE') {
      // Never steal a domain already attached to a different tenant. LOWER()
      // on both sides so a differently-cased row cannot be bypassed.
      const taken = await query(
        'SELECT 1 FROM stores WHERE LOWER(custom_domain) = LOWER($1) AND id <> $2 LIMIT 1',
        [result.domainName, req.auth.sub],
      );
      if (taken.rows.length > 0) {
        return res.status(409).json({ error: 'This domain is already connected to another store.' });
      }
      await query('UPDATE stores SET custom_domain = LOWER($1) WHERE id = $2', [result.domainName, req.auth.sub]);
    }

    if (result.status) {
      await query(
        `UPDATE store_domains SET status = $1, ssl_status = $2, verification_errors = $3, updated_at = NOW()
         WHERE store_id = $4 AND LOWER(domain_name) = LOWER($5)`,
        [
          result.status,
          result.ssl?.status || null,
          JSON.stringify(result.verificationErrors || []),
          req.auth.sub,
          result.domainName,
        ],
      );
    }

    return res.json({
      domainName: result.domainName,
      status: result.status,
      ssl: result.ssl || null,
      verificationErrors: result.verificationErrors || [],
      dryRun: result.dryRun || false,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/list', requireSeller, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT id, domain_name, provider, status, ssl_status, custom_hostname_id,
              dns_target_a, dns_target_cname, price_paid_ghs, registered_at,
              domain_expires_at, included_domain, created_at, updated_at
         FROM store_domains
        WHERE store_id = $1
        ORDER BY created_at DESC`,
      [req.auth.sub],
    );
    return res.json({
      domains: rows,
      dns: { records: DNS_RECORDS, fallbackOrigin: FALLBACK_ORIGIN, note: ROOT_CNAME_NOTE },
    });
  } catch (err) {
    next(err);
  }
});

/* --- Flow B: Buy New Domain (Openprovider + Hubtel) --- */

router.get('/search', requireSeller, async (req, res, next) => {
  try {
    const queryParam = String(req.query.query || '').trim();
    if (!queryParam) {
      return res.status(400).json({ error: 'query parameter is required.' });
    }
    const results = await domainService.searchDomains(queryParam);
    return res.json({ query: queryParam, results });
  } catch (err) {
    next(err);
  }
});

async function getScaleDomainContext(storeId) {
  const [storeResult, catalog] = await Promise.all([
    query(
      `SELECT id, status, plan, plan_cycle, plan_period_end, email, owner_name, custom_domain
         FROM stores WHERE id = $1 LIMIT 1`,
      [storeId],
    ),
    loadPricingCatalog(),
  ]);
  const store = storeResult.rows[0];
  if (!store) return null;
  const periodEnd = store.plan_period_end ? new Date(store.plan_period_end) : null;
  const eligible = Boolean(store.status === 'ACTIVE'
    && String(store.plan).toLowerCase() === 'scale'
    && String(store.plan_cycle).toLowerCase() === 'yearly'
    && periodEnd
    && periodEnd.getTime() > Date.now());
  return { store, catalog, periodEnd, eligible };
}

router.get('/included/status', requireSeller, async (req, res, next) => {
  try {
    const context = await getScaleDomainContext(req.auth.sub);
    if (!context) return res.status(404).json({ error: 'Store not found.' });
    const { store, catalog, periodEnd, eligible } = context;
    const entitlementPeriod = eligible ? periodEnd.toISOString() : null;
    const [usedResult, domainsResult] = await Promise.all([
      eligible
        ? query(
          `SELECT COUNT(*)::int AS used
             FROM scale_domain_entitlements
            WHERE store_id = $1 AND period_end = $2
              AND status IN ('PENDING','COMPLETED')`,
          [req.auth.sub, entitlementPeriod],
        )
        : Promise.resolve({ rows: [{ used: 0 }] }),
      query(
        `SELECT id, domain_name, status, domain_expires_at, provider_domain_id
           FROM store_domains
          WHERE store_id = $1 AND included_domain = TRUE
          ORDER BY created_at DESC`,
        [req.auth.sub],
      ),
    ]);
    const used = Number(usedResult.rows[0]?.used || 0);
    const remaining = eligible ? Math.max(0, catalog.scaleDomainCount - used) : 0;
    const usedDomains = eligible
      ? await query(
        `SELECT LOWER(domain_name) AS domain_name
           FROM scale_domain_entitlements
          WHERE store_id = $1 AND period_end = $2
            AND status IN ('PENDING','COMPLETED')`,
        [req.auth.sub, entitlementPeriod],
      )
      : { rows: [] };
    const renewedThisPeriod = new Set(usedDomains.rows.map((row) => row.domain_name));
    const domains = domainsResult.rows.map((domain) => ({
      id: domain.id,
      domainName: domain.domain_name,
      status: domain.status,
      expiresAt: domain.domain_expires_at,
      canRenew: Boolean(
        eligible && catalog.scaleDomainRenewalsEnabled
        && domain.status === 'ACTIVE' && domain.provider_domain_id
        && !renewedThisPeriod.has(String(domain.domain_name).toLowerCase()),
      ),
      canRetry: Boolean(eligible && remaining > 0 && domain.status === 'FAILED'),
    }));
    return res.json({
      eligible,
      renewalBenefitEnabled: catalog.scaleDomainRenewalsEnabled,
      remaining,
      includedDomainCount: catalog.scaleDomainCount,
      registrationYears: catalog.scaleDomainYears,
      maxProviderPriceUsd: catalog.scaleDomainMaxUsd,
      periodEnd: entitlementPeriod,
      domains,
      lapsedDomains: !eligible && domains.some((domain) => domain.status === 'ACTIVE'),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/included/claim', requireSeller, async (req, res, next) => {
  try {
    const clean = cleanDomainName(req.body?.domainName);
    if (!clean) return res.status(400).json({ error: 'domainName is required.' });
    if (!domainService.openproviderConfigured || !domainService.openproviderContactConfigured
        || !domainService.cloudflareConfigured) {
      return res.status(503).json({ error: 'Included domain registration is temporarily unavailable.' });
    }

    const context = await getScaleDomainContext(req.auth.sub);
    if (!context) return res.status(404).json({ error: 'Store not found.' });
    if (!context.eligible) {
      return res.status(403).json({ error: 'An active annual Scale plan is required to claim an included domain.' });
    }
    const { catalog } = context;
    const pricedTld = catalog.byTld.get(tldOf(clean));
    if (!pricedTld?.is_enabled || !pricedTld.scale_eligible) {
      return res.status(400).json({ error: 'This extension is not eligible for the Scale domain benefit.' });
    }

    const existing = await query(
      `SELECT id, store_id, status, provider_domain_id, included_domain
         FROM store_domains WHERE LOWER(domain_name) = LOWER($1) LIMIT 1`,
      [clean],
    );
    const existingDomain = existing.rows[0] || null;
    if (existingDomain && (
      String(existingDomain.store_id) !== String(req.auth.sub)
      || !existingDomain.included_domain
      || existingDomain.status === 'ACTIVE'
    )) {
      return res.status(409).json({ error: 'This domain is already claimed or attached to another store.' });
    }
    const attachedDomain = await query(
      `SELECT 1 FROM stores WHERE LOWER(custom_domain) = LOWER($1) AND id <> $2 LIMIT 1`,
      [clean, req.auth.sub],
    );
    if (attachedDomain.rows[0]) {
      return res.status(409).json({ error: 'This domain is already attached to another store.' });
    }

    let availability = null;
    if (!existingDomain?.provider_domain_id) {
      availability = await domainService.checkOpenproviderDomain(clean);
      if (availability.status !== 'free' || availability.isPremium) {
        return res.status(409).json({
          error: availability.isPremium
            ? 'Premium-priced domains are excluded from the included domain benefit.'
            : 'OpenProvider reports that this domain is not available.',
        });
      }
      const providerPrice = Number(availability.price);
      if (availability.price === null
          || !Number.isFinite(providerPrice)
          || providerPrice <= 0
          || !['USD', 'GHS'].includes(availability.currency)) {
        return res.status(409).json({ error: 'OpenProvider did not return a supported standard price for this domain.' });
      }
      if (catalog.scaleDomainMaxUsd !== null
          && (availability.currency !== 'USD'
            || providerPrice > catalog.scaleDomainMaxUsd)) {
        return res.status(409).json({ error: 'This domain exceeds the configured OpenProvider price limit.' });
      }
    }

    const reservation = await withTransaction(async (t) => {
      const { rows: storeRows } = await t.query(
        `SELECT status, plan, plan_cycle, plan_period_end
           FROM stores WHERE id = $1 FOR UPDATE`,
        [req.auth.sub],
      );
      const current = storeRows[0];
      if (!current || current.status !== 'ACTIVE' || current.plan !== 'scale'
          || current.plan_cycle !== 'yearly'
          || !current.plan_period_end
          || new Date(current.plan_period_end).getTime() <= Date.now()) {
        throw Object.assign(new Error('An active annual Scale plan is required to claim an included domain.'), { status: 403 });
      }
      const periodEnd = new Date(current.plan_period_end).toISOString();
      const { rows: countRows } = await t.query(
        `SELECT COUNT(*)::int AS used FROM scale_domain_entitlements
          WHERE store_id = $1 AND period_end = $2
            AND status IN ('PENDING','COMPLETED')`,
        [req.auth.sub, periodEnd],
      );
      if (Number(countRows[0]?.used || 0) >= catalog.scaleDomainCount) {
        throw Object.assign(new Error('The included domain allowance for this Scale year has already been used.'), { status: 409 });
      }
      const { rows: entitlementRows } = await t.query(
        `INSERT INTO scale_domain_entitlements (store_id, domain_name, period_end, action, status)
         VALUES ($1, LOWER($2), $3, 'REGISTER', 'PENDING')
         ON CONFLICT (store_id, domain_name, period_end) DO UPDATE
           SET status = 'PENDING', updated_at = NOW()
           WHERE scale_domain_entitlements.status = 'FAILED'
         RETURNING id`,
        [req.auth.sub, clean, periodEnd],
      );
      if (!entitlementRows[0]) {
        throw Object.assign(new Error('This domain already has a claim in this Scale period.'), { status: 409 });
      }
      const { rows: domainRows } = await t.query(
        `INSERT INTO store_domains
           (store_id, domain_name, provider, status, included_domain)
         VALUES ($1, LOWER($2), 'PURCHASED', 'PENDING_DNS', TRUE)
         ON CONFLICT (LOWER(domain_name)) DO UPDATE
           SET status = 'PENDING_DNS', updated_at = NOW()
           WHERE store_domains.store_id = EXCLUDED.store_id
             AND store_domains.included_domain = TRUE
             AND store_domains.status = 'FAILED'
         RETURNING id, provider_domain_id`,
        [req.auth.sub, clean],
      );
      if (!domainRows[0]) {
        throw Object.assign(new Error('This domain is already claimed.'), { status: 409 });
      }
      return { entitlementId: entitlementRows[0].id, domain: domainRows[0], periodEnd };
    });

    try {
      let registration = reservation.domain.provider_domain_id
        ? { providerDomainId: reservation.domain.provider_domain_id }
        : await domainService.registerDomainOnOpenprovider({
          domainName: clean,
          periodYears: catalog.scaleDomainYears,
          autoRenew: false,
        });
      if (!reservation.domain.provider_domain_id) {
        await query(
          `UPDATE store_domains
              SET provider_domain_id = $1,
                  registered_at = NOW(),
                  domain_expires_at = NOW() + make_interval(years => $2),
                  updated_at = NOW()
            WHERE id = $3 AND store_id = $4`,
          [registration.providerDomainId, catalog.scaleDomainYears, reservation.domain.id, req.auth.sub],
        );
      }
      const provisioned = await domainService.provisionCloudflareHostname(clean);
      await withTransaction(async (t) => {
        await t.query(
          `UPDATE store_domains
                SET status = 'PENDING_DNS', ssl_status = 'pending', custom_hostname_id = $1,
                  registered_at = COALESCE(registered_at, NOW()),
                  domain_expires_at = COALESCE(domain_expires_at, NOW() + make_interval(years => $2)),
                  updated_at = NOW()
            WHERE id = $3 AND store_id = $4`,
          [provisioned.hostnameId, catalog.scaleDomainYears, reservation.domain.id, req.auth.sub],
        );
        await t.query(
          `UPDATE scale_domain_entitlements SET status = 'COMPLETED', updated_at = NOW()
            WHERE id = $1`,
          [reservation.entitlementId],
        );
      });
      return res.status(201).json({ success: true, domainName: clean, expiresInYears: catalog.scaleDomainYears });
    } catch (err) {
      await query(
        `UPDATE scale_domain_entitlements SET status = 'FAILED', updated_at = NOW() WHERE id = $1`,
        [reservation.entitlementId],
      );
      await query(
        `UPDATE store_domains SET status = 'FAILED', updated_at = NOW()
          WHERE id = $1 AND status <> 'ACTIVE'`,
        [reservation.domain.id],
      );
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/included/renew', requireSeller, async (req, res, next) => {
  try {
    const clean = cleanDomainName(req.body?.domainName);
    if (!clean) return res.status(400).json({ error: 'domainName is required.' });
    const context = await getScaleDomainContext(req.auth.sub);
    if (!context) return res.status(404).json({ error: 'Store not found.' });
    if (!context.eligible) {
      return res.status(403).json({ error: 'An active annual Scale plan is required to renew an included domain.' });
    }
    if (!context.catalog.scaleDomainRenewalsEnabled) {
      return res.status(403).json({ error: 'Included domain renewals are disabled by the administrator.' });
    }
    if (!domainService.openproviderConfigured) {
      return res.status(503).json({ error: 'OpenProvider renewal is temporarily unavailable.' });
    }

    const { rows } = await query(
      `SELECT id, provider_domain_id, domain_expires_at, status
         FROM store_domains
        WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2)
          AND provider = 'PURCHASED' AND included_domain = TRUE
        LIMIT 1`,
      [req.auth.sub, clean],
    );
    const domain = rows[0];
    if (!domain?.provider_domain_id || domain.status !== 'ACTIVE') {
      return res.status(404).json({ error: 'No active Scale-included registration was found for this domain.' });
    }

    const reservation = await withTransaction(async (t) => {
      const { rows: storeRows } = await t.query(
        `SELECT status, plan, plan_cycle, plan_period_end
           FROM stores WHERE id = $1 FOR UPDATE`,
        [req.auth.sub],
      );
      const current = storeRows[0];
      if (!current || current.status !== 'ACTIVE' || current.plan !== 'scale'
          || current.plan_cycle !== 'yearly'
          || !current.plan_period_end
          || new Date(current.plan_period_end).getTime() <= Date.now()) {
        throw Object.assign(new Error('An active annual Scale plan is required to renew an included domain.'), { status: 403 });
      }
      const periodEnd = new Date(current.plan_period_end).toISOString();
      const { rows: countRows } = await t.query(
        `SELECT COUNT(*)::int AS used FROM scale_domain_entitlements
          WHERE store_id = $1 AND period_end = $2
            AND status IN ('PENDING','COMPLETED')`,
        [req.auth.sub, periodEnd],
      );
      if (Number(countRows[0]?.used || 0) >= context.catalog.scaleDomainCount) {
        throw Object.assign(new Error('The included domain allowance for this Scale year has already been used.'), { status: 409 });
      }
      const { rows: entitlementRows } = await t.query(
        `INSERT INTO scale_domain_entitlements (store_id, domain_name, period_end, action, status)
         VALUES ($1, LOWER($2), $3, 'RENEW', 'PENDING')
         ON CONFLICT (store_id, domain_name, period_end) DO UPDATE
           SET status = 'PENDING', updated_at = NOW()
           WHERE scale_domain_entitlements.status = 'FAILED'
         RETURNING id`,
        [req.auth.sub, clean, periodEnd],
      );
      if (!entitlementRows[0]) {
        throw Object.assign(new Error('This domain has already used its included renewal for this Scale year.'), { status: 409 });
      }
      return entitlementRows[0];
    });

    try {
      await domainService.renewDomainOnOpenprovider({
        providerDomainId: domain.provider_domain_id,
        domainName: clean,
        periodYears: context.catalog.scaleDomainYears,
      });
      await withTransaction(async (t) => {
        await t.query(
          `UPDATE store_domains
              SET domain_expires_at = GREATEST(COALESCE(domain_expires_at, NOW()), NOW())
                    + make_interval(years => $1),
                  updated_at = NOW()
            WHERE id = $2 AND store_id = $3`,
          [context.catalog.scaleDomainYears, domain.id, req.auth.sub],
        );
        await t.query(
          `UPDATE scale_domain_entitlements SET status = 'COMPLETED', updated_at = NOW()
            WHERE id = $1`,
          [reservation.id],
        );
      });
      return res.json({ success: true, domainName: clean, renewedForYears: context.catalog.scaleDomainYears });
    } catch (err) {
      await query(
        `UPDATE scale_domain_entitlements SET status = 'FAILED', updated_at = NOW() WHERE id = $1`,
        [reservation.id],
      );
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/buy/initialize-hubtel', requireSeller, async (req, res, next) => {
  let reservedThisAttempt = false;
  try {
    const { domainName, customerPhone, customerEmail } = req.body || {};
    if (!domainName || !customerPhone) {
      return res.status(400).json({ error: 'domainName and customerPhone are required.' });
    }
    /* The price is resolved HERE, from the platform's own catalogue - never from
       the request body. Taking amountGhs from the client let any seller POST 1 and
       buy a .com for a single cedi. A value sent by the browser is ignored. */
    const clean = cleanDomainName(domainName);
    if (!domainService.openproviderConfigured || !domainService.cloudflareConfigured) {
      return res.status(503).json({ error: 'Domain registration is temporarily unavailable.' });
    }
    if (!domainService.openproviderContactConfigured) {
      return res.status(503).json({ error: 'Domain registration is not configured. Please contact support.' });
    }
    if (process.env.NODE_ENV === 'production' && hubtelDryRun && !paystackPlatformReady()) {
      return res.status(503).json({ error: 'Domain checkout is temporarily unavailable.' });
    }
    let availability;
    try {
      availability = await domainService.checkOpenproviderDomain(clean);
    } catch (err) {
      return res.status(err.status || 503).json({ error: err.message });
    }
    if (availability.status !== 'free' || availability.isPremium) {
      return res.status(409).json({
        error: availability.isPremium
          ? 'Premium-priced domains are not currently available for purchase.'
          : 'OpenProvider reports that this domain is not available.',
      });
    }
    let priced;
    try {
      priced = await priceDomainForPurchase(clean, availability);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    const amountGhs = priced.priceGhs;

    /* Idempotency: a retried tap reuses the client's key, so the SAME
       business reference and the SAME pending row back a second checkout
       session - a duplicate purchase cannot be stranded behind a second
       reference. A purchase that already settled answers here instead. */
    const idem = String(req.body?.idempotencyKey || '').trim()
      .replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
    const reference = `GSD-${req.auth.sub}-${idem || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`;

    const existing = await query(
      `SELECT store_id, status, provider, purchase_reference
         FROM store_domains
        WHERE LOWER(domain_name) = LOWER($1)
        LIMIT 1`,
      [clean],
    );
    if (existing.rows[0]) {
      const current = existing.rows[0];
      if (String(current.store_id) !== String(req.auth.sub)
          || current.provider !== 'PURCHASED'
          || current.purchase_reference !== reference
          || current.status === 'ACTIVE') {
        return res.status(409).json({ error: 'This domain is already claimed or has a pending purchase.' });
      }
    } else {
      const attachedDomain = await query(
        `SELECT 1 FROM stores WHERE LOWER(custom_domain) = LOWER($1) AND id <> $2 LIMIT 1`,
        [clean, req.auth.sub],
      );
      if (attachedDomain.rows[0]) {
        return res.status(409).json({ error: 'This domain is already attached to another store.' });
      }
      const reserved = await query(
        `INSERT INTO store_domains
           (store_id, domain_name, provider, status, purchase_reference, price_paid_ghs)
         VALUES ($1, $2, 'PURCHASED', 'PENDING_DNS', $3, $4)
         ON CONFLICT (LOWER(domain_name)) DO NOTHING
         RETURNING id`,
        [req.auth.sub, clean, reference, amountGhs],
      );
      if (!reserved.rows[0]) {
        return res.status(409).json({ error: 'This domain was just claimed by another purchase.' });
      }
      reservedThisAttempt = true;
    }

    if (idem) {
      const prior = await query(
        `SELECT status, domain_name FROM store_domains
          WHERE store_id = $1 AND purchase_reference = $2 LIMIT 1`,
        [req.auth.sub, reference],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].status === 'ACTIVE') {
          return res.status(409).json({
            error: `${prior.rows[0].domain_name} was already purchased on this attempt.`,
            alreadyOwned: true,
            reference,
          });
        }
        // PENDING_DNS (or FAILED): fall through and reopen a checkout session
        // for the SAME reference below.
      }
    }

    /* Hubtel is the primary hosted checkout; Paystack is Fallback 2 when the
       Hubtel session could not be created. Both settle later through their
       webhooks against this same reference, with the server-resolved price
       recorded on the pending row so the callback can be amount-checked. When
       Hubtel is NOT configured and Paystack is, the dry-run checkout is
       SKIPPED entirely - a simulated checkoutUrl never moves money - and the
       real Paystack page is opened immediately. (Both unconfigured keeps the
       dry-run so local development still works.) */
    let result = null;
    let hubtelError = null;
    try {
      if (!(hubtelDryRun && paystackPlatformReady())) {
        try {
          result = await domainService.initializeHubtelCheckout({
            amountGhs,
            domainName: clean,
            customerPhone,
            customerEmail: customerEmail || req.store?.email || '',
            storeId: req.auth.sub,
            reference,
          });
        } catch (err) {
          hubtelError = err;
          if (!paystackPlatformReady()) throw err;
          console.warn(`[domain] Hubtel checkout failed for ${reference}: ${err.message} - falling back to Paystack.`);
        }
      }
      if (!result) {
        try {
          const ps = await initPaystackCheckout({
            amountGhs,
            email: customerEmail || req.store?.email || '',
            reference,
            callbackUrl: `${process.env.CLIENT_URL || 'https://didwaghana.com'}/domains`,
            metadata: { storeId: req.auth.sub, domainName: clean },
          });
          result = { checkoutUrl: ps.checkoutUrl, checkoutId: ps.checkoutId, reference };
        } catch (psErr) {
          console.error(`[domain] Paystack fallback failed for ${reference}: ${psErr.message}`);
          throw hubtelError || psErr;
        }
      }
      if (!result?.checkoutUrl) {
        throw Object.assign(new Error('Payment gateway did not return a checkout URL.'), { status: 502 });
      }
    } catch (err) {
      if (reservedThisAttempt) {
        await query(
          `DELETE FROM store_domains
            WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2)
              AND purchase_reference = $3 AND status = 'PENDING_DNS'
              AND provider_domain_id IS NULL`,
          [req.auth.sub, clean, reference],
        );
      }
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    return res.json({
      success: true,
      checkoutUrl: result.checkoutUrl,
      checkoutId: result.checkoutId,
      reference,
      // The price actually charged, resolved server-side. Echoed so the seller
      // can see what they were billed even if their search result was stale.
      amountGhs,
      tld: priced.tld,
      dryRun: result.dryRun || false,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
export { router as domainRouter };

/** Standalone webhook router — mounted at /api/webhooks in server.js */
import { Router as WebhookRouter } from 'express';
import { normalizeGhPhone } from '../utils/helpers.js';
import {
  handlePaystackWebhook,
  handleHubtelWebhook,
  handleMoolreWebhook,
  findOrderByReference,
  findSubscriptionByReference,
  handleSubscriptionWebhook,
  findSmsPackByReference,
  handleSmsPackWebhook,
} from '../services/paymentWebhooks.js';
import {
  paystackPlatformReady, verifyPlatformSignature, platformReferenceKind,
} from '../services/paystackPlatform.js';
import { hubtelDryRun } from '../services/hubtelService.js';

export const webhookRouter = WebhookRouter();

/**
 * Constant-time string compare that never throws on length mismatch.
 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** POST /api/webhooks/moolre - signed merchant BYOK order callbacks. */
webhookRouter.post('/moolre', async (req, res) => {
  try {
    const result = await handleMoolreWebhook(
      req.body || {},
      req.get('x-moolre-signature') || '',
      req.rawBody || null,
    );
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[payment-webhook] Moolre handler error:', err.message);
    return res.status(202).json({ received: true, processed: false, reason: 'Handler error.' });
  }
});

/**
 * Authenticate a gateway webhook call.
 *
 * The domain/payment webhook can mark a purchased domain ACTIVE and attach it
 * to a store, so an unauthenticated endpoint would let anyone claim a domain.
 * Accepted proofs, in order:
 *   1. HMAC-SHA256 of the raw request body in `x-hubtel-signature` /
 *      `x-webhook-signature` (hex or base64), keyed by HUBTEL_WEBHOOK_SECRET.
 *   2. The shared secret itself in `x-webhook-secret` or `?secret=`.
 *   3. `Authorization: Bearer <HUBTEL_WEBHOOK_SECRET>`.
 *
 * When HUBTEL_WEBHOOK_SECRET is unset the request is refused in production and
 * accepted with a loud warning in development (so local simulators still work).
 */
function verifyWebhook(req) {
  const secret = process.env.HUBTEL_WEBHOOK_SECRET || '';
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, reason: 'HUBTEL_WEBHOOK_SECRET is not configured.' };
    }
    console.warn('[webhook] HUBTEL_WEBHOOK_SECRET is not set - accepting unverified webhook (development only).');
    return { ok: true, insecure: true };
  }

  const rawBody = req.rawBody
    ? (Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody)))
    : Buffer.from(JSON.stringify(req.body || {}));

  const signature = String(
    req.get('x-hubtel-signature') || req.get('x-webhook-signature') || '',
  ).trim();
  if (signature) {
    const hex = createHmac('sha256', secret).update(rawBody).digest('hex');
    const b64 = createHmac('sha256', secret).update(rawBody).digest('base64');
    if (safeEqual(signature, hex) || safeEqual(signature, b64)) return { ok: true };
    return { ok: false, reason: 'Signature mismatch.' };
  }

  const provided = String(req.get('x-webhook-secret') || req.query?.secret || '').trim()
    || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (provided && safeEqual(provided, secret)) return { ok: true };

  return { ok: false, reason: 'Missing or invalid webhook credentials.' };
}

/**
 * Close the loop on a PAID domain purchase: record successful registration and
 * keep the hostname pending until DNS and SSL verification. Shared by the
 * Hubtel and Paystack webhook branches so both enforce the same ownership
 * rules: only a real PURCHASED row for this store can be fulfilled, and a
 * hostname already attached to another tenant is never stolen.
 */
async function activatePurchasedDomain(storeId, domainName, providerDomainId = null, customHostnameId = null) {
  return withTransaction(async (t) => {
    /* A paid purchase may finish registration only for its reserving store.
       DNS verification later makes it the store's live custom domain. */
    const owned = await t.query(
      `SELECT status FROM store_domains
        WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2)
          AND provider = 'PURCHASED'
        LIMIT 1 FOR UPDATE`,
      [storeId, domainName],
    );
    if (!owned.rows[0]) {
      console.warn('[webhook] no pending purchase for', domainName, '-> ignoring');
      return { activated: false, reason: 'unknown_purchase' };
    }
    if (owned.rows[0].status === 'ACTIVE') return { activated: true, alreadyActive: true };

    const taken = await t.query(
      'SELECT 1 FROM stores WHERE LOWER(custom_domain) = LOWER($1) AND id <> $2 LIMIT 1',
      [domainName, storeId],
    );
    if (taken.rows[0]) {
      console.warn('[webhook] domain already attached to another store:', domainName);
      return { activated: false, reason: 'domain_taken' };
    }
    await t.query(
      `UPDATE store_domains
          SET status = 'PENDING_DNS',
              ssl_status = 'pending',
              registered_at = COALESCE(registered_at, NOW()),
              domain_expires_at = COALESCE(domain_expires_at, NOW() + INTERVAL '1 year'),
              provider_domain_id = COALESCE($3, provider_domain_id),
              custom_hostname_id = COALESCE($4, custom_hostname_id),
              updated_at = NOW()
        WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2)`,
      [storeId, domainName, providerDomainId, customHostnameId],
    );
    return { activated: true, status: 'PENDING_DNS' };
  });
}

/**
 * Look up the pending purchase a platform callback refers to - by reference
 * first (unique), then by domain + store for callbacks that lost theirs - so
 * the replay and amount guards can run BEFORE any registrar side effects.
 */
async function findPendingDomainPurchase(reference, storeId, domainName) {
  if (reference) {
    const { rows } = await query(
      `SELECT status, price_paid_ghs, provider_domain_id, custom_hostname_id FROM store_domains
        WHERE purchase_reference = $1 AND provider = 'PURCHASED' LIMIT 1`,
      [String(reference).trim()],
    );
    if (rows[0]) return rows[0];
  }
  if (storeId && domainName) {
    const { rows } = await query(
      `SELECT status, price_paid_ghs, provider_domain_id, custom_hostname_id FROM store_domains
        WHERE store_id = $1 AND LOWER(domain_name) = LOWER($2) AND provider = 'PURCHASED'
        LIMIT 1`,
      [storeId, String(domainName).trim()],
    );
    return rows[0] || null;
  }
  return null;
}

/**
 * Pre-fulfilment guards shared by the Hubtel and Paystack domain branches:
 * a replayed callback must not re-register a domain that is already live, and
 * a callback whose amount does not match the price recorded on the pending
 * row is refused before any money-adjacent state moves. Runs BEFORE the
 * registrar call - registration is a side effect we cannot cheaply undo.
 *
 * @returns {null|{reason: string}} a refusal to relay to the caller, or null
 *   when the callback may proceed.
 */
async function domainPaymentGuards(pending, paidAmountGhs) {
  if (!pending) {
    return { reason: 'Unknown purchase.' };
  }
  if (pending?.status === 'ACTIVE') {
    return { reason: 'Already settled.' };
  }
  if (pending?.status === 'PENDING_DNS'
      && pending.provider_domain_id && pending.custom_hostname_id) {
    return { reason: 'Already settled.' };
  }
  // Legacy pending rows (created before the price was recorded) carry NULL and
  // are not amount-checked - they must still be able to settle.
  if (pending?.price_paid_ghs != null && paidAmountGhs !== null
      && Math.abs(Number(paidAmountGhs) - Number(pending.price_paid_ghs)) > 0.01) {
    console.warn(`[webhook] domain amount ${paidAmountGhs} != ${pending.price_paid_ghs} - refused`);
    return { reason: 'Amount mismatch.' };
  }
  return null;
}

/**
 * POST /api/webhooks/paystack
 *
 * Serves two callers on one path, disambiguated by the reference prefix:
 *   - a PLATFORM DOMAIN purchase (GSD-...) -> Paystack is the Fallback 2 for
 *     the Hubtel hosted checkout. Signed with the platform-wide
 *     PAYSTACK_SECRET_KEY, then guarded (replay, amount) and fulfilled exactly
 *     like the Hubtel domain branch below.
 *   - anything else -> a managed platform Paystack order, per-store BYOK order,
 *     or a platform subscription/SMS pack, resolved by its reference and
 *     verified with the owning platform or merchant secret.
 */
webhookRouter.post('/paystack', async (req, res) => {
  try {
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    const reference = req.body?.data?.reference;

    if (platformReferenceKind(reference) === 'domain') {
      // Authenticated by the PLATFORM secret, never a merchant's key: this is
      // DiDwa's own domain sale, exactly like the Hubtel platform flow.
      if (paystackPlatformReady()) {
        if (!verifyPlatformSignature(rawBody, req.get('x-paystack-signature') || '')) {
          console.warn('[webhook] rejected unverified Paystack domain webhook:', reference);
          return res.status(401).json({ received: false, error: 'Invalid signature.' });
        }
      } else if (process.env.NODE_ENV === 'production') {
        return res.status(400).json({ received: false, error: 'Paystack is not configured on this platform.' });
      } else {
        console.warn('[webhook] PAYSTACK_SECRET_KEY is not set - accepting domain webhook unverified (development only).');
      }

      const event = req.body?.event;
      if (event !== 'charge.success') {
        console.log('[webhook] paystack domain callback: non-success event ignored:', event);
        return res.json({ received: true, processed: false, reason: 'Not a successful transaction.' });
      }

      const metadata = req.body?.data?.metadata || {};
      const domainName = String(metadata.domainName || '').trim();
      const storeId = String(metadata.storeId || '').trim();
      if (!domainName || !storeId) {
        console.error('[webhook] paystack domain webhook: missing metadata.', { reference });
        return res.json({ received: true, processed: false, reason: 'Missing metadata.' });
      }

      // Pre-fulfilment guards, shared with the Hubtel branch: replay and
      // amount, BEFORE the registrar side effects below.
      const pending = await findPendingDomainPurchase(reference, storeId, domainName);
      const rawAmount = req.body?.data?.amount;
      // Paystack reports pesewas - convert before comparing to the GHS price.
      const paidAmountGhs = rawAmount == null ? null : Number(rawAmount) / 100;
      const refusal = await domainPaymentGuards(pending, paidAmountGhs);
      if (refusal) {
        return res.json({ received: true, processed: false, reason: refusal.reason });
      }

      let result;
      try {
        result = await domainService.fulfilDomainPurchase({
          domainName,
          storeId,
          metadata,
          providerDomainId: pending.provider_domain_id,
          onRegistered: (registration) => query(
            `UPDATE store_domains SET provider_domain_id = $1, updated_at = NOW()
              WHERE store_id = $2 AND LOWER(domain_name) = LOWER($3)`,
            [registration.providerDomainId, storeId, domainName],
          ),
        });
      } catch (err) {
        console.error('[domain] paystack fulfil error:', err.message);
        return res.status(503).json({ received: true, processed: false, reason: 'Domain registration is pending retry.' });
      }

      if (result.processed && result.domainName) {
        const activation = await activatePurchasedDomain(
          result.storeId, result.domainName, result.providerDomainId, result.hostnameId,
        );
        if (!activation.activated) {
          return res.json({ received: true, processed: false, reason: activation.reason });
        }
      }
      return res.json({ received: true, processed: result.processed });
    }

    const result = await handlePaystackWebhook(rawBody, req.get('x-paystack-signature') || '');
    return res.status(result.status).json(result.body);
  } catch (err) {
    // Always 200: a non-2xx makes Paystack retry the same event forever, and a
    // retry storm on a handler that already logged is worse than one lost event.
    console.error('[payment-webhook] paystack handler error:', err.message);
    return res.status(200).json({ received: true, processed: false });
  }
});

/**
 * POST /api/webhooks/hubtel
 *
 * Serves four callers on one path, disambiguated by whether the payload carries
 * a ClientReference that matches a DiDwa order, a subscription, or an SMS pack:
 *   - a STORE ORDER payment  -> per-store BYOK handling, signed with that
 *     merchant's own client secret (handleHubtelWebhook).
 *   - a PLATFORM SUBSCRIPTION checkout (GS-SUB-...) -> handleSubscriptionWebhook.
 *   - a PLATFORM SMS PACK checkout (GS-SMS-...) -> handleSmsPackWebhook.
 *   - a PLATFORM DOMAIN purchase (GSD-...) -> the pre-existing flow below.
 * The order lookup runs first so domain provisioning keeps working unchanged.
 * All three platform flows are authenticated by the platform-wide
 * HUBTEL_WEBHOOK_SECRET - never left as unverified self-asserted callbacks.
 */
webhookRouter.post('/hubtel', async (req, res) => {
  // Resolve which flow this belongs to BEFORE the try below. Deciding inside a
  // try means an error in the order flow silently falls through to the platform
  // domain flow, where the same reference means something else entirely.
  let isOrderFlow = false;
  try {
    const orderRef = req.body?.ClientReference ?? req.body?.clientReference
      ?? req.body?.Reference ?? req.body?.reference;
    isOrderFlow = Boolean(orderRef) && Boolean(await findOrderByReference(orderRef));
  } catch (err) {
    console.error('[webhook] hubtel order lookup failed:', err.message);
    return res.status(202).json({ received: true, processed: false, reason: 'Lookup unavailable.' });
  }

  if (isOrderFlow) {
    // Guarded separately: never let a throw here be reinterpreted as a domain
    // purchase callback.
    let result;
    try {
      result = await handleHubtelWebhook(
        req.body || {},
        req.get('x-hubtel-signature') || req.get('x-webhook-signature') || null,
        req.rawBody ?? null,
      );
    } catch (err) {
      console.error('[payment-webhook] hubtel handler error:', err.message);
      return res.status(202).json({ received: true, processed: false, reason: 'Handler error.' });
    }
    return res.status(result.status).json(result.body);
  }

  // PLATFORM SUBSCRIPTION checkout (the Hubtel fallback for POST /api/billing/
  // subscribe). Its reference is a GS-SUB-... subscription_payments row, not an
  // order and not a domain, so it is disambiguated here and activated by
  // handleSubscriptionWebhook. Like the domain flow it is a platform-level
  // Hubtel transaction, so it is authenticated by Hubtel's own status API -
  // below - never left as an unverified self-asserted callback.
  const subRef = req.body?.ClientReference ?? req.body?.clientReference
    ?? req.body?.Reference ?? req.body?.reference;
  let sub = null;
  try {
    sub = subRef ? await findSubscriptionByReference(subRef) : null;
  } catch (err) {
    console.error('[webhook] hubtel subscription lookup failed:', err.message);
    return res.status(202).json({ received: true, processed: false, reason: 'Lookup unavailable.' });
  }

  if (sub) {
    let result;
    try {
      // Hubtel does not sign callbacks; handleSubscriptionWebhook confirms the
      // payment with Hubtel's own status API before activating the plan.
      result = await handleSubscriptionWebhook(req.body || {});
    } catch (err) {
      console.error('[payment-webhook] subscription handler error:', err.message);
      return res.status(202).json({ received: true, processed: false, reason: 'Handler error.' });
    }
    return res.json({ received: true, processed: result.processed, reason: result.reason || undefined });
  }

  // PLATFORM SMS PACK checkout (the hosted fallback for POST /api/sms-packs/
  // buy). Its reference is a GS-SMS-... sms_pack_payments row, not an order,
  // not a subscription and not a domain, so it is disambiguated here and the
  // segments are credited by handleSmsPackWebhook - atomically with the PAID
  // row, and only after Hubtel's own status API confirms the call.
  const smsRef = req.body?.ClientReference ?? req.body?.clientReference
    ?? req.body?.Reference ?? req.body?.reference;
  let smsPack = null;
  try {
    smsPack = smsRef ? await findSmsPackByReference(smsRef) : null;
  } catch (err) {
    console.error('[webhook] hubtel sms pack lookup failed:', err.message);
    return res.status(202).json({ received: true, processed: false, reason: 'Lookup unavailable.' });
  }

  if (smsPack) {
    let result;
    try {
      // Hubtel does not sign callbacks; handleSmsPackWebhook confirms the
      // payment with Hubtel's own status API before crediting segments.
      result = await handleSmsPackWebhook(req.body || {});
    } catch (err) {
      console.error('[payment-webhook] sms pack handler error:', err.message);
      return res.status(202).json({ received: true, processed: false, reason: 'Handler error.' });
    }
    return res.json({ received: true, processed: result.processed, reason: result.reason || undefined });
  }

  try {
    /* Pre-fulfilment guards. handleHubtelWebhook registers the domain with
       the registrar, so the replay and amount checks must run BEFORE it: a
       replayed callback must not re-register a domain that is already live.
       Hubtel does not sign callbacks; domainService.handleHubtelWebhook
       confirms the payment with Hubtel's own status API before registering. */
    const payload = req.body || {};
    const reference = payload?.Data?.ClientReference || payload?.reference || '';
    const meta = payload?.Data?.Metadata || payload?.metadata || {};
    const pending = await findPendingDomainPurchase(reference, meta.storeId, meta.domainName);
    const paidAmount = payload?.Data?.Amount ?? payload?.Amount ?? null;
    const refusal = await domainPaymentGuards(pending, paidAmount === null ? null : Number(paidAmount));
    if (refusal) {
      return res.json({ received: true, processed: false, reason: refusal.reason });
    }

    const result = await domainService.handleHubtelWebhook(payload, {
      providerDomainId: pending?.provider_domain_id,
      onRegistered: (registration) => query(
        `UPDATE store_domains SET provider_domain_id = $1, updated_at = NOW()
          WHERE store_id = $2 AND LOWER(domain_name) = LOWER($3)`,
        [registration.providerDomainId, meta.storeId, meta.domainName],
      ),
    });

    if (result.processed && result.domainName) {
      const activation = await activatePurchasedDomain(
        result.storeId, result.domainName, result.providerDomainId, result.hostnameId,
      );
      if (!activation.activated) {
        return res.json({ received: true, processed: false, reason: activation.reason });
      }
    }

    return res.json({ received: true, processed: result.processed });
  } catch (err) {
    console.error('[domain] webhook handler error:', err.message);
    return res.status(503).json({ received: true, processed: false });
  }
});
