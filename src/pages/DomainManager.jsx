/**
 * DiDwa - Unified Domain Management Dashboard
 * Flow A: Connect Existing Domain (BYOD via Cloudflare for SaaS)
 * Flow B: Buy New Domain (Openprovider + Hubtel MoMo/Card checkout)
 *
 * STRICT RULE: pure SVG / Lucide React icons ONLY - ZERO emojis.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getCachedStore, ghs } from '../api.js';
import { storefrontUrl } from '../config.js';
import ErrorNotice from '../components/ErrorNotice.jsx';
import {
  CheckCircle2, ChevronRight, Copy, CreditCard, ExternalLink,
  Globe, Link2, Loader2, RefreshCw, Search, ShoppingCart,
  XCircle, X, Mail, Phone, Shield, Clock,
} from 'lucide-react';

/* =========================================================================
 * Constants
 * ========================================================================= */

const DOMAIN_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/**
 * Shown under the DNS table: the one registrar caveat that actually stops
 * people. Kept in sync with the API's `dnsTarget.note` (asserted in
 * scripts/domainDnsTest.js) so the two copies cannot drift.
 */
export const DNS_HELPER_NOTE = 'Note: If your registrar (e.g. GoDaddy, Namecheap) does not allow CNAME records on the root (@) domain, choose ALIAS or ANAME as the record type, or point the CNAME to www.';

/**
 * The rows the DNS table renders.
 *
 * Both records are CNAMEs to the Cloudflare for SaaS fallback origin. There is
 * deliberately no A row: an A record to a Cloudflare edge address such as
 * 104.16.0.1 is refused with Error 1000 ("DNS points to prohibited IP"), so a
 * CNAME - or ALIAS/ANAME where a registrar forbids a root CNAME - is the only
 * thing this platform ever asks a merchant to create.
 *
 * The API sends `records`; `fallbackOrigin`/`cnameRecord` are older payload
 * spellings, and any A row is dropped rather than shown.
 */
export function dnsRows(dnsTarget) {
  const source = dnsTarget || {};
  const fallbackOrigin = String(source.fallbackOrigin || source.cnameRecord || '').trim();
  const sent = (Array.isArray(source.records) ? source.records : [])
    .map((row) => ({
      type: String(row?.type || 'CNAME').toUpperCase(),
      host: String(row?.host || '@'),
      pointsTo: String(row?.pointsTo || fallbackOrigin).trim(),
    }))
    .filter((row) => row.type !== 'A' && row.pointsTo);
  if (sent.length) return sent;
  return [
    { type: 'CNAME', host: '@', pointsTo: fallbackOrigin },
    { type: 'CNAME', host: 'www', pointsTo: fallbackOrigin },
  ];
}

/* =========================================================================
 * Utility: copy to clipboard
 * ========================================================================= */

function useCopyToClipboard() {
  const [copied, setCopied] = useState(null);
  const timeoutRef = useRef(null);

  const copy = useCallback((text, label) => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    navigator.clipboard.writeText(text).then(() => {
      setCopied(label);
      timeoutRef.current = setTimeout(() => setCopied(null), 2000);
    }).catch(() => {
      // Fallback for non-secure contexts
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(label);
      timeoutRef.current = setTimeout(() => setCopied(null), 2000);
    });
  }, []);

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); }, []);

  return { copied, copy };
}

/* =========================================================================
 * Reusable: Section Card
 * ========================================================================= */

function Card({ children, className = '' }) {
  return (
    <div className={`rounded-2xl border border-slate-200 bg-white shadow-card ${className}`}>
      {children}
    </div>
  );
}

/* =========================================================================
 * Primary Subdomain Header Card
 * ========================================================================= */

function PrimaryDomainCard({ subdomain, customDomain }) {
  const primaryUrl = storefrontUrl({ subdomain_slug: subdomain, custom_domain: customDomain });
  const primaryHost = primaryUrl.replace(/^https?:\/\//, '');

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50">
            <Globe size={20} className="text-emerald-600" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-charcoal">{primaryHost || 'Storefront URL unavailable'}</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                <CheckCircle2 size={11} aria-hidden="true" />
                Primary Route
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">Your persistent system address</p>
          </div>
        </div>
        <a
          href={primaryUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-charcoal sm:self-auto"
        >
          <ExternalLink size={13} aria-hidden="true" />
          Visit Store
        </a>
      </div>
    </Card>
  );
}

/* =========================================================================
 * Tab 1: Connect Existing Domain (BYOD)
 * ========================================================================= */

function ConnectExistingTab({ storeId = null, onDomainChange }) {
  const [domainInput, setDomainInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const { copied, copy } = useCopyToClipboard();

  const isValidFormat = DOMAIN_RE.test(domainInput.trim());

  async function handleConnect(e) {
    e.preventDefault();
    setError('');
    setResult(null);
    if (!domainInput.trim()) { setError('Enter a domain name to connect.'); return; }
    if (!isValidFormat) { setError('Enter a valid domain, e.g. mybrand.com or www.mybrand.com'); return; }
    setBusy(true);
    try {
      const res = await api.post('/api/domains/add', { domainName: domainInput.trim(), ...(storeId ? { storeId } : {}) });
      setResult(res);
      await onDomainChange?.();
    } catch (err) {
      setError(err.message || 'Failed to connect domain.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify() {
    if (!result?.domainName) return;
    setVerifying(true);
    setError('');
    try {
      const res = await api.get(`/api/domains/verify-status?domain=${encodeURIComponent(result.domainName)}`);
      setResult((prev) => ({ ...prev, status: res.status, ssl: res.ssl, verificationErrors: res.verificationErrors }));
      await onDomainChange?.();
    } catch (err) {
      setError(err.message || 'Verification check failed.');
    } finally {
      setVerifying(false);
    }
  }

  const isPending = result?.status === 'PENDING_DNS';
  const isActive = result?.status === 'ACTIVE';

  return (
    <div className="space-y-5">
      <form onSubmit={handleConnect} className="space-y-3">
        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500" htmlFor="custom-domain">Custom Domain</label>
          <div className="relative">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"><Globe size={16} aria-hidden="true" /></span>
            <input id="custom-domain" type="text" value={domainInput}
              onChange={(e) => { setDomainInput(e.target.value); setError(''); }}
              placeholder="mybrand.com or www.mybrand.com"
              className="w-full rounded-xl border border-slate-200 bg-mist/60 py-2.5 pl-10 pr-3 text-sm text-charcoal placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100" />
          </div>
        </div>
        {error && (
          <ErrorNotice error={error} intent="action" compact />
        )}
        <button type="submit" disabled={busy || !domainInput.trim()}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 py-2.5 text-sm font-bold text-white shadow-lg shadow-blue-600/20 transition hover:from-blue-700 hover:to-blue-600 disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
          {busy ? 'Provisioning...' : 'Connect Domain'}
        </button>
      </form>

      {isPending && result?.dnsTarget && (
        <Card className="overflow-hidden">
          <div className="border-b border-slate-100 px-5 py-3">
            <h3 className="flex items-center gap-2 text-sm font-bold text-charcoal">
              <Clock size={15} className="text-amber-500" aria-hidden="true" />
              DNS Configuration Required
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">Add these records at your DNS provider, then check connection status.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b border-slate-100 text-slate-500">
                <th className="px-5 py-2.5 font-semibold uppercase tracking-wide">Type</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-wide">Host</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-wide">Points To</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-wide">Action</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-50">
                {dnsRows(result.dnsTarget).map((row) => (
                  <tr key={row.host} className="transition hover:bg-mist/50">
                    <td className="px-5 py-3"><span className="inline-flex items-center rounded-md bg-purple-50 px-2 py-0.5 text-[11px] font-bold text-purple-700">{row.type}</span></td>
                    <td className="px-5 py-3 font-mono text-slate-600">{row.host}</td>
                    <td className="px-5 py-3 font-mono text-slate-600">{row.pointsTo}</td>
                    <td className="px-5 py-3">
                      <button type="button" onClick={() => copy(row.pointsTo, row.host)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-charcoal">
                        <Copy size={11} aria-hidden="true" />{copied === row.host ? 'Copied' : 'Copy'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-100 px-5 py-3 text-[11px] leading-relaxed text-slate-500">
            {result.dnsTarget.note || DNS_HELPER_NOTE}
          </p>
          <div className="border-t border-slate-100 px-5 py-3">
            <button type="button" onClick={handleVerify} disabled={verifying}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50">
              {verifying ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
              {verifying ? 'Checking...' : 'Check Connection Status'}
            </button>
          </div>
        </Card>
      )}

      {isActive && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700">
          <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div><span className="font-bold">Domain is active.</span> SSL has been provisioned and your custom domain is live.</div>
        </div>
      )}
    </div>
  );
}

/* =========================================================================
 * Hubtel Checkout Drawer (Flow B)
 * ========================================================================= */

function HubtelCheckoutDrawer({ domain, priceGhs, storeId = null, onClose }) {
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // One key per drawer session: a double-tap or a timeout-and-retry reuses it,
  // so the server returns the SAME purchase reference instead of opening a
  // second payment session behind a second pending purchase.
  const [idemKey] = useState(() => `ui-${Math.random().toString(36).slice(2, 12)}`);

  async function handleProceed() {
    setError('');
    if (!phone || phone.length < 10) { setError('Enter a valid mobile money phone number.'); return; }
    if (!email || !email.includes('@')) { setError('Enter a valid email address.'); return; }
    setBusy(true);
    try {
      const res = await api.post('/api/domains/buy/initialize-hubtel', {
        amountGhs: priceGhs, domainName: domain, customerPhone: phone, customerEmail: email,
        idempotencyKey: idemKey, ...(storeId ? { storeId } : {}),
      });
      if (res.checkoutUrl) { window.location.href = res.checkoutUrl; }
      else { setError('Payment gateway did not return a checkout URL.'); }
    } catch (err) { setError(err.message || 'Failed to initialize payment.'); }
    finally { setBusy(false); }
  }

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-white shadow-2xl" role="dialog" aria-modal="true">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h2 className="flex items-center gap-2 text-sm font-bold text-charcoal">
            <CreditCard size={16} className="text-blue-600" aria-hidden="true" /> Complete Purchase
          </h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-charcoal" aria-label="Close drawer">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="rounded-xl border border-slate-200 bg-mist/40 p-4">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Order Summary</h3>
            <div className="mt-3 space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slate-600"><Globe size={13} className="text-slate-400" aria-hidden="true" /> Domain</span>
                <span className="font-semibold text-charcoal">{domain}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slate-600"><Clock size={13} className="text-slate-400" aria-hidden="true" /> Registration</span>
                <span className="text-slate-600">1 Year</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slate-600"><Shield size={13} className="text-emerald-500" aria-hidden="true" /> SSL Certificate</span>
                <span className="text-emerald-600 font-medium">Free</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slate-600"><CheckCircle2 size={13} className="text-emerald-500" aria-hidden="true" /> DNS setup guidance</span>
                <span className="text-emerald-600 font-medium">Included</span>
              </div>
              <div className="border-t border-slate-200 pt-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wide text-slate-500">Total</span>
                  <span className="text-lg font-extrabold text-charcoal">{ghs(priceGhs)}<span className="text-xs font-normal text-slate-400"> / yr</span></span>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Payment Details</h3>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="momo-phone">Mobile Money Phone</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"><Phone size={15} aria-hidden="true" /></span>
                <input id="momo-phone" type="tel" inputMode="numeric" pattern="[0-9]*" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} placeholder="233XXXXXXXXX" maxLength={12}
                  className="w-full rounded-xl border border-slate-200 bg-mist/60 py-2.5 pl-10 pr-3 text-sm text-charcoal placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100" />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="momo-email">Email Address</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"><Mail size={15} aria-hidden="true" /></span>
                <input id="momo-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
                  className="w-full rounded-xl border border-slate-200 bg-mist/60 py-2.5 pl-10 pr-3 text-sm text-charcoal placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100" />
              </div>
            </div>
          </div>
          {error && <ErrorNotice error={error} intent="action" compact />}
        </div>
        <div className="border-t border-slate-100 px-5 py-4">
          <button type="button" onClick={handleProceed} disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 py-3 text-sm font-bold text-white shadow-lg shadow-blue-600/20 transition hover:from-blue-700 hover:to-blue-600 disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <CreditCard size={16} aria-hidden="true" />}
            {busy ? 'Initializing...' : `Proceed to Payment (Hubtel) - ${ghs(priceGhs)}`}
          </button>
          <p className="mt-2 text-center text-[10px] text-slate-400">Secured by Hubtel. Supports MTN MoMo, Telecel, AT, and cards.</p>
        </div>
      </div>
    </>
  );
}

/* =========================================================================
 * Tab 2: Buy New Domain
 * ========================================================================= */

function BuyNewDomainTab({ storeId = null, onDomainChange }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [checkoutDomain, setCheckoutDomain] = useState(null);
  const [checkoutPrice, setCheckoutPrice] = useState(0);
  const [includedInfo, setIncludedInfo] = useState(null);
  const [includedError, setIncludedError] = useState('');
  const [includedNotice, setIncludedNotice] = useState('');
  const [includedBusy, setIncludedBusy] = useState('');

  const refreshIncludedStatus = useCallback(async () => {
    setIncludedError('');
    try {
      setIncludedInfo(await api.get('/api/domains/included/status'));
    } catch (err) {
      setIncludedError(err.message || 'Could not load the Scale domain benefit.');
    }
  }, []);

  useEffect(() => { refreshIncludedStatus(); }, [refreshIncludedStatus]);

  async function handleSearch(e) {
    e.preventDefault();
    if (!searchQuery.trim() || searchQuery.trim().length < 2) { setSearchError('Enter at least 2 characters to search.'); return; }
    setSearching(true);
    setSearchError('');
    try {
      const res = await api.get(`/api/domains/search?query=${encodeURIComponent(searchQuery.trim())}`);
      setResults(res.results || []); setSearched(true);
    } catch (err) { setSearchError(err.message || 'Search failed.'); }
    finally { setSearching(false); }
  }

  async function claimIncludedDomain(domain) {
    setIncludedBusy(domain);
    setIncludedError('');
    setIncludedNotice('');
    try {
      await api.post('/api/domains/included/claim', { domainName: domain });
      setIncludedNotice(`${domain} was registered with your Scale annual domain benefit. Add its DNS records, then check DNS and SSL.`);
      await refreshIncludedStatus();
      await onDomainChange?.();
    } catch (err) {
      const message = err.message || 'Could not claim this domain.';
      try {
        setIncludedInfo(await api.get('/api/domains/included/status'));
        setIncludedError(message);
      } catch (statusErr) {
        setIncludedError(`${message} ${statusErr.message || 'Could not refresh the domain status.'}`);
      }
    } finally {
      setIncludedBusy('');
    }
  }

  async function renewIncludedDomain(domain) {
    setIncludedBusy(domain);
    setIncludedError('');
    setIncludedNotice('');
    try {
      await api.post('/api/domains/included/renew', { domainName: domain });
      setIncludedNotice(`${domain} was renewed with your Scale annual domain benefit.`);
      await refreshIncludedStatus();
      await onDomainChange?.();
    } catch (err) {
      setIncludedError(err.message || 'Could not renew this domain.');
    } finally {
      setIncludedBusy('');
    }
  }

  function handleBuy(domain, priceGhs) { setCheckoutDomain(domain); setCheckoutPrice(priceGhs); }

  return (
    <div className="space-y-5">
      {includedError && <ErrorNotice error={includedError} intent="action" compact />}
      {includedNotice && (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">
          {includedNotice}
        </p>
      )}
      {includedInfo?.eligible && (
        <Card className="space-y-3 border-emerald-200 bg-emerald-50/60 p-4">
          <div>
            <h3 className="text-sm font-bold text-charcoal">Scale annual custom domain benefit</h3>
            <p className="mt-1 text-xs text-slate-600">
              {includedInfo.remaining} included domain action{includedInfo.remaining === 1 ? '' : 's'} available this Scale year.
              Each registration or renewal covers {includedInfo.registrationYears} year{includedInfo.registrationYears === 1 ? '' : 's'}.
              Renewals are manual; registrar auto-renew is off.
            </p>
          </div>
          {includedInfo.domains?.map((domain) => (
            <div key={domain.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white px-3 py-2">
              <span className="text-sm font-semibold text-charcoal">
                {domain.domainName}
                {domain.expiresAt ? (
                  <span className="ml-2 text-xs font-normal text-slate-500">
                    Expires {new Date(domain.expiresAt).toLocaleDateString()}
                  </span>
                ) : null}
                <span className={`ml-2 text-xs font-semibold ${
                  domain.status === 'ACTIVE' ? 'text-emerald-700' : 'text-amber-700'
                }`}>
                  {domain.status === 'ACTIVE' ? 'Connected' : domain.status === 'FAILED' ? 'Setup failed' : 'DNS setup required'}
                </span>
              </span>
              {domain.canRetry ? (
                <button type="button" disabled={Boolean(includedBusy)}
                  onClick={() => claimIncludedDomain(domain.domainName)}
                  className="rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-bold text-amber-700 disabled:opacity-50">
                  {includedBusy === domain.domainName ? 'Retrying...' : 'Retry setup'}
                </button>
              ) : domain.canRenew ? (
                <button type="button" disabled={Boolean(includedBusy)}
                  onClick={() => renewIncludedDomain(domain.domainName)}
                  className="rounded-lg border border-emerald-300 px-3 py-1.5 text-xs font-bold text-emerald-700 disabled:opacity-50">
                  {includedBusy === domain.domainName ? 'Renewing...' : 'Renew with Scale'}
                </button>
              ) : null}
            </div>
          ))}
        </Card>
      )}
      {includedInfo?.lapsedDomains && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Your Scale-included domain will not renew while the annual plan is inactive. Renew Scale before the domain expires to claim its included renewal.
        </p>
      )}
      <form onSubmit={handleSearch} className="relative">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"><Search size={16} aria-hidden="true" /></span>
        <input type="text" value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); setSearchError(''); }}
          placeholder="Search for your perfect domain name..."
          className="w-full rounded-xl border border-slate-200 bg-mist/60 py-2.5 pl-10 pr-24 text-sm text-charcoal placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100" />
        <button type="submit" disabled={searching}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg bg-gradient-to-r from-blue-600 to-blue-500 px-4 py-1.5 text-xs font-bold text-white transition hover:from-blue-700 hover:to-blue-600 disabled:opacity-50">
          {searching ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : 'Search'}
        </button>
      </form>
      {searchError && <ErrorNotice error={searchError} intent="action" compact />}
      {searched && results.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-slate-100 px-5 py-3">
            <h3 className="text-sm font-bold text-charcoal">Available Extensions</h3>
          </div>
          <div className="divide-y divide-slate-50">

            {results.map((r) => (
              <div key={r.domain} className="flex items-center justify-between px-5 py-3.5 transition hover:bg-mist/50">
                  <div>
                    <span className="text-sm font-semibold text-charcoal">{r.domain}</span>
                    <div className="mt-0.5">
                      {r.available ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700"><CheckCircle2 size={10} aria-hidden="true" /> Available</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500"><XCircle size={10} aria-hidden="true" /> Unavailable</span>
                      )}
                    </div>
                  </div>
                <div className="flex items-center gap-3">
                  {r.available && r.priceConfigured && (
                    <span className="text-sm font-bold text-charcoal">
                      {ghs(r.priceGhs)}<span className="text-[10px] font-normal text-slate-400"> / yr</span>
                    </span>
                  )}
                  {r.available && includedInfo?.eligible && includedInfo.remaining > 0 ? (
                    <button type="button" disabled={Boolean(includedBusy)}
                      onClick={() => claimIncludedDomain(r.domain)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50">
                      {includedBusy === r.domain ? 'Claiming...' : 'Claim free'}
                    </button>
                  ) : r.available && r.priceConfigured ? (
                    <button type="button" onClick={() => handleBuy(r.domain, r.priceGhs)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-blue-500 px-3.5 py-1.5 text-xs font-bold text-white transition hover:from-blue-700 hover:to-blue-600">
                      <CreditCard size={12} aria-hidden="true" /> Buy Now
                    </button>
                  ) : r.available ? (
                    <span className="rounded-lg bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-700">Price unavailable</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-[11px] font-medium text-slate-400"><XCircle size={12} aria-hidden="true" /> Taken</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
      {checkoutDomain && <HubtelCheckoutDrawer domain={checkoutDomain} priceGhs={checkoutPrice} storeId={storeId} onClose={() => setCheckoutDomain(null)} />}
    </div>
  );
}

/* =========================================================================
 * Main DomainManager Component
 * ========================================================================= */

export default function DomainManager({ subdomain, storeId = null }) {
  const [activeTab, setActiveTab] = useState('connect');
  const [domainInfo, setDomainInfo] = useState(null);
  const [domains, setDomains] = useState([]);
  const [domainsLoading, setDomainsLoading] = useState(true);
  const [domainsError, setDomainsError] = useState('');
  const [verifyError, setVerifyError] = useState('');
  const [verifyNotice, setVerifyNotice] = useState('');
  const [checkingDomain, setCheckingDomain] = useState('');
  const { copied, copy } = useCopyToClipboard();
  const cachedStore = getCachedStore();
  const resolvedSubdomain = subdomain || cachedStore?.subdomain_slug;
  const resolvedCustomDomain = cachedStore?.custom_domain || null;
  const resolvedStoreId = storeId ?? getCachedStore()?.id ?? null;

  const refreshDomains = useCallback(async () => {
    setDomainsLoading(true);
    setDomainsError('');
    try {
      const [info, list] = await Promise.all([
        api.get('/api/domains/my'),
        api.get('/api/domains/list'),
      ]);
      setDomainInfo(info);
      setDomains(Array.isArray(list.domains) ? list.domains : []);
    } catch (err) {
      setDomainsError(err.message || 'Could not load your domains.');
    } finally {
      setDomainsLoading(false);
    }
  }, []);

  useEffect(() => { refreshDomains(); }, [refreshDomains]);

  async function verifyDomain(domainName) {
    setCheckingDomain(domainName);
    setVerifyError('');
    setVerifyNotice('');
    try {
      const result = await api.get(`/api/domains/verify-status?domain=${encodeURIComponent(domainName)}`);
      setVerifyNotice(result.status === 'ACTIVE'
        ? `${domainName} is connected and SSL is ready.`
        : `${domainName} is still waiting for DNS or SSL verification.`);
      await refreshDomains();
    } catch (err) {
      setVerifyError(err.message || 'Could not verify this domain.');
    } finally {
      setCheckingDomain('');
    }
  }

  const primaryCustomDomain = domainInfo ? domainInfo.customDomain : resolvedCustomDomain;
  const dnsRecords = dnsRows(domainInfo?.dns);

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-charcoal">
          <Globe size={22} className="text-blue-600" aria-hidden="true" /> Domain Manager
        </h1>
        <p className="mt-1 text-sm text-slate-400">Connect an existing domain or buy a new one for your store.</p>
      </div>
      <PrimaryDomainCard subdomain={domainInfo?.subdomain || resolvedSubdomain} customDomain={primaryCustomDomain} />

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-bold text-charcoal">Your domains</h2>
            <p className="mt-0.5 text-xs text-slate-400">Domain status and setup instructions stay here after you leave this page.</p>
          </div>
          <button type="button" onClick={refreshDomains} disabled={domainsLoading}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw size={13} className={domainsLoading ? 'animate-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
        </div>
        {domainsError && <div className="p-5"><ErrorNotice error={domainsError} intent="action" compact /></div>}
        {verifyError && <div className="px-5 pt-4"><ErrorNotice error={verifyError} intent="action" compact /></div>}
        {verifyNotice && <p role="status" className="mx-5 mt-4 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-800">{verifyNotice}</p>}
        {domainsLoading ? (
          <div className="flex h-24 items-center justify-center text-slate-400">
            <Loader2 size={22} className="animate-spin" aria-label="Loading domains" />
          </div>
        ) : domains.length ? (
          <div className="divide-y divide-slate-100">
            {domains.map((domain) => {
              const isPending = domain.status === 'PENDING_DNS';
              const waitingForRegistration = isPending && domain.provider === 'PURCHASED' && !domain.registered_at;
              return (
                <article key={domain.id} className="space-y-3 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all text-sm font-bold text-charcoal">{domain.domain_name}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {domain.provider === 'PURCHASED' ? 'Purchased through DiDwa' : 'Connected domain'}
                        {domain.domain_expires_at ? ` · Expires ${new Date(domain.domain_expires_at).toLocaleDateString()}` : ''}
                      </p>
                    </div>
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                      domain.status === 'ACTIVE'
                        ? 'bg-emerald-50 text-emerald-700'
                        : domain.status === 'FAILED'
                          ? 'bg-red-50 text-red-700'
                          : 'bg-amber-50 text-amber-700'
                    }`}>
                      {domain.status === 'ACTIVE' ? <CheckCircle2 size={11} aria-hidden="true" /> : <Clock size={11} aria-hidden="true" />}
                      {domain.status === 'ACTIVE'
                        ? 'Active'
                        : domain.status === 'FAILED'
                          ? 'Setup failed'
                          : waitingForRegistration
                            ? 'Payment / registration pending'
                            : 'DNS setup required'}
                    </span>
                  </div>
                  {isPending && waitingForRegistration ? (
                    <p className="text-xs leading-5 text-slate-500">
                      Your payment is being confirmed and the registrar is registering this domain. Refresh this page to see the DNS setup records once registration completes.
                    </p>
                  ) : null}
                  {isPending && !waitingForRegistration ? (
                    <div className="rounded-xl border border-amber-100 bg-amber-50/60 p-3">
                      <p className="mb-2 text-xs font-semibold text-amber-900">Add these DNS records at your domain provider:</p>
                      <div className="space-y-2">
                        {dnsRecords.map((record) => (
                          <div key={`${domain.id}-${record.host}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span className="w-12 font-bold text-slate-600">{record.type}</span>
                            <span className="font-mono text-slate-600">{record.host}</span>
                            <span className="min-w-0 flex-1 break-all font-mono text-slate-700">{record.pointsTo}</span>
                            <button type="button" onClick={() => copy(record.pointsTo, `${domain.id}-${record.host}`)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-600 hover:bg-slate-50">
                              <Copy size={11} aria-hidden="true" />
                              {copied === `${domain.id}-${record.host}` ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        ))}
                      </div>
                      <p className="mt-2 text-[11px] leading-relaxed text-slate-600">{domainInfo?.dns?.note || DNS_HELPER_NOTE}</p>
                    </div>
                  ) : null}
                  {isPending && !waitingForRegistration ? (
                    <button type="button" onClick={() => verifyDomain(domain.domain_name)}
                      disabled={Boolean(checkingDomain)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50">
                      {checkingDomain === domain.domain_name
                        ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                        : <RefreshCw size={13} aria-hidden="true" />}
                      Check DNS and SSL
                    </button>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <p className="px-5 py-6 text-sm text-slate-500">No custom domains yet. Connect one below or search for a new domain to buy.</p>
        )}
      </Card>

      <div className="flex gap-1 rounded-xl border border-slate-200 bg-mist/60 p-1">
        <button type="button" onClick={() => setActiveTab('connect')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${activeTab === 'connect' ? 'bg-white text-charcoal shadow-card' : 'text-slate-500 hover:text-charcoal'}`}>
          <Link2 size={15} aria-hidden="true" /> Connect Existing Domain
        </button>
        <button type="button" onClick={() => setActiveTab('buy')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition ${activeTab === 'buy' ? 'bg-white text-charcoal shadow-card' : 'text-slate-500 hover:text-charcoal'}`}>
          <ShoppingCart size={15} aria-hidden="true" /> Buy New Domain
        </button>
      </div>
      {activeTab === 'connect' && <ConnectExistingTab storeId={resolvedStoreId} onDomainChange={refreshDomains} />}
      {activeTab === 'buy' && <BuyNewDomainTab storeId={resolvedStoreId} onDomainChange={refreshDomains} />}
    </div>
  );
}
