import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import {
  DomainError,
  cashoutFootballWager,
  calculatePayout,
  evaluateCasinoGame,
  formatUnits,
  hashRequest,
  INITIAL_PROMO_UNITS,
  multiplierForElapsedMs,
  parseUnits,
  placeAviatorWager,
  placeCasinoGameWager,
  placeFootballAccumulator,
  settleFootballFixture,
  validateIdempotencyKey
} from './settlement.js';
import { deriveCrashMultiplierX10000 } from './aviatorWorker.js';
import { normalizeFootballEvent, supportedLeagues, syncFootballLeague } from './footballFeedWorker.js';
import {
  MINIMUM_WITHDRAWAL_UNITS,
  OFFICIAL_SOLANA_USDT_MINT,
  requestWithdrawal,
  validateSolanaAddress,
  validateWithdrawalAmount
} from './withdrawals.js';

test('four-decimal currency parsing stays exact with BigInt', () => {
  assert.equal(parseUnits('1000'), 10_000_000n);
  assert.equal(parseUnits('0.0001'), 1n);
  assert.equal(formatUnits(INITIAL_PROMO_UNITS), '1000.0000');
  assert.equal(formatUnits(-1n), '-0.0001');
});

test('currency parser rejects numbers, excess decimals, and malformed values', () => {
  for (const value of [100, '1.00001', '-1', '1e3', '.5', '01.00']) {
    assert.throws(() => parseUnits(value));
  }
});

test('payout multiplication uses integer arithmetic and floors sub-unit remainder', () => {
  assert.equal(calculatePayout(10_000n, 18_500n), 18_500n);
  assert.equal(calculatePayout(3n, 15_000n), 4n);
});

test('multiplier follows elapsed server time and never drops below 1.0000', () => {
  assert.equal(multiplierForElapsedMs(-10, 0.06), 10_000n);
  assert.ok(multiplierForElapsedMs(5_000, 0.06) > 10_000n);
});

test('crash multiplier is deterministic, at least 1x, and capped', () => {
  const seed = Buffer.alloc(32);
  seed.writeUInt32BE(9999, 0);
  assert.equal(deriveCrashMultiplierX10000(seed, 500_000n), 500_000n);
  assert.equal(deriveCrashMultiplierX10000(Buffer.alloc(32), 500_000n), 10_000n);
});

test('casino game outcomes use fixed server-selected rules and multipliers', () => {
  const spinRandomness = Buffer.alloc(32);
  assert.deepEqual(
    evaluateCasinoGame('SPIN_MATCH', 'RED', spinRandomness),
    {
      outcomeKey: 'RED',
      won: true,
      payoutMultiplierX10000: 19_000n,
      details: { sector: 1, color: 'RED' }
    }
  );

  const doubleSpinRandomness = Buffer.alloc(32);
  assert.deepEqual(
    evaluateCasinoGame('DOUBLE_SPIN', 'MATCH', doubleSpinRandomness),
    {
      outcomeKey: 'SUN:SUN',
      won: true,
      payoutMultiplierX10000: 38_000n,
      details: { first: 'SUN', second: 'SUN', matched: true }
    }
  );

  const jetRandomness = Buffer.alloc(32);
  jetRandomness.writeUInt32BE(9999, 0);
  const jetResult = evaluateCasinoGame('JET', 'TARGET', jetRandomness, 10_000_000n);
  assert.equal(jetResult.won, true);
  assert.equal(jetResult.payoutMultiplierX10000, 10_000_000n);
  assert.equal(jetResult.details.crashMultiplier, '1000.0000');
});

test('casino games reject invalid selections and Jet targets outside its published range', () => {
  const randomness = Buffer.alloc(32);
  assert.throws(() => evaluateCasinoGame('SPIN_MATCH', 'GREEN', randomness));
  assert.throws(() => evaluateCasinoGame('DOUBLE_SPIN', 'SUN', randomness));
  assert.throws(() => evaluateCasinoGame('JET', 'TARGET', randomness, 10_000n));
  assert.throws(() => evaluateCasinoGame('JET', 'TARGET', randomness, 10_000_001n));
});

function createAviatorWagerPool(roundStatus: 'BETTING' | 'RUNNING' | 'CRASHED') {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const roundId = 'c5b10a40-b658-412a-99ae-95c3da756651';
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM wagers WHERE user_id = $1 AND idempotency_key = $2')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM aviator_rounds') && sql.includes('WHERE round_id = $1')) {
        return {
          rows: roundStatus === 'CRASHED' ? [] : [{
            round_id: roundId,
            status: roundStatus,
            server_seed: 'server-seed',
            seed_reveal: null,
            crash_multiplier_x10000: '25000',
            current_multiplier_x10000: '10000',
            betting_closes_at: new Date(Date.now() + 60_000),
            started_at: roundStatus === 'RUNNING' ? new Date() : null
          }],
          rowCount: roundStatus === 'CRASHED' ? 0 : 1
        };
      }
      if (sql.includes('FROM users WHERE firebase_uid = $1 FOR UPDATE')) {
        return {
          rows: [{
            firebase_uid: 'user-aviator',
            email: 'aviator@example.test',
            promo_balance: '500000',
            withdrawable_balance: '500000'
          }],
          rowCount: 1
        };
      }
      if (sql.includes('INSERT INTO wagers')) {
        return {
          rows: [{
            wager_id: 'a1b10a40-b658-412a-99ae-95c3da756651',
            user_id: 'user-aviator',
            wager_type: 'AVIATOR',
            fixture_id: null,
            market_id: null,
            round_id: values?.[1] ?? null,
            queued_after_round_id: values?.[2] ?? null,
            selection_key: null,
            stake_units: values?.[3],
            promo_stake_units: values?.[4],
            withdrawable_stake_units: values?.[5],
            odds_x10000: null,
            auto_cashout_x10000: values?.[6] ?? null,
            status: values?.[7],
            payout_units: '0',
            request_hash: values?.[9]
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, roundId, statements };
}

test('Aviator wagers are placed against the selected open round and reserve stake', async () => {
  const { pool, roundId, statements } = createAviatorWagerPool('BETTING');
  const wager = await placeAviatorWager(pool, {
    userId: 'user-aviator',
    roundId,
    stake: '25.0000',
    autoCashout: '2.0000',
    idempotencyKey: 'aviator-open-round-1'
  });

  assert.equal(wager.status, 'OPEN');
  assert.equal(wager.roundId, roundId);
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO wagers'));
  assert.equal(insert?.values?.[1], roundId);
  assert.equal(insert?.values?.[2], null);
  assert.ok(statements.some(({ sql }) => sql.includes('SET promo_balance = promo_balance -')));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'AVIATOR_STAKE'
  ));
});

test('Aviator wagers submitted during a flight are queued and reserve stake', async () => {
  const { pool, roundId, statements } = createAviatorWagerPool('RUNNING');
  const wager = await placeAviatorWager(pool, {
    userId: 'user-aviator',
    roundId,
    stake: '25.0000',
    idempotencyKey: 'aviator-queue-round-1'
  });

  assert.equal(wager.status, 'QUEUED');
  assert.equal(wager.roundId, null);
  assert.equal(wager.queuedAfterRoundId, roundId);
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO wagers'));
  assert.equal(insert?.values?.[1], null);
  assert.equal(insert?.values?.[2], roundId);
  assert.equal(insert?.values?.[7], 'QUEUED');
  assert.ok(statements.some(({ sql }) => sql.includes('SET promo_balance = promo_balance -')));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'AVIATOR_STAKE'
  ));
});

test('Aviator wagers reject a stale or crashed round without debiting balance', async () => {
  const { pool, roundId, statements } = createAviatorWagerPool('CRASHED');
  await assert.rejects(
    placeAviatorWager(pool, {
      userId: 'user-aviator',
      roundId,
      stake: '25.0000',
      idempotencyKey: 'aviator-stale-round-1'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 409
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO wagers')));
  assert.ok(!statements.some(({ sql }) => sql.includes('SET promo_balance = promo_balance -')));
});

test('idempotency keys are bounded and safe for storage', () => {
  assert.equal(validateIdempotencyKey('request-1234'), 'request-1234');
  assert.throws(() => validateIdempotencyKey('short'));
  assert.throws(() => validateIdempotencyKey('invalid key 123'));
});

test('football feed selects best decimal 1X2 prices and maps them to selections', () => {
  const event = normalizeFootballEvent({
    id: 'feed-event-123',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: '2026-11-25T18:00:00Z',
    bookmakers: [
      { markets: [{ key: 'h2h', outcomes: [
        { name: 'Home FC', price: 2.1 },
        { name: 'Draw', price: 3.2 },
        { name: 'Away FC', price: 3.5 }
      ] }] },
      { markets: [{ key: 'h2h', outcomes: [
        { name: 'Home FC', price: 2.2 },
        { name: 'Draw', price: 3.1 },
        { name: 'Away FC', price: 3.6 }
      ] }] }
    ]
  }, supportedLeagues[0].name);

  assert.deepEqual(event?.odds, { HOME: '2.2000', DRAW: '3.2000', AWAY: '3.6000' });
  assert.equal(event?.providerEventId, 'feed-event-123');
  assert.equal(event?.status, 'LIVE');
});

test('football feed marks future Odds API events scheduled', () => {
  const event = normalizeFootballEvent({
    id: 'feed-event-future',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: new Date(Date.now() + 60 * 60_000).toISOString(),
    bookmakers: []
  }, supportedLeagues[0].name);

  assert.equal(event?.status, 'SCHEDULED');
});

test('soccer feed ignores malformed events and incomplete 1X2 markets', () => {
  const incomplete = normalizeFootballEvent({
    id: 'feed-event-456',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: '2026-11-25T18:00:00Z',
    bookmakers: [{ markets: [{ key: 'h2h', outcomes: [
      { name: 'Home FC', price: 2.1 },
      { name: 'Away FC', price: 3.5 }
    ] }] }]
  }, supportedLeagues[0].name);

  assert.deepEqual(incomplete?.odds, {});
  assert.equal(normalizeFootballEvent({}, supportedLeagues[0].name), null);
});

test('sports feed normalizes totals, spreads, team totals, and both-teams-score markets', () => {
  const event = normalizeFootballEvent({
    id: 'multi-market-event',
    home_team: 'Home FC',
    away_team: 'Away FC',
    commence_time: new Date(Date.now() + 60 * 60_000).toISOString(),
    bookmakers: [{
      markets: [
        { key: 'totals', outcomes: [
          { name: 'Over', point: 2.5, price: 1.9 },
          { name: 'Under', point: 2.5, price: 1.95 }
        ] },
        { key: 'spreads', outcomes: [
          { name: 'Home FC', point: -0.5, price: 2.05 },
          { name: 'Away FC', point: 0.5, price: 1.85 }
        ] },
        { key: 'team_totals', outcomes: [
          { name: 'Over', description: 'Home FC', point: 1.5, price: 2.2 },
          { name: 'Under', description: 'Home FC', point: 1.5, price: 1.7 }
        ] },
        { key: 'btts', outcomes: [
          { name: 'Yes', price: 1.8 },
          { name: 'No', price: 2.0 }
        ] }
      ]
    }]
  }, 'Premier League');

  assert.equal(event?.markets.length, 8);
  assert.ok(event?.markets.some((market) =>
    market.marketKey === 'TOTALS' && market.selectionKey === 'OVER' && market.lineX10000 === '25000'
  ));
  assert.ok(event?.markets.some((market) =>
    market.marketKey === 'SPREADS' && market.selectionKey === 'HOME' &&
    market.lineX10000 === '-5000' && market.teamKey === 'HOME'
  ));
  assert.ok(event?.markets.some((market) =>
    market.marketKey === 'TEAM_TOTALS' && market.teamKey === 'HOME'
  ));
  assert.ok(event?.markets.some((market) => market.marketKey === 'BOTH_TEAMS_SCORE'));
});

test('football feed requests the correct league and persists fixtures with all three markets', async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('INSERT INTO visual_football_fixtures')) {
        return { rows: [{ fixture_id: 'fixture-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const synced = await syncFootballLeague(
    pool,
    supportedLeagues[0],
    'test-key-not-real',
    async (input) => {
      const url = new URL(String(input));
      assert.equal(url.pathname, '/v4/sports/soccer_epl/odds/');
      assert.equal(url.searchParams.get('apiKey'), 'test-key-not-real');
      assert.equal(url.searchParams.get('markets'),
        'h2h,totals,spreads,team_totals,btts,double_chance,draw_no_bet');
      return new Response(JSON.stringify([{
        id: 'feed-event-789',
        home_team: 'Home FC',
        away_team: 'Away FC',
        commence_time: '2026-11-25T18:00:00Z',
        bookmakers: [{ markets: [{ key: 'h2h', outcomes: [
          { name: 'Home FC', price: 2 },
          { name: 'Draw', price: 3 },
          { name: 'Away FC', price: 4 }
        ] }] }]
      }]), { status: 200 });
    }
  );

  assert.equal(synced, 1);
  assert.equal(statements.filter((sql) => sql.includes('INSERT INTO football_markets')).length, 3);
  assert.ok(statements.includes('COMMIT'));
});

test('football feed returns zero when fixtures have no priced markets', async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('INSERT INTO visual_football_fixtures')) {
        return { rows: [{ fixture_id: 'fixture-without-odds' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const synced = await syncFootballLeague(
    pool,
    supportedLeagues[0],
    'test-key-not-real',
    async () => new Response(JSON.stringify([{
      id: 'feed-event-without-odds',
      home_team: 'Home FC',
      away_team: 'Away FC',
      commence_time: '2026-11-25T18:00:00Z',
      bookmakers: []
    }]), { status: 200 })
  );

  assert.equal(synced, 0);
  assert.ok(statements.some((sql) => sql.includes('INSERT INTO visual_football_fixtures')));
  assert.ok(statements.includes('COMMIT'));
});

test('football feed rejects non-provider or non-HTTPS API base URLs', async () => {
  const previous = process.env.ODDS_API_BASE_URL;
  process.env.ODDS_API_BASE_URL = 'http://example.test/v4';
  const pool = new Pool();
  try {
    await assert.rejects(
      syncFootballLeague(pool, supportedLeagues[0], 'test-key-not-real'),
      /ODDS_API_BASE_URL must be/
    );
  } finally {
    if (previous === undefined) delete process.env.ODDS_API_BASE_URL;
    else process.env.ODDS_API_BASE_URL = previous;
    await pool.end();
  }
});

test('sports accumulator accepts 50 distinct fixtures and stores one leg per event', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const selections = Array.from({ length: 50 }, (_, index) => {
    const suffix = String(index + 1).padStart(12, '0');
    return {
      fixtureId: `00000000-0000-4000-8000-${suffix}`,
      marketId: `10000000-0000-4000-8000-${suffix}`
    };
  });
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM wagers WHERE user_id = $1 AND idempotency_key = $2')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM visual_football_fixtures f')) {
        return {
          rows: selections.map(({ fixtureId, marketId }) => ({
            fixture_id: fixtureId,
            fixture_status: 'SCHEDULED',
            market_id: marketId,
            selection_key: 'HOME',
            odds_x10000: '11000',
            market_status: 'OPEN',
            odds_fresh: true
          })),
          rowCount: selections.length
        };
      }
      if (sql.includes('FROM users WHERE firebase_uid = $1 FOR UPDATE')) {
        return {
          rows: [{
            firebase_uid: 'user-sports',
            email: 'sports@example.test',
            promo_balance: '1000000',
            withdrawable_balance: '0'
          }],
          rowCount: 1
        };
      }
      if (sql.includes('INSERT INTO wagers')) {
        return {
          rows: [{
            wager_id: 'sports-accumulator-1',
            user_id: 'user-sports',
            wager_type: 'SPORTS_ACCUMULATOR',
            fixture_id: null,
            market_id: null,
            round_id: null,
            vfs_round_id: null,
            vfs_market_id: null,
            selection_key: 'SPORTS_ACCUMULATOR',
            stake_units: '100000',
            promo_stake_units: '100000',
            withdrawable_stake_units: '0',
            odds_x10000: '1000000',
            auto_cashout_x10000: null,
            status: 'OPEN',
            payout_units: '0',
            request_hash: 'hash'
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;

  const wager = await placeFootballAccumulator(pool, {
    userId: 'user-sports',
    selections,
    stake: '10',
    idempotencyKey: 'sports-accumulator-50'
  });

  assert.equal(wager.type, 'SPORTS_ACCUMULATOR');
  assert.equal(statements.filter(({ sql }) =>
    sql.includes('INSERT INTO sports_accumulator_legs')
  ).length, 50);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'FOOTBALL_STAKE'
  ));
  await assert.rejects(
    placeFootballAccumulator(pool, {
      userId: 'user-sports',
      selections: [...selections, {
        fixtureId: '00000000-0000-4000-8000-000000000051',
        marketId: '10000000-0000-4000-8000-000000000051'
      }],
      stake: '10',
      idempotencyKey: 'sports-accumulator-51'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
});

test('sports accumulator settles its final winning leg and credits the combined payout atomically', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM visual_football_fixtures WHERE fixture_id = $1 FOR UPDATE')) {
        return {
          rows: [{
            fixture_id: 'fixture-final',
            status: 'SCHEDULED',
            result_selection: null,
            home_score: null,
            away_score: null,
            settlement_idempotency_key: null,
            settlement_request_hash: null
          }],
          rowCount: 1
        };
      }
      if (sql.includes('WHERE w.fixture_id = $1 AND w.wager_type =')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM sports_accumulator_legs a')) {
        return {
          rows: [{
            wager_id: 'sports-accumulator-1',
            user_id: 'user-sports',
            stake_units: '100000',
            promo_stake_units: '50000',
            withdrawable_stake_units: '50000',
            leg_id: 'leg-final',
            leg_status: 'OPEN',
            selection_key: 'HOME',
            leg_odds_x10000: '15000',
            market_key: 'MATCH_RESULT',
            line_x10000: null,
            team_key: null
          }],
          rowCount: 1
        };
      }
      if (sql.includes('COUNT(*) FILTER (WHERE status =')) {
        return { rows: [{ pending_legs: 0, winning_legs: 2 }], rowCount: 1 };
      }
      if (sql.includes('SELECT odds_x10000 FROM sports_accumulator_legs')) {
        return {
          rows: [{ odds_x10000: '20000' }, { odds_x10000: '15000' }],
          rowCount: 2
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;

  const result = await settleFootballFixture(pool, {
    fixtureId: 'fixture-final',
    homeGoals: 2,
    awayGoals: 1,
    adminUid: 'admin-1',
    idempotencyKey: 'settle-sports-final'
  });

  assert.equal(result.settledWagers, 1);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('UPDATE wagers SET status = $2, payout_units = $3') &&
    values?.[1] === 'WON' && values?.[2] === '300000'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('UPDATE users SET promo_balance = promo_balance + $2') &&
    values?.[1] === '50000' && values?.[2] === '250000'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'FOOTBALL_WIN'
  ));
});

test('withdrawal validation enforces the minimum and canonical Solana public-key length', () => {
  assert.equal(validateWithdrawalAmount('100'), MINIMUM_WITHDRAWAL_UNITS);
  assert.throws(() => validateWithdrawalAmount('99.9999'));
  assert.equal(validateSolanaAddress(OFFICIAL_SOLANA_USDT_MINT), OFFICIAL_SOLANA_USDT_MINT);
  assert.throws(() => validateSolanaAddress('not-a-solana-address'));
});

test('sports settlement resolves totals and returns stake for a pushed line', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const wagers = [
    {
      wager_id: 'wager-over',
      user_id: 'user-1',
      wager_type: 'FOOTBALL',
      fixture_id: 'fixture-1',
      market_id: 'market-over',
      vfs_market_id: null,
      round_id: null,
      vfs_round_id: null,
      selection_key: 'OVER',
      stake_units: '10000',
      promo_stake_units: '10000',
      withdrawable_stake_units: '0',
      odds_x10000: '20000',
      auto_cashout_x10000: null,
      settled_multiplier_x10000: null,
      status: 'OPEN',
      payout_units: '0',
      request_hash: 'hash-over',
      market_key: 'TOTALS',
      line_x10000: '25000',
      team_key: null
    },
    {
      wager_id: 'wager-push',
      user_id: 'user-1',
      wager_type: 'FOOTBALL',
      fixture_id: 'fixture-1',
      market_id: 'market-push',
      vfs_market_id: null,
      round_id: null,
      vfs_round_id: null,
      selection_key: 'UNDER',
      stake_units: '10000',
      promo_stake_units: '0',
      withdrawable_stake_units: '10000',
      odds_x10000: '20000',
      auto_cashout_x10000: null,
      settled_multiplier_x10000: null,
      status: 'OPEN',
      payout_units: '0',
      request_hash: 'hash-push',
      market_key: 'TOTALS',
      line_x10000: '30000',
      team_key: null
    }
  ];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM visual_football_fixtures WHERE fixture_id')) {
        return {
          rows: [{
            fixture_id: 'fixture-1',
            status: 'LIVE',
            result_selection: null,
            home_score: null,
            away_score: null,
            settlement_idempotency_key: null,
            settlement_request_hash: null
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM wagers w') && sql.includes('JOIN football_markets')) {
        return { rows: wagers, rowCount: wagers.length };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;

  const result = await settleFootballFixture(pool, {
    fixtureId: 'fixture-1',
    homeGoals: 2,
    awayGoals: 1,
    adminUid: 'admin-1',
    idempotencyKey: 'fixture-score-1234'
  });

  assert.equal(result.settledWagers, 2);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("SET status = $2, payout_units = $3") &&
    values?.[0] === 'wager-over' && values?.[1] === 'WON'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("SET status = $2, payout_units = $3") &&
    values?.[0] === 'wager-push' && values?.[1] === 'PUSHED' && values?.[2] === '10000'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'FOOTBALL_PUSH'
  ));
});

test('sports cashout credits the server-calculated offer and records its ledger entry', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const wager = {
    wager_id: 'wager-cashout',
    user_id: 'user-1',
    wager_type: 'FOOTBALL',
    fixture_id: 'fixture-1',
    market_id: 'market-1',
    vfs_market_id: null,
    round_id: null,
    vfs_round_id: null,
    selection_key: 'HOME',
    stake_units: '100000',
    promo_stake_units: '50000',
    withdrawable_stake_units: '50000',
    odds_x10000: '20000',
    auto_cashout_x10000: null,
    settled_multiplier_x10000: null,
    status: 'OPEN',
    payout_units: '0',
    request_hash: 'hash',
    current_odds_x10000: '15000',
    market_status: 'OPEN',
    fixture_status: 'LIVE',
    odds_fresh: true
  };
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('SELECT fixture_id, market_id FROM wagers')) {
        return { rows: [{ fixture_id: 'fixture-1', market_id: 'market-1' }], rowCount: 1 };
      }
      if (sql.includes('FROM wagers') && sql.includes('FOR UPDATE')) {
        return { rows: [wager], rowCount: 1 };
      }
      if (sql.includes('FROM visual_football_fixtures')) {
        return { rows: [{ status: 'LIVE' }], rowCount: 1 };
      }
      if (sql.includes('FROM football_markets')) {
        return {
          rows: [{ odds_x10000: '15000', status: 'OPEN', odds_fresh: true }],
          rowCount: 1
        };
      }
      if (sql.includes("UPDATE wagers SET status = 'CASHED_OUT'")) {
        return {
          rows: [{ ...wager, status: 'CASHED_OUT', payout_units: values?.[1] as string }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;

  const result = await cashoutFootballWager(pool, {
    userId: 'user-1',
    wagerId: 'wager-cashout'
  });

  assert.equal(result.payout, '13.0666');
  assert.equal(result.wager.status, 'CASHED_OUT');
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('UPDATE users SET promo_balance') &&
    values?.[1] === '50000' && values?.[2] === '80666'
  ));
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes('INSERT INTO ledger_entries') && values?.[2] === 'FOOTBALL_CASHOUT'
  ));
});

test('withdrawal reserves only withdrawable funds in a serializable ledger transaction', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('INSERT INTO users')) return { rows: [], rowCount: 0 };
      if (sql.includes('UPDATE users SET email')) {
        return {
          rows: [{
            firebase_uid: 'user-1',
            email: 'user@example.test',
            promo_balance: '10000000',
            withdrawable_balance: '2000000'
          }],
          rowCount: 1
        };
      }
      if (sql.includes('SELECT withdrawal_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM kyc_submissions')) return { rows: [{ status: 'APPROVED' }], rowCount: 1 };
      if (sql.includes('SELECT withdrawable_balance')) {
        return { rows: [{ withdrawable_balance: '2000000' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO withdrawal_requests')) {
        return {
          rows: [{
            withdrawal_id: 'withdrawal-1',
            amount_units: '1000000',
            destination_address: OFFICIAL_SOLANA_USDT_MINT,
            token_mint: OFFICIAL_SOLANA_USDT_MINT,
            status: 'PENDING_ADMIN_REVIEW',
            request_hash: 'hash',
            dispatch_nonce: 'dispatch-nonce-1',
            created_at: new Date('2026-11-20T08:00:00.000Z')
          }],
          rowCount: 1
        };
      }
      if (sql.startsWith('UPDATE users')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const result = await requestWithdrawal(pool, {
    identity: { uid: 'user-1', email: 'user@example.test' },
    amount: '100.0000',
    destinationAddress: OFFICIAL_SOLANA_USDT_MINT,
    idempotencyKey: 'withdrawal-test-1'
  });

  assert.equal(result.status, 'PENDING_ADMIN_REVIEW');
  assert.equal(result.amount, '100.0000');
  assert.equal(result.dispatchNonce, 'dispatch-nonce-1');
  assert.ok(statements.some(({ sql }) => sql.includes('BEGIN ISOLATION LEVEL SERIALIZABLE')));
  const debit = statements.find(({ sql }) => sql.includes(
    'SET withdrawable_balance = withdrawable_balance -'
  ));
  assert.ok(debit);
  assert.ok(!debit.sql.includes('promo_balance'));
  const ledger = statements.find(({ sql }) => sql.includes('INSERT INTO ledger_entries'));
  assert.equal(ledger?.values?.[1], '-1000000');
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});

test('withdrawal idempotent retry returns the original request without reserving twice', async () => {
  let savedWithdrawal: Record<string, unknown> | null = null;
  let debitCount = 0;
  let insertCount = 0;
  let ledgerCount = 0;
  const client = {
    async query(sql: string, values?: unknown[]) {
      if (sql.includes('INSERT INTO users')) return { rows: [], rowCount: 0 };
      if (sql.includes('UPDATE users SET email')) {
        return {
          rows: [{
            firebase_uid: 'user-1',
            email: 'user@example.test',
            promo_balance: '10000000',
            withdrawable_balance: '2000000'
          }],
          rowCount: 1
        };
      }
      if (sql.startsWith('SELECT withdrawal_id, amount_units')) {
        return { rows: savedWithdrawal ? [savedWithdrawal] : [], rowCount: savedWithdrawal ? 1 : 0 };
      }
      if (sql.includes('FROM kyc_submissions')) return { rows: [{ status: 'APPROVED' }], rowCount: 1 };
      if (sql.includes('SELECT withdrawable_balance')) {
        return { rows: [{ withdrawable_balance: '2000000' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO withdrawal_requests')) {
        insertCount += 1;
        savedWithdrawal = {
          withdrawal_id: 'withdrawal-1',
          amount_units: values?.[1],
          destination_address: values?.[2],
          token_mint: values?.[3],
          status: 'PENDING_ADMIN_REVIEW',
          request_hash: values?.[5],
          dispatch_nonce: 'dispatch-nonce-1',
          created_at: new Date('2026-11-20T08:00:00.000Z')
        };
        return { rows: [savedWithdrawal], rowCount: 1 };
      }
      if (sql.includes('SET withdrawable_balance = withdrawable_balance -')) {
        debitCount += 1;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO ledger_entries')) {
        ledgerCount += 1;
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const input = {
    identity: { uid: 'user-1', email: 'user@example.test' },
    amount: '100.0000',
    destinationAddress: OFFICIAL_SOLANA_USDT_MINT,
    idempotencyKey: 'withdrawal-repeat-1'
  };

  const original = await requestWithdrawal(pool, input);
  const retry = await requestWithdrawal(pool, input);

  assert.equal(original.created, true);
  assert.equal(retry.created, false);
  assert.equal(retry.withdrawalId, original.withdrawalId);
  assert.equal(debitCount, 1);
  assert.equal(insertCount, 1);
  assert.equal(ledgerCount, 1);
});

test('withdrawal requests are rejected until the latest KYC submission is approved', async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('INSERT INTO users')) return { rows: [], rowCount: 0 };
      if (sql.includes('UPDATE users SET email')) {
        return {
          rows: [{
            firebase_uid: 'user-unverified',
            email: 'user@example.test',
            promo_balance: '10000000',
            withdrawable_balance: '2000000'
          }],
          rowCount: 1
        };
      }
      if (sql.includes('SELECT withdrawal_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM kyc_submissions')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  await assert.rejects(
    requestWithdrawal(pool, {
      identity: { uid: 'user-unverified', email: 'user@example.test' },
      amount: '100.0000',
      destinationAddress: OFFICIAL_SOLANA_USDT_MINT,
      idempotencyKey: 'withdrawal-kyc-1'
    }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 403
  );
  assert.ok(!statements.some((sql) => sql.includes('SELECT withdrawable_balance')));
  assert.ok(!statements.some((sql) => sql.includes('INSERT INTO withdrawal_requests')));
  assert.ok(statements.includes('ROLLBACK'));
});

test('casino wager settlement is idempotent and records the balance effects in the ledger', async () => {
  const roundId = 'c5b10a40-b658-412a-99ae-95c3da756651';
  const wagerId = 'a1b10a40-b658-412a-99ae-95c3da756651';
  const serverSeed = Buffer.alloc(32, 9).toString('hex');
  const seedHash = createHash('sha256').update(serverSeed).digest('hex');
  const userId = 'user-casino';
  const stake = '10.00';
  let idempotencyKey = '';
  for (let index = 0; index < 100; index += 1) {
    const candidate = `casino-win-${String(index).padStart(3, '0')}`;
    const requestHash = hashRequest({
      gameCode: 'SPIN_MATCH',
      roundId,
      selectionKey: 'RED',
      stake,
      targetMultiplier: null
    });
    const randomness = createHmac('sha256', Buffer.from(serverSeed, 'hex'))
      .update(`${roundId}:${candidate}:${requestHash}`)
      .digest();
    if (evaluateCasinoGame('SPIN_MATCH', 'RED', randomness).won) {
      idempotencyKey = candidate;
      break;
    }
  }
  assert.ok(idempotencyKey);

  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let savedWager: Record<string, unknown> | null = null;
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('FROM casino_game_wagers')) {
        return { rows: savedWager ? [savedWager] : [], rowCount: savedWager ? 1 : 0 };
      }
      if (sql.includes('FROM casino_game_rounds')) {
        return {
          rows: [{
            round_id: roundId,
            game_code: 'SPIN_MATCH',
            server_seed: serverSeed,
            seed_hash: seedHash
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM users WHERE firebase_uid = $1 FOR UPDATE')) {
        return {
          rows: [{
            firebase_uid: userId,
            email: 'casino@example.test',
            promo_balance: '50000',
            withdrawable_balance: '500000'
          }],
          rowCount: 1
        };
      }
      if (sql.includes('INSERT INTO casino_game_wagers')) {
        savedWager = {
          wager_id: wagerId,
          round_id: values?.[0],
          game_code: values?.[2],
          selection_key: values?.[3],
          stake_units: values?.[4],
          payout_multiplier_x10000: values?.[7],
          payout_units: values?.[8],
          status: values?.[9],
          outcome_json: JSON.parse(String(values?.[10])),
          server_seed_hash: values?.[11],
          server_seed_reveal: values?.[12],
          randomness_hash: values?.[13],
          request_hash: values?.[15]
        };
        return { rows: [savedWager], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const input = {
    userId,
    gameCode: 'SPIN_MATCH' as const,
    roundId,
    selectionKey: 'RED',
    stake,
    idempotencyKey
  };
  const first = await placeCasinoGameWager(pool, input);
  const retry = await placeCasinoGameWager(pool, input);

  assert.equal(first.status, 'WON');
  assert.equal(first.payout, '19.0000');
  assert.equal(retry.wagerId, first.wagerId);
  assert.equal(statements.filter(({ sql }) => sql.includes('INSERT INTO casino_game_wagers')).length, 1);
  assert.equal(statements.filter(({ sql }) => sql.includes('UPDATE users')).length, 2);
  const stakeLedger = statements.find(({ sql }) => sql.includes("'CASINO_STAKE'"));
  const winLedger = statements.find(({ sql }) => sql.includes("'CASINO_WIN'"));
  assert.deepEqual(stakeLedger?.values?.slice(2, 4), ['-50000', '-50000']);
  assert.deepEqual(winLedger?.values?.slice(3, 5), ['50000', '140000']);
});
