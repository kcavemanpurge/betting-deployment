ALTER TABLE vfs_rounds
    ADD COLUMN IF NOT EXISTS matchday_id UUID;

UPDATE vfs_rounds
SET matchday_id = gen_random_uuid()
WHERE matchday_id IS NULL;

ALTER TABLE vfs_rounds
    ALTER COLUMN matchday_id SET NOT NULL;

DROP INDEX IF EXISTS vfs_one_active_round_per_league;

CREATE UNIQUE INDEX IF NOT EXISTS vfs_one_active_fixture_per_matchday
    ON vfs_rounds (league_code, matchday_id, home_team_id, away_team_id)
    WHERE status IN ('BETTING', 'RUNNING');

CREATE INDEX IF NOT EXISTS vfs_rounds_league_history
    ON vfs_rounds (league_code, home_team_id, away_team_id);
