CREATE TABLE IF NOT EXISTS bet_settlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    session_id VARCHAR(64) NOT NULL UNIQUE,
    user_id VARCHAR(64) NOT NULL,
    wager_amount NUMERIC(18, 4) NOT NULL CHECK (wager_amount >= 0),
    multiplier NUMERIC(10, 4) NOT NULL CHECK (multiplier >= 1.0000),
    payout_amount NUMERIC(18, 4) NOT NULL DEFAULT 0 CHECK (payout_amount >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'SETTLED' CHECK (status IN ('PENDING', 'SETTLED', 'REJECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_settlements ON bet_settlements(user_id, status);

CREATE TABLE IF NOT EXISTS user_balances (
    user_id VARCHAR(64) PRIMARY KEY,
    available_balance NUMERIC(18, 4) NOT NULL DEFAULT 1000.0000 CHECK (available_balance >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
