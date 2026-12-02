BEGIN;

ALTER TABLE partner_ledgers
  DROP CONSTRAINT IF EXISTS partner_ledgers_source_type_check;
ALTER TABLE partner_ledgers
  ADD CONSTRAINT partner_ledgers_source_type_check
  CHECK (source_type IN ('merchant_gmv', 'merchant_subscription', 'affiliate_commission'));

CREATE OR REPLACE FUNCTION record_partner_subscription_override()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  attributed_partner UUID;
  override_rate NUMERIC(7,4);
BEGIN
  IF NEW.status <> 'PAID' OR COALESCE(NEW.amount, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT p.id, p.merchant_override_rate_percent
    INTO attributed_partner, override_rate
    FROM stores s
    JOIN partners p ON p.id = s.referred_by_partner_id AND p.status = 'approved'
   WHERE s.id = NEW.store_id;

  IF attributed_partner IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO partner_ledgers
    (partner_id, source_type, source_id, base_amount_ghs, override_rate_percent,
     earned_amount_ghs, status, description, earned_at)
  VALUES
    (attributed_partner, 'merchant_subscription', NEW.id, NEW.amount, override_rate,
     ROUND(NEW.amount * override_rate / 100, 2), 'available',
     jsonb_build_object(
       'storeId', NEW.store_id,
       'planId', NEW.plan_id,
       'cycle', NEW.cycle,
       'reference', NEW.reference
     ),
     COALESCE(NEW.paid_at, NOW()))
  ON CONFLICT (partner_id, source_type, source_id) DO UPDATE
    SET base_amount_ghs = EXCLUDED.base_amount_ghs,
        earned_amount_ghs = ROUND(
          EXCLUDED.base_amount_ghs * partner_ledgers.override_rate_percent / 100, 2
        ),
        status = 'available',
        description = EXCLUDED.description,
        earned_at = EXCLUDED.earned_at,
        reversed_at = NULL;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS subscription_payments_partner_override_trigger ON subscription_payments;
CREATE TRIGGER subscription_payments_partner_override_trigger
AFTER INSERT OR UPDATE OF status, amount, paid_at ON subscription_payments
FOR EACH ROW EXECUTE FUNCTION record_partner_subscription_override();

INSERT INTO partner_ledgers
  (partner_id, source_type, source_id, base_amount_ghs, override_rate_percent,
   earned_amount_ghs, status, description, earned_at)
SELECT p.id, 'merchant_subscription', sp.id, sp.amount,
       p.merchant_override_rate_percent,
       ROUND(sp.amount * p.merchant_override_rate_percent / 100, 2),
       'available',
       jsonb_build_object(
         'storeId', s.id,
         'planId', sp.plan_id,
         'cycle', sp.cycle,
         'reference', sp.reference
       ),
       COALESCE(sp.paid_at, sp.initiated_at)
  FROM subscription_payments sp
  JOIN stores s ON s.id = sp.store_id
  JOIN partners p ON p.id = s.referred_by_partner_id AND p.status = 'approved'
 WHERE sp.status = 'PAID'
   AND sp.amount > 0
ON CONFLICT (partner_id, source_type, source_id) DO NOTHING;

COMMIT;
