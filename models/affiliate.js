// models/affiliate.js
// DiDwa - Affiliate Program Model (pg queries, NO Prisma)

import { query, withTransaction } from '../config/database.js';
import { getAffiliateProgramSettings } from '../services/affiliateProgramSettings.js';
import { notifyAffiliateById } from '../services/affiliateNotifications.js';
import { randomInt } from 'node:crypto';

const REFERRAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateShortReferralCode() {
  return Array.from(
    { length: 8 },
    () => REFERRAL_CODE_ALPHABET[randomInt(REFERRAL_CODE_ALPHABET.length)],
  ).join('');
}

// Find affiliate by referral code
export async function findByReferralCode(code) {
  const { rows } = await query(
    `SELECT a.id, a.referral_code, a.full_name, a.email, a.phone,
            a.momo_network, a.momo_number, a.momo_verified_name, a.momo_verified_at, a.is_active,
            a.created_at, a.updated_at
     FROM affiliates a
     WHERE a.is_active = TRUE
       AND (
         UPPER(a.referral_code) = UPPER($1)
         OR EXISTS (
          SELECT 1
            FROM affiliate_referral_code_aliases alias
           WHERE alias.affiliate_id = a.id
             AND UPPER(alias.code) = UPPER($1)
         )
       )`,
    [String(code || '').trim()]
  );
  return rows[0];
}

// Find affiliate by userId
export async function findByUserId(userId) {
  const { rows } = await query(
    `SELECT a.id, a.referral_code, a.full_name, a.email, a.phone,
            a.momo_network, a.momo_number, a.momo_verified_name, a.momo_verified_at, a.is_active,
            a.created_at, a.updated_at
     FROM affiliates a
     WHERE a.id = $1`,
    [userId]
  );
  return rows[0];
}

export async function findByEmailForAuth(email) {
  const { rows } = await query(
    `SELECT id, email, password_hash, is_active
       FROM affiliates
      WHERE LOWER(email) = $1
      LIMIT 1`,
    [String(email || '').trim().toLowerCase()],
  );
  return rows[0] || null;
}

export async function findById(id) {
  const { rows } = await query(
    `SELECT id, referral_code, full_name, email, phone,
            momo_network, momo_number, momo_verified_name, momo_verified_at, is_active,
            created_at, updated_at
       FROM affiliates
      WHERE id = $1 AND is_active = TRUE
      LIMIT 1`,
    [id],
  );
  return rows[0] || null;
}

// Create new affiliate profile
export async function create({ fullName, email, phone, passwordHash, referralCode, parentPartnerId = null }) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const finalCode = referralCode || generateShortReferralCode();
    try {
      if (parentPartnerId) {
        return await withTransaction(async ({ query: txQuery }) => {
          const { rows } = await txQuery(
            `INSERT INTO affiliates
               (referral_code, full_name, email, phone, password_hash, is_active, parent_partner_id)
             VALUES ($1, $2, $3, $4, $5, TRUE, $6)
             RETURNING id, referral_code, full_name, email, phone,
                       momo_network, momo_number, momo_verified_name, momo_verified_at, is_active,
                       created_at, updated_at`,
            [finalCode, fullName, email, phone, passwordHash, parentPartnerId],
          );
          await txQuery(
            `INSERT INTO partner_network (partner_id, relationship, affiliate_id)
             VALUES ($1, 'affiliate', $2)`,
            [parentPartnerId, rows[0].id],
          );
          return rows[0];
        });
      }
      const { rows } = await query(
        `INSERT INTO affiliates
           (referral_code, full_name, email, phone, password_hash, is_active)
         VALUES
           ($1, $2, $3, $4, $5, TRUE)
         RETURNING
           id, referral_code, full_name, email, phone,
           momo_network, momo_number, momo_verified_name, momo_verified_at, is_active,
           created_at, updated_at`,
        [finalCode, fullName, email, phone, passwordHash]
      );
      return rows[0];
    } catch (err) {
      if (err.code !== '23505' || referralCode || attempt === 4) throw err;
    }
  }
  throw new Error('Could not generate a unique affiliate referral code.');
}

// Link store to affiliate assignment
export async function linkStoreToAffiliate(storeId, affiliateId) {
  const { rows } = await query(
    `SELECT id, affiliate_id, status, referred_at, upgraded_at FROM referrals WHERE referred_store_id = $1`,
    [storeId]
  );
  if (rows.length > 0) {
    return rows[0];
  }

  const { rows: inserted } = await query(
    `INSERT INTO referrals (affiliate_id, referred_store_id, status)
     VALUES ($1, $2, 'pending_upgrade')
     RETURNING id, affiliate_id, referred_store_id, status, referred_at`,
    [affiliateId, storeId]
  );
  return inserted[0];
}

// Mark a referred store as upgraded
export async function markReferredUpgraded(referralId, planAmountGHS, affiliateCommissionRate) {
  const commissionRate = parseFloat(affiliateCommissionRate) / 100;
  const earned = Number((planAmountGHS * commissionRate).toFixed(2));

  const { rows } = await query(
    `UPDATE referrals
       SET status = 'active_paid',
         upgraded_at = now()
     WHERE id = $1
       AND status = 'pending_upgrade'
     RETURNING *`,
    [referralId]
  );
  return { earned, referral: rows[0] };
}

// Record commission ledger entry
export async function recordCommission({ affiliateId, referralId, transactionRef, planAmountGHS }) {
  const { commissionRatePercent } = await getAffiliateProgramSettings();
  const commissionRate = commissionRatePercent / 100;
  const earned = Number((planAmountGHS * commissionRate).toFixed(2));

  const { rows } = await query(
    `INSERT INTO affiliate_commissions
       (affiliate_id, referral_id, transaction_ref, plan_amount_ghs,
        commission_rate, earned_amount_ghs, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')
     RETURNING id, earned_amount_ghs, earned_at, status`,
    [affiliateId, referralId, transactionRef, planAmountGHS, commissionRatePercent, earned]
  );
  if (rows[0]) {
    void notifyAffiliateById(affiliateId, 'commission', {
      amountGhs: rows[0].earned_amount_ghs,
    });
  }
  return rows[0];
}

export async function createSubscriptionCommission({
  storeId,
  transactionRef,
  planAmountGHS,
  runQuery = query,
}) {
  const { rows: referralRows } = await runQuery(
    `SELECT r.id AS referral_id, r.affiliate_id
       FROM referrals r
       JOIN affiliates a ON a.id = r.affiliate_id AND a.is_active = TRUE
      WHERE r.referred_store_id = $1
      FOR UPDATE OF r`,
    [storeId],
  );
  const referral = referralRows[0];
  if (!referral) return null;

  const { commissionRatePercent } = await getAffiliateProgramSettings(runQuery);
  const amount = Number(planAmountGHS);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Subscription commission requires a positive plan amount.');
  }
  const earned = Number((amount * commissionRatePercent / 100).toFixed(2));
  const { rows } = await runQuery(
    `INSERT INTO affiliate_commissions
       (affiliate_id, referral_id, transaction_ref, plan_amount_ghs,
        commission_rate, earned_amount_ghs, status, paid_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'paid', NOW())
     ON CONFLICT (transaction_ref) WHERE status <> 'reversed'
     DO UPDATE SET status = 'paid',
                   plan_amount_ghs = EXCLUDED.plan_amount_ghs,
                   commission_rate = EXCLUDED.commission_rate,
                   earned_amount_ghs = EXCLUDED.earned_amount_ghs,
                   paid_at = NOW()
       WHERE affiliate_commissions.status = 'pending'
     RETURNING id, affiliate_id, earned_amount_ghs, earned_at, status`,
    [
      referral.affiliate_id,
      referral.referral_id,
      transactionRef,
      amount,
      commissionRatePercent,
      earned,
    ],
  );
  if (!rows[0]) return null;

  await runQuery(
    `UPDATE referrals
        SET status = 'active_paid', upgraded_at = COALESCE(upgraded_at, NOW())
      WHERE id = $1`,
    [referral.referral_id],
  );
  return rows[0];
}

// Fetch total earned commissions summary
export async function fetchSummary(affiliateId) {
  const { rows } = await query(
    `SELECT
        COALESCE(SUM(CASE WHEN status = 'pending'    THEN earned_amount_ghs END), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'paid'      THEN earned_amount_ghs END), 0) AS paid,
        COALESCE(SUM(earned_amount_ghs),             0) AS total_earned
    FROM affiliate_commissions
    WHERE affiliate_id = $1`,
    [affiliateId]
  );
  return rows[0];
}

// List pending payout requests
export async function listPayoutRequests(affiliateId) {
  const { rows } = await query(
    `SELECT id, amount_ghs, status, requested_at
     FROM affiliate_payouts
     WHERE affiliate_id = $1
     ORDER BY requested_at DESC`,
    [affiliateId]
  );
  return rows;
}
