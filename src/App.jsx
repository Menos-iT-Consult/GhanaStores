/**
 * DiDwa web shell.
 *
 * Route map (History API router):
 *   /                         public marketing welcome page
 *   /login                    seller authentication (register / login modes)
 *   /dashboard                PWA home -> analytics
 *   /pos | /payouts | /inventory | /orders  PWA pages
 *   /dashboard/themes...      theme market / customizer / demo viewer
 *
 * Unauthenticated visitors always land on AuthScreen for any PWA route;
 * the web index stays open so merchants can discover the product first -
 * the PWA itself starts from the login page.
 */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { navigate, usePathname } from './router.js';
import { api, getToken, clearSession, getCachedStore } from './api.js';
import TrialBanner from './components/TrialBanner.jsx';
import DashboardLayout from './layouts/DashboardLayout.jsx';
import AuthScreen from './pages/AuthScreen.jsx';
import WelcomePage from './pages/WelcomePage.jsx';
import { AboutPage, ContactPage, FeaturesPage, HowItWorksPage, PrivacyPage, PricingPage, TermsPage } from './pages/PublicPages.jsx';
import AffiliateProgramPage from './pages/AffiliateProgramPage.jsx';
import AffiliateAccessPage from './pages/affiliate/AffiliateAccessPage.jsx';
import AffiliateDashboardPage from './pages/affiliate/AffiliateDashboardPage.jsx';
import PartnerLandingPage from './pages/PartnerLandingPage.jsx';
import PartnerPortalPage from './pages/partner/PartnerPortalPage.jsx';
import SellerAnalytics from './pages/SellerAnalytics.jsx';
import SellerGrowth from './pages/SellerGrowth.jsx';
import SellerPOS from './pages/SellerPOS.jsx';
import SellerPaymentSettings from './pages/SellerPaymentSettings.jsx';
import SellerPayouts from './pages/SellerPayouts.jsx';
import SellerSmsSettings from './pages/SellerSmsSettings.jsx';
import SellerPlan from './pages/SellerPlan.jsx';
import SellerSiteSettings from './pages/SellerSiteSettings.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import SellerMessages from './pages/SellerMessages.jsx';
import SellerInventory from './pages/SellerInventory.jsx';
import SellerOrders from './pages/SellerOrders.jsx';
import SellerThemeSelector from './pages/SellerThemeSelector.jsx';
import DomainManager from './pages/DomainManager.jsx';
import SellerDeveloperGuide from './pages/SellerDeveloperGuide.jsx';
import StorefrontFavicon from './components/StorefrontFavicon.jsx';
import StorefrontBootPlaceholder from './components/StorefrontBootPlaceholder.jsx';

import NotFoundPage from './pages/NotFoundPage.jsx';
import StoreNotFoundPage from './pages/StoreNotFoundPage.jsx';

const LazySellerThemeMarketplace = lazy(() => import('./pages/SellerThemeMarketplace.jsx'));
const LazyThemeDemoViewer = lazy(() => import('./pages/ThemeDemoViewer.jsx'));
const LazyThemeCustomizer = lazy(() => import('./pages/ThemeCustomizer.jsx'));
const LazyLiveStorefront = lazy(() => import('./pages/LiveStorefront.jsx'));
const LazyAdminGate = lazy(() => import('./pages/admin/AdminGate.jsx'));
import { isKnownRoute } from './routes.js';
import StoreUrlWelcome, { welcomeSuppressed } from './components/StoreUrlWelcome.jsx';
import { setPlatformDomain } from './config.js';
import { INDEXABLE_PUBLIC_ROUTES } from './lib/seo.js';

export default function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [store, setStore] = useState(getCachedStore());
  const [billing, setBilling] = useState(null);
  /* Preselected tab when the welcome page opens the auth screen. */
  const [authMode, setAuthMode] = useState('register');
  /* Set when the server reports the current host is a system root, which
     overrides the client-side host guess and renders the marketing site. */
  const [hostIsPlatform, setHostIsPlatform] = useState(false);
  const route = usePathname();

  /* Server-authoritative Host classification. The env var behind the
     client-side guess is baked in at build time and can be stale, so the API
     owns the final word: platform root -> marketing site, tenant -> storefront. */
  const [hostState, setHostState] = useState({
    status: 'pending', tenant: null, isPlatformRoot: false, isAdminHost: false, isPartnerHost: false, adminDomain: '', platformDomain: '',
  });
  /* Host reported by the storefront as having no store; only set when that
     differs from the server answer App already holds. */
  const [storeMissing, setStoreMissing] = useState('');
  /* The new store, held only while the post-signup welcome popup is showing.
     This lives in App rather than AuthScreen because registering flips `authed`
     on and unmounts AuthScreen immediately - a popup rendered there would flash
     for a single frame and vanish before it could be read. Null means closed. */
  const [welcomeStore, setWelcomeStore] = useState(null);
  const host = window.location.hostname.toLowerCase();
  const platform = String(import.meta.env.VITE_PLATFORM_DOMAIN || '').replace(/^https?:\/\//, '').split('/')[0];
  const platformHost = platform.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const hasPlatformHost = Boolean(platformHost);
  /* Hosts that must be treated as platform traffic outside production DNS
     (Vercel preview URLs, tunnels). Configured explicitly through
     VITE_PREVIEW_HOSTS as a comma separated list of suffixes - nothing is
     hardcoded, so a deployment URL is only exempt when it is opted in. */
  const previewHosts = String(import.meta.env.VITE_PREVIEW_HOSTS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/^\*?\.+/, ''))
    .filter(Boolean);
  const isPreviewHost = previewHosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  const isLocalPlatformHost = host === 'localhost' || host.endsWith('.localhost');
  const isPlatformHost = isLocalPlatformHost || isPreviewHost || (hasPlatformHost && (host === platformHost || host === `www.${platformHost}`));
  // A host is tenanted only when it is a real subdomain of the platform apex.
  // Never treat "any host containing a dot" as a tenant: that misclassifies www
  // and other platform hosts, and the storefront then requests a bogus slug.
  const isPlatformSubdomain = hasPlatformHost
    && host.endsWith(`.${platformHost}`)
    && host !== `www.${platformHost}`
    && host !== `api.${platformHost}`;
  // A seller custom domain is not derivable from the client, so any other
  // non-platform host is offered to the storefront, which resolves it through
  // the API and renders a clean error when no store claims it.
  const isPlatformHostWithSubdomains = isPlatformHost || (hasPlatformHost && host === `api.${platformHost}`);
  const resolvedPlatformHost = String(hostState.platformDomain || platformHost || 'didwaghana.com').toLowerCase();
  const isAffiliateHost = Boolean(resolvedPlatformHost) && host === `affiliate.${resolvedPlatformHost}`;
  const isPartnerHost = Boolean(hostState.isPartnerHost)
    || (Boolean(resolvedPlatformHost) && host === `partner.${resolvedPlatformHost}`);
  const isTenantHost = isPlatformSubdomain
    || (!isPlatformHostWithSubdomains && host.includes('.') && host.split('.').length >= 2);

  useEffect(() => {
    if (hostState.tenant && !isAffiliateHost) return;

    const shouldIndex = INDEXABLE_PUBLIC_ROUTES.has(route)
      && !hostState.isAdminHost
      && !isPartnerHost
      && (!isAffiliateHost || route === '/affiliate-program');
    if (shouldIndex) return;

    document.title = 'DiDwa Seller App';
    let robots = document.querySelector('meta[name="robots"]');
    if (!robots) {
      robots = document.createElement('meta');
      robots.setAttribute('name', 'robots');
      document.head.appendChild(robots);
    }
    robots.setAttribute('content', 'noindex, nofollow');
    let description = document.querySelector('meta[name="description"]');
    if (!description) {
      description = document.createElement('meta');
      description.setAttribute('name', 'description');
      document.head.appendChild(description);
    }
    description.setAttribute('content', 'Manage your DiDwa store, orders, inventory and payments.');
    document.querySelector('link[rel="canonical"]')?.remove();
    document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"], meta[name="keywords"]')
      .forEach((meta) => meta.remove());
  }, [route, hostState.tenant, hostState.isAdminHost, isPartnerHost, isAffiliateHost]);

  /* The API classifies the Host header. This is the authoritative answer: the
     client-side guess above depends on a build-time env var that can be stale,
     which is how the apex domain ended up mounting a storefront. */
  useEffect(() => {
    let alive = true;
    api.get('/api/domains/resolve')
      .then((resolved) => {
        if (!alive) return;
        /* The API owns the apex: adopt it before anything renders a seller URL,
           so a stale VITE_PLATFORM_DOMAIN baked into an old bundle cannot leak
           into the dashboard, the Domains page or the legal copy. */
        setPlatformDomain(resolved?.platformDomain);
        setHostState({
          status: resolved?.tenant ? 'tenant' : (resolved?.isPlatformRoot ? 'platform' : 'unresolved'),
          tenant: resolved?.tenant || null,
          isPlatformRoot: Boolean(resolved?.isPlatformRoot),
          isAdminHost: Boolean(resolved?.isAdminHost),
          isPartnerHost: Boolean(resolved?.isPartnerHost),
          adminDomain: String(resolved?.adminDomain || ''),
          platformDomain: String(resolved?.platformDomain || ''),
        });
      })
      .catch(() => {
        if (alive) {
          setHostState({
            status: 'error', tenant: null, isPlatformRoot: false, isAdminHost: false, isPartnerHost: false, adminDomain: '', platformDomain: '',
          });
        }
      });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = String(params.get('ref') || '').trim();
    if (!ref) return;
    const saveAttribution = async () => {
      const partnerUrl = `/api/partners/attribution?code=${encodeURIComponent(ref)}`;
      const affiliateUrl = `/api/affiliate/attribution?ref=${encodeURIComponent(ref)}`;
      const affiliateCode = /^[A-HJ-NP-Z2-9]{8}$/i.test(ref)
        || /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ref);
      if (params.get('source') !== 'partner' && affiliateCode) {
        try {
          await api.get(affiliateUrl);
          return;
        } catch (affiliateError) {
          if (affiliateError.status !== 404) {
            console.warn('[affiliate] Referral attribution could not be saved:', affiliateError.message);
            return;
          }
        }
      }
      try {
        await api.get(partnerUrl);
      } catch (partnerError) {
        console.warn('[partner] Referral attribution could not be saved:', partnerError.message);
      }
    };
    void saveAttribution();
  }, []);

  /* Derived from the server answer so the apex can never be treated as a
     tenant, whatever the baked-in VITE_PLATFORM_DOMAIN says. */
  const serverSaysPlatform = hostState.status === 'platform';
  /* Refresh trial status whenever the dashboard mounts or route changes. */
  useEffect(() => {
    if (!authed) return;
    let alive = true;
    api.get('/api/billing/status')
      .then((d) => { if (alive) setBilling(d.billing); })
      .catch(() => {});
    return () => { alive = false; };
  }, [authed, route]);

  useEffect(() => {
    const onForceLogout = () => { clearSession(); setAuthed(false); setStore(null); };
    window.addEventListener('gs:logout', onForceLogout);
    return () => window.removeEventListener('gs:logout', onForceLogout);
  }, []);

  /* Signed-in sellers never sit on the auth screen. */
  useEffect(() => {
    if (authed && route === '/login') navigate('/dashboard');
  }, [authed, route]);

  /* Welcome-page CTAs open the auth screen with the right tab preselected. */
  const openAuth = (mode = 'register') => {
    setAuthMode(mode);
    navigate('/login');
  };

  /* Post-auth landing: always inside the PWA, never back on marketing. */
  function handleAuthed(nextStore, { fromSignup = false } = {}) {
    setStore(nextStore);
    setAuthed(true);
    if (route !== '/dashboard') {
      navigate('/dashboard');
    }
    /* Registration only - a returning seller already knows their shop URL.
       welcomeSuppressed() is read at signup time, not module load, so ticking
       the box and reloading does exactly what it says. */
    if (fromSignup && !welcomeSuppressed()) setWelcomeStore(nextStore);
  }

  /* ------------------ The super admin lives on its own subdomain ----------
   * admin.didwaghana.com mounts the admin app for EVERY path, so an operator
   * can land on the bare host and be taken to the dashboard. Everywhere else,
   * /admin is not an entrance at all: it redirects to the canonical admin host.
   * That is deliberate - before this, /admin rendered the admin sign-in on a
   * seller's own storefront subdomain and on the marketing site, which put a
   * fully-privileged login form in front of every visitor. */
  const isAdminRoute = route === '/admin' || route.startsWith('/admin/');
  const onAdminHost = Boolean(hostState.isAdminHost);
  const isLocalDev = host === 'localhost' || host.endsWith('.localhost');
  const adminDomain = hostState.adminDomain || `admin.${platformHost}`;
  const hasHostResolution = hostState.status !== 'pending';
  const shouldWaitForHostResolution =
    !isLocalDev
    && !onAdminHost
    && !isAffiliateHost
    && !isTenantHost
    && !serverSaysPlatform
    && hostState.status === 'pending';
  /* On the admin host every path is the admin app; '/' means the overview. */
  const effectiveRoute = onAdminHost ? (route === '/' ? '/admin' : route) : route;

  useEffect(() => {
    // Localhost has no admin subdomain, so /admin keeps working while building.
    if (onAdminHost || isLocalDev || !isAdminRoute) return;
    if (hostState.status === 'pending' || hostState.status === 'error') return;
    window.location.replace(`https://${adminDomain}/admin`);
  }, [isAdminRoute, onAdminHost, isLocalDev, hostState.status, adminDomain]);

  const page = useMemo(() => {
    // Live demo viewer with a dynamic :templateId segment.
    if (effectiveRoute.startsWith('/dashboard/themes/demo/')) {
      const templateId = decodeURIComponent(effectiveRoute.slice('/dashboard/themes/demo/'.length));
      return templateId ? (
        <Suspense fallback={<div className="min-h-screen bg-slate-50" aria-hidden="true" />}>
          <LazyThemeDemoViewer templateId={templateId} />
        </Suspense>
      ) : (
        <Suspense fallback={<div className="min-h-screen bg-slate-50" aria-hidden="true" />}>
          <LazySellerThemeMarketplace />
        </Suspense>
      );
    }
    /* The whole admin hub renders through one gate, which owns the sign-in, the
       session re-validation, the layout chrome, and the mapping of /admin/*
       (including the dynamic /admin/merchants/:id) onto a page. Matching the
       prefix here is what keeps a new admin page from needing an entry in this
       switch - it only has to exist in the route table. */
    if (effectiveRoute === '/admin' || effectiveRoute.startsWith('/admin/')) {
      return (
        <Suspense fallback={<div className="min-h-screen bg-slate-950 text-slate-400">Loading DiDwa Super Admin...</div>}>
          <LazyAdminGate />
        </Suspense>
      );
    }
    switch (effectiveRoute) {
      case '/dashboard': return <SellerAnalytics />;
      case '/growth': return <SellerGrowth />;
      case '/login': return null; // redirected by the effect above
      case '/pos': return <SellerPOS />;
      case '/settings/payments': return <SellerPaymentSettings />;
      case '/payouts': return <SellerPayouts />;
    case '/settings/notifications': return <SellerSmsSettings />;
      case '/settings/plan': return <SellerPlan />;
      case '/settings/site': return <SellerSiteSettings />;
case '/messages': return <SellerMessages />;
      case '/inventory': return <SellerInventory />;
      case '/orders': return <SellerOrders />;
      case '/themes': return <SellerThemeSelector />;
      case '/dashboard/themes': return (
        <Suspense fallback={<div className="min-h-screen bg-slate-50" aria-hidden="true" />}>
          <LazySellerThemeMarketplace />
        </Suspense>
      );
      case '/dashboard/themes/customizer': return (
        <Suspense fallback={<div className="min-h-screen bg-slate-50" aria-hidden="true" />}>
          <LazyThemeCustomizer chromeless />
        </Suspense>
      );
      case '/domains': return <DomainManager subdomain={store?.subdomain_slug} storeId={store?.id} />;
      case '/developer-guide': return <SellerDeveloperGuide />;
      default: return <NotFoundPage authed={authed} embedded />;
    }
  }, [effectiveRoute, authed]);

  /* The admin host renders the admin app and nothing else - not the marketing
     site, and never a storefront. This sits ABOVE the tenant branch because the
     client-side guess still reads "admin" as a platform subdomain: it is a
     reserved label the API resolves to the platform, not a store. */
  if (onAdminHost) {
    if (hostState.status === 'pending') {
      return <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">Loading DiDwa Super Admin...</div>;
    }
    return page;
  }

  if (isPartnerHost) {
    if (hostState.status === 'pending') {
      return <div className="min-h-screen bg-slate-950" aria-hidden="true" />;
    }
    if (!['/', '/login', '/apply', '/dashboard', '/dashboard/referrals', '/dashboard/payouts'].includes(route)) {
      return <NotFoundPage authed={authed} path={route} />;
    }
    return <PartnerPortalPage />;
  }

  if (isAffiliateHost) {
    if (hostState.status === 'pending') {
      return <div className="min-h-screen bg-white" aria-hidden="true" />;
    }
    if (route === '/affiliate/login' || route === '/affiliate/signup') {
      return <AffiliateAccessPage initialMode={route.endsWith('/signup') ? 'signup' : 'login'} />;
    }
    if (route === '/affiliate-program') return <AffiliateProgramPage />;
    if (route === '/' || route === '/affiliate/dashboard'
        || route === '/affiliate/dashboard/referrals' || route === '/affiliate/dashboard/payouts') {
      return <AffiliateDashboardPage />;
    }
  }

  if (serverSaysPlatform && route.startsWith('/p/')) {
    const slug = decodeURIComponent(route.slice('/p/'.length));
    if (slug && !slug.includes('/')) return <PartnerLandingPage slug={slug} />;
  }

  if (shouldWaitForHostResolution) {
    return <StorefrontBootPlaceholder />;
  }

  /* Public web pages - open to everyone, no dashboard chrome. The index
     (#/) plus About / Contact / Terms / Privacy stay reachable whether or
     not a seller is signed in. */
  /* Tenant storefront hosts are public and never require seller auth. The
     server has the final word: it is asked what this host is before anything
     storefront-shaped renders, so the apex/www/app/api hosts always reach the
     marketing site instead of firing a bogus /storefront/<host>/products call.
     A stale or wrong VITE_PLATFORM_DOMAIN is therefore harmless. */
  if (isTenantHost && !hostIsPlatform && !serverSaysPlatform) {
    /* Wait for the server before mounting the storefront: without this the
       apex renders a storefront for a moment and requests itself as a slug. */
    if (hostState.status === 'pending') {
      return <StorefrontBootPlaceholder />;
    }
    /* No live store owns this host - mistyped, closed or suspended address.
       Render the branded Store Not Found page, not a bare error string. */
    if (hostState.status === 'unresolved' || storeMissing) {
      return <StoreNotFoundPage host={storeMissing || host} />;
    }
    return (
      <>
        {/* The tenant's own tab icon, from the resolve payload. Mounted here
            because this is the point where the store is known to exist, and
            it renders nothing, so it cannot affect layout. */}
        <StorefrontFavicon faviconUrl={hostState.tenant?.faviconUrl} />
        <Suspense fallback={<StorefrontBootPlaceholder />}>
          <LazyLiveStorefront
            resolvedHost={hostState}
            onPlatformHost={() => setHostIsPlatform(true)}
            onStoreNotFound={() => setStoreMissing(host)}
          />
        </Suspense>
      </>
    );
  }

  /* Unknown path: answer with a 404 and no dashboard chrome. A mistyped URL
     must never look like a login wall or silently show a dashboard page. */
  if (!isKnownRoute(route)) {
    return <NotFoundPage authed={authed} path={route} />;
  }

  const welcomeProps = {
    authed,
    onStart: openAuth,
    onDashboard: () => { navigate('/dashboard'); },
  };
  switch (route) {
    case '/': return <WelcomePage {...welcomeProps} />;
    case '/pricing': return <PricingPage authed={authed} />;
    case '/features': return <FeaturesPage authed={authed} />;
    case '/how-it-works': return <HowItWorksPage authed={authed} />;
    case '/about': return <AboutPage authed={authed} />;
    case '/contact': return <ContactPage authed={authed} />;
    case '/affiliate-program': return <AffiliateProgramPage authed={authed} onStart={openAuth} onDashboard={() => { navigate('/dashboard'); }} />;
    case '/affiliate/login': return <AffiliateAccessPage initialMode="login" />;
    case '/affiliate/signup': return <AffiliateAccessPage initialMode="signup" />;
    case '/affiliate/dashboard': return <AffiliateDashboardPage />;
    case '/affiliate/dashboard/referrals': return <AffiliateDashboardPage />;
    case '/affiliate/dashboard/payouts': return <AffiliateDashboardPage />;
    case '/terms': return <TermsPage authed={authed} />;
    case '/privacy': return <PrivacyPage authed={authed} />;
    // Public: reachable from the forgot-password email while signed out.
    case '/reset-password': return <ResetPassword />;
    default: break;
  }

  /* PWA starts from the login page for unauthenticated visitors. */
  if (!authed) {
    return <AuthScreen key={authMode} initialMode={authMode} onAuthed={handleAuthed} />;
  }

  return (
    <DashboardLayout>
      <div className="mx-auto w-full max-w-6xl space-y-5 p-5 pb-16">
        <TrialBanner billing={billing} onActivated={() => {
          api.get('/api/billing/status').then((d) => setBilling(d.billing)).catch(() => {});
        }} />
        {page ?? <SellerAnalytics />}
      </div>
      {/* Post-signup welcome: the store URL and a way into the guide. Rendered
          here, as a sibling of the layout, so it survives AuthScreen being
          unmounted the moment `authed` flips. The guide link navigates without
          closing first, which reads better than dismissing and re-entering. */}
      {welcomeStore && (
        <StoreUrlWelcome
          store={welcomeStore}
          onClose={() => setWelcomeStore(null)}
          onOpenGuide={() => { setWelcomeStore(null); navigate('/developer-guide'); }}
        />
      )}
    </DashboardLayout>
  );
}
