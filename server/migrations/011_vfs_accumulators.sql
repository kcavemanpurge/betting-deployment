ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_type_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_type_check
    CHECK (wager_type IN ('FOOTBALL', 'AVIATOR', 'VFS', 'ACCUMULATOR'));

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_shape_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_shape_check
    CHECK (
        (wager_type = 'FOOTBALL' AND fixture_id IS NOT NULL AND market_id IS NOT NULL
            AND round_id IS NULL AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NOT NULL
            AND odds_x10000 >= 10000 AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'AVIATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NOT NULL AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NULL
            AND odds_x10000 IS NULL
            AND (auto_cashout_x10000 IS NULL OR auto_cashout_x10000 BETWEEN 10000 AND 1000000))
        OR
        (wager_type = 'VFS' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND vfs_round_id IS NOT NULL AND vfs_market_id IS NOT NULL
            AND selection_key IN ('HOME', 'DRAW', 'AWAY') AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'ACCUMULATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key = 'ACCUMULATOR' AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
    );

CREATE TABLE IF NOT EXISTS vfs_accumulator_legs (
    leg_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    wager_id UUID NOT NULL REFERENCES wagers (wager_id),
    vfs_round_id UUID NOT NULL REFERENCES vfs_rounds (round_id),
    vfs_market_id UUID NOT NULL REFERENCES vfs_markets (vfs_market_id),
    selection_key TEXT NOT NULL,
    odds_x10000 BIGINT NOT NULL CHECK (odds_x10000 >= 10000),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'WON', 'LOST', 'PUSHED')),
    settled_at TIMESTAMPTZ,
    UNIQUE (wager_id, vfs_round_id)
);

CREATE INDEX IF NOT EXISTS vfs_accumulator_legs_round_open
    ON vfs_accumulator_legs (vfs_round_id, status, wager_id);

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_status_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_status_check
    CHECK (status IN ('OPEN', 'WON', 'LOST', 'PUSHED', 'CASHED_OUT',
                      'AUTO_CASHED_OUT', 'CRASHED'));
