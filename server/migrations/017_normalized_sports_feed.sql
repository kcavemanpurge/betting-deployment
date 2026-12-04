CREATE TABLE IF NOT EXISTS sports_events (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK (provider IN ('THE_ODDS_API', 'SPORTMONKS')),
    provider_event_id TEXT NOT NULL,
    fixture_id UUID NOT NULL UNIQUE REFERENCES visual_football_fixtures (fixture_id),
    sport_key TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    commence_time TIMESTAMPTZ NOT NULL,
    is_live BOOLEAN NOT NULL DEFAULT FALSE,
    score_home INTEGER CHECK (score_home IS NULL OR score_home >= 0),
    score_away INTEGER CHECK (score_away IS NULL OR score_away >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (home_team <> away_team)
);

CREATE INDEX IF NOT EXISTS sports_events_sport_time
    ON sports_events (sport_key, commence_time);
CREATE INDEX IF NOT EXISTS sports_events_live
    ON sports_events (is_live, updated_at DESC);

CREATE TABLE IF NOT EXISTS sports_markets (
    id TEXT PRIMARY KEY,
    sports_event_id TEXT NOT NULL REFERENCES sports_events (id) ON DELETE CASCADE,
    market_key TEXT NOT NULL CHECK (market_key IN ('1x2', 'over_under', 'btts')),
    selection_key TEXT NOT NULL CHECK (
        selection_key IN ('HOME', 'DRAW', 'AWAY', 'OVER', 'UNDER', 'YES', 'NO')
    ),
    line NUMERIC(12, 4) NOT NULL DEFAULT 0,
    team_key TEXT NOT NULL DEFAULT '',
    odds NUMERIC(12, 4) NOT NULL CHECK (odds BETWEEN 1 AND 10000),
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'SUSPENDED', 'SETTLED')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sports_markets_event_status
    ON sports_markets (sports_event_id, status, market_key);
