import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  createOnDemandFootballMatch,
  joinOnDemandFootballMatch,
  submitOnDemandFootballAction
} from './onDemandFootball.js';
import { DomainError } from './settlement.js';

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

function matchRow(overrides: Record<string, unknown> = {}) {
  return {
    match_id: 'match-1',
    league_code: 'EPL',
    league_name: 'Premier League',
    home_team: 'Arsenal',
    away_team: 'Chelsea',
    status: 'RUNNING',
    home_goals: 0,
    away_goals: 0,
    started_at: new Date(),
    ends_at: new Date(Date.now() + 600_000),
    completed_at: null,
    participant_side: 'HOME',
    participant_count: 1,
    can_join: true,
    ...overrides
  };
}

test('on-demand VFS matches start immediately and persist the host as a participant', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('WHERE created_by = $1 AND create_request_key = $2')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM football_teams_2627 home')) {
      return {
        rows: [{
          home_team_id: 1,
          home_team: 'Arsenal',
          home_rating: 83,
          away_team_id: 2,
          away_team: 'Chelsea',
          away_rating: 80
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO vfs_on_demand_matches')) {
      return { rows: [{ match_id: 'match-1' }], rowCount: 1 };
    }
    if (sql.includes('SELECT m.match_id')) {
      return { rows: [matchRow()], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_on_demand_actions')) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });

  const match = await createOnDemandFootballMatch(pool, {
    userId: 'player-1',
    leagueCode: 'EPL',
    requestKey: 'create-match-1'
  });

  assert.equal(match.status, 'RUNNING');
  assert.equal(match.participantSide, 'HOME');
  assert.equal(match.homeTeam, 'Arsenal');
  assert.equal(match.awayTeam, 'Chelsea');
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO vfs_on_demand_matches'));
  assert.ok(insert);
  assert.match(insert.sql, /'RUNNING', NOW\(\) \+/);
  assert.equal(insert.values?.[7], 'player-1');
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("INSERT INTO vfs_on_demand_players") &&
    sql.includes("VALUES ($1, $2, 'HOME')") &&
    values?.[1] === 'player-1'
  ));
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});

test('joining an on-demand match assigns the open away side', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('SELECT status, ends_at')) {
      return {
        rows: [{ status: 'RUNNING', ends_at: new Date(Date.now() + 600_000) }],
        rowCount: 1
      };
    }
    if (sql.includes('SELECT team_side FROM vfs_on_demand_players')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.trimStart().startsWith('SELECT 1 FROM vfs_on_demand_players')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT m.match_id')) {
      return { rows: [matchRow({ participant_side: 'AWAY', participant_count: 2, can_join: false })], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_on_demand_actions')) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });

  const match = await joinOnDemandFootballMatch(pool, {
    userId: 'player-2',
    matchId: 'match-1'
  });

  assert.equal(match.participantSide, 'AWAY');
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO vfs_on_demand_players') &&
    sql.includes("VALUES ($1, $2, 'AWAY')") &&
    values?.[1] === 'player-2'
  ));
});

test('on-demand match actions resolve and persist score changes on the server', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('SELECT request_hash')) return { rows: [], rowCount: 0 };
    if (sql.includes('SELECT status, ends_at, home_goals, away_goals')) {
      return {
        rows: [{
          status: 'RUNNING',
          ends_at: new Date(Date.now() + 600_000),
          home_goals: 0,
          away_goals: 0
        }],
        rowCount: 1
      };
    }
    if (sql.includes('SELECT team_side FROM vfs_on_demand_players')) {
      return { rows: [{ team_side: 'HOME' }], rowCount: 1 };
    }
    if (sql.includes('UPDATE vfs_on_demand_matches')) {
      return { rows: [{ home_goals: 1, away_goals: 0 }], rowCount: 1 };
    }
    if (sql.includes('SELECT m.match_id')) {
      return { rows: [matchRow({ home_goals: 1 })], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_on_demand_actions')) {
      return {
        rows: [{
          action_id: 'action-1',
          match_id: 'match-1',
          team_side: 'HOME',
          player_number: 9,
          action_type: 'SHOT',
          distance_m: 10,
          outcome: 'GOAL',
          home_goals_after: 1,
          away_goals_after: 0,
          created_at: new Date()
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  const match = await submitOnDemandFootballAction(pool, {
    userId: 'player-1',
    matchId: 'match-1',
    playerNumber: 9,
    actionType: 'SHOT',
    distanceM: 10,
    requestKey: 'action-key-1'
  }, () => 0);

  assert.equal(match.homeGoals, 1);
  assert.equal(match.awayGoals, 0);
  assert.equal(match.actions[0]?.outcome, 'GOAL');
  const actionInsert = statements.find(({ sql }) => sql.includes('INSERT INTO vfs_on_demand_actions'));
  assert.ok(actionInsert);
  assert.equal(actionInsert.values?.[2], 'HOME');
  assert.equal(actionInsert.values?.[6], 'GOAL');
  assert.equal(actionInsert.values?.[7], 1);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});

test('only joined players can submit on-demand match actions', async () => {
  const { pool } = fakePool(async (sql) => {
    if (sql.includes('SELECT request_hash')) return { rows: [], rowCount: 0 };
    if (sql.includes('SELECT status, ends_at, home_goals, away_goals')) {
      return {
        rows: [{
          status: 'RUNNING',
          ends_at: new Date(Date.now() + 600_000),
          home_goals: 0,
          away_goals: 0
        }],
        rowCount: 1
      };
    }
    if (sql.includes('SELECT team_side FROM vfs_on_demand_players')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 1 };
  });

  await assert.rejects(
    submitOnDemandFootballAction(pool, {
      userId: 'not-joined',
      matchId: 'match-1',
      playerNumber: 4,
      actionType: 'PASS',
      distanceM: 15,
      requestKey: 'action-key-2'
    }),
    (error: unknown) => error instanceof DomainError &&
      error.statusCode === 403
  );
});
