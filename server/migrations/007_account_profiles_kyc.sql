CREATE TABLE IF NOT EXISTS account_profiles (
    firebase_uid TEXT PRIMARY KEY REFERENCES users (firebase_uid) ON DELETE CASCADE,
    first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 80),
    last_name TEXT NOT NULL CHECK (length(last_name) BETWEEN 1 AND 80),
    country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kyc_submissions (
    submission_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    firebase_uid TEXT NOT NULL REFERENCES users (firebase_uid) ON DELETE CASCADE,
    country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    document_type TEXT NOT NULL CHECK (
        document_type IN ('PASSPORT', 'NATIONAL_ID', 'DRIVERS_LICENSE')
    ),
    document_mime TEXT NOT NULL CHECK (
        document_mime IN ('application/pdf', 'image/jpeg', 'image/png')
    ),
    encrypted_document BYTEA NOT NULL,
    encryption_iv BYTEA NOT NULL CHECK (octet_length(encryption_iv) = 12),
    encryption_tag BYTEA NOT NULL CHECK (octet_length(encryption_tag) = 16),
    document_sha256 CHAR(64) NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 500),
    reviewer_uid TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status = 'PENDING' AND reviewer_uid IS NULL AND reviewed_at IS NULL)
        OR (status <> 'PENDING' AND reviewer_uid IS NOT NULL AND reviewed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS kyc_submissions_user_recent
    ON kyc_submissions (firebase_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS kyc_submissions_pending
    ON kyc_submissions (created_at)
    WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS kyc_document_access_log (
    access_id BIGSERIAL PRIMARY KEY,
    submission_id UUID NOT NULL REFERENCES kyc_submissions (submission_id),
    reviewer_uid TEXT NOT NULL,
    accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
