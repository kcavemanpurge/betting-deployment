import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { calculateVirtualFootballOdds, advanceVirtualFootballLeague } from './vfsRounds.js';
import { DomainError, placeVirtualFootballWager } from './settlement.js';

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

test('virtual football odds are rating-informed and remain above even money', () => {
  const balanced = calculateVirtualFootballOdds(75, 75);
  const strongerHome = calculateVirtualFootballOdds(90, 60);

  assert.equal(balanced.home, balanced.away);
  assert.ok(balanced.home >= 10_000n);
  assert.ok(balanced.draw >= 10_000n);
  assert.ok(strongerHome.home < strongerHome.away);
});

test('the round worker opens a timed betting window using a server-selected fixture', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('INSERT INTO vfs_rounds')) {
      return { rows: [{ round_id: 'round-created' }], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_rounds')) return { rows: [], rowCount: 0 };
    if (sql.includes('FROM football_teams_2627 home')) {
      return {
        rows: [{
          home_id: 1,
          home_team: 'Home FC',
          home_rating: 76,
          away_id: 2,
          away_team: 'Away FC',
          away_rating: 72
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  await advanceVirtualFootballLeague(pool, 'EPL');

  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO vfs_rounds'));
  assert.ok(insert);
  assert.equal(insert.values?.[0], 'EPL');
  assert.equal(insert.values?.[10], 30_000);
  assert.equal(statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_markets')).length, 30);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  assert.equal(statements.some(({ sql }) => sql.includes('UPDATE users')), false);
});

test('VFS wagers debit the authenticated account and snapshot the selected odds', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('FROM wagers WHERE user_id')) return { rows: [], rowCount: 0 };
    if (sql.includes('SELECT round_id FROM vfs_markets')) {
      return { rows: [{ round_id: 'round-1' }], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_rounds WHERE round_id')) {
      return {
        rows: [{ status: 'BETTING', betting_open: true }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM vfs_markets')) {
      return {
        rows: [{
          vfs_market_id: 'market-1',
          round_id: 'round-1',
          market_status: 'OPEN',
          selection_key: 'HOME',
          odds_x10000: '20000'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM users WHERE firebase_uid')) {
      return {
        rows: [{
          firebase_uid: 'user-1',
          email: 'user@example.com',
          promo_balance: '1000000',
          withdrawable_balance: '0'
        }],
        rowCount: 1
      };
    }
    if (sql.includes('INSERT INTO wagers')) {
      return {
        rows: [{
          wager_id: 'wager-1',
          user_id: 'user-1',
          wager_type: 'VFS',
          fixture_id: null,
          market_id: null,
          round_id: null,
          vfs_round_id: 'round-1',
          vfs_market_id: 'market-1',
          selection_key: 'HOME',
          stake_units: '100000',
          promo_stake_units: '100000',
          withdrawable_stake_units: '0',
          odds_x10000: '20000',
          auto_cashout_x10000: null,
          settled_multiplier_x10000: null,
          status: 'OPEN',
          payout_units: '0',
          request_hash: 'hash'
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  const wager = await placeVirtualFootballWager(pool, {
    userId: 'user-1',
    roundId: 'round-1',
    marketId: 'market-1',
    stake: '10',
    idempotencyKey: 'vfs-wager-1234'
  });

  assert.equal(wager.type, 'VFS');
  assert.equal(wager.vfsRoundId, 'round-1');
  assert.equal(wager.odds, '2.0000');
  assert.ok(statements.some(({ sql }) =>
    sql.includes('UPDATE users') && sql.includes('promo_balance = promo_balance - $2')
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'VFS_STAKE'
  ));
});

test('VFS wagers are rejected after the database betting deadline', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('FROM wagers WHERE user_id')) return { rows: [], rowCount: 0 };
    if (sql.includes('SELECT round_id FROM vfs_markets')) {
      return { rows: [{ round_id: 'round-1' }], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_rounds WHERE round_id')) {
      return {
        rows: [{ status: 'BETTING', betting_open: false }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM vfs_markets')) {
      return {
        rows: [{
          vfs_market_id: 'market-1',
          round_id: 'round-1',
          market_status: 'OPEN',
          selection_key: 'HOME',
          odds_x10000: '20000'
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  await assert.rejects(
    placeVirtualFootballWager(pool, {
      userId: 'user-1',
      roundId: 'round-1',
      marketId: 'market-1',
      stake: '10',
      idempotencyKey: 'vfs-wager-closed'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 409
  );
  assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO wagers')), false);
  assert.equal(statements.some(({ sql }) => sql.includes('UPDATE users')), false);
});

test('the server settles VFS scores and winning balances in one database transaction', async () => {
  const wager = {
    wager_id: 'wager-1',
    user_id: 'user-1',
    wager_type: 'VFS',
    fixture_id: null,
    market_id: null,
    round_id: null,
    vfs_round_id: 'round-1',
    vfs_market_id: 'market-1',
    selection_key: 'HOME',
    stake_units: '10000',
    promo_stake_units: '10000',
    withdrawable_stake_units: '0',
    odds_x10000: '20000',
    auto_cashout_x10000: null,
    status: 'OPEN',
    payout_units: '0',
    request_hash: 'hash',
    market_key: 'MATCH_RESULT',
    line_x10000: null,
    team_key: null
  };
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('FROM vfs_rounds')) {
      return {
        rows: [{
          round_id: 'round-1',
          status: 'RUNNING',
          home_team_id: 1,
          away_team_id: 2,
          home_rating: 75,
          away_rating: 75,
          betting_closed: true,
          match_complete: true
        }],
        rowCount: 1
      };
    }
    if (sql.includes('FROM wagers') && sql.includes('vfs_round_id')) {
      return { rows: [wager], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  await advanceVirtualFootballLeague(pool, 'EPL', () => 0.5);

  const resultUpdate = statements.find(({ sql }) =>
    sql.includes("SET status = 'SETTLED', home_goals")
  );
  assert.deepEqual(resultUpdate?.values, ['round-1', 2, 1, 'HOME']);
  const winLedger = statements.find(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'VFS_WIN'
  );
  assert.deepEqual(winLedger?.values, ['user-1', 'wager-1', 'VFS_WIN', '10000', '10000', 'vfs:settlement:wager-1']);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  assert.equal(statements.some(({ sql }) => sql === 'ROLLBACK'), false);
});
