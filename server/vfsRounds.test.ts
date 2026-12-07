import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  calculateVirtualFootballOdds,
  advanceVirtualFootballLeague,
  generateVirtualFootballFixtureSlate,
  VFS_ACTIVE_MATCHDAY_LIMIT,
  VFS_BETTING_WINDOW_MS,
  VFS_MATCH_DURATION_MS
} from './vfsRounds.js';
import { generateVirtualFootballMarkets } from './virtualFootball.js';
import {
  DomainError,
  placeVirtualFootballAccumulator,
  placeVirtualFootballWager,
  settleVirtualFootballWagers
} from './settlement.js';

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

test('virtual football catalog includes first-goal and correct-score outcomes', () => {
  const markets = generateVirtualFootballMarkets(75, 75);

  assert.equal(markets.length, 59);
  assert.deepEqual(
    markets.filter((market) => market.marketKey === 'NEXT_GOAL').map((market) => market.selectionKey),
    ['HOME', 'AWAY', 'NONE']
  );
  assert.ok(markets.some((market) =>
    market.marketKey === 'CORRECT_SCORE' && market.selectionKey === '1_0'
  ));
  assert.ok(markets.some((market) =>
    market.marketKey === 'CORRECT_SCORE' && market.selectionKey === 'OTHER'
  ));
});

test('a VFS matchday schedules every team once without replaying earlier fixtures', () => {
  const teams = Array.from({ length: 20 }, (_, index) => ({
    id: index + 1,
    team_name: `Team ${index + 1}`,
    sim_rating: 60 + index
  }));
  const previousPairs = Array.from({ length: 10 }, (_, index) => ({
    home_team_id: index + 1,
    away_team_id: index + 11
  }));
  const fixtures = generateVirtualFootballFixtureSlate(teams, previousPairs, () => 0.5);
  const participants = fixtures.flatMap(({ home, away }) => [home.id, away.id]);

  assert.equal(fixtures.length, 10);
  assert.equal(new Set(participants).size, 20);
  assert.equal(fixtures.some(({ home, away }) =>
    previousPairs.some((pair) =>
      Math.min(pair.home_team_id, pair.away_team_id) === Math.min(home.id, away.id) &&
      Math.max(pair.home_team_id, pair.away_team_id) === Math.max(home.id, away.id)
    )
  ), false);
  assert.throws(
    () => generateVirtualFootballFixtureSlate(teams.slice(0, 3), [], () => 0.5),
    /even-sized team roster/
  );
});

test('the round worker opens every fixture in a timed matchday', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('INSERT INTO vfs_rounds')) {
      return { rows: [{ round_id: 'round-created' }], rowCount: 1 };
    }
    if (sql.includes('FROM vfs_rounds')) return { rows: [], rowCount: 0 };
    if (sql.includes('FROM football_teams_2627')) {
      return {
        rows: [
          { id: 1, team_name: 'Home FC', sim_rating: 76 },
          { id: 2, team_name: 'Away FC', sim_rating: 72 },
          { id: 3, team_name: 'Third FC', sim_rating: 70 },
          { id: 4, team_name: 'Fourth FC', sim_rating: 68 }
        ],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  await advanceVirtualFootballLeague(pool, 'EPL');

  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO vfs_rounds'));
  assert.ok(insert);
  assert.equal(insert.values?.[1], 1);
  assert.equal(insert.values?.[2], 'EPL');
  assert.ok(insert.values?.[0]);
  assert.ok(insert.values?.[12] instanceof Date);
  assert.equal(VFS_BETTING_WINDOW_MS, 60_000);
  assert.equal(VFS_MATCH_DURATION_MS, 600_000);
  assert.equal(VFS_ACTIVE_MATCHDAY_LIMIT, 3);
  assert.equal(statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_rounds')).length, 6);
  const marketInserts = statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_markets'));
  assert.equal(marketInserts.length, 6);
  assert.ok(marketInserts.every(({ values }) =>
    values?.slice(1).every((column) => Array.isArray(column) && column.length === 59)
  ));
  const scheduledRounds = statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_rounds'));
  assert.deepEqual(
    [...new Set(scheduledRounds.map(({ values }) => values?.[1]))],
    [1, 2, 3]
  );
  assert.equal(new Set(scheduledRounds.map(({ values }) => values?.[0])).size, 3);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  assert.equal(statements.some(({ sql }) => sql.includes('UPDATE users')), false);
});

test('the five league matchdays are scheduled one minute apart', async () => {
  let insertedRound = 0;
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('INSERT INTO vfs_rounds')) {
      insertedRound += 1;
      return { rows: [{ round_id: `round-${insertedRound}` }], rowCount: 1 };
    }
    if (sql.includes('FROM football_teams_2627')) {
      return {
        rows: [
          { id: 1, team_name: 'Home FC', sim_rating: 76 },
          { id: 2, team_name: 'Away FC', sim_rating: 72 }
        ],
        rowCount: 2
      };
    }
    return { rows: [], rowCount: 0 };
  });

  for (const league of ['EPL', 'LALIGA', 'SERIEA', 'BUNDESLIGA', 'LIGUE1'] as const) {
    await advanceVirtualFootballLeague(pool, league, () => 0.5);
  }

  const startsByLeague = new Map<string, number>();
  for (const statement of statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_rounds'))) {
    const league = statement.values?.[2];
    if (typeof league === 'string' && !startsByLeague.has(league)) {
      const start = statement.values?.[12];
      assert.ok(start instanceof Date);
      startsByLeague.set(league, start.getTime());
    }
  }
  const leagueStarts = ['EPL', 'LALIGA', 'SERIEA', 'BUNDESLIGA', 'LIGUE1']
    .map((league) => startsByLeague.get(league));
  assert.ok(leagueStarts.every((start) => start !== undefined));
  for (let index = 1; index < leagueStarts.length; index += 1) {
    const gap = leagueStarts[index]! - leagueStarts[index - 1]!;
    assert.ok(gap >= 60_000 && gap < 62_000, `Expected a one-minute league gap, got ${gap}ms.`);
  }
});

test('accepted international VFL wagers start immediately while domestic VFL stays scheduled', async () => {
  const placeWager = async (leagueCode: string) => {
    const { pool, statements } = fakePool(async (sql) => {
      if (sql.includes('FROM wagers WHERE user_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT round_id FROM vfs_markets')) {
        return { rows: [{ round_id: 'round-1' }], rowCount: 1 };
      }
      if (sql.includes('FROM vfs_rounds WHERE round_id')) {
        return {
          rows: [{ status: 'BETTING', betting_open: true, league_code: leagueCode }],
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
      idempotencyKey: `vfs-wager-${leagueCode}`
    });
    return { wager, statements };
  };

  const international = await placeWager('UCL');
  assert.equal(international.wager.type, 'VFS');
  assert.equal(international.wager.vfsRoundId, 'round-1');
  assert.equal(international.wager.odds, '2.0000');
  assert.ok(international.statements.some(({ sql }) =>
    sql.includes('UPDATE users') && sql.includes('promo_balance = promo_balance - $2')
  ));
  assert.ok(international.statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'VFS_STAKE'
  ));
  assert.ok(international.statements.some(({ sql, values }) =>
    sql.includes("UPDATE vfs_rounds") && sql.includes("SET status = 'RUNNING'") &&
      values?.[1] === 60_000
  ));

  const domestic = await placeWager('EPL');
  assert.equal(domestic.statements.some(({ sql }) =>
    sql.includes("UPDATE vfs_rounds") && sql.includes("SET status = 'RUNNING'")
  ), false);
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

test('VFS accumulator placement validates open distinct events and debits one combined stake', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('FROM wagers WHERE user_id')) return { rows: [], rowCount: 0 };
    if (sql.includes('FROM vfs_rounds r')) {
      return {
        rows: [
          {
            round_id: 'round-1',
            league_code: 'UCL',
            round_status: 'BETTING',
            betting_open: true,
            market_id: 'market-1',
            market_status: 'OPEN',
            selection_key: 'HOME',
            odds_x10000: '20000'
          },
          {
            round_id: 'round-2',
            league_code: 'EPL',
            round_status: 'BETTING',
            betting_open: true,
            market_id: 'market-2',
            market_status: 'OPEN',
            selection_key: 'AWAY',
            odds_x10000: '15000'
          }
        ],
        rowCount: 2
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
          wager_id: 'accumulator-1',
          user_id: 'user-1',
          wager_type: 'ACCUMULATOR',
          fixture_id: null,
          market_id: null,
          round_id: null,
          vfs_round_id: null,
          vfs_market_id: null,
          selection_key: 'ACCUMULATOR',
          stake_units: '100000',
          promo_stake_units: '100000',
          withdrawable_stake_units: '0',
          odds_x10000: '30000',
          auto_cashout_x10000: null,
          status: 'OPEN',
          payout_units: '0',
          request_hash: 'hash'
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  await assert.rejects(
    placeVirtualFootballAccumulator(pool, {
      userId: 'user-1',
      selections: [
        { roundId: 'round-1', marketId: 'market-1' },
        { roundId: 'round-1', marketId: 'market-2' }
      ],
      stake: '10',
      idempotencyKey: 'same-match-legs'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );

  const wager = await placeVirtualFootballAccumulator(pool, {
    userId: 'user-1',
    selections: [
      { roundId: 'round-1', marketId: 'market-1' },
      { roundId: 'round-2', marketId: 'market-2' }
    ],
    stake: '10',
    idempotencyKey: 'accumulator-123'
  });

  assert.equal(wager.type, 'ACCUMULATOR');
  assert.equal(wager.odds, '3.0000');
  assert.equal(statements.filter(({ sql }) => sql.includes('INSERT INTO vfs_accumulator_legs')).length, 2);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'VFS_STAKE'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('UPDATE vfs_rounds') && sql.includes("SET status = 'RUNNING'") &&
      values?.[0] === 'round-1' && values?.[1] === 60_000
  ));
});

test('VFS accumulator rejects more than 50 distinct matches before opening a transaction', async () => {
  const { pool, statements } = fakePool(async () => ({ rows: [], rowCount: 0 }));
  const selections = Array.from({ length: 51 }, (_, index) => ({
    roundId: `round-${index}`,
    marketId: `market-${index}`
  }));

  await assert.rejects(
    placeVirtualFootballAccumulator(pool, {
      userId: 'user-1',
      selections,
      stake: '10',
      idempotencyKey: 'too-many-vfs-legs'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
  assert.equal(statements.length, 0);
});

test('VFS accumulator pays only after all legs win and returns the combined payout', async () => {
  const { pool, statements } = fakePool(async (sql) => {
    if (sql.includes('FROM wagers w') && sql.includes('vfs_round_id')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM vfs_accumulator_legs a')) {
      return {
        rows: [{
          wager_id: 'accumulator-1',
          user_id: 'user-1',
          stake_units: '10000',
          promo_stake_units: '5000',
          withdrawable_stake_units: '5000',
          leg_id: 'leg-1',
          leg_status: 'OPEN',
          selection_key: 'HOME',
          leg_odds_x10000: '20000',
          market_key: 'MATCH_RESULT',
          line_x10000: null,
          team_key: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes("COUNT(*) FILTER (WHERE status = 'OPEN')")) {
      return { rows: [{ pending_legs: 0, winning_legs: 2 }], rowCount: 1 };
    }
    if (sql.includes("WHERE wager_id = $1 AND status = 'WON'")) {
      return {
        rows: [{ odds_x10000: '20000' }, { odds_x10000: '15000' }],
        rowCount: 2
      };
    }
    return { rows: [], rowCount: 1 };
  });
  const client = await pool.connect();

  const settled = await settleVirtualFootballWagers(client, 'round-1', 2, 1);

  assert.equal(settled, 1);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("SET status = 'WON', payout_units = $2") &&
    values?.[0] === 'accumulator-1' && values?.[1] === '30000'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('UPDATE users SET promo_balance = promo_balance + $2') &&
    values?.[0] === 'user-1' && values?.[1] === '5000' && values?.[2] === '25000'
  ));
  client.release();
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
    if (sql.includes('SELECT round_id, matchday_id')) {
      return {
        rows: [{
          round_id: 'round-1',
          matchday_id: 'matchday-1',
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
    if (sql.includes('SELECT COALESCE(MAX(matchday_number)')) {
      return { rows: [{ next_matchday_number: 2 }], rowCount: 1 };
    }
    if (sql.includes('SELECT home_team_id, away_team_id')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM football_teams_2627')) {
      return {
        rows: [
          { id: 1, team_name: 'Home FC', sim_rating: 75 },
          { id: 2, team_name: 'Away FC', sim_rating: 75 }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('INSERT INTO vfs_rounds')) {
      return { rows: [{ round_id: 'round-new' }], rowCount: 1 };
    }
    if (sql.includes('FROM wagers') && sql.includes('vfs_round_id')) {
      return { rows: [wager], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  test('VFS first-goal and correct-score wagers use the persisted simulation outcomes', async () => {
    const wagers = ['NEXT_GOAL', 'CORRECT_SCORE'].map((marketKey, index) => ({
      wager_id: `wager-${index}`,
      user_id: 'user-1',
      wager_type: 'VFS',
      fixture_id: null,
      market_id: null,
      round_id: null,
      vfs_round_id: 'round-1',
      vfs_market_id: `market-${index}`,
      selection_key: marketKey === 'NEXT_GOAL' ? 'HOME' : '2_1',
      stake_units: '10000',
      promo_stake_units: '0',
      withdrawable_stake_units: '10000',
      odds_x10000: '20000',
      auto_cashout_x10000: null,
      status: 'OPEN',
      payout_units: '0',
      request_hash: 'hash',
      market_key: marketKey,
      line_x10000: null,
      team_key: null
    }));
    const { pool, statements } = fakePool(async (sql) => {
      if (sql.includes('FROM wagers w') && sql.includes('vfs_round_id')) {
        return { rows: wagers, rowCount: wagers.length };
      }
      return { rows: [], rowCount: 0 };
    });
    const client = await pool.connect();

    const settled = await settleVirtualFootballWagers(client, 'round-1', 2, 1, 'HOME');
    const wagerUpdates = statements.filter(({ sql }) =>
      sql.includes('UPDATE wagers SET status = $2, payout_units = $3')
    );

    assert.equal(settled, 2);
    assert.deepEqual(wagerUpdates.map(({ values }) => values?.[1]), ['WON', 'WON']);
    client.release();
  });

  await advanceVirtualFootballLeague(pool, 'EPL', () => 0.5);

  const resultUpdate = statements.find(({ sql }) =>
    sql.includes("SET status = 'SETTLED', home_goals")
  );
  assert.deepEqual(resultUpdate?.values, ['round-1', 2, 1, 'HOME', 'HOME']);
  const winLedger = statements.find(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'VFS_WIN'
  );
  assert.deepEqual(winLedger?.values, ['user-1', 'wager-1', 'VFS_WIN', '10000', '10000', 'vfs:settlement:wager-1']);
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
  assert.equal(statements.some(({ sql }) => sql === 'ROLLBACK'), false);
});
