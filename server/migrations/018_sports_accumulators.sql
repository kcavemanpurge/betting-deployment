ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_type_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_type_check
    CHECK (wager_type IN (
        'FOOTBALL', 'AVIATOR', 'VFS', 'ACCUMULATOR', 'SPORTS_ACCUMULATOR'
    ));

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_shape_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_shape_check
    CHECK (
        (wager_type = 'FOOTBALL' AND fixture_id IS NOT NULL AND market_id IS NOT NULL
            AND round_id IS NULL AND queued_after_round_id IS NULL
            AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NOT NULL AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'AVIATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NULL AND odds_x10000 IS NULL
            AND (
                (status = 'QUEUED' AND round_id IS NULL AND queued_after_round_id IS NOT NULL)
                OR (status <> 'QUEUED' AND round_id IS NOT NULL AND queued_after_round_id IS NULL)
            )
            AND (auto_cashout_x10000 IS NULL OR auto_cashout_x10000 BETWEEN 10000 AND 1000000))
        OR
        (wager_type = 'VFS' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND queued_after_round_id IS NULL
            AND vfs_round_id IS NOT NULL AND vfs_market_id IS NOT NULL
            AND selection_key IN ('HOME', 'DRAW', 'AWAY') AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'ACCUMULATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND queued_after_round_id IS NULL
            AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key = 'ACCUMULATOR' AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'SPORTS_ACCUMULATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND queued_after_round_id IS NULL
            AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key = 'SPORTS_ACCUMULATOR' AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
    );

CREATE TABLE IF NOT EXISTS sports_accumulator_legs (
    leg_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    wager_id UUID NOT NULL REFERENCES wagers (wager_id),
    fixture_id UUID NOT NULL REFERENCES visual_football_fixtures (fixture_id),
    market_id UUID NOT NULL REFERENCES football_markets (market_id),
    selection_key TEXT NOT NULL,
    odds_x10000 BIGINT NOT NULL CHECK (odds_x10000 >= 10000),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'WON', 'LOST', 'PUSHED')),
    settled_at TIMESTAMPTZ,
    UNIQUE (wager_id, fixture_id)
);

CREATE INDEX IF NOT EXISTS sports_accumulator_legs_fixture_open
    ON sports_accumulator_legs (fixture_id, status, wager_id);
