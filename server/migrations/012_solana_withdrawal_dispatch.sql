ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS approved_by TEXT;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_transaction TEXT;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_blockhash TEXT;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_last_valid_block_height BIGINT;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS broadcast_at TIMESTAMPTZ;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;

ALTER TABLE withdrawal_requests
    DROP CONSTRAINT IF EXISTS withdrawal_requests_status_check;

ALTER TABLE withdrawal_requests
    ADD CONSTRAINT withdrawal_requests_status_check
    CHECK (status IN (
        'PENDING_ADMIN_REVIEW',
        'APPROVED_PENDING_DISPATCH',
        'SIGNED',
        'BROADCAST',
        'DISPATCHED',
        'CONFIRMED',
        'FAILED',
        'REJECTED'
    ));

CREATE INDEX IF NOT EXISTS withdrawal_requests_dispatch_queue
    ON withdrawal_requests (created_at)
    WHERE status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST');
