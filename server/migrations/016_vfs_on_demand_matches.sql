CREATE TABLE IF NOT EXISTS vfs_on_demand_matches (
    match_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    league_code TEXT NOT NULL REFERENCES football_leagues_2627 (league_code),
    home_team_id INTEGER NOT NULL REFERENCES football_teams_2627 (id),
    away_team_id INTEGER NOT NULL REFERENCES football_teams_2627 (id),
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_rating INTEGER NOT NULL,
    away_rating INTEGER NOT NULL,
    created_by TEXT NOT NULL REFERENCES users (firebase_uid),
    create_request_key TEXT NOT NULL,
    create_request_hash CHAR(64) NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED')),
    home_goals INTEGER NOT NULL DEFAULT 0 CHECK (home_goals >= 0),
    away_goals INTEGER NOT NULL DEFAULT 0 CHECK (away_goals >= 0),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ends_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (created_by, create_request_key),
    CHECK (home_team_id <> away_team_id AND home_team <> away_team),
    CHECK (
        (status = 'RUNNING' AND completed_at IS NULL)
        OR (status = 'COMPLETED' AND completed_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS vfs_on_demand_matches_active
    ON vfs_on_demand_matches (started_at DESC)
    WHERE status = 'RUNNING';
CREATE INDEX IF NOT EXISTS vfs_on_demand_matches_recent
    ON vfs_on_demand_matches (created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS vfs_on_demand_players (
    match_id UUID NOT NULL REFERENCES vfs_on_demand_matches (match_id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES users (firebase_uid),
    team_side TEXT NOT NULL CHECK (team_side IN ('HOME', 'AWAY')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (match_id, firebase_uid),
    UNIQUE (match_id, team_side)
);

CREATE TABLE IF NOT EXISTS vfs_on_demand_actions (
    action_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES vfs_on_demand_matches (match_id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL REFERENCES users (firebase_uid),
    team_side TEXT NOT NULL CHECK (team_side IN ('HOME', 'AWAY')),
    player_number INTEGER NOT NULL CHECK (player_number BETWEEN 1 AND 11),
    action_type TEXT NOT NULL CHECK (action_type IN ('PASS', 'DRIBBLE', 'SHOT')),
    distance_m INTEGER NOT NULL CHECK (distance_m IN (5, 10, 15, 20, 25, 30, 35, 40)),
    outcome TEXT NOT NULL CHECK (outcome IN (
        'COMPLETED', 'INTERCEPTED', 'BEAT_DEFENDER', 'TACKLED',
        'GOAL', 'SAVED', 'WIDE'
    )),
    home_goals_after INTEGER NOT NULL CHECK (home_goals_after >= 0),
    away_goals_after INTEGER NOT NULL CHECK (away_goals_after >= 0),
    request_key TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, firebase_uid, request_key)
);

CREATE INDEX IF NOT EXISTS vfs_on_demand_actions_recent
    ON vfs_on_demand_actions (match_id, created_at DESC);
