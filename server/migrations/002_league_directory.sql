CREATE TABLE IF NOT EXISTS football_leagues (
    league_key TEXT PRIMARY KEY,
    league_name TEXT NOT NULL UNIQUE,
    country_code CHAR(2) NOT NULL,
    provider_sport_key TEXT NOT NULL UNIQUE,
    current_season TEXT NOT NULL DEFAULT '2026/27'
        CHECK (current_season ~ '^[0-9]{4}/[0-9]{2}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO football_leagues (league_key, league_name, country_code, provider_sport_key)
VALUES
    ('premier-league', 'Premier League', 'GB', 'soccer_epl'),
    ('la-liga', 'La Liga', 'ES', 'soccer_spain_la_liga'),
    ('serie-a', 'Serie A', 'IT', 'soccer_italy_serie_a'),
    ('bundesliga', 'Bundesliga', 'DE', 'soccer_germany_bundesliga'),
    ('ligue-1', 'Ligue 1', 'FR', 'soccer_france_ligue_one')
ON CONFLICT (league_key) DO UPDATE
SET league_name = EXCLUDED.league_name,
    country_code = EXCLUDED.country_code,
    provider_sport_key = EXCLUDED.provider_sport_key,
    updated_at = NOW();

CREATE TABLE IF NOT EXISTS football_teams (
    team_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    league_key TEXT NOT NULL REFERENCES football_leagues (league_key),
    season TEXT NOT NULL CHECK (season ~ '^[0-9]{4}/[0-9]{2}$'),
    provider_team_id TEXT,
    team_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (league_key, season, team_name)
);

CREATE UNIQUE INDEX IF NOT EXISTS football_team_provider_unique
    ON football_teams (league_key, season, provider_team_id)
    WHERE provider_team_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS football_team_season_stats (
    team_id UUID NOT NULL REFERENCES football_teams (team_id),
    season TEXT NOT NULL CHECK (season ~ '^[0-9]{4}/[0-9]{2}$'),
    table_position INTEGER CHECK (table_position IS NULL OR table_position > 0),
    matches_played INTEGER NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
    wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
    draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
    losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
    goals_for INTEGER NOT NULL DEFAULT 0 CHECK (goals_for >= 0),
    goals_against INTEGER NOT NULL DEFAULT 0 CHECK (goals_against >= 0),
    points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
    source_updated_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (team_id, season),
    CHECK (matches_played = wins + draws + losses),
    CHECK (points = wins * 3 + draws)
);

CREATE INDEX IF NOT EXISTS football_team_stats_season_rank
    ON football_team_season_stats (season, table_position);
