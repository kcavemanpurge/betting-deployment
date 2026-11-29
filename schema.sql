-- Full canonical schema for fresh installs. Incremental deployment changes live in
-- netlify/database/migrations/ and must be applied before deploying function updates.
CREATE TABLE IF NOT EXISTS bet_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wager_id BIGINT,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  session_id VARCHAR(64) NOT NULL UNIQUE,
  user_id VARCHAR(64) NOT NULL,
  wager_amount NUMERIC(18, 4) NOT NULL CHECK (wager_amount >= 0),
  multiplier NUMERIC(10, 4) NOT NULL CHECK (multiplier >= 1.0000),
  payout_amount NUMERIC(18, 4) NOT NULL DEFAULT 0 CHECK (payout_amount >= 0),
  outcome VARCHAR(20),
  status VARCHAR(20) NOT NULL DEFAULT 'SETTLED' CHECK (status IN ('PENDING', 'SETTLED', 'REJECTED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bet_settlements_wager_id ON bet_settlements(wager_id) WHERE wager_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_user_settlements ON bet_settlements(user_id, status);

CREATE TABLE IF NOT EXISTS financial_ledger (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key VARCHAR(128) UNIQUE,
  user_id VARCHAR(64) NOT NULL,
  entry_type VARCHAR(32) NOT NULL,
  amount NUMERIC(18, 4) NOT NULL,
  hot_wallet_address TEXT,
  gas_fee_paid NUMERIC(18, 8) NOT NULL DEFAULT 0,
  tx_hash TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_ledger_tx_entry ON financial_ledger(tx_hash, entry_type);
CREATE INDEX IF NOT EXISTS idx_financial_ledger_user ON financial_ledger(user_id, entry_type);

CREATE TABLE IF NOT EXISTS user_balances (
  user_id VARCHAR(64) PRIMARY KEY,
  available_balance NUMERIC(18, 4) NOT NULL DEFAULT 1000.0000 CHECK (available_balance >= 0),
  promo_balance NUMERIC(14, 4) NOT NULL DEFAULT 0,
  profit_balance NUMERIC(14, 4) NOT NULL DEFAULT 0,
  locked_profit_balance NUMERIC(14, 4) NOT NULL DEFAULT 0,
  daily_spend_used NUMERIC(14, 4) NOT NULL DEFAULT 0,
  spend_date DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  kyc_hash VARCHAR(128) NOT NULL UNIQUE,
  withdrawal_wallet VARCHAR(128) NOT NULL,
  kyc_locked BOOLEAN NOT NULL DEFAULT TRUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bet_history (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128),
  request_hash CHAR(64),
  market_type VARCHAR(24) NOT NULL,
  stake_amount NUMERIC(14, 4) NOT NULL,
  used_promo NUMERIC(14, 4) NOT NULL DEFAULT 0,
  used_profit NUMERIC(14, 4) NOT NULL DEFAULT 0,
  odds_or_multiplier NUMERIC(10, 4) NOT NULL,
  payout_amount NUMERIC(14, 4) NOT NULL DEFAULT 0,
  outcome VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  selections JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bet_history_user_idempotency ON bet_history(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bet_history_user ON bet_history(user_id, created_at);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  amount NUMERIC(14, 4) NOT NULL,
  rail VARCHAR(24) NOT NULL,
  user_wallet VARCHAR(128) NOT NULL,
  settlement_wallet VARCHAR(128) NOT NULL DEFAULT '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m',
  contract_or_program_ref VARCHAR(160),
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_MANUAL_APPROVAL',
  tx_ref VARCHAR(160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_user ON withdrawal_requests(user_id, status);

CREATE TABLE IF NOT EXISTS football_leagues_2627 (
  league_code TEXT PRIMARY KEY,
  league_name TEXT NOT NULL,
  country TEXT NOT NULL,
  season TEXT NOT NULL DEFAULT '2026/2027'
);
CREATE TABLE IF NOT EXISTS football_teams_2627 (
  id SERIAL PRIMARY KEY,
  league_code TEXT NOT NULL REFERENCES football_leagues_2627(league_code),
  team_name TEXT NOT NULL,
  sim_rating INTEGER NOT NULL DEFAULT 75,
  sim_wins INTEGER NOT NULL DEFAULT 0,
  sim_draws INTEGER NOT NULL DEFAULT 0,
  sim_losses INTEGER NOT NULL DEFAULT 0,
  sim_points INTEGER NOT NULL DEFAULT 0,
  UNIQUE (league_code, team_name)
);
CREATE TABLE IF NOT EXISTS football_sim_matches_2627 (
  id BIGSERIAL PRIMARY KEY,
  league_code TEXT NOT NULL REFERENCES football_leagues_2627(league_code),
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  home_goals INTEGER NOT NULL,
  away_goals INTEGER NOT NULL,
  odds_wallet TEXT NOT NULL DEFAULT '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m',
  simulated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
