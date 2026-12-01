import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import {
  calculatePayout,
  formatUnits,
  INITIAL_PROMO_UNITS,
  multiplierForElapsedMs,
  parseUnits,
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

test('football feed ignores malformed events and incomplete 1X2 markets', () => {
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
      assert.equal(url.searchParams.get('markets'), 'h2h');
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

test('withdrawal validation enforces the minimum and canonical Solana public-key length', () => {
  assert.equal(validateWithdrawalAmount('100'), MINIMUM_WITHDRAWAL_UNITS);
  assert.throws(() => validateWithdrawalAmount('99.9999'));
  assert.equal(validateSolanaAddress(OFFICIAL_SOLANA_USDT_MINT), OFFICIAL_SOLANA_USDT_MINT);
  assert.throws(() => validateSolanaAddress('not-a-solana-address'));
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
