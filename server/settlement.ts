import { createHash } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

export const MONEY_SCALE = 10_000n;
export const INITIAL_PROMO_UNITS = 10_000_000n;
const MAX_STAKE_UNITS = 100_000_000_000n;

export class DomainError extends Error {
  constructor(
    message: string,
    readonly statusCode: number
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export interface UserIdentity {
  uid: string;
  email: string;
}

interface UserRow extends QueryResultRow {
  firebase_uid: string;
  email: string | null;
  promo_balance: string;
  withdrawable_balance: string;
}

interface WagerRow extends QueryResultRow {
  wager_id: string;
  user_id: string;
  wager_type: 'FOOTBALL' | 'AVIATOR' | 'VFS';
  fixture_id: string | null;
  market_id: string | null;
  round_id: string | null;
  vfs_round_id?: string | null;
  selection_key: string | null;
  stake_units: string;
  promo_stake_units: string;
  withdrawable_stake_units: string;
  odds_x10000: string | null;
  auto_cashout_x10000: string | null;
  settled_multiplier_x10000?: string | null;
  status: string;
  payout_units: string;
  request_hash: string;
}

interface AviatorRoundRow extends QueryResultRow {
  round_id: string;
  status: 'BETTING' | 'RUNNING' | 'CRASHED';
  server_seed: string;
  seed_reveal: string | null;
  crash_multiplier_x10000: string;
  current_multiplier_x10000: string;
  betting_closes_at: Date;
  started_at: Date | null;
}

export function parseUnits(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(value)) {
    throw new DomainError('Amount must be a decimal string with at most four places.', 400);
  }
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * MONEY_SCALE + BigInt(fraction.padEnd(4, '0') || '0');
}

export function formatUnits(value: bigint | string): string {
  const amount = typeof value === 'bigint' ? value : BigInt(value);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const whole = absolute / MONEY_SCALE;
  const fraction = (absolute % MONEY_SCALE).toString().padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

export function calculatePayout(stakeUnits: bigint, multiplierX10000: bigint): bigint {
  return (stakeUnits * multiplierX10000) / MONEY_SCALE;
}

export function multiplierForElapsedMs(elapsedMs: number, growthRate: number): bigint {
  const safeElapsed = Math.max(0, elapsedMs);
  if (!Number.isFinite(growthRate) || growthRate <= 0) {
    throw new Error('Aviator growth rate must be a positive finite number.');
  }
  const exponent = Math.min(growthRate * safeElapsed / 1000, Math.log(1_000_000));
  const multiplier = Math.exp(exponent);
  return BigInt(Math.max(10_000, Math.floor(multiplier * 10_000)));
}

export function hashRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function validateIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new DomainError('A valid Idempotency-Key header is required.', 400);
  }
  return value;
}

async function inTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function insertLedger(
  client: PoolClient,
  values: {
    userId: string;
    wagerId?: string;
    type: string;
    promoDelta: bigint;
    withdrawableDelta: bigint;
    idempotencyKey: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO ledger_entries
      (user_id, wager_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      values.userId,
      values.wagerId ?? null,
      values.type,
      values.promoDelta.toString(),
      values.withdrawableDelta.toString(),
      values.idempotencyKey
    ]
  );
}

export async function ensureUser(pool: Pool, identity: UserIdentity): Promise<UserRow> {
  return inTransaction(pool, async (client) => {
    const inserted = await client.query<UserRow>(
      `INSERT INTO users (firebase_uid, email)
       VALUES ($1, $2)
       ON CONFLICT (firebase_uid) DO NOTHING
       RETURNING firebase_uid, email, promo_balance, withdrawable_balance`,
      [identity.uid, identity.email]
    );
    if (inserted.rows[0]) {
      await insertLedger(client, {
        userId: identity.uid,
        type: 'PROMO_GRANT',
        promoDelta: INITIAL_PROMO_UNITS,
        withdrawableDelta: 0n,
        idempotencyKey: `initial-promo:${identity.uid}`
      });
      return inserted.rows[0];
    }

    const existing = await client.query<UserRow>(
      `UPDATE users SET email = $2, updated_at = NOW()
       WHERE firebase_uid = $1
       RETURNING firebase_uid, email, promo_balance, withdrawable_balance`,
      [identity.uid, identity.email]
    );
    const row = existing.rows[0];
    if (!row) throw new Error('User account could not be loaded.');
    return row;
  });
}

async function findExistingWager(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
  requestHash: string
): Promise<WagerRow | null> {
  const result = await client.query<WagerRow>(
    `SELECT wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
            stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
            auto_cashout_x10000, settled_multiplier_x10000, status, payout_units, request_hash
     FROM wagers WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey]
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row.request_hash !== requestHash) {
    throw new DomainError('This idempotency key was already used for a different request.', 409);
  }
  return row;
}

function wagerResponse(row: WagerRow): Record<string, string | null> {
  return {
    wagerId: row.wager_id,
    type: row.wager_type,
    status: row.status,
    stake: formatUnits(row.stake_units),
    payout: formatUnits(row.payout_units),
    fixtureId: row.fixture_id,
    marketId: row.market_id,
    roundId: row.round_id,
    vfsRoundId: row.vfs_round_id ?? null,
    selection: row.selection_key,
    odds: row.odds_x10000 ? formatUnits(row.odds_x10000) : null,
    autoCashout: row.auto_cashout_x10000 ? formatUnits(row.auto_cashout_x10000) : null,
    settledMultiplier: row.settled_multiplier_x10000
      ? formatUnits(row.settled_multiplier_x10000)
      : null
  };
}

async function lockUser(client: PoolClient, userId: string): Promise<UserRow> {
  const result = await client.query<UserRow>(
    `SELECT firebase_uid, email, promo_balance, withdrawable_balance
     FROM users WHERE firebase_uid = $1 FOR UPDATE`,
    [userId]
  );
  const user = result.rows[0];
  if (!user) throw new DomainError('Account not found.', 404);
  return user;
}

function splitStake(stake: bigint, user: UserRow): { promo: bigint; withdrawable: bigint } {
  const promoBalance = BigInt(user.promo_balance);
  const withdrawableBalance = BigInt(user.withdrawable_balance);
  if (promoBalance + withdrawableBalance < stake) {
    throw new DomainError('Insufficient available balance.', 409);
  }
  const promo = promoBalance < stake ? promoBalance : stake;
  return { promo, withdrawable: stake - promo };
}

async function debitStake(
  client: PoolClient,
  user: UserRow,
  stake: bigint,
  wagerId: string,
  wagerType: 'FOOTBALL' | 'AVIATOR' | 'VFS'
): Promise<{ promo: bigint; withdrawable: bigint }> {
  const split = splitStake(stake, user);
  await client.query(
    `UPDATE users
     SET promo_balance = promo_balance - $2,
         withdrawable_balance = withdrawable_balance - $3,
         updated_at = NOW()
     WHERE firebase_uid = $1`,
    [user.firebase_uid, split.promo.toString(), split.withdrawable.toString()]
  );
  await insertLedger(client, {
    userId: user.firebase_uid,
    wagerId,
    type: wagerType === 'FOOTBALL'
      ? 'FOOTBALL_STAKE'
      : wagerType === 'AVIATOR' ? 'AVIATOR_STAKE' : 'VFS_STAKE',
    promoDelta: -split.promo,
    withdrawableDelta: -split.withdrawable,
    idempotencyKey: `stake:${wagerId}`
  });
  return split;
}

export async function placeFootballWager(
  pool: Pool,
  input: { userId: string; marketId: string; stake: string; idempotencyKey: string }
): Promise<Record<string, string | null>> {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) throw new DomainError('Stake is outside the allowed range.', 400);
  const request = { type: 'FOOTBALL', marketId: input.marketId, stake: input.stake };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const marketResult = await client.query<{
      market_id: string;
      fixture_id: string;
      selection_key: string;
      odds_x10000: string;
      market_status: string;
      fixture_status: string;
    }>(
      `SELECT m.market_id, m.fixture_id, m.selection_key, m.odds_x10000,
              m.status AS market_status, f.status AS fixture_status
       FROM football_markets m
       JOIN visual_football_fixtures f ON f.fixture_id = m.fixture_id
       WHERE m.market_id = $1
         AND m.updated_at >= NOW() - INTERVAL '15 minutes'
       FOR UPDATE OF f, m`,
      [input.marketId]
    );
    const market = marketResult.rows[0];
    if (!market || market.market_status !== 'OPEN' ||
        !['SCHEDULED', 'LIVE'].includes(market.fixture_status)) {
      throw new DomainError('That market is not available.', 409);
    }

    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, fixture_id, market_id, selection_key, stake_units,
         promo_stake_units, withdrawable_stake_units, odds_x10000, idempotency_key, request_hash)
       VALUES ($1, 'FOOTBALL', $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
                 stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
                 auto_cashout_x10000, settled_multiplier_x10000, status, payout_units, request_hash`,
      [
        input.userId,
        market.fixture_id,
        market.market_id,
        market.selection_key,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        market.odds_x10000,
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Football wager could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'FOOTBALL');
    return wagerResponse(wager);
  });
}

export async function placeVirtualFootballWager(
  pool: Pool,
  input: {
    userId: string;
    roundId: string;
    selection: 'HOME' | 'DRAW' | 'AWAY';
    stake: string;
    idempotencyKey: string;
  }
): Promise<Record<string, string | null>> {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) {
    throw new DomainError('Stake is outside the allowed range.', 400);
  }
  const request = {
    type: 'VFS',
    roundId: input.roundId,
    selection: input.selection,
    stake: input.stake
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const roundResult = await client.query<{
      round_id: string;
      status: string;
      betting_open: boolean;
      home_odds_x10000: string;
      draw_odds_x10000: string;
      away_odds_x10000: string;
    }>(
      `SELECT round_id, status, betting_closes_at > NOW() AS betting_open,
              home_odds_x10000, draw_odds_x10000, away_odds_x10000
       FROM vfs_rounds WHERE round_id = $1 FOR UPDATE`,
      [input.roundId]
    );
    const round = roundResult.rows[0];
    if (!round) throw new DomainError('Virtual football round not found.', 404);
    if (round.status !== 'BETTING' || !round.betting_open) {
      throw new DomainError('Betting is closed for this virtual football match.', 409);
    }

    const odds = {
      HOME: round.home_odds_x10000,
      DRAW: round.draw_odds_x10000,
      AWAY: round.away_odds_x10000
    }[input.selection];
    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, vfs_round_id, selection_key, stake_units,
         promo_stake_units, withdrawable_stake_units, odds_x10000, idempotency_key, request_hash)
       VALUES ($1, 'VFS', $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, vfs_round_id,
                 selection_key, stake_units, promo_stake_units, withdrawable_stake_units,
                 odds_x10000, auto_cashout_x10000, settled_multiplier_x10000,
                 status, payout_units, request_hash`,
      [
        input.userId,
        round.round_id,
        input.selection,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        odds,
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Virtual football wager could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'VFS');
    return wagerResponse(wager);
  });
}

export async function settleFootballFixture(
  pool: Pool,
  input: {
    fixtureId: string;
    result: 'HOME' | 'DRAW' | 'AWAY';
    adminUid: string;
    idempotencyKey: string;
  }
): Promise<{ fixtureId: string; status: string; settledWagers: number }> {
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const requestHash = hashRequest({ fixtureId: input.fixtureId, result: input.result });

  return inTransaction(pool, async (client) => {
    const fixtureResult = await client.query<{
      fixture_id: string;
      status: string;
      result_selection: string | null;
      settlement_idempotency_key: string | null;
      settlement_request_hash: string | null;
    }>(
      `SELECT fixture_id, status, result_selection, settlement_idempotency_key, settlement_request_hash
       FROM visual_football_fixtures WHERE fixture_id = $1 FOR UPDATE`,
      [input.fixtureId]
    );
    const fixture = fixtureResult.rows[0];
    if (!fixture) throw new DomainError('Fixture not found.', 404);
    if (fixture.status === 'SETTLED') {
      if (fixture.settlement_request_hash !== requestHash ||
          fixture.settlement_idempotency_key !== idempotencyKey) {
        throw new DomainError('Fixture has already been settled with a different result or key.', 409);
      }
      return { fixtureId: fixture.fixture_id, status: 'SETTLED', settledWagers: 0 };
    }
    if (!['SCHEDULED', 'LIVE'].includes(fixture.status)) {
      throw new DomainError('Fixture cannot be settled in its current state.', 409);
    }

    await client.query(
      `UPDATE visual_football_fixtures
       SET status = 'SETTLED', result_selection = $2, settled_by = $3,
           settlement_idempotency_key = $4, settlement_request_hash = $5, updated_at = NOW()
       WHERE fixture_id = $1`,
      [input.fixtureId, input.result, input.adminUid, idempotencyKey, requestHash]
    );
    await client.query(`UPDATE football_markets SET status = 'SETTLED' WHERE fixture_id = $1`, [input.fixtureId]);

    const wagersResult = await client.query<WagerRow>(
      `SELECT wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
              stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
              auto_cashout_x10000, status, payout_units, request_hash
       FROM wagers
       WHERE fixture_id = $1 AND wager_type = 'FOOTBALL' AND status = 'OPEN'
       ORDER BY user_id, placed_at, wager_id
       FOR UPDATE`,
      [input.fixtureId]
    );

    for (const wager of wagersResult.rows) {
      const won = wager.selection_key === input.result;
      let promoCredit = 0n;
      let withdrawableCredit = 0n;
      let payout = 0n;
      if (won) {
        const stake = BigInt(wager.stake_units);
        payout = calculatePayout(stake, BigInt(wager.odds_x10000 ?? '0'));
        const profit = payout - stake;
        promoCredit = BigInt(wager.promo_stake_units);
        withdrawableCredit = BigInt(wager.withdrawable_stake_units) + profit;
        await client.query(
          `UPDATE users SET promo_balance = promo_balance + $2,
               withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
           WHERE firebase_uid = $1`,
          [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
        );
      }
      await client.query(
        `UPDATE wagers SET status = $2, payout_units = $3, settled_at = NOW() WHERE wager_id = $1`,
        [wager.wager_id, won ? 'WON' : 'LOST', payout.toString()]
      );
      await insertLedger(client, {
        userId: wager.user_id,
        wagerId: wager.wager_id,
        type: won ? 'FOOTBALL_WIN' : 'FOOTBALL_LOSS',
        promoDelta: promoCredit,
        withdrawableDelta: withdrawableCredit,
        idempotencyKey: `football:settlement:${wager.wager_id}`
      });
    }

    return {
      fixtureId: fixture.fixture_id,
      status: 'SETTLED',
      settledWagers: wagersResult.rowCount ?? wagersResult.rows.length
    };
  });
}

export async function settleVirtualFootballWagers(
  client: PoolClient,
  roundId: string,
  result: 'HOME' | 'DRAW' | 'AWAY'
): Promise<number> {
  const wagersResult = await client.query<WagerRow>(
    `SELECT wager_id, user_id, wager_type, fixture_id, market_id, round_id, vfs_round_id,
            selection_key, stake_units, promo_stake_units, withdrawable_stake_units,
            odds_x10000, auto_cashout_x10000, status, payout_units, request_hash
     FROM wagers
     WHERE vfs_round_id = $1 AND wager_type = 'VFS' AND status = 'OPEN'
     ORDER BY user_id, placed_at, wager_id
     FOR UPDATE`,
    [roundId]
  );

  for (const wager of wagersResult.rows) {
    const won = wager.selection_key === result;
    let promoCredit = 0n;
    let withdrawableCredit = 0n;
    let payout = 0n;
    if (won) {
      const stake = BigInt(wager.stake_units);
      payout = calculatePayout(stake, BigInt(wager.odds_x10000 ?? '0'));
      promoCredit = BigInt(wager.promo_stake_units);
      withdrawableCredit = BigInt(wager.withdrawable_stake_units) + payout - stake;
      await client.query(
        `UPDATE users SET promo_balance = promo_balance + $2,
             withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
         WHERE firebase_uid = $1`,
        [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
      );
    }
    await client.query(
      `UPDATE wagers SET status = $2, payout_units = $3, settled_at = NOW() WHERE wager_id = $1`,
      [wager.wager_id, won ? 'WON' : 'LOST', payout.toString()]
    );
    await insertLedger(client, {
      userId: wager.user_id,
      wagerId: wager.wager_id,
      type: won ? 'VFS_WIN' : 'VFS_LOSS',
      promoDelta: promoCredit,
      withdrawableDelta: withdrawableCredit,
      idempotencyKey: `vfs:settlement:${wager.wager_id}`
    });
  }

  return wagersResult.rowCount ?? wagersResult.rows.length;
}

export async function placeAviatorWager(
  pool: Pool,
  input: {
    userId: string;
    stake: string;
    autoCashout?: string;
    idempotencyKey: string;
  }
): Promise<Record<string, string | null>> {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) throw new DomainError('Stake is outside the allowed range.', 400);
  const autoCashout = input.autoCashout === undefined ? null : parseUnits(input.autoCashout);
  if (autoCashout !== null && (autoCashout < MONEY_SCALE || autoCashout > 1_000_000n)) {
    throw new DomainError('Auto cashout must be from 1.0000x to 100.0000x.', 400);
  }
  const request = { type: 'AVIATOR', stake: input.stake, autoCashout: input.autoCashout ?? null };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const roundResult = await client.query<AviatorRoundRow>(
      `SELECT round_id, status, server_seed, seed_reveal, crash_multiplier_x10000,
              current_multiplier_x10000, betting_closes_at, started_at
       FROM aviator_rounds WHERE status = 'BETTING'
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`
    );
    const round = roundResult.rows[0];
    if (!round || round.betting_closes_at.getTime() <= Date.now()) {
      throw new DomainError('Betting is closed for the current flight.', 409);
    }

    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, round_id, stake_units, promo_stake_units,
         withdrawable_stake_units, auto_cashout_x10000, idempotency_key, request_hash)
       VALUES ($1, 'AVIATOR', $2, $3, $4, $5, $6, $7, $8)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
                 stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
                 auto_cashout_x10000, settled_multiplier_x10000, status, payout_units, request_hash`,
      [
        input.userId,
        round.round_id,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        autoCashout?.toString() ?? null,
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Aviator wager could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'AVIATOR');
    return wagerResponse(wager);
  });
}

async function settleAviatorPayout(
  client: PoolClient,
  wager: WagerRow,
  multiplierX10000: bigint,
  status: 'CASHED_OUT' | 'AUTO_CASHED_OUT'
): Promise<void> {
  const stake = BigInt(wager.stake_units);
  const payout = calculatePayout(stake, multiplierX10000);
  const profit = payout - stake;
  const promoCredit = BigInt(wager.promo_stake_units);
  const withdrawableCredit = BigInt(wager.withdrawable_stake_units) + profit;
  await client.query(
    `UPDATE users SET promo_balance = promo_balance + $2,
         withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
     WHERE firebase_uid = $1`,
    [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
  );
  await client.query(
    `UPDATE wagers
     SET status = $2, payout_units = $3, settled_multiplier_x10000 = $4, settled_at = NOW()
     WHERE wager_id = $1`,
    [wager.wager_id, status, payout.toString(), multiplierX10000.toString()]
  );
  await insertLedger(client, {
    userId: wager.user_id,
    wagerId: wager.wager_id,
    type: 'AVIATOR_CASHOUT',
    promoDelta: promoCredit,
    withdrawableDelta: withdrawableCredit,
    idempotencyKey: `aviator:settlement:${wager.wager_id}`
  });
}

export async function settleAutomaticAviatorWagers(
  client: PoolClient,
  roundId: string,
  currentMultiplierX10000: bigint,
  crashMultiplierX10000: bigint
): Promise<void> {
  const result = await client.query<WagerRow>(
    `SELECT wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
            stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
            auto_cashout_x10000, status, payout_units, request_hash
     FROM wagers
     WHERE round_id = $1 AND wager_type = 'AVIATOR' AND status = 'OPEN'
       AND auto_cashout_x10000 IS NOT NULL
       AND auto_cashout_x10000 <= $2 AND auto_cashout_x10000 < $3
     ORDER BY user_id, placed_at, wager_id FOR UPDATE`,
    [roundId, currentMultiplierX10000.toString(), crashMultiplierX10000.toString()]
  );
  for (const wager of result.rows) {
    await settleAviatorPayout(
      client,
      wager,
      BigInt(wager.auto_cashout_x10000 ?? '0'),
      'AUTO_CASHED_OUT'
    );
  }
}

export async function crashAviatorRound(
  client: PoolClient,
  round: AviatorRoundRow,
  crashedAt: Date
): Promise<void> {
  const result = await client.query<WagerRow>(
    `SELECT wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
            stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
            auto_cashout_x10000, status, payout_units, request_hash
     FROM wagers WHERE round_id = $1 AND wager_type = 'AVIATOR' AND status = 'OPEN'
     ORDER BY user_id, placed_at, wager_id FOR UPDATE`,
    [round.round_id]
  );
  for (const wager of result.rows) {
    await client.query(
      `UPDATE wagers SET status = 'CRASHED', payout_units = 0, settled_at = $2 WHERE wager_id = $1`,
      [wager.wager_id, crashedAt]
    );
    await insertLedger(client, {
      userId: wager.user_id,
      wagerId: wager.wager_id,
      type: 'AVIATOR_LOSS',
      promoDelta: 0n,
      withdrawableDelta: 0n,
      idempotencyKey: `aviator:settlement:${wager.wager_id}`
    });
  }
  await client.query(
    `UPDATE aviator_rounds
     SET status = 'CRASHED', current_multiplier_x10000 = crash_multiplier_x10000,
         crashed_at = $2, seed_reveal = server_seed
     WHERE round_id = $1`,
    [round.round_id, crashedAt]
  );
}

export async function cashoutAviatorWager(
  pool: Pool,
  input: { userId: string; wagerId: string; growthRate: number }
): Promise<{ crashed: boolean; wager?: Record<string, string | null>; multiplier?: string }> {
  return inTransaction(pool, async (client) => {
    const wagerResult = await client.query<WagerRow & { round_status: string; started_at: Date | null; crash_multiplier_x10000: string; current_multiplier_x10000: string }>(
      `SELECT w.wager_id, w.user_id, w.wager_type, w.fixture_id, w.market_id, w.round_id,
              w.selection_key, w.stake_units, w.promo_stake_units, w.withdrawable_stake_units,
              w.odds_x10000, w.auto_cashout_x10000, w.settled_multiplier_x10000,
              w.status, w.payout_units, w.request_hash,
              r.status AS round_status, r.started_at, r.crash_multiplier_x10000,
              r.current_multiplier_x10000
       FROM wagers w JOIN aviator_rounds r ON r.round_id = w.round_id
       WHERE w.wager_id = $1 AND w.user_id = $2
       FOR UPDATE OF r, w`,
      [input.wagerId, input.userId]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new DomainError('Aviator wager not found.', 404);
    if (wager.status === 'CASHED_OUT') {
      return {
        crashed: false,
        wager: wagerResponse(wager),
        multiplier: formatUnits(wager.settled_multiplier_x10000 ?? wager.current_multiplier_x10000)
      };
    }
    if (wager.status !== 'OPEN') throw new DomainError('This wager is already settled.', 409);
    if (wager.auto_cashout_x10000 !== null) {
      throw new DomainError('Automatic cashout is already set for this wager.', 409);
    }
    if (wager.round_status !== 'RUNNING' || !wager.started_at) {
      throw new DomainError('This flight is not running.', 409);
    }

    const now = new Date();
    const crashMultiplier = BigInt(wager.crash_multiplier_x10000);
    const currentMultiplier = multiplierForElapsedMs(
      now.getTime() - wager.started_at.getTime(),
      input.growthRate
    );
    if (currentMultiplier >= crashMultiplier) {
      const roundResult = await client.query<AviatorRoundRow>(
        `SELECT round_id, status, server_seed, seed_reveal, crash_multiplier_x10000,
                current_multiplier_x10000, betting_closes_at, started_at
         FROM aviator_rounds WHERE round_id = $1 FOR UPDATE`,
        [wager.round_id]
      );
      const round = roundResult.rows[0];
      if (round?.status === 'RUNNING') await crashAviatorRound(client, round, now);
      return { crashed: true };
    }

    const cappedMultiplier = currentMultiplier < BigInt(wager.current_multiplier_x10000)
      ? BigInt(wager.current_multiplier_x10000)
      : currentMultiplier;
    await client.query(
      `UPDATE aviator_rounds SET current_multiplier_x10000 = $2 WHERE round_id = $1`,
      [wager.round_id, cappedMultiplier.toString()]
    );
    await settleAviatorPayout(client, wager, cappedMultiplier, 'CASHED_OUT');
    const responseRow: WagerRow = {
      ...wager,
      status: 'CASHED_OUT',
      payout_units: calculatePayout(BigInt(wager.stake_units), cappedMultiplier).toString(),
      settled_multiplier_x10000: cappedMultiplier.toString()
    };
    return {
      crashed: false,
      wager: wagerResponse(responseRow),
      multiplier: formatUnits(cappedMultiplier)
    };
  });
}
