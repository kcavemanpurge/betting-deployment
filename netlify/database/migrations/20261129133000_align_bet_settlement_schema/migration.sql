-- Align settlement and balance precision, make settlement payouts mutable, and add
-- a stable unique idempotency key for every existing and future settlement.
BEGIN;

ALTER TABLE user_balances
  ALTER COLUMN available_balance TYPE NUMERIC(18, 4)
  USING available_balance::NUMERIC(18, 4);

ALTER TABLE bet_settlements
  ALTER COLUMN wager_amount TYPE NUMERIC(18, 4)
  USING wager_amount::NUMERIC(18, 4),
  ALTER COLUMN multiplier TYPE NUMERIC(10, 4)
  USING multiplier::NUMERIC(10, 4);

DO $$
DECLARE
  payout_generated text;
BEGIN
  SELECT is_generated
    INTO payout_generated
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'bet_settlements'
     AND column_name = 'payout_amount';

  IF payout_generated = 'ALWAYS' THEN
    ALTER TABLE public.bet_settlements
      ADD COLUMN payout_amount_legacy NUMERIC(18, 4);
    UPDATE public.bet_settlements
       SET payout_amount_legacy = payout_amount::NUMERIC(18, 4);
    ALTER TABLE public.bet_settlements DROP COLUMN payout_amount;
    ALTER TABLE public.bet_settlements
      ADD COLUMN payout_amount NUMERIC(18, 4) NOT NULL DEFAULT 0.0000;
    UPDATE public.bet_settlements
       SET payout_amount = COALESCE(payout_amount_legacy, 0.0000);
    ALTER TABLE public.bet_settlements DROP COLUMN payout_amount_legacy;
  ELSIF payout_generated IS NOT NULL THEN
    ALTER TABLE public.bet_settlements
      ALTER COLUMN payout_amount TYPE NUMERIC(18, 4)
        USING payout_amount::NUMERIC(18, 4),
      ALTER COLUMN payout_amount SET DEFAULT 0.0000,
      ALTER COLUMN payout_amount SET NOT NULL;
  ELSE
    ALTER TABLE public.bet_settlements
      ADD COLUMN payout_amount NUMERIC(18, 4) NOT NULL DEFAULT 0.0000;
  END IF;
END
$$;

ALTER TABLE bet_settlements
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);

UPDATE bet_settlements
   SET idempotency_key = 'settle:' || session_id
 WHERE idempotency_key IS NULL;

ALTER TABLE bet_settlements
  ALTER COLUMN idempotency_key SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_bet_settlements_idempotency_key
  ON bet_settlements (idempotency_key);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_bet_settlements_payout_non_negative'
       AND conrelid = 'public.bet_settlements'::regclass
  ) THEN
    ALTER TABLE public.bet_settlements
      ADD CONSTRAINT chk_bet_settlements_payout_non_negative
      CHECK (payout_amount >= 0);
  END IF;
END
$$;

COMMIT;
