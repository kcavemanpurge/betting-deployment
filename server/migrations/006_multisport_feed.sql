ALTER TABLE visual_football_fixtures
    ADD COLUMN IF NOT EXISTS sport TEXT NOT NULL DEFAULT 'Soccer';

ALTER TABLE football_event_snapshots
    ADD COLUMN IF NOT EXISTS sport TEXT NOT NULL DEFAULT 'Soccer';

CREATE INDEX IF NOT EXISTS football_fixtures_sport_schedule
    ON visual_football_fixtures (sport, status, starts_at);
