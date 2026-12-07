CREATE TABLE IF NOT EXISTS casino_game_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    game_code TEXT NOT NULL
        CHECK (game_code IN ('SPIN_MATCH', 'DOUBLE_SPIN', 'JET')),
    server_seed TEXT NOT NULL,
    seed_hash CHAR(64) NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'SETTLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settled_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS casino_game_rounds_user_open
    ON casino_game_rounds (user_id, game_code) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS casino_game_wagers (
    wager_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id UUID NOT NULL UNIQUE REFERENCES casino_game_rounds (round_id),
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    game_code TEXT NOT NULL
        CHECK (game_code IN ('SPIN_MATCH', 'DOUBLE_SPIN', 'JET')),
    selection_key TEXT NOT NULL,
    stake_units BIGINT NOT NULL CHECK (stake_units > 0),
    promo_stake_units BIGINT NOT NULL CHECK (promo_stake_units >= 0),
    withdrawable_stake_units BIGINT NOT NULL CHECK (withdrawable_stake_units >= 0),
    payout_multiplier_x10000 BIGINT NOT NULL CHECK (payout_multiplier_x10000 >= 0),
    payout_units BIGINT NOT NULL DEFAULT 0 CHECK (payout_units >= 0),
    status TEXT NOT NULL CHECK (status IN ('WON', 'LOST')),
    outcome_json JSONB NOT NULL,
    server_seed_hash CHAR(64) NOT NULL,
    server_seed_reveal TEXT NOT NULL,
    randomness_hash CHAR(64) NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, idempotency_key),
    CHECK (stake_units = promo_stake_units + withdrawable_stake_units)
);

CREATE INDEX IF NOT EXISTS casino_game_wagers_user_recent
    ON casino_game_wagers (user_id, created_at DESC);

ALTER TABLE ledger_entries
    ADD COLUMN IF NOT EXISTS casino_wager_id UUID
        REFERENCES casino_game_wagers (wager_id);

CREATE INDEX IF NOT EXISTS ledger_entries_casino_wager
    ON ledger_entries (casino_wager_id) WHERE casino_wager_id IS NOT NULL;

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_entry_type_check;
ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_entry_type_check
    CHECK (entry_type IN (
        'PROMO_GRANT',
        'FOOTBALL_STAKE', 'FOOTBALL_WIN', 'FOOTBALL_LOSS', 'FOOTBALL_CASHOUT', 'FOOTBALL_PUSH',
        'AVIATOR_STAKE', 'AVIATOR_CASHOUT', 'AVIATOR_LOSS',
        'VFS_STAKE', 'VFS_WIN', 'VFS_LOSS', 'VFS_PUSH',
        'CASINO_STAKE', 'CASINO_WIN', 'CASINO_LOSS',
        'WITHDRAWAL_REQUEST', 'WITHDRAWAL_REFUND'
    ));

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_nonzero_or_loss_check;
ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_nonzero_or_loss_check
    CHECK (promo_delta <> 0 OR withdrawable_delta <> 0
        OR entry_type IN ('FOOTBALL_LOSS', 'AVIATOR_LOSS', 'VFS_LOSS', 'CASINO_LOSS'));
