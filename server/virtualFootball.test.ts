import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { hashRequest } from './settlement.js';
import {
  simulateScore,
  simulateVirtualFootballMatch
} from './virtualFootball.js';

function fakePool(
  queryHandler: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>
): { pool: Pool; statements: Array<{ sql: string; values?: unknown[] }> } {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      return queryHandler(sql, values);
    },
    release() {}
  };
  return {
    pool: { connect: async () => client } as unknown as Pool,
    statements
  };
}

test('virtual score simulation produces bounded, rating-informed goal counts', () => {
  const score = simulateScore(75, 75, () => 0.5);
  assert.deepEqual(score, {
    homeGoals: 2,
    awayGoals: 1,
    firstGoalSelection: 'HOME'
  });
  assert.throws(() => simulateScore(75, 75, () => 1));
});

test('VFS match and team standings update in one idempotent transaction', async () => {
  const insertedMatch = {
    id: '1',
    league_code: 'EPL',
    home_team: 'Home FC',
    away_team: 'Away FC',
    home_goals: 2,
    away_goals: 1,
    odds_wallet: '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m',
    simulated_at: new Date('2026-12-01T10:00:00.000Z')
  };
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('WHERE idempotency_key = $1')) return { rows: [], rowCount: 0 };
    if (sql.includes('FROM football_teams_2627 home')) {
      return {
        rows: [{
          home_id: 1,
          home_team: 'Home FC',
          home_rating: 75,
          away_id: 2,
          away_team: 'Away FC',
          away_rating: 75
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO football_sim_matches_2627')) {
      return { rows: [insertedMatch], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  const match = await simulateVirtualFootballMatch(
    pool,
    { leagueCode: 'EPL', idempotencyKey: 'vfs-match-1234' },
    () => 0.5
  );

  assert.equal(match.home_goals, 2);
  assert.equal(match.away_goals, 1);
  const updates = statements.filter(({ sql }) => sql.includes('UPDATE football_teams_2627'));
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0]?.values, [1, 1, 0, 0, 3, 2, 1, 1]);
  assert.deepEqual(updates[1]?.values, [2, 0, 0, 1, 0, 1, 2, -1]);
  assert.ok(statements.some(({ sql }) => sql === 'BEGIN'));
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  assert.equal(statements.some(({ sql }) => sql.includes('UPDATE users')), false);
});

test('VFS draw awards one point and tracks goals for both teams', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('WHERE idempotency_key = $1')) return { rows: [], rowCount: 0 };
    if (sql.includes('FROM football_teams_2627 home')) {
      return {
        rows: [{
          home_id: 1,
          home_team: 'Home FC',
          home_rating: 75,
          away_id: 2,
          away_team: 'Away FC',
          away_rating: 75
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO football_sim_matches_2627')) {
      return {
        rows: [{
          id: '2',
          league_code: 'EPL',
          home_team: 'Home FC',
          away_team: 'Away FC',
          home_goals: 0,
          away_goals: 0,
          odds_wallet: '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m',
          simulated_at: new Date('2026-12-01T10:00:00.000Z')
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  const match = await simulateVirtualFootballMatch(
    pool,
    { leagueCode: 'EPL', idempotencyKey: 'vfs-draw-1234' },
    () => 0
  );

  assert.deepEqual([match.home_goals, match.away_goals], [0, 0]);
  const updates = statements.filter(({ sql }) => sql.includes('UPDATE football_teams_2627'));
  assert.deepEqual(updates[0]?.values, [1, 0, 1, 0, 1, 0, 0, 0]);
  assert.deepEqual(updates[1]?.values, [2, 0, 1, 0, 1, 0, 0, 0]);
});

test('VFS simulation retry returns its persisted match without changing standings again', async () => {
  const requestHash = hashRequest({ leagueCode: 'EPL' });
  const previous = {
    id: '2',
    league_code: 'EPL',
    home_team: 'Home FC',
    away_team: 'Away FC',
    home_goals: 1,
    away_goals: 1,
    odds_wallet: '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m',
    request_hash: requestHash,
    simulated_at: new Date('2026-12-01T10:00:00.000Z')
  };
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('WHERE idempotency_key = $1')) return { rows: [previous], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });

  const match = await simulateVirtualFootballMatch(
    pool,
    { leagueCode: 'EPL', idempotencyKey: 'vfs-match-5678' }
  );

  assert.equal(match.id, '2');
  assert.equal(statements.some(({ sql }) => sql.includes('UPDATE football_teams_2627')), false);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});
