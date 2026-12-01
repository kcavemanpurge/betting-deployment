ALTER TABLE visual_football_fixtures
    ADD COLUMN IF NOT EXISTS provider_event_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS football_provider_event_unique
    ON visual_football_fixtures (provider_event_id)
    WHERE provider_event_id IS NOT NULL;

ALTER TABLE football_markets
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_entry_type_check;

ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_entry_type_check
    CHECK (entry_type IN (
        'PROMO_GRANT',
        'FOOTBALL_STAKE',
        'FOOTBALL_WIN',
        'FOOTBALL_LOSS',
        'AVIATOR_STAKE',
        'AVIATOR_CASHOUT',
        'AVIATOR_LOSS',
        'WITHDRAWAL_REQUEST',
        'WITHDRAWAL_REFUND'
    ));

CREATE TABLE IF NOT EXISTS withdrawal_requests (
    withdrawal_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    amount_units BIGINT NOT NULL CHECK (amount_units >= 1000000),
    destination_address TEXT NOT NULL,
    token_mint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING_ADMIN_REVIEW'
        CHECK (status = 'PENDING_ADMIN_REVIEW'),
    idempotency_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS withdrawal_requests_pending
    ON withdrawal_requests (created_at)
    WHERE status = 'PENDING_ADMIN_REVIEW';
