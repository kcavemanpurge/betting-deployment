ALTER TABLE withdrawal_requests
    DROP CONSTRAINT IF EXISTS withdrawal_requests_status_check;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_nonce UUID UNIQUE;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_signature TEXT;

ALTER TABLE withdrawal_requests
    ADD COLUMN IF NOT EXISTS dispatch_error TEXT;

UPDATE withdrawal_requests
SET dispatch_nonce = gen_random_uuid()
WHERE dispatch_nonce IS NULL;

ALTER TABLE withdrawal_requests
    ALTER COLUMN dispatch_nonce SET NOT NULL;

ALTER TABLE withdrawal_requests
    ALTER COLUMN dispatch_nonce SET DEFAULT gen_random_uuid();

ALTER TABLE withdrawal_requests
    ADD CONSTRAINT withdrawal_requests_status_check
    CHECK (status IN (
        'PENDING_ADMIN_REVIEW',
        'APPROVED_PENDING_DISPATCH',
        'DISPATCHED',
        'CONFIRMED',
        'FAILED',
        'REJECTED'
    ));

