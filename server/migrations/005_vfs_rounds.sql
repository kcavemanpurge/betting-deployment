CREATE TABLE IF NOT EXISTS vfs_rounds (
    round_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    league_code TEXT NOT NULL REFERENCES football_leagues_2627 (league_code),
    home_team_id INTEGER NOT NULL REFERENCES football_teams_2627 (id),
    away_team_id INTEGER NOT NULL REFERENCES football_teams_2627 (id),
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_rating INTEGER NOT NULL,
    away_rating INTEGER NOT NULL,
    home_odds_x10000 BIGINT NOT NULL CHECK (home_odds_x10000 >= 10000),
    draw_odds_x10000 BIGINT NOT NULL CHECK (draw_odds_x10000 >= 10000),
    away_odds_x10000 BIGINT NOT NULL CHECK (away_odds_x10000 >= 10000),
    status TEXT NOT NULL CHECK (status IN ('BETTING', 'RUNNING', 'SETTLED')),
    betting_closes_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    settles_at TIMESTAMPTZ,
    settled_at TIMESTAMPTZ,
    home_goals INTEGER CHECK (home_goals IS NULL OR home_goals >= 0),
    away_goals INTEGER CHECK (away_goals IS NULL OR away_goals >= 0),
    result_selection TEXT CHECK (
        result_selection IS NULL OR result_selection IN ('HOME', 'DRAW', 'AWAY')
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (home_team_id <> away_team_id AND home_team <> away_team),
    CHECK (
        (status = 'BETTING' AND started_at IS NULL AND settles_at IS NULL
            AND settled_at IS NULL AND home_goals IS NULL AND away_goals IS NULL
            AND result_selection IS NULL)
        OR
        (status = 'RUNNING' AND started_at IS NOT NULL AND settles_at IS NOT NULL
            AND settled_at IS NULL AND home_goals IS NULL AND away_goals IS NULL
            AND result_selection IS NULL)
        OR
        (status = 'SETTLED' AND started_at IS NOT NULL AND settles_at IS NOT NULL
            AND settled_at IS NOT NULL AND home_goals IS NOT NULL AND away_goals IS NOT NULL
            AND result_selection IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS vfs_one_active_round_per_league
    ON vfs_rounds (league_code) WHERE status IN ('BETTING', 'RUNNING');
CREATE INDEX IF NOT EXISTS vfs_rounds_recent
    ON vfs_rounds (league_code, created_at DESC);

ALTER TABLE wagers
    ADD COLUMN IF NOT EXISTS vfs_round_id UUID REFERENCES vfs_rounds (round_id);

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_type_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_type_check
    CHECK (wager_type IN ('FOOTBALL', 'AVIATOR', 'VFS'));

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_check1;
ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_shape_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_shape_check
    CHECK (
        (wager_type = 'FOOTBALL' AND fixture_id IS NOT NULL AND market_id IS NOT NULL
            AND round_id IS NULL AND vfs_round_id IS NULL AND selection_key IS NOT NULL
            AND odds_x10000 >= 10000 AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'AVIATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NOT NULL AND vfs_round_id IS NULL AND selection_key IS NULL
            AND odds_x10000 IS NULL
            AND (auto_cashout_x10000 IS NULL OR auto_cashout_x10000 BETWEEN 10000 AND 1000000))
        OR
        (wager_type = 'VFS' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND vfs_round_id IS NOT NULL
            AND selection_key IN ('HOME', 'DRAW', 'AWAY') AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
    );

CREATE INDEX IF NOT EXISTS wagers_vfs_round_open
    ON wagers (vfs_round_id, status, user_id) WHERE wager_type = 'VFS';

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
        'VFS_STAKE',
        'VFS_WIN',
        'VFS_LOSS',
        'WITHDRAWAL_REQUEST',
        'WITHDRAWAL_REFUND'
    ));

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_check;
ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_nonzero_or_loss_check;
ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_nonzero_or_loss_check
    CHECK (promo_delta <> 0 OR withdrawable_delta <> 0
        OR entry_type IN ('FOOTBALL_LOSS', 'AVIATOR_LOSS', 'VFS_LOSS'));
