BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM affiliate_commissions
     WHERE status <> 'reversed'
     GROUP BY transaction_ref
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce unique affiliate commission transactions: duplicate non-reversed transaction_ref values exist.';
  END IF;
END
$$;

DROP INDEX IF EXISTS idx_commissions_tx_unique;
CREATE UNIQUE INDEX idx_commissions_tx_unique
  ON affiliate_commissions(transaction_ref)
  WHERE status <> 'reversed';

COMMIT;
