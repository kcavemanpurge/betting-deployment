ALTER TABLE football_markets
    DROP CONSTRAINT IF EXISTS football_markets_market_key_check;
ALTER TABLE football_markets
    DROP CONSTRAINT IF EXISTS football_markets_selection_key_check;
ALTER TABLE football_markets
    DROP CONSTRAINT IF EXISTS football_markets_fixture_id_market_key_selection_key_key;
ALTER TABLE football_markets
    ADD COLUMN IF NOT EXISTS line_x10000 BIGINT;
ALTER TABLE football_markets
    ADD COLUMN IF NOT EXISTS team_key TEXT;
ALTER TABLE football_markets
    ADD CONSTRAINT football_markets_market_key_check
    CHECK (market_key IN (
        'MATCH_RESULT', 'TOTALS', 'SPREADS', 'TEAM_TOTALS',
        'BOTH_TEAMS_SCORE', 'DOUBLE_CHANCE', 'DRAW_NO_BET'
    ));
ALTER TABLE football_markets
    ADD CONSTRAINT football_markets_selection_key_check
    CHECK (selection_key IN (
        'HOME', 'DRAW', 'AWAY', 'OVER', 'UNDER', 'YES', 'NO',
        'HOME_DRAW', 'HOME_AWAY', 'DRAW_AWAY'
    ));
ALTER TABLE football_markets
    ADD CONSTRAINT football_markets_team_key_check
    CHECK (team_key IS NULL OR team_key IN ('HOME', 'AWAY'));
ALTER TABLE football_markets
    ADD CONSTRAINT football_markets_line_range_check
    CHECK (line_x10000 IS NULL OR line_x10000 BETWEEN -10000000 AND 10000000);

CREATE UNIQUE INDEX IF NOT EXISTS football_markets_selection_unique
    ON football_markets (
        fixture_id, market_key, selection_key,
        COALESCE(line_x10000, '-9223372036854775808'::BIGINT),
        COALESCE(team_key, '')
    );

CREATE TABLE IF NOT EXISTS vfs_markets (
    vfs_market_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id UUID NOT NULL REFERENCES vfs_rounds (round_id),
    market_key TEXT NOT NULL CHECK (market_key IN (
        'MATCH_RESULT', 'DOUBLE_CHANCE', 'TOTALS',
        'BOTH_TEAMS_SCORE', 'TEAM_TOTALS'
    )),
    selection_key TEXT NOT NULL CHECK (selection_key IN (
        'HOME', 'DRAW', 'AWAY', 'OVER', 'UNDER', 'YES', 'NO',
        'HOME_DRAW', 'HOME_AWAY', 'DRAW_AWAY'
    )),
    line_x10000 BIGINT CHECK (line_x10000 IS NULL OR line_x10000 BETWEEN 0 AND 10000000),
    team_key TEXT CHECK (team_key IS NULL OR team_key IN ('HOME', 'AWAY')),
    odds_x10000 BIGINT NOT NULL CHECK (odds_x10000 BETWEEN 10000 AND 100000000),
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'SUSPENDED', 'SETTLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS vfs_markets_selection_unique
    ON vfs_markets (
        round_id, market_key, selection_key,
        COALESCE(line_x10000, '-9223372036854775808'::BIGINT),
        COALESCE(team_key, '')
    );
CREATE INDEX IF NOT EXISTS vfs_markets_round_status
    ON vfs_markets (round_id, status);

INSERT INTO vfs_markets (round_id, market_key, selection_key, odds_x10000, status)
SELECT round_id, 'MATCH_RESULT', 'HOME', home_odds_x10000,
       CASE WHEN status = 'BETTING' THEN 'OPEN' ELSE 'SETTLED' END
FROM vfs_rounds
UNION ALL
SELECT round_id, 'MATCH_RESULT', 'DRAW', draw_odds_x10000,
       CASE WHEN status = 'BETTING' THEN 'OPEN' ELSE 'SETTLED' END
FROM vfs_rounds
UNION ALL
SELECT round_id, 'MATCH_RESULT', 'AWAY', away_odds_x10000,
       CASE WHEN status = 'BETTING' THEN 'OPEN' ELSE 'SETTLED' END
FROM vfs_rounds
ON CONFLICT DO NOTHING;

ALTER TABLE wagers
    ADD COLUMN IF NOT EXISTS vfs_market_id UUID REFERENCES vfs_markets (vfs_market_id);

UPDATE wagers w
SET vfs_market_id = m.vfs_market_id
FROM vfs_markets m
WHERE w.wager_type = 'VFS'
  AND w.vfs_market_id IS NULL
  AND m.round_id = w.vfs_round_id
  AND m.market_key = 'MATCH_RESULT'
  AND m.selection_key = w.selection_key;

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_status_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_status_check
    CHECK (status IN (
        'OPEN', 'WON', 'LOST', 'PUSHED', 'CASHED_OUT',
        'AUTO_CASHED_OUT', 'CRASHED'
    ));

ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_check1;
ALTER TABLE wagers
    DROP CONSTRAINT IF EXISTS wagers_wager_shape_check;
ALTER TABLE wagers
    ADD CONSTRAINT wagers_wager_shape_check
    CHECK (
        (wager_type = 'FOOTBALL' AND fixture_id IS NOT NULL AND market_id IS NOT NULL
            AND round_id IS NULL AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NOT NULL AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
        OR
        (wager_type = 'AVIATOR' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NOT NULL AND vfs_round_id IS NULL AND vfs_market_id IS NULL
            AND selection_key IS NULL AND odds_x10000 IS NULL
            AND (auto_cashout_x10000 IS NULL OR auto_cashout_x10000 BETWEEN 10000 AND 1000000))
        OR
        (wager_type = 'VFS' AND fixture_id IS NULL AND market_id IS NULL
            AND round_id IS NULL AND vfs_round_id IS NOT NULL AND vfs_market_id IS NOT NULL
            AND selection_key IS NOT NULL AND odds_x10000 >= 10000
            AND auto_cashout_x10000 IS NULL)
    );

CREATE INDEX IF NOT EXISTS wagers_vfs_market_open
    ON wagers (vfs_market_id, status, user_id) WHERE wager_type = 'VFS';

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_entry_type_check;
ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_entry_type_check
    CHECK (entry_type IN (
        'PROMO_GRANT',
        'FOOTBALL_STAKE', 'FOOTBALL_WIN', 'FOOTBALL_LOSS', 'FOOTBALL_CASHOUT', 'FOOTBALL_PUSH',
        'AVIATOR_STAKE', 'AVIATOR_CASHOUT', 'AVIATOR_LOSS',
        'VFS_STAKE', 'VFS_WIN', 'VFS_LOSS', 'VFS_PUSH',
        'WITHDRAWAL_REQUEST', 'WITHDRAWAL_REFUND'
    ));

ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_check;
ALTER TABLE ledger_entries
    DROP CONSTRAINT IF EXISTS ledger_entries_nonzero_or_loss_check;
ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_nonzero_or_loss_check
    CHECK (promo_delta <> 0 OR withdrawable_delta <> 0
        OR entry_type IN ('FOOTBALL_LOSS', 'AVIATOR_LOSS', 'VFS_LOSS'));
