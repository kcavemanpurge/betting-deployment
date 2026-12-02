import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  normalizeFootballEvent,
  normalizeFootballScore,
  supportedLeagues,
  syncFootballScores
} from './footballFeedWorker.js';

function fakePool(): {
  pool: Pool;
  statements: Array<{ sql: string; values?: unknown[] }>;
} {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  return {
    pool: {
      connect: async () => client,
      async query(sql: string, values?: unknown[]) {
        statements.push({ sql, values });
        return { rows: [], rowCount: 0 };
      }
    } as unknown as Pool,
    statements
  };
}

test('score snapshots normalize completed results without using VFS data', () => {
  const event = normalizeFootballScore({
    id: 'event-123',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: '2026-12-01T10:00:00Z',
    completed: true,
    scores: [
      { name: 'Away FC', score: '1' },
      { name: 'Home FC', score: '2' }
    ]
  }, 'Premier League');

  assert.ok(event);
  assert.equal(event.status, 'COMPLETED');
  assert.equal(event.homeScore, 2);
  assert.equal(event.awayScore, 1);
  assert.equal(event.resultSelection, 'HOME');
  assert.equal(normalizeFootballScore({
    id: 'bad-score',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: '2026-12-01T10:00:00Z',
    completed: true,
    scores: [{ name: 'Home FC', score: 'x' }]
  }, 'Premier League')?.homeScore, null);
});

test('sports feed normalization accepts two-way non-soccer markets', () => {
  const event = normalizeFootballEvent({
    id: 'nba-event-123',
    home_team: 'Home Team',
    away_team: 'Away Team',
    commence_time: '2026-12-01T10:00:00Z',
    bookmakers: [{
      markets: [{
        key: 'h2h',
        outcomes: [
          { name: 'Home Team', price: 1.8 },
          { name: 'Away Team', price: 2.1 }
        ]
      }]
    }]
  }, 'NBA', 'Basketball');

  assert.ok(event);
  assert.equal(event.sport, 'Basketball');
  assert.deepEqual(event.odds, { HOME: '1.8000', AWAY: '2.1000' });
});

test('sports feed caps the normalized event catalog at 100 selections', () => {
  const totals = Array.from({ length: 60 }, (_, index) => {
    const point = index + 0.5;
    return [
      { name: 'Over', point, price: 1.9 },
      { name: 'Under', point, price: 1.9 }
    ];
  }).flat();
  const event = normalizeFootballEvent({
    id: 'large-market-event',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: new Date(Date.now() + 60 * 60_000).toISOString(),
    bookmakers: [{
      markets: [
        { key: 'h2h', outcomes: [
          { name: 'Home FC', price: 2 },
          { name: 'Draw', price: 3 },
          { name: 'Away FC', price: 4 }
        ] },
        { key: 'totals', outcomes: totals }
      ]
    }]
  }, 'Premier League');

  assert.equal(event?.markets.length, 100);
  assert.equal(event?.markets.filter((market) => market.marketKey === 'MATCH_RESULT').length, 3);
});

test('score sync requests the recent results window and persists them atomically', async () => {
  const { pool, statements } = fakePool();
  const event = {
    id: 'result-456',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: '2026-12-01T10:00:00Z',
    completed: true,
    scores: [
      { name: 'Home FC', score: '0' },
      { name: 'Away FC', score: '0' }
    ]
  };

  const count = await syncFootballScores(
    pool,
    supportedLeagues[0],
    'test-api-key',
    async (input) => {
      const requestUrl = new URL(String(input));
      assert.equal(requestUrl.pathname, '/v4/sports/soccer_epl/scores/');
      assert.equal(requestUrl.searchParams.get('daysFrom'), '3');
      assert.equal(requestUrl.searchParams.get('apiKey'), 'test-api-key');
      return new Response(JSON.stringify([event]), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  );

  assert.equal(count, 1);
  assert.ok(statements.some(({ sql }) => sql === 'BEGIN'));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO football_event_snapshots')));
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO football_event_snapshots'));
  assert.equal(insert?.values?.[4], 'COMPLETED');
  assert.equal(insert?.values?.[8], 0);
  assert.equal(insert?.values?.[9], 0);
  assert.equal(insert?.values?.[10], 'DRAW');
});

test('completed provider scores trigger backend settlement for known fixtures', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM visual_football_fixtures WHERE fixture_id')) {
        return {
          rows: [{
            fixture_id: 'fixture-1',
            status: 'LIVE',
            result_selection: null,
            home_score: 1,
            away_score: 0,
            settlement_idempotency_key: null,
            settlement_request_hash: null
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM wagers w') && sql.includes('JOIN football_markets')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    connect: async () => client,
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      return { rows: [{ fixture_id: 'fixture-1' }], rowCount: 1 };
    }
  } as unknown as Pool;

  const count = await syncFootballScores(
    pool,
    supportedLeagues[0],
    'test-api-key',
    async () => new Response(JSON.stringify([{
      id: 'completed-event',
      home_team: 'Home FC',
      away_team: 'Away FC',
      commence_time: '2026-12-01T10:00:00Z',
      completed: true,
      scores: [
        { name: 'Home FC', score: '2' },
        { name: 'Away FC', score: '1' }
      ]
    }]), { status: 200 })
  );

  assert.equal(count, 1);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("SET status = 'SETTLED', home_score") &&
    values?.[1] === 2 && values?.[2] === 1
  ));
});
