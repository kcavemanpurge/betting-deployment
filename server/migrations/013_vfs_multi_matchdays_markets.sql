ALTER TABLE vfs_rounds
    ADD COLUMN IF NOT EXISTS matchday_number INTEGER,
    ADD COLUMN IF NOT EXISTS first_goal_selection TEXT;

WITH numbered_matchdays AS (
    SELECT league_code,
           matchday_id,
           ROW_NUMBER() OVER (
               PARTITION BY league_code
               ORDER BY MIN(betting_closes_at), MIN(created_at), matchday_id
           )::INTEGER AS matchday_number
    FROM vfs_rounds
    GROUP BY league_code, matchday_id
)
UPDATE vfs_rounds rounds
SET matchday_number = numbered_matchdays.matchday_number
FROM numbered_matchdays
WHERE rounds.league_code = numbered_matchdays.league_code
  AND rounds.matchday_id = numbered_matchdays.matchday_id
  AND rounds.matchday_number IS NULL;

ALTER TABLE vfs_rounds
    ALTER COLUMN matchday_number SET NOT NULL,
    ADD CONSTRAINT vfs_rounds_matchday_number_check CHECK (matchday_number > 0),
    ADD CONSTRAINT vfs_rounds_first_goal_selection_check CHECK (
        first_goal_selection IS NULL OR first_goal_selection IN ('HOME', 'AWAY', 'NONE')
    );

ALTER TABLE vfs_markets
    DROP CONSTRAINT IF EXISTS vfs_markets_market_key_check,
    DROP CONSTRAINT IF EXISTS vfs_markets_selection_key_check;

ALTER TABLE vfs_markets
    ADD CONSTRAINT vfs_markets_market_key_check CHECK (market_key IN (
        'MATCH_RESULT', 'DOUBLE_CHANCE', 'TOTALS',
        'BOTH_TEAMS_SCORE', 'TEAM_TOTALS', 'NEXT_GOAL', 'CORRECT_SCORE'
    )),
    ADD CONSTRAINT vfs_markets_selection_key_check CHECK (
        selection_key IN (
            'HOME', 'DRAW', 'AWAY', 'OVER', 'UNDER', 'YES', 'NO',
            'HOME_DRAW', 'HOME_AWAY', 'DRAW_AWAY', 'NONE', 'OTHER'
        ) OR selection_key ~ '^[0-4]_[0-4]$'
    );

DROP INDEX IF EXISTS vfs_one_active_round_per_league;
CREATE INDEX IF NOT EXISTS vfs_active_matchdays
    ON vfs_rounds (league_code, matchday_number, status);
