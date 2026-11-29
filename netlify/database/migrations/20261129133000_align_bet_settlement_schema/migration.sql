-- Add an unambiguous wager-to-settlement link and persist authoritative outcome.
-- Existing settlements remain unlinked; do not guess associations from equal stakes.
BEGIN;

ALTER TABLE bet_settlements
  ADD COLUMN IF NOT EXISTS wager_id BIGINT,
  ADD COLUMN IF NOT EXISTS outcome VARCHAR(20);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bet_settlements_wager_id
  ON bet_settlements (wager_id)
  WHERE wager_id IS NOT NULL;

COMMIT;
