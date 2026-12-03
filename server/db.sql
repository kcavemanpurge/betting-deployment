CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Currency and odds are stored as integer ten-thousandths (1.0000 = 10000).
CREATE TABLE IF NOT EXISTS users (
    firebase_uid TEXT PRIMARY KEY,
    email TEXT,
    promo_balance BIGINT NOT NULL DEFAULT 10000000 CHECK (promo_balance >= 0),
    withdrawable_balance BIGINT NOT NULL DEFAULT 0 CHECK (withdrawable_balance >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique
    ON users (LOWER(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS aviator_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status TEXT NOT NULL CHECK (status IN ('BETTING', 'RUNNING', 'CRASHED')),
    seed_hash CHAR(64) NOT NULL,
    server_seed TEXT NOT NULL,
    seed_reveal TEXT,
    crash_multiplier_x10000 BIGINT NOT NULL CHECK (crash_multiplier_x10000 >= 10000),
    current_multiplier_x10000 BIGINT NOT NULL DEFAULT 10000
        CHECK (current_multiplier_x10000 >= 10000),
    betting_closes_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    crashed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status = 'BETTING' AND started_at IS NULL AND crashed_at IS NULL AND seed_reveal IS NULL)
        OR (status = 'RUNNING' AND started_at IS NOT NULL AND crashed_at IS NULL AND seed_reveal IS NULL)
        OR (status = 'CRASHED' AND started_at IS NOT NULL AND crashed_at IS NOT NULL AND seed_reveal IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS aviator_one_active_round
    ON aviator_rounds ((TRUE)) WHERE status IN ('BETTING', 'RUNNING');
CREATE INDEX IF NOT EXISTS aviator_rounds_recent ON aviator_rounds (created_at DESC);

CREATE TABLE IF NOT EXISTS visual_football_fixtures (
    fixture_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_event_id TEXT,
    league TEXT NOT NULL,
    sport TEXT NOT NULL DEFAULT 'Soccer',
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED'
        CHECK (status IN ('SCHEDULED', 'LIVE', 'SETTLED', 'CANCELLED')),
    starts_at TIMESTAMPTZ,
    match_clock TEXT,
    home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
    away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
    result_selection TEXT CHECK (result_selection IS NULL OR result_selection IN ('HOME', 'DRAW', 'AWAY')),
    settled_by TEXT,
    settlement_idempotency_key TEXT,
    settlement_request_hash CHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (home_team <> away_team),
    CHECK ((status = 'SETTLED' AND result_selection IS NOT NULL AND settled_by IS NOT NULL)
        OR status <> 'SETTLED')
);

CREATE UNIQUE INDEX IF NOT EXISTS football_fixture_settlement_key
    ON visual_football_fixtures (settlement_idempotency_key)
    WHERE settlement_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS football_fixtures_schedule
    ON visual_football_fixtures (status, starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS football_provider_event_unique
    ON visual_football_fixtures (provider_event_id)
    WHERE provider_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS football_leagues (
    league_key TEXT PRIMARY KEY,
    league_name TEXT NOT NULL UNIQUE,
    country_code CHAR(2) NOT NULL,
    provider_sport_key TEXT NOT NULL UNIQUE,
    current_season TEXT NOT NULL DEFAULT '2026/27'
        CHECK (current_season ~ '^[0-9]{4}/[0-9]{2}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO football_leagues (league_key, league_name, country_code, provider_sport_key)
VALUES
    ('premier-league', 'Premier League', 'GB', 'soccer_epl'),
    ('la-liga', 'La Liga', 'ES', 'soccer_spain_la_liga'),
    ('serie-a', 'Serie A', 'IT', 'soccer_italy_serie_a'),
    ('bundesliga', 'Bundesliga', 'DE', 'soccer_germany_bundesliga'),
    ('ligue-1', 'Ligue 1', 'FR', 'soccer_france_ligue_one')
ON CONFLICT (league_key) DO UPDATE
SET league_name = EXCLUDED.league_name,
    country_code = EXCLUDED.country_code,
    provider_sport_key = EXCLUDED.provider_sport_key,
    updated_at = NOW();

CREATE TABLE IF NOT EXISTS football_teams (
    team_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    league_key TEXT NOT NULL REFERENCES football_leagues (league_key),
    season TEXT NOT NULL CHECK (season ~ '^[0-9]{4}/[0-9]{2}$'),
    provider_team_id TEXT,
    team_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (league_key, season, team_name)
);
CREATE UNIQUE INDEX IF NOT EXISTS football_team_provider_unique
    ON football_teams (league_key, season, provider_team_id)
    WHERE provider_team_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS football_team_season_stats (
    team_id UUID NOT NULL REFERENCES football_teams (team_id),
    season TEXT NOT NULL CHECK (season ~ '^[0-9]{4}/[0-9]{2}$'),
    table_position INTEGER CHECK (table_position IS NULL OR table_position > 0),
    matches_played INTEGER NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
    wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
    draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
    losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
    goals_for INTEGER NOT NULL DEFAULT 0 CHECK (goals_for >= 0),
    goals_against INTEGER NOT NULL DEFAULT 0 CHECK (goals_against >= 0),
    points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
    source_updated_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (team_id, season),
    CHECK (matches_played = wins + draws + losses),
    CHECK (points = wins * 3 + draws)
);
CREATE INDEX IF NOT EXISTS football_team_stats_season_rank
    ON football_team_season_stats (season, table_position);

CREATE TABLE IF NOT EXISTS football_markets (
    market_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fixture_id UUID NOT NULL REFERENCES visual_football_fixtures (fixture_id),
    market_key TEXT NOT NULL DEFAULT 'MATCH_RESULT' CHECK (market_key = 'MATCH_RESULT'),
    selection_key TEXT NOT NULL CHECK (selection_key IN ('HOME', 'DRAW', 'AWAY')),
    odds_x10000 BIGINT NOT NULL CHECK (odds_x10000 BETWEEN 10000 AND 100000000),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'SUSPENDED', 'SETTLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (fixture_id, market_key, selection_key)
);
CREATE INDEX IF NOT EXISTS football_markets_fixture ON football_markets (fixture_id, status);

CREATE TABLE IF NOT EXISTS wagers (
    wager_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    wager_type TEXT NOT NULL CHECK (wager_type IN ('FOOTBALL', 'AVIATOR', 'VFS')),
    fixture_id UUID REFERENCES visual_football_fixtures (fixture_id),
    market_id UUID REFERENCES football_markets (market_id),
    round_id UUID REFERENCES aviator_rounds (round_id),
    queued_after_round_id UUID REFERENCES aviator_rounds (round_id),
    selection_key TEXT,
    stake_units BIGINT NOT NULL CHECK (stake_units > 0),
    promo_stake_units BIGINT NOT NULL CHECK (promo_stake_units >= 0),
    withdrawable_stake_units BIGINT NOT NULL CHECK (withdrawable_stake_units >= 0),
    odds_x10000 BIGINT,
    auto_cashout_x10000 BIGINT,
    settled_multiplier_x10000 BIGINT CHECK (
        settled_multiplier_x10000 IS NULL OR settled_multiplier_x10000 >= 10000
    ),
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'QUEUED', 'WON', 'LOST', 'CASHED_OUT', 'AUTO_CASHED_OUT', 'CRASHED')),
    payout_units BIGINT NOT NULL DEFAULT 0 CHECK (payout_units >= 0),
    idempotency_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settled_at TIMESTAMPTZ,
    CHECK (stake_units = promo_stake_units + withdrawable_stake_units),
    CHECK (
        (wager_type = 'FOOTBALL' AND fixture_id IS NOT NULL AND market_id IS NOT NULL
            AND round_id IS NULL AND queued_after_round_id IS NULL
            AND selection_key IS NOT NULL AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'AVIATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND selection_key IS NULL AND odds_x10000 IS NULL
            AND (
                (status = 'QUEUED' AND round_id IS NULL AND queued_after_round_id IS NOT NULL)
                OR (status <> 'QUEUED' AND round_id IS NOT NULL AND queued_after_round_id IS NULL)
            )
            AND (auto_cashout_x10000 IS NULL OR auto_cashout_x10000 BETWEEN 10000 AND 1000000))
    ),
    UNIQUE (user_id, idempotency_key)
);
ALTER TABLE wagers
    ADD COLUMN IF NOT EXISTS queued_after_round_id UUID REFERENCES aviator_rounds (round_id);
CREATE INDEX IF NOT EXISTS wagers_fixture_open
    ON wagers (fixture_id, status, user_id) WHERE wager_type = 'FOOTBALL';
CREATE INDEX IF NOT EXISTS wagers_round_open
    ON wagers (round_id, status, user_id) WHERE wager_type = 'AVIATOR';
CREATE INDEX IF NOT EXISTS wagers_aviator_queue
    ON wagers (queued_after_round_id, placed_at) WHERE status = 'QUEUED';
CREATE INDEX IF NOT EXISTS wagers_user_recent ON wagers (user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS ledger_entries (
    ledger_entry_id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    wager_id UUID REFERENCES wagers (wager_id),
    entry_type TEXT NOT NULL CHECK (entry_type IN (
        'PROMO_GRANT',
        'FOOTBALL_STAKE',
        'FOOTBALL_WIN',
        'FOOTBALL_LOSS',
        'AVIATOR_STAKE',
        'AVIATOR_CASHOUT',
        'AVIATOR_LOSS',
        'VFS_STAKE',
        'VFS_WIN',
        'VFS_LOSS',
        'WITHDRAWAL_REQUEST',
        'WITHDRAWAL_REFUND'
    )),
    promo_delta BIGINT NOT NULL DEFAULT 0,
    withdrawable_delta BIGINT NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, idempotency_key),
    CHECK (promo_delta <> 0 OR withdrawable_delta <> 0
        OR entry_type IN ('FOOTBALL_LOSS', 'AVIATOR_LOSS', 'VFS_LOSS'))
);
CREATE INDEX IF NOT EXISTS ledger_entries_user_recent
    ON ledger_entries (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
    withdrawal_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users (firebase_uid),
    amount_units BIGINT NOT NULL CHECK (amount_units >= 1000000),
    destination_address TEXT NOT NULL,
    token_mint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING_ADMIN_REVIEW'
        CHECK (status IN (
            'PENDING_ADMIN_REVIEW',
            'APPROVED_PENDING_DISPATCH',
            'SIGNED',
            'BROADCAST',
            'DISPATCHED',
            'CONFIRMED',
            'FAILED',
            'REJECTED'
        )),
    idempotency_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    dispatch_nonce UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    dispatch_signature TEXT,
    dispatch_error TEXT,
    approved_by TEXT,
    approved_at TIMESTAMPTZ,
    rejected_by TEXT,
    rejected_at TIMESTAMPTZ,
    rejection_reason TEXT,
    dispatch_transaction TEXT,
    dispatch_blockhash TEXT,
    dispatch_last_valid_block_height BIGINT,
    broadcast_at TIMESTAMPTZ,
    confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS withdrawal_requests_pending
    ON withdrawal_requests (created_at)
    WHERE status = 'PENDING_ADMIN_REVIEW';
CREATE INDEX IF NOT EXISTS withdrawal_requests_dispatch_queue
    ON withdrawal_requests (created_at)
    WHERE status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST');

CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
    subscription_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_uid TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    subscription JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_push_subscriptions_admin
    ON admin_push_subscriptions (admin_uid);
