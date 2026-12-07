import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

export const MONEY_SCALE = 10_000n;
export const INITIAL_PROMO_UNITS = 10_000_000n;
const MAX_STAKE_UNITS = 100_000_000_000n;
const INTERNATIONAL_VFS_CODES = new Set(['UCL', 'UEL', 'CWC', 'UNL', 'AFCON']);
const INTERNATIONAL_VFS_MATCH_DURATION_MS = 60_000;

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
  wager_type: 'FOOTBALL' | 'AVIATOR' | 'VFS' | 'ACCUMULATOR' | 'SPORTS_ACCUMULATOR';
  fixture_id: string | null;
  market_id: string | null;
  vfs_market_id?: string | null;
  round_id: string | null;
  queued_after_round_id?: string | null;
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
    `SELECT wager_id, user_id, wager_type, fixture_id, market_id, vfs_market_id, round_id,
            queued_after_round_id, selection_key,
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
    vfsMarketId: row.vfs_market_id ?? null,
    roundId: row.round_id,
    vfsRoundId: row.vfs_round_id ?? null,
    queuedAfterRoundId: row.queued_after_round_id ?? null,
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
  wagerType: 'FOOTBALL' | 'AVIATOR' | 'VFS' | 'ACCUMULATOR' | 'SPORTS_ACCUMULATOR'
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
    type: wagerType === 'FOOTBALL' || wagerType === 'SPORTS_ACCUMULATOR'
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

    const marketReference = await client.query<{ fixture_id: string }>(
      `SELECT fixture_id FROM football_markets WHERE market_id = $1`,
      [input.marketId]
    );
    const fixtureId = marketReference.rows[0]?.fixture_id;
    if (!fixtureId) throw new DomainError('That market is not available.', 409);
    const fixtureResult = await client.query<{ status: string }>(
      `SELECT status FROM visual_football_fixtures WHERE fixture_id = $1 FOR UPDATE`,
      [fixtureId]
    );
    const fixture = fixtureResult.rows[0];
    if (!fixture) throw new DomainError('That market is not available.', 409);
    const marketResult = await client.query<{
      market_id: string;
      fixture_id: string;
      selection_key: string;
      odds_x10000: string;
      market_status: string;
      odds_fresh: boolean;
    }>(
      `SELECT market_id, fixture_id, selection_key, odds_x10000,
              status AS market_status,
              updated_at >= NOW() - INTERVAL '15 minutes' AS odds_fresh
       FROM football_markets
       WHERE market_id = $1 AND fixture_id = $2
       FOR UPDATE`,
      [input.marketId, fixtureId]
    );
    const market = marketResult.rows[0];
    if (!market || !market.odds_fresh || market.market_status !== 'OPEN' ||
        !['SCHEDULED', 'LIVE'].includes(fixture.status)) {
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

export async function placeFootballAccumulator(
  pool: Pool,
  input: {
    userId: string;
    selections: Array<{ fixtureId: string; marketId: string }>;
    stake: string;
    idempotencyKey: string;
  }
): Promise<Record<string, string | null>> {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) {
    throw new DomainError('Stake is outside the allowed range.', 400);
  }
  if (input.selections.length < 2 || input.selections.length > 50 ||
      new Set(input.selections.map(({ fixtureId }) => fixtureId)).size !== input.selections.length ||
      new Set(input.selections.map(({ marketId }) => marketId)).size !== input.selections.length) {
    throw new DomainError('An accumulator needs 2 to 50 different events and selections.', 400);
  }
  const request = {
    type: 'SPORTS_ACCUMULATOR',
    selections: input.selections,
    stake: input.stake
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const fixtures = input.selections.map(({ fixtureId }) => fixtureId);
    const markets = input.selections.map(({ marketId }) => marketId);
    const marketResult = await client.query<{
      fixture_id: string;
      fixture_status: string;
      market_id: string;
      selection_key: string;
      odds_x10000: string;
      market_status: string;
      odds_fresh: boolean;
    }>(
      `SELECT f.fixture_id, f.status AS fixture_status,
              m.market_id, m.selection_key, m.odds_x10000,
              m.status AS market_status,
              m.updated_at >= NOW() - INTERVAL '15 minutes' AS odds_fresh
       FROM visual_football_fixtures f
       JOIN football_markets m ON m.fixture_id = f.fixture_id
       WHERE f.fixture_id = ANY($1::UUID[]) AND m.market_id = ANY($2::UUID[])
       ORDER BY f.fixture_id, m.market_id
       FOR UPDATE OF f, m`,
      [fixtures, markets]
    );
    const marketById = new Map(marketResult.rows.map((market) => [market.market_id, market]));
    if (marketById.size !== input.selections.length) {
      throw new DomainError('One or more sports selections could not be found.', 404);
    }

    let combinedOdds = MONEY_SCALE;
    const selectedMarkets = input.selections.map(({ fixtureId, marketId }) => {
      const market = marketById.get(marketId);
      if (!market || market.fixture_id !== fixtureId) {
        throw new DomainError('A sports selection does not match its event.', 400);
      }
      if (!market.odds_fresh || market.market_status !== 'OPEN' ||
          !['SCHEDULED', 'LIVE'].includes(market.fixture_status)) {
        throw new DomainError('One or more accumulator events have closed betting.', 409);
      }
      combinedOdds = combinedOdds * BigInt(market.odds_x10000) / MONEY_SCALE;
      if (combinedOdds > 100_000_000n) {
        throw new DomainError('Combined accumulator odds cannot exceed 10,000.0000.', 400);
      }
      return market;
    });

    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, selection_key, stake_units, promo_stake_units,
         withdrawable_stake_units, odds_x10000, idempotency_key, request_hash)
       VALUES ($1, 'SPORTS_ACCUMULATOR', 'SPORTS_ACCUMULATOR', $2, $3, $4, $5, $6, $7)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, vfs_round_id,
                 vfs_market_id, selection_key, stake_units, promo_stake_units,
                 withdrawable_stake_units, odds_x10000, auto_cashout_x10000,
                 settled_multiplier_x10000, status, payout_units, request_hash`,
      [
        input.userId,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        combinedOdds.toString(),
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Sports accumulator could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'SPORTS_ACCUMULATOR');
    for (const market of selectedMarkets) {
      await client.query(
        `INSERT INTO sports_accumulator_legs
          (wager_id, fixture_id, market_id, selection_key, odds_x10000)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          wager.wager_id,
          market.fixture_id,
          market.market_id,
          market.selection_key,
          market.odds_x10000
        ]
      );
    }
    return wagerResponse(wager);
  });
}

export async function placeVirtualFootballWager(
  pool: Pool,
  input: {
    userId: string;
    roundId: string;
    marketId: string;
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
    marketId: input.marketId,
    stake: input.stake
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const marketReference = await client.query<{ round_id: string }>(
      `SELECT round_id FROM vfs_markets WHERE vfs_market_id = $1`,
      [input.marketId]
    );
    if (marketReference.rows[0]?.round_id !== input.roundId) {
      throw new DomainError('Virtual football market not found.', 404);
    }
    const roundResult = await client.query<{
      status: string;
      betting_open: boolean;
      league_code: string;
    }>(
      `SELECT status, league_code, betting_closes_at > NOW() AS betting_open
       FROM vfs_rounds WHERE round_id = $1 FOR UPDATE`,
      [input.roundId]
    );
    const round = roundResult.rows[0];
    if (!round) throw new DomainError('Virtual football round not found.', 404);
    const marketResult = await client.query<{
      vfs_market_id: string;
      round_id: string;
      market_status: string;
      selection_key: string;
      odds_x10000: string;
    }>(
      `SELECT vfs_market_id, round_id, status AS market_status, selection_key, odds_x10000
       FROM vfs_markets
       WHERE vfs_market_id = $1 AND round_id = $2
       FOR UPDATE`,
      [input.marketId, input.roundId]
    );
    const market = marketResult.rows[0];
    if (!market) throw new DomainError('Virtual football market not found.', 404);
    if (market.market_status !== 'OPEN' || round.status !== 'BETTING' || !round.betting_open) {
      throw new DomainError('Betting is closed for this virtual football match.', 409);
    }
    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, vfs_round_id, vfs_market_id, selection_key, stake_units,
         promo_stake_units, withdrawable_stake_units, odds_x10000, idempotency_key, request_hash)
       VALUES ($1, 'VFS', $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, vfs_round_id,
                 vfs_market_id, selection_key, stake_units, promo_stake_units, withdrawable_stake_units,
                 odds_x10000, auto_cashout_x10000, settled_multiplier_x10000,
                 status, payout_units, request_hash`,
      [
        input.userId,
        market.round_id,
        market.vfs_market_id,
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
    if (!wager) throw new Error('Virtual football wager could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'VFS');
    if (INTERNATIONAL_VFS_CODES.has(round.league_code)) {
      const started = await client.query(
        `UPDATE vfs_rounds
         SET status = 'RUNNING', betting_closes_at = NOW(), started_at = NOW(),
             settles_at = NOW() + ($2 * INTERVAL '1 millisecond')
         WHERE round_id = $1 AND status = 'BETTING'
         RETURNING round_id`,
        [input.roundId, INTERNATIONAL_VFS_MATCH_DURATION_MS]
      );
      if (started.rowCount !== 1) {
        throw new DomainError('The international match could not start after your wager.', 409);
      }
    }
    return wagerResponse(wager);
  });
}

export async function placeVirtualFootballAccumulator(
  pool: Pool,
  input: {
    userId: string;
    selections: Array<{ roundId: string; marketId: string }>;
    stake: string;
    idempotencyKey: string;
  }
): Promise<Record<string, string | null>> {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) {
    throw new DomainError('Stake is outside the allowed range.', 400);
  }
  if (input.selections.length < 2 || input.selections.length > 50 ||
      new Set(input.selections.map(({ roundId }) => roundId)).size !== input.selections.length ||
      new Set(input.selections.map(({ marketId }) => marketId)).size !== input.selections.length) {
    throw new DomainError('An accumulator needs 2 to 50 different matches and selections.', 400);
  }
  const request = {
    type: 'VFS_ACCUMULATOR',
    selections: input.selections,
    stake: input.stake
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const rounds = input.selections.map(({ roundId }) => roundId);
    const markets = input.selections.map(({ marketId }) => marketId);
    const marketResult = await client.query<{
      round_id: string;
      league_code: string;
      betting_open: boolean;
      round_status: string;
      market_id: string;
      market_status: string;
      selection_key: string;
      odds_x10000: string;
    }>(
      `SELECT r.round_id, r.league_code, r.status AS round_status,
              r.betting_closes_at > NOW() AS betting_open,
              m.vfs_market_id AS market_id, m.status AS market_status,
              m.selection_key, m.odds_x10000
       FROM vfs_rounds r
       JOIN vfs_markets m ON m.round_id = r.round_id
       WHERE r.round_id = ANY($1::UUID[]) AND m.vfs_market_id = ANY($2::UUID[])
       ORDER BY r.round_id, m.vfs_market_id
       FOR UPDATE OF r, m`,
      [rounds, markets]
    );
    const marketById = new Map(marketResult.rows.map((market) => [market.market_id, market]));
    if (marketById.size !== input.selections.length) {
      throw new DomainError('One or more virtual football selections could not be found.', 404);
    }
    let combinedOdds = MONEY_SCALE;
    const selectedMarkets = input.selections.map(({ roundId, marketId }) => {
      const market = marketById.get(marketId);
      if (!market || market.round_id !== roundId) {
        throw new DomainError('A virtual football selection does not match its event.', 400);
      }
      if (market.round_status !== 'BETTING' || !market.betting_open ||
          market.market_status !== 'OPEN') {
        throw new DomainError('One or more accumulator events have closed betting.', 409);
      }
      combinedOdds = combinedOdds * BigInt(market.odds_x10000) / MONEY_SCALE;
      if (combinedOdds > 100_000_000n) {
        throw new DomainError('Combined accumulator odds cannot exceed 10,000.0000.', 400);
      }
      return market;
    });

    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, selection_key, stake_units, promo_stake_units,
         withdrawable_stake_units, odds_x10000, idempotency_key, request_hash)
       VALUES ($1, 'ACCUMULATOR', 'ACCUMULATOR', $2, $3, $4, $5, $6, $7)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, vfs_round_id,
                 vfs_market_id, selection_key, stake_units, promo_stake_units,
                 withdrawable_stake_units, odds_x10000, auto_cashout_x10000,
                 settled_multiplier_x10000, status, payout_units, request_hash`,
      [
        input.userId,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        combinedOdds.toString(),
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Virtual football accumulator could not be created.');
    await debitStake(client, user, stake, wager.wager_id, 'ACCUMULATOR');
    for (const market of selectedMarkets) {
      await client.query(
        `INSERT INTO vfs_accumulator_legs
          (wager_id, vfs_round_id, vfs_market_id, selection_key, odds_x10000)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          wager.wager_id,
          market.round_id,
          market.market_id,
          market.selection_key,
          market.odds_x10000
        ]
      );
    }
    for (const market of selectedMarkets) {
      if (!INTERNATIONAL_VFS_CODES.has(market.league_code)) continue;
      const started = await client.query(
        `UPDATE vfs_rounds
         SET status = 'RUNNING', betting_closes_at = NOW(), started_at = NOW(),
             settles_at = NOW() + ($2 * INTERVAL '1 millisecond')
         WHERE round_id = $1 AND status = 'BETTING'
         RETURNING round_id`,
        [market.round_id, INTERNATIONAL_VFS_MATCH_DURATION_MS]
      );
      if (started.rowCount !== 1) {
        throw new DomainError('An international accumulator match could not start after your wager.', 409);
      }
    }
    return wagerResponse(wager);
  });
}

export async function settleFootballFixture(
  pool: Pool,
  input: {
    fixtureId: string;
    homeGoals: number;
    awayGoals: number;
    adminUid: string;
    idempotencyKey: string;
  }
): Promise<{ fixtureId: string; status: string; settledWagers: number }> {
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const resultSelection = input.homeGoals > input.awayGoals
    ? 'HOME'
    : input.homeGoals < input.awayGoals ? 'AWAY' : 'DRAW';
  const requestHash = hashRequest({
    fixtureId: input.fixtureId,
    homeGoals: input.homeGoals,
    awayGoals: input.awayGoals
  });

  return inTransaction(pool, async (client) => {
    const fixtureResult = await client.query<{
      fixture_id: string;
      status: string;
      result_selection: string | null;
      home_score: number | null;
      away_score: number | null;
      settlement_idempotency_key: string | null;
      settlement_request_hash: string | null;
    }>(
      `SELECT fixture_id, status, result_selection, home_score, away_score,
              settlement_idempotency_key, settlement_request_hash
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
       SET status = 'SETTLED', home_score = $2, away_score = $3,
           result_selection = $4, settled_by = $5, settlement_idempotency_key = $6,
           settlement_request_hash = $7, updated_at = NOW()
       WHERE fixture_id = $1`,
      [
        input.fixtureId,
        input.homeGoals,
        input.awayGoals,
        resultSelection,
        input.adminUid,
        idempotencyKey,
        requestHash
      ]
    );
    await client.query(`UPDATE football_markets SET status = 'SETTLED' WHERE fixture_id = $1`, [input.fixtureId]);

    const wagersResult = await client.query<WagerRow & {
      market_key: string;
      line_x10000: string | null;
      team_key: string | null;
    }>(
      `SELECT w.wager_id, w.user_id, w.wager_type, w.fixture_id, w.market_id, w.vfs_market_id,
              w.round_id, w.vfs_round_id, w.selection_key, w.stake_units,
              w.promo_stake_units, w.withdrawable_stake_units, w.odds_x10000,
              w.auto_cashout_x10000, w.settled_multiplier_x10000, w.status,
              w.payout_units, w.request_hash, m.market_key, m.line_x10000, m.team_key
       FROM wagers w
       JOIN football_markets m ON m.market_id = w.market_id
       WHERE w.fixture_id = $1 AND w.wager_type = 'FOOTBALL' AND w.status = 'OPEN'
       ORDER BY w.user_id, w.placed_at, w.wager_id
       FOR UPDATE OF w`,
      [input.fixtureId]
    );

    for (const wager of wagersResult.rows) {
      const outcome = resolveMarketOutcome(
        wager.market_key,
        wager.selection_key ?? '',
        wager.line_x10000 === null ? null : BigInt(wager.line_x10000),
        wager.team_key,
        input.homeGoals,
        input.awayGoals
      );
      let promoCredit = 0n;
      let withdrawableCredit = 0n;
      let payout = 0n;
      if (outcome === 'WON') {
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
      } else if (outcome === 'PUSHED') {
        payout = BigInt(wager.stake_units);
        promoCredit = BigInt(wager.promo_stake_units);
        withdrawableCredit = BigInt(wager.withdrawable_stake_units);
        await client.query(
          `UPDATE users SET promo_balance = promo_balance + $2,
               withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
           WHERE firebase_uid = $1`,
          [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
        );
      }
      await client.query(
        `UPDATE wagers SET status = $2, payout_units = $3, settled_at = NOW() WHERE wager_id = $1`,
        [wager.wager_id, outcome, payout.toString()]
      );
      await insertLedger(client, {
        userId: wager.user_id,
        wagerId: wager.wager_id,
        type: outcome === 'WON' ? 'FOOTBALL_WIN'
          : outcome === 'PUSHED' ? 'FOOTBALL_PUSH' : 'FOOTBALL_LOSS',
        promoDelta: promoCredit,
        withdrawableDelta: withdrawableCredit,
        idempotencyKey: `football:settlement:${wager.wager_id}`
      });
    }

    const accumulatorLegs = await client.query<WagerRow & {
      leg_id: string;
      leg_status: string;
      leg_odds_x10000: string;
      market_key: string;
      line_x10000: string | null;
      team_key: string | null;
    }>(
      `SELECT w.wager_id, w.user_id, w.stake_units, w.promo_stake_units,
              w.withdrawable_stake_units, a.leg_id, a.status AS leg_status,
              a.selection_key, a.odds_x10000 AS leg_odds_x10000,
              m.market_key, m.line_x10000, m.team_key
       FROM sports_accumulator_legs a
       JOIN wagers w ON w.wager_id = a.wager_id
       JOIN football_markets m ON m.market_id = a.market_id
       WHERE a.fixture_id = $1 AND a.status = 'OPEN'
         AND w.wager_type = 'SPORTS_ACCUMULATOR' AND w.status = 'OPEN'
       ORDER BY w.wager_id, a.leg_id
       FOR UPDATE OF w, a`,
      [input.fixtureId]
    );
    const accumulatorIds = new Set<string>();
    for (const leg of accumulatorLegs.rows) {
      accumulatorIds.add(leg.wager_id);
      const outcome = resolveMarketOutcome(
        leg.market_key,
        leg.selection_key ?? '',
        leg.line_x10000 === null ? null : BigInt(leg.line_x10000),
        leg.team_key,
        input.homeGoals,
        input.awayGoals
      );
      await client.query(
        `UPDATE sports_accumulator_legs SET status = $2, settled_at = NOW()
         WHERE leg_id = $1`,
        [leg.leg_id, outcome]
      );

      if (outcome === 'LOST') {
        await client.query(
          `UPDATE wagers SET status = 'LOST', payout_units = 0, settled_at = NOW()
           WHERE wager_id = $1 AND status = 'OPEN'`,
          [leg.wager_id]
        );
        await insertLedger(client, {
          userId: leg.user_id,
          wagerId: leg.wager_id,
          type: 'FOOTBALL_LOSS',
          promoDelta: 0n,
          withdrawableDelta: 0n,
          idempotencyKey: `football:accumulator:settlement:${leg.wager_id}`
        });
        continue;
      }

      const stateResult = await client.query<{
        pending_legs: number;
        winning_legs: number;
      }>(
        `SELECT COUNT(*) FILTER (WHERE status = 'OPEN')::INTEGER AS pending_legs,
                COUNT(*) FILTER (WHERE status = 'WON')::INTEGER AS winning_legs
         FROM sports_accumulator_legs WHERE wager_id = $1`,
        [leg.wager_id]
      );
      const state = stateResult.rows[0];
      if (!state || state.pending_legs > 0) continue;

      const winningLegs = await client.query<{ odds_x10000: string }>(
        `SELECT odds_x10000 FROM sports_accumulator_legs
         WHERE wager_id = $1 AND status = 'WON'`,
        [leg.wager_id]
      );
      let finalOdds = MONEY_SCALE;
      for (const winningLeg of winningLegs.rows) {
        finalOdds = finalOdds * BigInt(winningLeg.odds_x10000) / MONEY_SCALE;
      }
      const stake = BigInt(leg.stake_units);
      const payout = state.winning_legs === 0 ? stake : calculatePayout(stake, finalOdds);
      const promoCredit = BigInt(leg.promo_stake_units);
      const withdrawableCredit = BigInt(leg.withdrawable_stake_units) + payout - stake;
      await client.query(
        `UPDATE users SET promo_balance = promo_balance + $2,
             withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
         WHERE firebase_uid = $1`,
        [leg.user_id, promoCredit.toString(), withdrawableCredit.toString()]
      );
      const wagerOutcome = state.winning_legs === 0 ? 'PUSHED' : 'WON';
      await client.query(
        `UPDATE wagers SET status = $2, payout_units = $3, settled_at = NOW()
         WHERE wager_id = $1 AND status = 'OPEN'`,
        [leg.wager_id, wagerOutcome, payout.toString()]
      );
      await insertLedger(client, {
        userId: leg.user_id,
        wagerId: leg.wager_id,
        type: wagerOutcome === 'WON' ? 'FOOTBALL_WIN' : 'FOOTBALL_PUSH',
        promoDelta: promoCredit,
        withdrawableDelta: withdrawableCredit,
        idempotencyKey: `football:accumulator:settlement:${leg.wager_id}`
      });
    }

    return {
      fixtureId: fixture.fixture_id,
      status: 'SETTLED',
      settledWagers: (wagersResult.rowCount ?? wagersResult.rows.length) + accumulatorIds.size
    };
  });
}

function resolveMarketOutcome(
  marketKey: string,
  selectionKey: string,
  lineX10000: bigint | null,
  teamKey: string | null,
  homeGoals: number,
  awayGoals: number,
  firstGoalSelection: 'HOME' | 'AWAY' | 'NONE' | null = null
): 'WON' | 'LOST' | 'PUSHED' {
  const result = homeGoals > awayGoals ? 'HOME' : homeGoals < awayGoals ? 'AWAY' : 'DRAW';
  let selected = false;
  if (marketKey === 'MATCH_RESULT') selected = selectionKey === result;
  else if (marketKey === 'DOUBLE_CHANCE') {
    selected = ({
      HOME_DRAW: result === 'HOME' || result === 'DRAW',
      HOME_AWAY: result === 'HOME' || result === 'AWAY',
      DRAW_AWAY: result === 'DRAW' || result === 'AWAY'
    } as Record<string, boolean>)[selectionKey] ?? false;
  } else if (marketKey === 'DRAW_NO_BET') {
    if (result === 'DRAW') return 'PUSHED';
    selected = selectionKey === result;
  } else if (marketKey === 'BOTH_TEAMS_SCORE') {
    selected = (homeGoals > 0 && awayGoals > 0) === (selectionKey === 'YES');
  } else if (marketKey === 'NEXT_GOAL') {
    if (!firstGoalSelection) throw new Error('Next-goal market is missing its settled first-goal result.');
    selected = selectionKey === firstGoalSelection;
  } else if (marketKey === 'CORRECT_SCORE') {
    const actualScore = homeGoals > 4 || awayGoals > 4
      ? 'OTHER'
      : `${homeGoals}_${awayGoals}`;
    selected = selectionKey === actualScore;
  } else if (marketKey === 'TOTALS' || marketKey === 'TEAM_TOTALS') {
    if (lineX10000 === null) throw new Error(`${marketKey} market is missing its line.`);
    const goals = marketKey === 'TEAM_TOTALS'
      ? teamKey === 'HOME' ? homeGoals : teamKey === 'AWAY' ? awayGoals : null
      : homeGoals + awayGoals;
    if (goals === null) throw new Error('Team totals market is missing its team.');
    const total = BigInt(goals) * MONEY_SCALE;
    if (total === lineX10000) return 'PUSHED';
    selected = selectionKey === 'OVER' ? total > lineX10000 : total < lineX10000;
  } else if (marketKey === 'SPREADS') {
    if (lineX10000 === null || (teamKey !== 'HOME' && teamKey !== 'AWAY')) {
      throw new Error('Spread market is missing its handicap or team.');
    }
    const selectedScore = BigInt(teamKey === 'HOME' ? homeGoals : awayGoals) * MONEY_SCALE;
    const opponentScore = BigInt(teamKey === 'HOME' ? awayGoals : homeGoals) * MONEY_SCALE;
    const margin = selectedScore + lineX10000 - opponentScore;
    if (margin === 0n) return 'PUSHED';
    selected = margin > 0n;
  } else {
    throw new Error(`Unsupported settled market: ${marketKey}.`);
  }
  return selected ? 'WON' : 'LOST';
}

export async function cashoutFootballWager(
  pool: Pool,
  input: { userId: string; wagerId: string }
): Promise<{ wager: Record<string, string | null>; payout: string }> {
  return inTransaction(pool, async (client) => {
    const ids = await client.query<{ fixture_id: string; market_id: string }>(
      `SELECT fixture_id, market_id FROM wagers
       WHERE wager_id = $1 AND user_id = $2 AND wager_type = 'FOOTBALL'`,
      [input.wagerId, input.userId]
    );
    const wagerIds = ids.rows[0];
    if (!wagerIds) throw new DomainError('Sports wager not found.', 404);
    const fixtureResult = await client.query<{ status: string }>(
      `SELECT status FROM visual_football_fixtures WHERE fixture_id = $1 FOR UPDATE`,
      [wagerIds.fixture_id]
    );
    const fixture = fixtureResult.rows[0];
    if (!fixture) throw new DomainError('Sports fixture not found.', 404);
    const marketResult = await client.query<{
      odds_x10000: string;
      status: string;
      odds_fresh: boolean;
    }>(
      `SELECT odds_x10000, status,
              updated_at >= NOW() - INTERVAL '2 minutes' AS odds_fresh
       FROM football_markets
       WHERE market_id = $1 AND fixture_id = $2
       FOR UPDATE`,
      [wagerIds.market_id, wagerIds.fixture_id]
    );
    const market = marketResult.rows[0];
    if (!market) throw new DomainError('Sports market not found.', 404);
    const result = await client.query<WagerRow>(
      `SELECT wager_id, user_id, wager_type, fixture_id, market_id, vfs_market_id,
              round_id, vfs_round_id, selection_key, stake_units,
              promo_stake_units, withdrawable_stake_units, odds_x10000,
              auto_cashout_x10000, settled_multiplier_x10000, status,
              payout_units, request_hash
       FROM wagers
       WHERE wager_id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.wagerId, input.userId]
    );
    const wager = result.rows[0];
    if (!wager) throw new DomainError('Sports wager not found.', 404);
    if (wager.wager_type !== 'FOOTBALL' || wager.status !== 'OPEN' ||
        wager.market_id !== wagerIds.market_id || wager.fixture_id !== wagerIds.fixture_id ||
        market.status !== 'OPEN' || fixture.status !== 'LIVE' || !market.odds_fresh) {
      throw new DomainError('Live cash-out is not available for this wager.', 409);
    }

    const stake = BigInt(wager.stake_units);
    const initialOdds = BigInt(wager.odds_x10000 ?? '0');
    const currentOdds = BigInt(market.odds_x10000);
    if (initialOdds < MONEY_SCALE || currentOdds < MONEY_SCALE) {
      throw new Error('Stored football odds are invalid for cash-out.');
    }
    const payout = (stake * initialOdds / currentOdds) * 98n / 100n;
    if (payout <= 0n) {
      throw new DomainError('The current cash-out value is below the minimum payable unit.', 409);
    }
    const promoStake = BigInt(wager.promo_stake_units);
    const withdrawableStake = BigInt(wager.withdrawable_stake_units);
    const promoCredit = payout > stake
      ? promoStake
      : (payout * promoStake) / stake;
    const withdrawableCredit = payout - promoCredit;
    await client.query(
      `UPDATE users SET promo_balance = promo_balance + $2,
           withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
       WHERE firebase_uid = $1`,
      [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
    );
    const updated = await client.query<WagerRow>(
      `UPDATE wagers SET status = 'CASHED_OUT', payout_units = $2, settled_at = NOW()
       WHERE wager_id = $1
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, vfs_market_id,
                 round_id, vfs_round_id, selection_key, stake_units, promo_stake_units,
                 withdrawable_stake_units, odds_x10000, auto_cashout_x10000,
                 settled_multiplier_x10000, status, payout_units, request_hash`,
      [wager.wager_id, payout.toString()]
    );
    const settled = updated.rows[0];
    if (!settled) throw new Error('Sports cash-out was not recorded.');
    await insertLedger(client, {
      userId: wager.user_id,
      wagerId: wager.wager_id,
      type: 'FOOTBALL_CASHOUT',
      promoDelta: promoCredit,
      withdrawableDelta: withdrawableCredit,
      idempotencyKey: `football:cashout:${wager.wager_id}`
    });
    return { wager: wagerResponse(settled), payout: formatUnits(payout) };
  });
}

export async function settleVirtualFootballWagers(
  client: PoolClient,
  roundId: string,
  homeGoals: number,
  awayGoals: number,
  firstGoalSelection: 'HOME' | 'AWAY' | 'NONE' = 'NONE'
): Promise<number> {
  const wagersResult = await client.query<WagerRow & {
    market_key: string;
    line_x10000: string | null;
    team_key: string | null;
  }>(
    `SELECT w.wager_id, w.user_id, w.wager_type, w.fixture_id, w.market_id, w.round_id, w.vfs_round_id,
            w.vfs_market_id,
            w.selection_key, w.stake_units, w.promo_stake_units, w.withdrawable_stake_units,
            w.odds_x10000, w.auto_cashout_x10000, w.status, w.payout_units, w.request_hash,
            m.market_key, m.line_x10000, m.team_key
     FROM wagers w
     JOIN vfs_markets m ON m.vfs_market_id = w.vfs_market_id
     WHERE w.vfs_round_id = $1 AND w.wager_type = 'VFS' AND w.status = 'OPEN'
     ORDER BY w.user_id, w.placed_at, w.wager_id
     FOR UPDATE OF w`
    ,
    [roundId]
  );

  for (const wager of wagersResult.rows) {
    const outcome = resolveMarketOutcome(
      wager.market_key,
      wager.selection_key ?? '',
      wager.line_x10000 === null ? null : BigInt(wager.line_x10000),
      wager.team_key,
      homeGoals,
      awayGoals,
      firstGoalSelection
    );
    let promoCredit = 0n;
    let withdrawableCredit = 0n;
    let payout = 0n;
    if (outcome === 'WON') {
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
    } else if (outcome === 'PUSHED') {
      payout = BigInt(wager.stake_units);
      promoCredit = BigInt(wager.promo_stake_units);
      withdrawableCredit = BigInt(wager.withdrawable_stake_units);
      await client.query(
        `UPDATE users SET promo_balance = promo_balance + $2,
             withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
         WHERE firebase_uid = $1`,
        [wager.user_id, promoCredit.toString(), withdrawableCredit.toString()]
      );
    }
    await client.query(
      `UPDATE wagers SET status = $2, payout_units = $3, settled_at = NOW() WHERE wager_id = $1`,
      [wager.wager_id, outcome, payout.toString()]
    );
    await insertLedger(client, {
      userId: wager.user_id,
      wagerId: wager.wager_id,
      type: outcome === 'WON' ? 'VFS_WIN' : outcome === 'PUSHED' ? 'VFS_PUSH' : 'VFS_LOSS',
      promoDelta: promoCredit,
      withdrawableDelta: withdrawableCredit,
      idempotencyKey: `vfs:settlement:${wager.wager_id}`
    });
  }

  const accumulatorLegs = await client.query<WagerRow & {
    leg_id: string;
    leg_status: string;
    market_key: string;
    line_x10000: string | null;
    team_key: string | null;
    leg_odds_x10000: string;
  }>(
    `SELECT w.wager_id, w.user_id, w.stake_units, w.promo_stake_units,
            w.withdrawable_stake_units, a.leg_id, a.status AS leg_status,
            a.selection_key, a.odds_x10000 AS leg_odds_x10000,
            m.market_key, m.line_x10000, m.team_key
     FROM vfs_accumulator_legs a
     JOIN wagers w ON w.wager_id = a.wager_id
     JOIN vfs_markets m ON m.vfs_market_id = a.vfs_market_id
     WHERE a.vfs_round_id = $1 AND a.status = 'OPEN'
       AND w.wager_type = 'ACCUMULATOR' AND w.status = 'OPEN'
     ORDER BY w.wager_id, a.leg_id
     FOR UPDATE OF w, a`,
    [roundId]
  );
  const accumulatorIds = new Set<string>();
  for (const leg of accumulatorLegs.rows) {
    accumulatorIds.add(leg.wager_id);
    const outcome = resolveMarketOutcome(
      leg.market_key,
      leg.selection_key ?? '',
      leg.line_x10000 === null ? null : BigInt(leg.line_x10000),
      leg.team_key,
      homeGoals,
      awayGoals,
      firstGoalSelection
    );
    await client.query(
      `UPDATE vfs_accumulator_legs SET status = $2, settled_at = NOW()
       WHERE leg_id = $1`,
      [leg.leg_id, outcome]
    );

    if (outcome === 'LOST') {
      await client.query(
        `UPDATE wagers SET status = 'LOST', payout_units = 0, settled_at = NOW()
         WHERE wager_id = $1 AND status = 'OPEN'`,
        [leg.wager_id]
      );
      await insertLedger(client, {
        userId: leg.user_id,
        wagerId: leg.wager_id,
        type: 'VFS_LOSS',
        promoDelta: 0n,
        withdrawableDelta: 0n,
        idempotencyKey: `vfs:accumulator:settlement:${leg.wager_id}`
      });
      continue;
    }

    const stateResult = await client.query<{
      pending_legs: number;
      winning_legs: number;
    }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'OPEN')::INTEGER AS pending_legs,
              COUNT(*) FILTER (WHERE status = 'WON')::INTEGER AS winning_legs
       FROM vfs_accumulator_legs WHERE wager_id = $1`,
      [leg.wager_id]
    );
    const state = stateResult.rows[0];
    if (!state || state.pending_legs > 0) continue;

    const winningLegs = await client.query<{ odds_x10000: string }>(
      `SELECT odds_x10000 FROM vfs_accumulator_legs
       WHERE wager_id = $1 AND status = 'WON'`,
      [leg.wager_id]
    );
    let finalOdds = MONEY_SCALE;
    for (const winningLeg of winningLegs.rows) {
      finalOdds = finalOdds * BigInt(winningLeg.odds_x10000) / MONEY_SCALE;
    }
    const stake = BigInt(leg.stake_units);
    const payout = state.winning_legs === 0 ? stake : calculatePayout(stake, finalOdds);
    const promoCredit = BigInt(leg.promo_stake_units);
    const withdrawableCredit = BigInt(leg.withdrawable_stake_units) + payout - stake;
    await client.query(
      `UPDATE users SET promo_balance = promo_balance + $2,
           withdrawable_balance = withdrawable_balance + $3, updated_at = NOW()
       WHERE firebase_uid = $1`,
      [leg.user_id, promoCredit.toString(), withdrawableCredit.toString()]
    );
    await client.query(
      `UPDATE wagers SET status = 'WON', payout_units = $2, settled_at = NOW()
       WHERE wager_id = $1 AND status = 'OPEN'`,
      [leg.wager_id, payout.toString()]
    );
    await insertLedger(client, {
      userId: leg.user_id,
      wagerId: leg.wager_id,
      type: 'VFS_WIN',
      promoDelta: promoCredit,
      withdrawableDelta: withdrawableCredit,
      idempotencyKey: `vfs:accumulator:settlement:${leg.wager_id}`
    });
  }

  return (wagersResult.rowCount ?? wagersResult.rows.length) + accumulatorIds.size;
}

export async function placeAviatorWager(
  pool: Pool,
  input: {
    userId: string;
    roundId: string;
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
  const request = {
    type: 'AVIATOR',
    roundId: input.roundId,
    stake: input.stake,
    autoCashout: input.autoCashout ?? null
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (prior) return wagerResponse(prior);

    const roundResult = await client.query<AviatorRoundRow>(
      `SELECT round_id, status, server_seed, seed_reveal, crash_multiplier_x10000,
              current_multiplier_x10000, betting_closes_at, started_at
       FROM aviator_rounds
       WHERE round_id = $1 AND status IN ('BETTING', 'RUNNING')
       FOR UPDATE`,
      [input.roundId]
    );
    const round = roundResult.rows[0];
    if (!round) {
      throw new DomainError('The selected flight is no longer active.', 409);
    }
    if (round.status === 'BETTING' && round.betting_closes_at.getTime() <= Date.now()) {
      throw new DomainError('Betting is closed for the current flight.', 409);
    }
    const queued = round.status === 'RUNNING';

    const user = await lockUser(client, input.userId);
    const rechecked = await findExistingWager(client, input.userId, idempotencyKey, requestHash);
    if (rechecked) return wagerResponse(rechecked);
    const split = splitStake(stake, user);
    const wagerResult = await client.query<WagerRow>(
      `INSERT INTO wagers
        (user_id, wager_type, round_id, queued_after_round_id, stake_units,
         promo_stake_units, withdrawable_stake_units, auto_cashout_x10000,
         status, idempotency_key, request_hash)
       VALUES ($1, 'AVIATOR', $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING wager_id, user_id, wager_type, fixture_id, market_id, round_id, selection_key,
                 queued_after_round_id, stake_units, promo_stake_units, withdrawable_stake_units, odds_x10000,
                 auto_cashout_x10000, settled_multiplier_x10000, status, payout_units, request_hash`,
      [
        input.userId,
        queued ? null : round.round_id,
        queued ? round.round_id : null,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        autoCashout?.toString() ?? null,
        queued ? 'QUEUED' : 'OPEN',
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

export const casinoGameCodes = ['SPIN_MATCH', 'DOUBLE_SPIN', 'JET'] as const;
export type CasinoGameCode = typeof casinoGameCodes[number];

export interface CasinoRoundCommitment {
  gameCode: CasinoGameCode;
  roundId: string;
  seedHash: string;
}

interface CasinoGameRoundRow extends QueryResultRow {
  round_id: string;
  game_code: CasinoGameCode;
  server_seed: string;
  seed_hash: string;
}

interface CasinoGameWagerRow extends QueryResultRow {
  wager_id: string;
  round_id: string;
  game_code: CasinoGameCode;
  selection_key: string;
  stake_units: string;
  payout_multiplier_x10000: string;
  payout_units: string;
  status: 'WON' | 'LOST';
  outcome_json: Record<string, string | number | boolean>;
  server_seed_hash: string;
  server_seed_reveal: string;
  randomness_hash: string;
  request_hash: string;
}

export interface CasinoGameOutcome {
  outcomeKey: string;
  won: boolean;
  payoutMultiplierX10000: bigint;
  details: Record<string, string | number | boolean>;
}

const casinoSymbols = ['SUN', 'MOON', 'STAR', 'ORBIT'] as const;

export function evaluateCasinoGame(
  gameCode: CasinoGameCode,
  selectionKey: string,
  randomness: Buffer,
  targetMultiplierX10000: bigint | null = null
): CasinoGameOutcome {
  if (randomness.length < 8) throw new Error('Casino randomness must contain at least 8 bytes.');

  if (gameCode === 'SPIN_MATCH') {
    if (!['RED', 'BLACK'].includes(selectionKey) || targetMultiplierX10000 !== null) {
      throw new DomainError('Choose RED or BLACK for Spin Match.', 400);
    }
    const sector = randomness.readUInt32BE(0) % 16;
    const color = sector % 2 === 0 ? 'RED' : 'BLACK';
    const won = selectionKey === color;
    return {
      outcomeKey: color,
      won,
      payoutMultiplierX10000: won ? 19_000n : 0n,
      details: { sector: sector + 1, color }
    };
  }

  if (gameCode === 'DOUBLE_SPIN') {
    if (!['MATCH', 'NO_MATCH'].includes(selectionKey) || targetMultiplierX10000 !== null) {
      throw new DomainError('Choose MATCH or NO MATCH for Double Spin.', 400);
    }
    const first = casinoSymbols[randomness.readUInt32BE(0) % casinoSymbols.length]!;
    const second = casinoSymbols[randomness.readUInt32BE(4) % casinoSymbols.length]!;
    const matched = first === second;
    const won = selectionKey === (matched ? 'MATCH' : 'NO_MATCH');
    return {
      outcomeKey: `${first}:${second}`,
      won,
      payoutMultiplierX10000: won
        ? selectionKey === 'MATCH' ? 38_000n : 12_666n
        : 0n,
      details: { first, second, matched }
    };
  }

  if (selectionKey !== 'TARGET' || targetMultiplierX10000 === null ||
      targetMultiplierX10000 < 10_100n || targetMultiplierX10000 > 10_000_000n) {
    throw new DomainError('Choose a Jet target from 1.01x to 1,000.00x.', 400);
  }
  const roll = randomness.readUInt32BE(0) % 10_000;
  const crashMultiplierX10000 = roll < 100
    ? 10_000n
    : 100_000_000n / BigInt(10_000 - roll);
  const cappedCrashMultiplier = crashMultiplierX10000 > 10_000_000n
    ? 10_000_000n
    : crashMultiplierX10000;
  const won = cappedCrashMultiplier >= targetMultiplierX10000;
  return {
    outcomeKey: formatUnits(cappedCrashMultiplier),
    won,
    payoutMultiplierX10000: won ? targetMultiplierX10000 : 0n,
    details: {
      crashMultiplier: formatUnits(cappedCrashMultiplier),
      targetMultiplier: formatUnits(targetMultiplierX10000)
    }
  };
}

export async function ensureCasinoGameRounds(
  pool: Pool,
  userId: string
): Promise<CasinoRoundCommitment[]> {
  return inTransaction(pool, async (client) => {
    for (const gameCode of casinoGameCodes) {
      const serverSeed = randomBytes(32).toString('hex');
      const seedHash = createHash('sha256').update(serverSeed).digest('hex');
      await client.query(
        `INSERT INTO casino_game_rounds (user_id, game_code, server_seed, seed_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, game_code) WHERE status = 'OPEN' DO NOTHING`,
        [userId, gameCode, serverSeed, seedHash]
      );
    }
    const rounds = await client.query<CasinoGameRoundRow>(
      `SELECT round_id, game_code, seed_hash
       FROM casino_game_rounds
       WHERE user_id = $1 AND status = 'OPEN'
       ORDER BY game_code`,
      [userId]
    );
    return rounds.rows.map((round) => ({
      gameCode: round.game_code,
      roundId: round.round_id,
      seedHash: round.seed_hash
    }));
  });
}

function casinoGameWagerResponse(row: CasinoGameWagerRow, idempotencyKey: string) {
  return {
    wagerId: row.wager_id,
    roundId: row.round_id,
    gameCode: row.game_code,
    selection: row.selection_key,
    stake: formatUnits(row.stake_units),
    payout: formatUnits(row.payout_units),
    status: row.status,
    payoutMultiplier: formatUnits(row.payout_multiplier_x10000),
    outcome: row.outcome_json,
    serverSeedHash: row.server_seed_hash,
    serverSeed: row.server_seed_reveal,
    randomnessHash: row.randomness_hash,
    requestHash: row.request_hash,
    idempotencyKey
  };
}

async function findExistingCasinoGameWager(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
  requestHash: string
): Promise<CasinoGameWagerRow | null> {
  const result = await client.query<CasinoGameWagerRow>(
    `SELECT wager_id, round_id, game_code, selection_key, stake_units,
            payout_multiplier_x10000, payout_units, status, outcome_json,
            server_seed_hash, server_seed_reveal, randomness_hash, request_hash
     FROM casino_game_wagers
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey]
  );
  const row = result.rows[0];
  if (row && row.request_hash !== requestHash) {
    throw new DomainError('This idempotency key was already used for a different request.', 409);
  }
  return row ?? null;
}

export async function placeCasinoGameWager(
  pool: Pool,
  input: {
    userId: string;
    gameCode: CasinoGameCode;
    roundId: string;
    selectionKey: string;
    stake: string;
    targetMultiplier?: string;
    idempotencyKey: string;
  }
) {
  const stake = parseUnits(input.stake);
  if (stake <= 0n || stake > MAX_STAKE_UNITS) {
    throw new DomainError('Stake is outside the allowed range.', 400);
  }
  const targetMultiplier = input.targetMultiplier === undefined
    ? null
    : parseUnits(input.targetMultiplier);
  const request = {
    gameCode: input.gameCode,
    roundId: input.roundId,
    selectionKey: input.selectionKey,
    stake: input.stake,
    targetMultiplier: input.targetMultiplier ?? null
  };
  const requestHash = hashRequest(request);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return inTransaction(pool, async (client) => {
    const prior = await findExistingCasinoGameWager(
      client,
      input.userId,
      idempotencyKey,
      requestHash
    );
    if (prior) {
      return casinoGameWagerResponse(prior, idempotencyKey);
    }

    const roundResult = await client.query<CasinoGameRoundRow>(
      `SELECT round_id, game_code, server_seed, seed_hash
       FROM casino_game_rounds
       WHERE round_id = $1 AND user_id = $2 AND game_code = $3 AND status = 'OPEN'
       FOR UPDATE`,
      [input.roundId, input.userId, input.gameCode]
    );
    const round = roundResult.rows[0];
    if (!round) {
      const completed = await findExistingCasinoGameWager(
        client,
        input.userId,
        idempotencyKey,
        requestHash
      );
      if (completed) return casinoGameWagerResponse(completed, idempotencyKey);
      throw new DomainError('This committed game round is no longer available.', 409);
    }
    if (createHash('sha256').update(round.server_seed).digest('hex') !== round.seed_hash) {
      throw new Error('Casino round seed does not match its published commitment.');
    }

    const user = await lockUser(client, input.userId);
    const raced = await findExistingCasinoGameWager(
      client,
      input.userId,
      idempotencyKey,
      requestHash
    );
    if (raced) {
      return casinoGameWagerResponse(raced, idempotencyKey);
    }

    const randomness = createHmac('sha256', Buffer.from(round.server_seed, 'hex'))
      .update(`${round.round_id}:${idempotencyKey}:${requestHash}`)
      .digest();
    const outcome = evaluateCasinoGame(
      input.gameCode,
      input.selectionKey,
      randomness,
      targetMultiplier
    );
    const split = splitStake(stake, user);
    const payout = outcome.won
      ? calculatePayout(stake, outcome.payoutMultiplierX10000)
      : 0n;
    const wagerResult = await client.query<CasinoGameWagerRow>(
      `INSERT INTO casino_game_wagers
        (round_id, user_id, game_code, selection_key, stake_units,
         promo_stake_units, withdrawable_stake_units, payout_multiplier_x10000,
         payout_units, status, outcome_json, server_seed_hash, server_seed_reveal,
         randomness_hash, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::JSONB, $12, $13, $14, $15, $16)
       RETURNING wager_id, round_id, game_code, selection_key, stake_units,
                 payout_multiplier_x10000, payout_units, status, outcome_json,
                 server_seed_hash, server_seed_reveal, randomness_hash, request_hash`,
      [
        round.round_id,
        input.userId,
        input.gameCode,
        input.selectionKey,
        stake.toString(),
        split.promo.toString(),
        split.withdrawable.toString(),
        outcome.payoutMultiplierX10000.toString(),
        payout.toString(),
        outcome.won ? 'WON' : 'LOST',
        JSON.stringify({ key: outcome.outcomeKey, ...outcome.details }),
        round.seed_hash,
        round.server_seed,
        randomness.toString('hex'),
        idempotencyKey,
        requestHash
      ]
    );
    const wager = wagerResult.rows[0];
    if (!wager) throw new Error('Casino wager could not be created.');

    await client.query(
      `UPDATE users
       SET promo_balance = promo_balance - $2,
           withdrawable_balance = withdrawable_balance - $3,
           updated_at = NOW()
       WHERE firebase_uid = $1`,
      [user.firebase_uid, split.promo.toString(), split.withdrawable.toString()]
    );
    await client.query(
      `INSERT INTO ledger_entries
        (user_id, casino_wager_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
       VALUES ($1, $2, 'CASINO_STAKE', $3, $4, $5)`,
      [
        input.userId,
        wager.wager_id,
        (-split.promo).toString(),
        (-split.withdrawable).toString(),
        `casino:stake:${wager.wager_id}`
      ]
    );

    let promoCredit = 0n;
    let withdrawableCredit = 0n;
    if (outcome.won) {
      promoCredit = split.promo;
      withdrawableCredit = split.withdrawable + payout - stake;
      await client.query(
        `UPDATE users
         SET promo_balance = promo_balance + $2,
             withdrawable_balance = withdrawable_balance + $3,
             updated_at = NOW()
         WHERE firebase_uid = $1`,
        [input.userId, promoCredit.toString(), withdrawableCredit.toString()]
      );
    }
    await client.query(
      `INSERT INTO ledger_entries
        (user_id, casino_wager_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.userId,
        wager.wager_id,
        outcome.won ? 'CASINO_WIN' : 'CASINO_LOSS',
        promoCredit.toString(),
        withdrawableCredit.toString(),
        `casino:settlement:${wager.wager_id}`
      ]
    );
    await client.query(
      `UPDATE casino_game_rounds SET status = 'SETTLED', settled_at = NOW()
       WHERE round_id = $1`,
      [round.round_id]
    );
    return casinoGameWagerResponse(wager, idempotencyKey);
  });
}
