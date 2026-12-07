CREATE INDEX IF NOT EXISTS vfs_rounds_settled_recent
    ON vfs_rounds (league_code, settled_at DESC, round_id)
    WHERE status = 'SETTLED';
