-- Add idempotency metadata without invalidating existing bet-history rows.
CREATE TABLE IF NOT EXISTS bet_history (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  market_type VARCHAR(24) NOT NULL,
  stake_amount NUMERIC(14, 4) NOT NULL,
  used_promo NUMERIC(14, 4) NOT NULL DEFAULT 0,
  used_profit NUMERIC(14, 4) NOT NULL DEFAULT 0,
  odds_or_multiplier NUMERIC(10, 4) NOT NULL,
  payout_amount NUMERIC(14, 4) NOT NULL DEFAULT 0,
  outcome VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  selections JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key VARCHAR(128),
  request_hash CHAR(64)
);

ALTER TABLE bet_history
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS request_hash CHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bet_history_user_idempotency
  ON bet_history (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Keep balance precision aligned with 4-decimal wager amounts.
ALTER TABLE user_balances
  ALTER COLUMN available_balance TYPE NUMERIC(18, 4)
  USING available_balance::NUMERIC(18, 4);
