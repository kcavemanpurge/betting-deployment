import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  crashAviatorRound,
  formatUnits,
  multiplierForElapsedMs,
  settleAutomaticAviatorWagers
} from './settlement.js';
import { workerHealth } from './workerHealth.js';

interface RoundRow extends QueryResultRow {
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

export interface PublicAviatorRound {
  roundId: string;
  status: 'BETTING' | 'RUNNING' | 'CRASHED';
  multiplier: string;
  bettingClosesAt: string;
  startedAt: string | null;
  crashCommitment: string;
  crashMultiplier?: string;
  seedReveal?: string;
}

const scale = 10_000n;
const bettingWindowMs = positiveInteger(process.env.AVIATOR_BETTING_WINDOW_MS, 10_000);
const tickIntervalMs = positiveInteger(process.env.AVIATOR_TICK_INTERVAL_MS, 250);
const growthRate = positiveNumber(process.env.AVIATOR_GROWTH_RATE, 0.06);
const maxMultiplierX10000 = BigInt(
  Math.max(1, Math.floor(Math.min(1_000, positiveNumber(process.env.AVIATOR_MAX_MULTIPLIER, 100)) * 10_000))
);

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function positiveNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function deriveCrashMultiplierX10000(seed: Buffer, max = maxMultiplierX10000): bigint {
  const roll = seed.readUInt32BE(0) % 10_000;
  if (roll < 100) return scale;
  const target = (scale * scale) / BigInt(10_000 - roll);
  return target > max ? max : target;
}

function publicRound(row: RoundRow): PublicAviatorRound {
  const result: PublicAviatorRound = {
    roundId: row.round_id,
    status: row.status,
    multiplier: formatUnits(row.current_multiplier_x10000),
    bettingClosesAt: row.betting_closes_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    crashCommitment: row.seed_hash
  };
  if (row.status === 'CRASHED') {
    result.crashMultiplier = formatUnits(row.crash_multiplier_x10000);
    result.seedReveal = row.seed_reveal ?? undefined;
  }
  return result;
}

async function loadActiveRound(client: PoolClient): Promise<RoundRow | null> {
  const result = await client.query<RoundRow>(
    `SELECT round_id, status, seed_hash, server_seed, seed_reveal, crash_multiplier_x10000,
            current_multiplier_x10000, betting_closes_at, started_at, crashed_at
     FROM aviator_rounds
     WHERE status IN ('BETTING', 'RUNNING')
     LIMIT 1 FOR UPDATE`
  );
  return result.rows[0] ?? null;
}

async function createRound(client: PoolClient, now: Date): Promise<RoundRow> {
  const seed = randomBytes(32);
  const seedHex = seed.toString('hex');
  const commitment = createHash('sha256').update(seed).digest('hex');
  const crashMultiplier = deriveCrashMultiplierX10000(seed);
  const result = await client.query<RoundRow>(
    `INSERT INTO aviator_rounds
      (status, seed_hash, server_seed, crash_multiplier_x10000, betting_closes_at)
     VALUES ('BETTING', $1, $2, $3, $4)
     RETURNING round_id, status, seed_hash, server_seed, seed_reveal, crash_multiplier_x10000,
               current_multiplier_x10000, betting_closes_at, started_at, crashed_at`,
    [commitment, seedHex, crashMultiplier.toString(), new Date(now.getTime() + bettingWindowMs)]
  );
  const row = result.rows[0];
  if (!row) throw new Error('Unable to create Aviator round.');
  return row;
}

async function activateQueuedAviatorWagers(
  client: PoolClient,
  roundId: string,
  previousRoundId: string
): Promise<void> {
  await client.query(
    `UPDATE wagers
     SET round_id = $1, queued_after_round_id = NULL, status = 'OPEN'
     WHERE wager_type = 'AVIATOR' AND status = 'QUEUED'
       AND queued_after_round_id = $2`,
    [roundId, previousRoundId]
  );
}

export async function tickAviatorRound(
  pool: Pool,
  now = new Date()
): Promise<PublicAviatorRound> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const migrationLock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('sovereign-bet-migrations')) AS locked"
    );
    if (!migrationLock.rows[0]?.locked) {
      await client.query('ROLLBACK');
      return await readPublicRound(pool);
    }

    let round = await loadActiveRound(client);
    if (!round) {
      try {
        const previous = await client.query<{ round_id: string }>(
          `SELECT round_id FROM aviator_rounds
           WHERE status = 'CRASHED' ORDER BY crashed_at DESC LIMIT 1`
        );
        round = await createRound(client, now);
        const previousRoundId = previous.rows[0]?.round_id;
        if (previousRoundId) {
          await activateQueuedAviatorWagers(client, round.round_id, previousRoundId);
        }
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        await client.query('ROLLBACK');
        return await readPublicRound(pool);
      }
    }

    if (round.status === 'BETTING' && round.betting_closes_at.getTime() <= now.getTime()) {
      const started = await client.query<RoundRow>(
        `UPDATE aviator_rounds SET status = 'RUNNING', started_at = $2
         WHERE round_id = $1 AND status = 'BETTING'
         RETURNING round_id, status, seed_hash, server_seed, seed_reveal,
                   crash_multiplier_x10000, current_multiplier_x10000,
                   betting_closes_at, started_at, crashed_at`,
        [round.round_id, now]
      );
      if (started.rows[0]) round = started.rows[0];
    }

    if (round.status === 'RUNNING' && round.started_at) {
      const crashMultiplier = BigInt(round.crash_multiplier_x10000);
      const current = multiplierForElapsedMs(now.getTime() - round.started_at.getTime(), growthRate);
      const bounded = current > crashMultiplier ? crashMultiplier : current;
      await settleAutomaticAviatorWagers(client, round.round_id, bounded, crashMultiplier);
      if (current >= crashMultiplier) {
        await crashAviatorRound(client, round, now);
        const crashed = await client.query<RoundRow>(
          `SELECT round_id, status, seed_hash, server_seed, seed_reveal, crash_multiplier_x10000,
                  current_multiplier_x10000, betting_closes_at, started_at, crashed_at
           FROM aviator_rounds WHERE round_id = $1`,
          [round.round_id]
        );
        if (!crashed.rows[0]) throw new Error('Crashed Aviator round disappeared.');
        round = crashed.rows[0];
      } else {
        const updated = await client.query<RoundRow>(
          `UPDATE aviator_rounds
           SET current_multiplier_x10000 = GREATEST(current_multiplier_x10000, $2)
           WHERE round_id = $1
           RETURNING round_id, status, seed_hash, server_seed, seed_reveal,
                     crash_multiplier_x10000, current_multiplier_x10000,
                     betting_closes_at, started_at, crashed_at`,
          [round.round_id, bounded.toString()]
        );
        if (updated.rows[0]) round = updated.rows[0];
      }
    }

    await client.query('COMMIT');
    return publicRound(round);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error as { code?: string }).code === '23505';
}

async function readPublicRound(pool: Pool): Promise<PublicAviatorRound> {
  const result = await pool.query<RoundRow>(
    `SELECT round_id, status, seed_hash, server_seed, seed_reveal, crash_multiplier_x10000,
            current_multiplier_x10000, betting_closes_at, started_at, crashed_at
     FROM aviator_rounds ORDER BY created_at DESC LIMIT 1`
  );
  const row = result.rows[0];
  if (!row) throw new Error('Aviator round was not created.');
  return publicRound(row);
}

export async function runAviatorLoop(
  pool: Pool,
  publish: (round: PublicAviatorRound) => void = () => undefined,
  signal?: AbortSignal
): Promise<void> {
  let delayMs = tickIntervalMs;
  workerHealth.start('aviator-rounds');
  while (!signal?.aborted) {
    try {
      publish(await tickAviatorRound(pool));
      workerHealth.success('aviator-rounds');
      delayMs = tickIntervalMs;
    } catch (error) {
      console.error('[AVIATOR] Round worker tick failed.', error);
      workerHealth.failure('aviator-rounds', error);
      delayMs = Math.min(delayMs * 2, 5_000);
    }
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delayMs);
      signal?.addEventListener('abort', done, { once: true });
      if (signal?.aborted) done();
    });
  }
  workerHealth.stop('aviator-rounds');
}
