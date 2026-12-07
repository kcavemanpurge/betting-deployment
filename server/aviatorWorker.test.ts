import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { tickAviatorRound } from './aviatorWorker.js';

const firstRoundId = 'c5b10a40-b658-412a-99ae-95c3da756651';
const nextRoundId = 'd6c21b51-c769-423b-aa0f-a6d4eb867762';

interface TestRound {
  round_id: string;
  status: 'BETTING' | 'RUNNING' | 'CRASHED';
  seed_hash: string;
  server_seed: string;
  seed_reveal: string | null;
  crash_multiplier_x10000: string;
  current_multiplier_x10000: string;
  betting_closes_at: Date;
  started_at: Date | null;
  crashed_at: Date | null;
}

function makeRound(
  roundId: string,
  status: 'BETTING' | 'RUNNING' | 'CRASHED',
  now: Date,
  overrides: Partial<TestRound> = {}
): TestRound {
  return {
    round_id: roundId,
    status,
    seed_hash: 'a'.repeat(64),
    server_seed: 'server-seed',
    seed_reveal: status === 'CRASHED' ? 'server-seed' : null,
    crash_multiplier_x10000: '12000',
    current_multiplier_x10000: '10000',
    betting_closes_at: status === 'BETTING'
      ? new Date(now.getTime() + 10_000)
      : new Date(now.getTime() - 1),
    started_at: status === 'RUNNING' || status === 'CRASHED'
      ? new Date(now.getTime() - 60_000)
      : null,
    crashed_at: status === 'CRASHED' ? now : null,
    ...overrides
  };
}

function createWorkerPool(initialRound: TestRound | null, migrationLockAvailable = true) {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let activeRound = initialRound;
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('pg_try_advisory_xact_lock')) {
        return { rows: [{ locked: migrationLockAvailable }], rowCount: 1 };
      }
      if (sql.includes("WHERE status IN ('BETTING', 'RUNNING')")) {
        return {
          rows: activeRound && activeRound.status !== 'CRASHED' ? [activeRound] : [],
          rowCount: activeRound && activeRound.status !== 'CRASHED' ? 1 : 0
        };
      }
      if (sql.includes("WHERE status = 'CRASHED'")) {
        return {
          rows: activeRound?.status === 'CRASHED' ? [{ round_id: activeRound.round_id }] : [],
          rowCount: activeRound?.status === 'CRASHED' ? 1 : 0
        };
      }
      if (sql.startsWith('INSERT INTO aviator_rounds')) {
        const [seedHash, serverSeed, crashMultiplier, closesAt] = values ?? [];
        if (typeof seedHash !== 'string' || typeof serverSeed !== 'string' ||
            typeof crashMultiplier !== 'string' || !(closesAt instanceof Date)) {
          throw new Error('Round insert values are invalid.');
        }
        activeRound = makeRound(nextRoundId, 'BETTING', new Date(), {
          seed_hash: seedHash,
          server_seed: serverSeed,
          crash_multiplier_x10000: crashMultiplier,
          betting_closes_at: closesAt
        });
        return { rows: [activeRound], rowCount: 1 };
      }
      if (sql.includes("UPDATE aviator_rounds SET status = 'RUNNING'")) {
        const startedAt = values?.[1];
        if (!(startedAt instanceof Date)) throw new Error('Round start time is invalid.');
        activeRound = {
          ...activeRound!,
          status: 'RUNNING',
          started_at: startedAt
        };
        return { rows: [activeRound], rowCount: 1 };
      }
      if (sql.includes("SET status = 'CRASHED'")) {
        const crashedAt = values?.[1];
        if (!(crashedAt instanceof Date)) throw new Error('Round crash time is invalid.');
        activeRound = {
          ...activeRound!,
          status: 'CRASHED',
          current_multiplier_x10000: activeRound!.crash_multiplier_x10000,
          crashed_at: crashedAt,
          seed_reveal: activeRound!.server_seed
        };
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE aviator_rounds') &&
          sql.includes('SET current_multiplier_x10000 = GREATEST')) {
        const multiplier = values?.[1];
        if (typeof multiplier !== 'string') throw new Error('Round multiplier is invalid.');
        activeRound = {
          ...activeRound!,
          current_multiplier_x10000: multiplier
        };
        return { rows: [activeRound], rowCount: 1 };
      }
      if (sql.includes('FROM wagers')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM aviator_rounds WHERE round_id = $1')) {
        return { rows: activeRound ? [activeRound] : [], rowCount: activeRound ? 1 : 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  return {
    pool: {
      connect: async () => client,
      async query(sql: string) {
        if (sql.includes('FROM aviator_rounds ORDER BY created_at DESC LIMIT 1')) {
          return {
            rows: activeRound ? [activeRound] : [],
            rowCount: activeRound ? 1 : 0
          };
        }
        return { rows: [], rowCount: 0 };
      }
    } as unknown as Pool,
    statements,
    getActiveRound: () => activeRound
  };
}

test('Aviator skips round mutations while a migration holds the advisory lock', async () => {
  const now = new Date('2026-12-03T05:30:00.000Z');
  const betting = makeRound(firstRoundId, 'BETTING', now);
  const { pool, statements } = createWorkerPool(betting, false);

  const round = await tickAviatorRound(pool, now);

  assert.equal(round.status, 'BETTING');
  assert.ok(statements.some(({ sql }) => sql === 'ROLLBACK'));
  assert.ok(!statements.some(({ sql }) => sql.includes("WHERE status IN ('BETTING', 'RUNNING')")));
});

test('Aviator opens the next betting window after a crashed round and activates queued wagers', async () => {
  const now = new Date('2026-12-03T05:30:00.000Z');
  const crashed = makeRound(firstRoundId, 'CRASHED', now);
  const { pool, statements, getActiveRound } = createWorkerPool(crashed);

  const round = await tickAviatorRound(pool, now);

  assert.equal(round.status, 'BETTING');
  assert.equal(round.roundId, nextRoundId);
  const configuredWindow = Number(process.env.AVIATOR_BETTING_WINDOW_MS);
  const expectedWindow = Number.isSafeInteger(configuredWindow) && configuredWindow > 0
    ? configuredWindow
    : 10_000;
  assert.equal(Date.parse(round.bettingClosesAt) - now.getTime(), expectedWindow);
  assert.ok(statements.some(({ sql, values }) =>
    sql.includes("SET round_id = $1, queued_after_round_id = NULL, status = 'OPEN'") &&
    values?.[0] === nextRoundId && values?.[1] === firstRoundId
  ));
  assert.equal(getActiveRound()?.status, 'BETTING');
});

test('Aviator locks bets into a running flight at a 1.0000x starting multiplier', async () => {
  const now = new Date('2026-12-03T05:30:00.000Z');
  const betting = makeRound(firstRoundId, 'BETTING', now, {
    betting_closes_at: new Date(now.getTime() - 1),
    crash_multiplier_x10000: '50000'
  });
  const { pool, statements } = createWorkerPool(betting);

  const round = await tickAviatorRound(pool, now);

  assert.equal(round.status, 'RUNNING');
  assert.equal(round.multiplier, '1.0000');
  assert.ok(statements.some(({ sql }) => sql.includes("SET status = 'RUNNING'")));
});

test('Aviator settles a reached crash point before the worker opens the following window', async () => {
  const now = new Date('2026-12-03T05:30:00.000Z');
  const running = makeRound(firstRoundId, 'RUNNING', now, {
    crash_multiplier_x10000: '12000',
    started_at: new Date(now.getTime() - 60_000)
  });
  const { pool, statements } = createWorkerPool(running);

  const round = await tickAviatorRound(pool, now);

  assert.equal(round.status, 'CRASHED');
  assert.equal(round.crashMultiplier, '1.2000');
  assert.ok(statements.some(({ sql }) => sql.includes("SET status = 'CRASHED'")));
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});
