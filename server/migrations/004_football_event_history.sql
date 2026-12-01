CREATE TABLE IF NOT EXISTS football_event_snapshots (
    snapshot_id BIGSERIAL PRIMARY KEY,
    provider_event_id TEXT NOT NULL,
    league TEXT NOT NULL,
    event_day_utc DATE NOT NULL,
    snapshot_source TEXT NOT NULL CHECK (snapshot_source IN ('ODDS', 'SCORES')),
    status TEXT NOT NULL CHECK (status IN ('SCHEDULED', 'LIVE', 'COMPLETED')),
    starts_at TIMESTAMPTZ NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
    away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
    result_selection TEXT CHECK (
        result_selection IS NULL OR result_selection IN ('HOME', 'DRAW', 'AWAY')
    ),
    odds JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(odds) = 'object'),
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (home_team <> away_team),
    CHECK ((home_score IS NULL AND away_score IS NULL AND result_selection IS NULL)
        OR (home_score IS NOT NULL AND away_score IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS football_event_snapshots_day
    ON football_event_snapshots (event_day_utc, league, captured_at DESC);
CREATE INDEX IF NOT EXISTS football_event_snapshots_provider
    ON football_event_snapshots (provider_event_id, captured_at DESC);
