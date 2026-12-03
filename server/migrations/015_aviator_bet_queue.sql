ALTER TABLE wagers
    ADD COLUMN IF NOT EXISTS queued_after_round_id UUID REFERENCES aviator_rounds (round_id);

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_status_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_status_check
    CHECK (status IN (
        'OPEN', 'QUEUED', 'WON', 'LOST', 'PUSHED',
        'CASHED_OUT', 'AUTO_CASHED_OUT', 'CRASHED'
    ));

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_check1;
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
    );

CREATE INDEX IF NOT EXISTS wagers_aviator_queue
    ON wagers (queued_after_round_id, placed_at) WHERE status = 'QUEUED';
