/**
 * Seller authentication - register (auto 14-day trial) or login.
 * Zero-upfront onboarding: only shop name, email, phone, password.
 *
 * Modern split layout: dark brand rail (lg+) beside a focused form column
 * with icon-led inputs, password reveal toggle, live strength meter and
 * accessible alerts. New registrations verify their phone before the app
 * finishes signing them in.
 *
 * STRICT RULE: pure SVG / Lucide React icons ONLY - ZERO emojis.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, setSession } from '../api.js';
import ErrorNotice from '../components/ErrorNotice.jsx';
import SubdomainField from '../components/SubdomainField.jsx';
import { normalizeSubdomain, subdomainProblem, SUBDOMAIN_MESSAGES } from '../../services/subdomainSlug.js';
import { getPlatformDomain } from '../config.js';
import {
  AlertCircle, ArrowRight, Eye, EyeOff, Lock,
  LogIn, Mail, Phone, ShieldCheck, Store, Smartphone, UserPlus, Zap,
} from 'lucide-react';
import { LogoLockup, IconSpinner } from '../components/icons.jsx';

/* --------------------------------- Atoms ---------------------------------- */
const labelCls = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500';
const inputCls =
  'w-full rounded-xl border border-slate-200 bg-mist/60 py-2.5 pl-10 pr-11 text-sm text-charcoal placeholder:text-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100';

/** Text input with a leading icon. */
function Field({ id, label, icon: Icon, children }) {
  return (
    <div>
      <label className={labelCls} htmlFor={id}>{label}</label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">
          <Icon size={16} aria-hidden="true" />
        </span>
        {children}
      </div>
    </div>
  );
}

/* Live password strength: 0 weak .. 3 strong (null = nothing typed). */
function StrengthMeter({ password }) {
  const score = useMemo(() => {
    const p = password;
    if (!p) return null;
    let s = 0;
    if (p.length >= 8) s = 1;
    if (s === 1 && /[A-Z]/.test(p) && /\d/.test(p)) s = 2;
    if (s === 2 && (p.length >= 12 || /[^A-Za-z0-9]/.test(p))) s = 3;
    return s;
  }, [password]);

  if (score === null) return null;
  const meta = [
    { label: 'Too weak', bar: 'bg-red-500', text: 'text-red-500' },
    { label: 'Weak', bar: 'bg-red-400', text: 'text-red-500' },
    { label: 'Good', bar: 'bg-amber-brand', text: 'text-amber-600' },
    { label: 'Strong', bar: 'bg-emerald-brand', text: 'text-emerald-700' },
  ][score];
  const filled = score === 0 ? 1 : score;

  return (
    <div className="mt-2 flex items-center gap-2" aria-live="polite">
      <div className="flex flex-1 gap-1" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className={`h-1 flex-1 rounded-full transition-colors duration-300 ${i < filled ? meta.bar : 'bg-slate-200'}`} />
        ))}
      </div>
      <span className={`w-16 text-right text-[10px] font-extrabold uppercase tracking-wide ${meta.text}`}>
        {meta.label}
      </span>
    </div>
  );
}

/* Brand-rail selling points (lg+ panel). */
const FEATURES = [
  { Icon: Zap, text: 'Instant Mobile Money payouts - MTN, Telecel, AT' },
  { Icon: Store, text: 'Offline POS with rider cash reconciliation' },
  { Icon: Mail, text: 'WhatsApp orders with PDF receipts' },
  { Icon: Smartphone, text: 'Seller app with push alerts and home-screen widgets' },
];

export default function AuthScreen({ onAuthed, initialMode = 'register' }) {
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [showPw, setShowPw] = useState(false);
  const [acceptsTerms, setAcceptsTerms] = useState(false);
  const [form, setForm] = useState({
    name: '', ownerName: '', email: '', phone: '', password: '', subdomain: '',
    referralCode: new URLSearchParams(window.location.search).get('ref') || '',
  });
  /* Once the seller edits the address themselves, the shop name must stop
     overwriting it. Derived slug, they can type; derived slug they never touch,
     it stays in step with what they called their shop. */
  const [slugTouched, setSlugTouched] = useState(false);
  /* Two-factor login step: set when the server returns twoFactorRequired. */
  const [twoFa, setTwoFa] = useState(null); // { challenge, email }
  const [twoFaCode, setTwoFaCode] = useState('');
  const [phoneVerification, setPhoneVerification] = useState(null);
  const [phoneOtp, setPhoneOtp] = useState('');
  const [notice, setNotice] = useState('');
  /* Forgot-password: shows a "reset link sent" confirmation on the login tab. */
  const [resetSent, setResetSent] = useState(false);

  /* Keep the suggested address in step with the shop name until it is edited. */
  useEffect(() => {
    if (slugTouched) return;
    setForm((f) => (f.subdomain === normalizeSubdomain(f.name)
      ? f
      : { ...f, subdomain: normalizeSubdomain(f.name) }));
  }, [form.name, slugTouched]);

  function set(k) {
    return (e) => {
        setForm((f) => ({ ...f, [k]: e.target.value }));
        setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
      };
  }

  function switchMode(m) {
    setMode(m);
    setError('');
    setShowPw(false); // never carry revealed state across modes
    setTwoFa(null);   // never carry a half-finished 2FA login across modes
    setTwoFaCode('');
    setResetSent(false);
    setForm((f) => ({ ...f, password: '' }));
  }

  async function submit(e) {
    e.preventDefault();
    /* Registration requires explicit consent to the legal documents. */
    if (mode === 'register' && !acceptsTerms) {
      setError('Please accept the Terms of Service and Privacy Policy to create your store.');
      return;
    }
    setError('');
    setFieldErrors({});
    /* Refuse locally on anything the server would reject anyway, so the seller
       is told before the round trip. The server re-checks regardless - this is
       convenience, never the authority. */
    if (mode === 'register') {
      const problem = subdomainProblem(form.subdomain);
      if (problem) {
        setError(SUBDOMAIN_MESSAGES[problem]);
        return;
      }
    }
    setBusy(true);
    try {
      const path = mode === 'register' ? '/api/billing/register' : '/api/billing/login';
      /* Consent flags ride along on registration (server stores them with
         the merchant record once its schema gains consent columns). */
      const payload = mode === 'register'
        ? {
          ...form,
          referralSource: new URLSearchParams(window.location.search).get('source') || '',
          accepts_terms: true,
          accepted_at: new Date().toISOString(),
        }
        : form;
      const data = await api.post(path, payload);

      // Two-factor login: the server verified the password but requires a live
      // authenticator code. Show the code step instead of a session.
      if (data?.twoFactorRequired) {
        setTwoFa({ challenge: data.challenge, email: data.email || form.email });
        return;
      }

      if (mode === 'register') {
        setPhoneVerification({ phone: form.phone, token: data.token, store: data.store });
        setPhoneOtp('');
        setNotice(`A six-digit code was requested for ${form.phone}. If it doesn't arrive, choose Resend code.`);
        setForm((f) => ({ ...f, password: '' }));
        return;
      }

      setSession(data.token, data.store);
      onAuthed(data.store, { fromSignup: false });
    } catch (err) {
      const msg = err.message || '';
      setError(msg);
      const fe = {};
      if (/email/i.test(msg)) fe.email = msg;
      if (/phone/i.test(msg)) fe.phone = msg;
      setFieldErrors(fe);
    } finally {
      setBusy(false);
    }
  }

  async function verifyPhone(e) {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await api.post('/api/billing/verify-otp', {
        phone: phoneVerification.phone,
        otp: phoneOtp.trim(),
      });
      setSession(phoneVerification.token, phoneVerification.store);
      onAuthed(phoneVerification.store, { fromSignup: true });
    } catch (err) {
      setError(err.message || 'That code could not be verified. Check it and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resendPhoneOtp() {
    if (!phoneVerification || busy) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await api.post('/api/billing/resend-otp', {
        phone: phoneVerification.phone,
      });
      setNotice(result.message || 'A new verification code was sent.');
      setPhoneOtp('');
    } catch (err) {
      setError(err.message || 'Could not resend the code. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  /* Complete a two-factor login with the authenticator code. */
  async function submitTwoFa(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api.post('/api/billing/login/2fa', {
        challenge: twoFa.challenge,
        code: twoFaCode,
      });
      setSession(data.token, data.store);
      onAuthed(data.store, { fromSignup: false });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  /* Send a password-reset link to the typed email. */
  async function sendReset(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.post('/api/site-settings/password/forgot', { email: form.email });
      setResetSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen bg-white">
      {/* Brand rail - desktop only */}
      <aside className="relative hidden w-[44%] max-w-xl flex-col justify-between overflow-hidden bg-[#0B1120] p-10 text-white lg:flex xl:p-14">
        {/* Ambient glow + dot-grid texture */}
        <div className="pointer-events-none absolute -left-24 top-16 h-72 w-72 rounded-full bg-blue-600/30 blur-3xl" aria-hidden="true" />
        <div className="pointer-events-none absolute -right-20 bottom-10 h-80 w-80 rounded-full bg-emerald-brand/20 blur-3xl" aria-hidden="true" />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.05]"
          style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)', backgroundSize: '22px 22px' }}
          aria-hidden="true"
        />

        <div className="relative"><LogoLockup /></div>

        <div className="relative space-y-7">
          <h2 className="text-3xl font-extrabold leading-tight xl:text-4xl">
            Sell everywhere.
            <br />
            Get paid instantly.
          </h2>
          <ul className="space-y-4">
            {FEATURES.map(({ Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-sm font-medium text-slate-300">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/10 ring-1 ring-white/15">
                  <Icon size={15} className="text-emerald-400" aria-hidden="true" />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative flex items-center gap-2 text-xs font-semibold text-slate-400">
          <ShieldCheck size={14} className="shrink-0 text-emerald-400" aria-hidden="true" />
          Bank-grade encryption · Mobile Money rails you already trust
        </p>
      </aside>

      {/* Form column */}
      <main className="relative flex min-h-screen w-full flex-col items-center justify-center px-4 py-12 sm:px-8 lg:w-[56%]">
        <div className="w-full max-w-md">
          {/* Compact logo for small screens where the rail is hidden */}
          <div className="mb-8 flex justify-center lg:hidden"><LogoLockup /></div>

          <div className="rounded-3xl border border-slate-100 bg-white p-7 shadow-card ring-1 ring-slate-900/5 sm:p-8">
            {/* Mode switch */}
            {!phoneVerification && (
            <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-mist p-1" role="tablist" aria-label="Authentication mode">
              {[
                { key: 'register', label: 'Start Free Trial', Icon: UserPlus },
                { key: 'login', label: 'Seller Login', Icon: LogIn },
              ].map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={mode === key}
                  onClick={() => switchMode(key)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition ${
                    mode === key ? 'bg-blue-600 text-white shadow' : 'text-slate-500 hover:text-charcoal'
                  }`}
                >
                  <Icon size={14} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
            )}

            <h1 className="text-xl font-extrabold text-charcoal">
              {phoneVerification
                ? 'Verify your phone number'
                : mode === 'register' ? 'Launch your store in seconds' : 'Welcome back'}
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              {phoneVerification
                ? 'One quick step to finish setting up your DiDwa store.'
                : mode === 'register'
                  ? '14 days free. No card required.'
                  : 'Sign in to your DiDwa dashboard.'}
            </p>

            {error && (
              <div className="mt-4">
                <ErrorNotice error={error} intent="action" compact />
              </div>
            )}
            {notice && (
              <p className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800" role="status">
                {notice}
              </p>
            )}

            {phoneVerification && (
              <form onSubmit={verifyPhone} className="mt-5 space-y-4" autoComplete="off">
                <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-700">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                  <span>Enter the six-digit SMS code sent to {phoneVerification.phone} to verify your phone and finish creating your store.</span>
                </div>
                <Field id="phoneOtp" label="SMS verification code" icon={ShieldCheck}>
                  <input
                    id="phoneOtp"
                    type="text"
                    inputMode="numeric"
                    className={inputCls}
                    value={phoneOtp}
                    onChange={(e) => setPhoneOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    maxLength={6}
                    required
                    autoComplete="one-time-code"
                    autoFocus
                  />
                </Field>
                <button
                  type="submit"
                  disabled={busy || phoneOtp.length !== 6}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 py-3 text-sm font-bold text-white shadow-lg shadow-blue-600/25 transition hover:from-blue-700 hover:to-blue-600 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy && <IconSpinner size={6} />}
                  Verify phone and continue
                </button>
                <button
                  type="button"
                  onClick={resendPhoneOtp}
                  disabled={busy}
                  className="w-full rounded-xl px-4 py-2 text-sm font-semibold text-blue-600 hover:bg-blue-50 disabled:opacity-60"
                >
                  Resend code
                </button>
              </form>
            )}

            {/* Two-factor step: shown instead of the form once the password was
                accepted and the store has an authenticator app enrolled. */}
            {!phoneVerification && twoFa && (
              <form onSubmit={submitTwoFa} className="mt-5 space-y-4" autoComplete="off">
                <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-700">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                  <span>
                    Enter the 6-digit code from your authenticator app for{' '}
                    <span className="font-semibold">{twoFa.email}</span>.
                  </span>
                </div>
                <div>
                  <label className={labelCls} htmlFor="totp">Verification code</label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">
                      <ShieldCheck size={16} aria-hidden="true" />
                    </span>
                    <input
                      id="totp" type="text" inputMode="numeric" className={inputCls}
                      value={twoFaCode} onChange={(e) => setTwoFaCode(e.target.value)}
                      placeholder="123456" maxLength={6} required autoComplete="one-time-code"
                    />
                  </div>
                </div>
                <button
                  type="submit" disabled={busy || twoFaCode.length < 6}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 py-3 text-sm font-bold text-white shadow-lg shadow-blue-600/25 transition hover:from-blue-700 hover:to-blue-600 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy && <IconSpinner size={6} />}
                  Verify and sign in
                </button>
                <button
                  type="button" onClick={() => { setTwoFa(null); setTwoFaCode(''); setError(''); }}
                  className="w-full rounded-xl px-4 py-2 text-xs font-bold text-slate-500 hover:bg-slate-50"
                >
                  Use a different account
                </button>
              </form>
            )}

            {!phoneVerification && !twoFa && (
            <form onSubmit={submit} className="mt-5 space-y-4" autoComplete="on">
              {mode === 'register' && (
                <>
                  <Field id="shop" label="Shop name" icon={Store}>
                    <input
                      id="shop"
                      type="text"
                      className={inputCls}
                      value={form.name}
                      onChange={set('name')}
                      placeholder="Ama's Fashion Hub"
                      required
                      maxLength={60}
                      autoComplete="organization"
                    />
                  </Field>
                  {/* The address they will actually be given. Sits directly under
                      the shop name because it is derived from it until they edit it. */}
                  <SubdomainField
                    value={form.subdomain}
                    onChange={(next) => { setSlugTouched(true); setForm((f) => ({ ...f, subdomain: next })); }}
                    apex={getPlatformDomain()}
                  />
                  <Field id="phone" label="Ghana mobile number" icon={Phone}>
                    <input
                      id="phone"
                      type="tel"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      className={inputCls}
                      value={form.phone}
                      onChange={(e) => {
                        const v = e.target.value.replace(/\D/g, '');
                        setForm((f) => ({ ...f, phone: v }));
                        setFieldErrors((fe) => ({ ...fe, phone: undefined }));
                      }}
                      placeholder="0244123456"
                      required
                      maxLength={12}
                      autoComplete="tel-national"
                    />
                  </Field>
                  {fieldErrors.phone && (
                    <p className="mt-1 text-xs font-semibold text-red-600" role="alert">{fieldErrors.phone}</p>
                  )}
                  <Field id="referralCode" label="Referral code (optional)" icon={UserPlus}>
                    <input
                      id="referralCode"
                      type="text"
                      className={inputCls}
                      value={form.referralCode}
                      onChange={set('referralCode')}
                      placeholder="Enter your referral code"
                      maxLength={64}
                      autoComplete="off"
                    />
                  </Field>
                </>
              )}

              <Field id="email" label="Email" icon={Mail}>
                <input
                  id="email"
                  type="email"
                  className={inputCls}
                  value={form.email}
                  onChange={set('email')}
                  placeholder="you@example.com"
                  required
                  autoComplete="email"
                />
              </Field>
              {fieldErrors.email && (
                <p className="mt-1 text-xs font-semibold text-red-600" role="alert">{fieldErrors.email}</p>
              )}

              {/* Password with reveal toggle */}
              <div>
                <label className={labelCls} htmlFor="password">Password</label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">
                    <Lock size={16} aria-hidden="true" />
                  </span>
                  <input
                    id="password"
                    type={showPw ? 'text' : 'password'}
                    className={inputCls}
                    value={form.password}
                    onChange={set('password')}
                    placeholder="At least 8 characters"
                    required
                    minLength={8}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? 'Hide password' : 'Show password'}
                    aria-pressed={showPw}
                    title={showPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-charcoal focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    {showPw ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                  </button>
                </div>
                <StrengthMeter password={form.password} />
              </div>

              {/* Required legal consent - registration only */}
              {mode === 'register' && (
                <label className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed transition ${
                  acceptsTerms ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-mist/60'
                }`}>
                  <input
                    type="checkbox"
                    checked={acceptsTerms}
                    onChange={(e) => setAcceptsTerms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-blue-600"
                  />
                  <span className="text-slate-500">
                    I have read and accept the{' '}
                    <a href="/terms" target="_blank" rel="noreferrer" className="font-bold text-blue-600 underline decoration-blue-200 hover:text-blue-700">Terms of Service</a>
                    {' '}and{' '}
                    <a href="/privacy" target="_blank" rel="noreferrer" className="font-bold text-blue-600 underline decoration-blue-200 hover:text-blue-700">Privacy Policy</a>, including how my business data is processed.
                  </span>
                </label>
              )}

              {/* Forgot password - login mode only. Sends a reset link to the
                  typed email; always shows the same confirmation. */}
              {mode === 'login' && (
                <div className="flex justify-end">
                  {resetSent ? (
                    <span className="text-xs font-semibold text-emerald-600">
                      Reset link sent - check your email.
                    </span>
                  ) : (
                    <button
                      type="button" onClick={sendReset} disabled={busy || !form.email}
                      className="text-xs font-semibold text-blue-600 underline decoration-blue-200 hover:text-blue-700 disabled:cursor-not-allowed disabled:text-slate-300"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || (mode === 'register' && !acceptsTerms)}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 py-3 text-sm font-bold text-white shadow-lg shadow-blue-600/25 transition hover:from-blue-700 hover:to-blue-600 hover:shadow-blue-600/35 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy && <IconSpinner size={6} />}
                {mode === 'register' ? 'Create my store - free' : 'Sign in'}
                {!busy && <ArrowRight size={16} aria-hidden="true" />}
              </button>
            </form>
            )}

            {/* Compact feature recap where the brand rail is hidden */}
            {!phoneVerification && (
            <ul className="mt-6 space-y-2 border-t border-slate-100 pt-5 text-xs text-slate-400 lg:hidden">
              {['Instant MoMo payouts (MTN, Telecel, AT)',
                'Offline POS + rider cash reconciliation',
                'WhatsApp orders with PDF receipts',
                'Seller app with push alerts + home-screen widgets'].map((f) => (
                  <li key={f} className="flex items-center gap-2">
                    <ShieldCheck size={14} className="shrink-0 text-emerald-brand" aria-hidden="true" /> {f}
                  </li>
              ))}
            </ul>
            )}

          </div>
        </div>
      </main>
    </div>
  );
}
