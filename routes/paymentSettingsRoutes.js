/**
 * DiDwa - Merchant Payment Settings (managed checkout or BYOK)
 *
 * GET    /api/payment-settings              -> masked settings for the signed-in store
 * PUT    /api/payment-settings              -> save keys / COD toggle / active gateway
 * POST   /api/payment-settings/test         -> validate credentials BEFORE saving
 *
 * Security notes:
 *  - Every route is requireSeller-scoped to req.store, so a merchant can only
 *    ever read or write their own store's keys.
 *  - Secrets are write-only. GET returns masks and presence flags, never a
 *    value; the UI re-sends a secret only when the merchant actually typed one.
 *  - The test endpoint pings the gateway with the CANDIDATE credentials before
 *    they are saved, so a store cannot go live advertising a gateway that
 *    rejects its own keys.
 */
import { Router } from 'express';
import axios from 'axios';
import { requireSeller } from '../middleware/authMiddleware.js';
import { query, withTransaction } from '../config/database.js';
import {
  GATEWAYS, getSettings, saveSettings, toClientView,
  isPaystackReady, isHubtelReady, isMoolreReady,
} from '../services/storePayments.js';
import { encryptionConfigured } from '../services/secretBox.js';
import { normalizeGhPhone } from '../utils/helpers.js';
import {
  getManagedPaymentPolicy, getManagedStoreProfile, normalizeMomoNetwork,
} from '../services/managedPaymentSettings.js';
import { resolvePaystackMomoAccountName } from '../services/paystackPlatform.js';

const router = Router();

/** Trim, and treat an empty string as "merchant left this blank". */
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? null : String(v).trim() || null);

function parseBody(b = {}) {
  return {
    paystackPublicKey: str(b.paystackPublicKey),
    paystackSecretKey: str(b.paystackSecretKey),
    hubtelClientId: str(b.hubtelClientId),
    hubtelClientSecret: str(b.hubtelClientSecret),
    hubtelMerchantAccountId: str(b.hubtelMerchantAccountId),
    moolreApiUser: str(b.moolreApiUser),
    moolrePublicKey: str(b.moolrePublicKey),
    moolreAccountNumber: str(b.moolreAccountNumber),
    moolreMerchantEmail: str(b.moolreMerchantEmail),
    moolreWebhookSecret: str(b.moolreWebhookSecret),
    moolreEnvironment: b.moolreEnvironment == null
      ? null
      : String(b.moolreEnvironment).trim().toLowerCase(),
    enableCod: b.enableCod !== false && b.enableCod !== 'false',
    activeGateway: String(b.activeGateway || 'COD').toUpperCase(),
  };
}

/**
 * Merge the submitted fields over the stored ones. A blank secret means
 * "keep what is already saved" - the UI sends a mask back in that case, and
 * overwriting a real key with a mask would brick the store's checkout.
 */
async function mergeWithStored(storeId, input) {
  const stored = (await getSettings(storeId)) || {};
  const pick = (incoming, existing) => (incoming == null ? existing || null : incoming);
  return {
    paystackPublicKey: pick(input.paystackPublicKey, stored.paystackPublicKey),
    paystackSecretKey: pick(input.paystackSecretKey, stored.paystackSecretKey),
    hubtelClientId: pick(input.hubtelClientId, stored.hubtelClientId),
    hubtelClientSecret: pick(input.hubtelClientSecret, stored.hubtelClientSecret),
    hubtelMerchantAccountId: pick(input.hubtelMerchantAccountId, stored.hubtelMerchantAccountId),
    moolreApiUser: pick(input.moolreApiUser, stored.moolreApiUser),
    moolrePublicKey: pick(input.moolrePublicKey, stored.moolrePublicKey),
    moolreAccountNumber: pick(input.moolreAccountNumber, stored.moolreAccountNumber),
    moolreMerchantEmail: pick(input.moolreMerchantEmail, stored.moolreMerchantEmail),
    moolreWebhookSecret: pick(input.moolreWebhookSecret, stored.moolreWebhookSecret),
    moolreEnvironment: input.moolreEnvironment || stored.moolreEnvironment || 'sandbox',
    enableCod: input.enableCod,
    activeGateway: input.activeGateway,
  };
}

/* ---------------------------------- Read ----------------------------------- */

router.get('/', requireSeller, async (req, res, next) => {
  try {
    const [settings, storeProfile, managedPolicy] = await Promise.all([
      getSettings(req.store.id),
      getManagedStoreProfile(req.store.id),
      getManagedPaymentPolicy(),
    ]);
    res.json({
      // A store with no row is not an error: it is simply COD-only, which is
      // the correct default for a merchant who has not connected keys yet.
      settings: toClientView(settings),
      paymentMode: storeProfile?.use_managed_payments === false ? 'BYOK' : 'MANAGED',
      payoutMomoNumber: storeProfile?.payout_momo_number || '',
      payoutMomoNetwork: storeProfile?.payout_momo_network || '',
      payoutMomoAccountName: storeProfile?.payout_momo_account_name || '',
      payoutMomoVerifiedAt: storeProfile?.payout_momo_verified_at || null,
      managedPaymentsAvailable: managedPolicy.enabled && managedPolicy.paystackReady,
      storageConfigured: encryptionConfigured(),
    });
  } catch (err) { next(err); }
});

/* ------------------------- Validate before saving -------------------------- */

/** Translate a Paystack failure into something a merchant can act on. */
function paystackErrorMessage(err) {
  const status = err?.response?.status;
  const body = err?.response?.data;
  if (status === 401) return 'Paystack rejected the secret key. Check it was copied in full.';
  if (status === 403) return 'That Paystack key is not permitted to use this endpoint.';
  if (err?.code === 'ECONNABORTED') return 'Paystack did not respond in time. Try again.';
  return body?.message || 'Could not reach Paystack. Check your connection and try again.';
}

/** Paystack: a GET against the account endpoint is a cheap authenticated ping. */
async function pingPaystack(publicKey, secretKey) {
  if (!isPaystackReady({ paystackPublicKey: publicKey, paystackSecretKey: secretKey })) {
    return { valid: false, message: 'Both a public key and a secret key are required.' };
  }
  try {
    const { data } = await axios.get('https://api.paystack.co/account', {
      headers: { Authorization: `Bearer ${secretKey}` },
      timeout: 15_000,
    });
    if (data?.status === true) {
      return { valid: true, message: `Connected to ${data?.data?.business_name || 'your Paystack account'}.` };
    }
    return { valid: false, message: data?.message || 'Paystack rejected these keys.' };
  } catch (err) {
    return { valid: false, message: paystackErrorMessage(err) };
  }
}

/** Hubtel: verify by fetching the merchant account the keys should grant. */
async function pingHubtel({ hubtelClientId, hubtelClientSecret, hubtelMerchantAccountId }) {
  if (!isHubtelReady({ hubtelClientId, hubtelClientSecret, hubtelMerchantAccountId })) {
    return { valid: false, message: 'Client ID, client secret and merchant account ID are all required.' };
  }
  try {
    const base = process.env.HUBTEL_BASE_URL || 'https://api-txn.hubtel.com';
    await axios.get(
      `${base}/v1/merchantaccount/merchants/${encodeURIComponent(hubtelMerchantAccountId)}/verify`,
      { auth: { username: hubtelClientId, password: hubtelClientSecret }, timeout: 15_000 },
    );
    return { valid: true, message: 'Hubtel credentials verified.' };
  } catch (err) {
    const status = err?.response?.status;
    if (status === 401 || status === 403) return 'Hubtel rejected the client ID or secret.';
    if (status === 404) return 'Hubtel has no merchant account with that ID.';
    if (err?.code === 'ECONNABORTED') return 'Hubtel did not respond in time. Try again.';
    return 'Could not reach Hubtel. Check your connection and try again.';
  }
}

async function pingMoolre(settings) {
  if (!isMoolreReady(settings)) {
    return {
      valid: false,
      message: 'Moolre API user, account number, merchant email and wallet webhook secret are required; live mode also needs a public key.',
    };
  }
  const base = settings.moolreEnvironment === 'live'
    ? 'https://api.moolre.com'
    : 'https://sandbox.moolre.com';
  try {
    const { data } = await axios.post(
      `${base}/open/account/status`,
      { type: 1, accountnumber: settings.moolreAccountNumber },
      {
        headers: {
          'Content-Type': 'application/json',
          'X-API-USER': settings.moolreApiUser,
          ...(settings.moolrePublicKey ? { 'X-API-PUBKEY': settings.moolrePublicKey } : {}),
        },
        timeout: 15_000,
      },
    );
    if (data?.status === 1 || data?.status === '1') {
      return { valid: true, message: 'Moolre credentials verified.' };
    }
    return { valid: false, message: data?.message || 'Moolre rejected these credentials.' };
  } catch (err) {
    const status = err?.response?.status;
    if (status === 401 || status === 403) return { valid: false, message: 'Moolre rejected the API user or public key.' };
    if (status === 404) return { valid: false, message: 'Moolre could not find the account number.' };
    if (err?.code === 'ECONNABORTED') return { valid: false, message: 'Moolre did not respond in time. Try again.' };
    return { valid: false, message: 'Could not reach Moolre. Check your connection and try again.' };
  }
}

router.post('/test', requireSeller, async (req, res, next) => {
  try {
    if (!encryptionConfigured()) {
      return res.status(503).json({
        error: 'Payment key storage is not configured on this server.',
        code: 'PAYMENT_KEYS_NOT_CONFIGURED',
      });
    }
    // Test the CANDIDATE credentials (submitted + stored), not the saved ones,
    // so the merchant validates the key they are about to save.
    const merged = await mergeWithStored(req.store.id, parseBody(req.body));
    const gateway = merged.activeGateway;

    let result;
    if (gateway === 'PAYSTACK') {
      result = await pingPaystack(merged.paystackPublicKey, merged.paystackSecretKey);
    } else if (gateway === 'HUBTEL') {
      result = await pingHubtel(merged);
    } else if (gateway === 'MOOLRE') {
      result = await pingMoolre(merged);
    } else {
      return res.json({ valid: true, gateway: 'COD', message: 'Cash on Delivery needs no credentials.' });
    }

    res.json({ ...result, gateway });
  } catch (err) { next(err); }
});
/* ---------------------------------- Save ----------------------------------- */

router.put('/', requireSeller, async (req, res, next) => {
  try {
    const input = parseBody(req.body);
    const merged = await mergeWithStored(req.store.id, input);
    const currentProfile = await getManagedStoreProfile(req.store.id);
    const paymentMode = String(req.body?.paymentMode || '').toUpperCase()
      || (currentProfile?.use_managed_payments === false ? 'BYOK' : 'MANAGED');
    if (!['MANAGED', 'BYOK'].includes(paymentMode)) {
      return res.status(400).json({ error: 'Payment mode must be MANAGED or BYOK.' });
    }
    const hasByokCredentials = Boolean(
      merged.paystackPublicKey || merged.paystackSecretKey || merged.hubtelClientId
      || merged.hubtelClientSecret || merged.hubtelMerchantAccountId || merged.moolreApiUser
      || merged.moolrePublicKey || merged.moolreAccountNumber || merged.moolreMerchantEmail
      || merged.moolreWebhookSecret,
    );
    if (!encryptionConfigured() && (paymentMode === 'BYOK' || hasByokCredentials)) {
      return res.status(503).json({
        error: 'Payment key storage is not configured on this server, so BYOK keys cannot be saved.',
        code: 'PAYMENT_KEYS_NOT_CONFIGURED',
      });
    }

    let payoutMomoNumber = currentProfile?.payout_momo_number || null;
    let payoutMomoNetwork = currentProfile?.payout_momo_network || null;
    let payoutMomoAccountName = currentProfile?.payout_momo_account_name || null;
    let payoutMomoVerifiedAt = currentProfile?.payout_momo_verified_at || null;
    if (paymentMode === 'MANAGED') {
      const submittedNumber = req.body?.payoutMomoNumber ?? payoutMomoNumber;
      const submittedNetwork = req.body?.payoutMomoNetwork ?? payoutMomoNetwork;
      payoutMomoNumber = normalizeGhPhone(submittedNumber);
      payoutMomoNetwork = normalizeMomoNetwork(submittedNetwork);
      if (!payoutMomoNumber || !payoutMomoNetwork) {
        return res.status(400).json({
          error: 'Enter a valid Ghana Mobile Money number and select MTN, Telecel or AT before enabling managed payments.',
        });
      }
      const destinationChanged = payoutMomoNumber !== currentProfile?.payout_momo_number
        || payoutMomoNetwork !== currentProfile?.payout_momo_network;
      if (destinationChanged || !payoutMomoAccountName || !payoutMomoVerifiedAt) {
        const verification = await resolvePaystackMomoAccountName({
          network: payoutMomoNetwork,
          phone: payoutMomoNumber,
        });
        payoutMomoAccountName = verification.accountName;
        payoutMomoVerifiedAt = new Date();
      }
    }

    if (!GATEWAYS.includes(merged.activeGateway)) {
      return res.status(400).json({ error: `activeGateway must be one of ${GATEWAYS.join(', ')}.` });
    }
    // A gateway with missing keys is rejected here (and by a DB CHECK) so a
    // store can never advertise a payment option that cannot be charged.
    if (merged.activeGateway === 'PAYSTACK' && !isPaystackReady(merged)) {
      return res.status(400).json({ error: 'Add both a Paystack public key and secret key before selecting Paystack.' });
    }
    if (merged.activeGateway === 'HUBTEL' && !isHubtelReady(merged)) {
      return res.status(400).json({ error: 'Add the Hubtel client ID, client secret and merchant account ID before selecting Hubtel.' });
    }
    if (merged.activeGateway === 'MOOLRE' && !isMoolreReady(merged)) {
      return res.status(400).json({
        error: 'Add the Moolre API user, account number, merchant email and wallet webhook secret; live mode also needs a public key.',
      });
    }
    if (merged.activeGateway === 'MOOLRE'
        && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(merged.moolreMerchantEmail)) {
      return res.status(400).json({ error: 'Enter a valid Moolre merchant email address.' });
    }
    if (!['sandbox', 'live'].includes(merged.moolreEnvironment)) {
      return res.status(400).json({ error: 'Moolre environment must be sandbox or live.' });
    }
    if (!merged.enableCod && merged.activeGateway === 'COD') {
      return res.status(400).json({ error: 'Cash on Delivery is your active gateway, so it cannot also be disabled.' });
    }

    let saved;
    await withTransaction(async ({ query: txQuery }) => {
      saved = await saveSettings(req.store.id, merged, txQuery);
      await txQuery(
        `UPDATE stores
            SET use_managed_payments = $2,
                payout_momo_number = $3,
            payout_momo_network = $4,
            payout_momo_account_name = $5,
            payout_momo_verified_at = $6
          WHERE id = $1`,
        [
          req.store.id,
          paymentMode === 'MANAGED',
          payoutMomoNumber,
          payoutMomoNetwork,
          payoutMomoAccountName,
          payoutMomoVerifiedAt,
        ],
      );
    });
    // Deliberately NOT written to admin_audit_log: that ledger is keyed to an
    // authenticated ADMIN actor, and a merchant changing their own gateway keys
    // is not an admin action. The log line carries presence flags only - never
    // a key value.
    console.log(
      `[payment-settings] store=${req.store.id} gateway=${saved.activeGateway} `
      + `paystack=${isPaystackReady(saved)} hubtel=${isHubtelReady(saved)} `
      + `moolre=${isMoolreReady(saved)} mode=${paymentMode}`,
    );

    const profile = await getManagedStoreProfile(req.store.id, query);
    const policy = await getManagedPaymentPolicy();
    res.json({
      settings: toClientView(saved),
      paymentMode,
      payoutMomoNumber: profile?.payout_momo_number || '',
      payoutMomoNetwork: profile?.payout_momo_network || '',
      payoutMomoAccountName: profile?.payout_momo_account_name || '',
      payoutMomoVerifiedAt: profile?.payout_momo_verified_at || null,
      managedPaymentsAvailable: policy.enabled && policy.paystackReady,
    });
  } catch (err) { next(err); }
});

export default router;
