import crypto from 'node:crypto';
import { Pool } from '@neondatabase/serverless';
import { getDatabase } from '@netlify/database';

let pool;

function getPool() {
  if (pool) return pool;
  try {
    const db = getDatabase();
    if (db?.pool) {
      pool = db.pool;
      return pool;
    }
  } catch {
    // Fall back to an explicit PostgreSQL connection string.
  }
  const connectionString =
    process.env.DATABASE_URL ||
    process.env.NETLIFY_DATABASE_URL ||
    process.env.POSTGRES_URL;
  if (!connectionString) throw new Error('DATABASE_URL_NOT_CONFIGURED');
  pool = new Pool({ connectionString });
  return pool;
}

const json = (statusCode, body) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  },
  body: JSON.stringify(body),
});

function getHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === 'string') return value.trim();
  }
  return '';
}

const VALID_OUTCOMES = new Set(['WON', 'LOST', 'CRASHED', 'VOID']);

function isTrustedSettlementCaller(context, headers) {
  const identityUser = context?.clientContext?.user;
  const roles = Array.isArray(identityUser?.app_metadata?.roles)
    ? identityUser.app_metadata.roles
    : [];
  const hasPrivilegedRole = roles.includes('admin') || roles.includes('settlement_worker');

  const settlementSecret = process.env.SETTLEMENT_SERVICE_KEY || '';
  const providedKey =
    getHeader(headers, 'x-settlement-key') ||
    getHeader(headers, 'authorization').replace(/^Bearer\s+/i, '');

  const expectedBytes = Buffer.from(settlementSecret);
  const providedBytes = Buffer.from(providedKey);
  const hasValidServiceKey =
    expectedBytes.length > 0 &&
    expectedBytes.length === providedBytes.length &&
    crypto.timingSafeEqual(expectedBytes, providedBytes);

  return hasPrivilegedRole || hasValidServiceKey;
}

function canonicalReplayKey(wagerId, rawKey, sessionId) {
  if (rawKey) return rawKey;
  if (sessionId) return `settle:session:${sessionId}`;
  return `settle:wager:${wagerId}`;
}

async function findReplay(client, key) {
  return client.query(
    `SELECT id, idempotency_key, session_id, user_id, wager_amount, multiplier,
            payout_amount, status, created_at
     FROM bet_settlements
     WHERE idempotency_key = $1
     LIMIT 1`,
    [key]
  );
}

export async function handler(event, context) {
  if (event.httpMethod !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });
  if (!isTrustedSettlementCaller(context, event.headers)) {
    return json(403, { error: 'FORBIDDEN_SETTLEMENT_AUTHORITY' });
  }
  if (typeof event.body === 'string' && event.body.length > 16000) {
    return json(413, { error: 'REQUEST_TOO_LARGE' });
  }

  let payload;
  try {
    payload = event.body ? JSON.parse(event.body) : {};
  } catch {
    return json(400, { error: 'INVALID_JSON_BODY' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json(400, { error: 'INVALID_JSON_BODY' });
  }

  const rawIdempotencyKey = String(
    payload.idempotencyKey ?? payload.idempotency_key ?? getHeader(event.headers, 'x-idempotency-key') ?? ''
  ).trim();
  const wagerId = String(payload.wagerId ?? payload.wager_id ?? '').trim();
  const sessionId = String(payload.sessionId ?? payload.session_id ?? '').trim();
  const outcome = String(payload.outcome ?? '').trim().toUpperCase();

  if (rawIdempotencyKey.length > 128) return json(400, { error: 'INVALID_IDEMPOTENCY_KEY' });
  if (!wagerId && !sessionId && !rawIdempotencyKey) {
    return json(400, { error: 'WAGER_OR_SESSION_OR_KEY_REQUIRED' });
  }
  if (!VALID_OUTCOMES.has(outcome)) return json(400, { error: 'INVALID_OUTCOME' });

  let client;
  try {
    client = await getPool().connect();
    await client.query('BEGIN');

    let wagerLookup;
    if (wagerId) {
      wagerLookup = await client.query(
        `SELECT id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome
         FROM bet_history
         WHERE id::text = $1
         FOR UPDATE`,
        [wagerId]
      );
    } else if (sessionId) {
      wagerLookup = await client.query(
        `SELECT bh.id, bh.user_id, bh.stake_amount, bh.odds_or_multiplier,
                bh.payout_amount, bh.outcome
         FROM bet_history bh
         JOIN bet_settlements bs
           ON bs.session_id = $1
          AND bs.user_id = bh.user_id
          AND bs.wager_amount = bh.stake_amount
         WHERE bs.session_id = $1
         ORDER BY bs.created_at DESC
         LIMIT 1
         FOR UPDATE OF bh`,
        [sessionId]
      );
    } else {
      wagerLookup = await client.query(
        `SELECT bh.id, bh.user_id, bh.stake_amount, bh.odds_or_multiplier,
                bh.payout_amount, bh.outcome
         FROM bet_history bh
         JOIN bet_settlements bs ON bs.idempotency_key = $1
           AND bs.user_id = bh.user_id
           AND bs.wager_amount = bh.stake_amount
         LIMIT 1
         FOR UPDATE OF bh`,
        [rawIdempotencyKey]
      );
    }

    if (wagerLookup.rows.length === 0) {
      await client.query('ROLLBACK');
      return json(404, { error: 'WAGER_NOT_FOUND' });
    }

    const wager = wagerLookup.rows[0];
    const targetUserId = String(wager.user_id).trim();
    const resolvedSessionId =
      sessionId || `wager_${wager.id}`;
    const effectiveIdempotencyKey = canonicalReplayKey(wager.id, rawIdempotencyKey, sessionId);

    // Replay is scoped to the locked wager; mismatched outcome, owner, or identifiers conflict.
    const existingSettlement = await findReplay(client, effectiveIdempotencyKey);
    if (existingSettlement.rows.length > 0) {
      const settlement = existingSettlement.rows[0];
      if (
        String(settlement.user_id) !== targetUserId ||
        String(settlement.wager_amount) !== String(wager.stake_amount)
      ) {
        await client.query('ROLLBACK');
        return json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' });
      }
      if (wager.outcome === 'PENDING' || !VALID_OUTCOMES.has(wager.outcome)) {
        await client.query('ROLLBACK');
        return json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' });
      }

      const balRes = await client.query(
        'SELECT available_balance FROM user_balances WHERE user_id = $1',
        [targetUserId]
      );
      await client.query('COMMIT');
      return json(200, {
        ok: true,
        idempotentReplay: true,
        settlement,
        wager: {
          id: wager.id,
          outcome: wager.outcome,
          payout_amount: wager.payout_amount,
        },
        availableBalance: balRes.rows[0]?.available_balance ?? null,
      });
    }

    if (wager.outcome !== 'PENDING') {
      await client.query('ROLLBACK');
      return json(409, {
        error: 'WAGER_ALREADY_SETTLED',
        currentOutcome: wager.outcome,
      });
    }

    // Payout and stake/multiplier precision are derived and computed in PostgreSQL NUMERIC.
    const updatedWager = await client.query(
      `UPDATE bet_history
       SET outcome = $2,
           payout_amount = CASE
             WHEN $2 = 'WON' THEN ROUND(stake_amount * odds_or_multiplier, 4)
             WHEN $2 = 'VOID' THEN ROUND(stake_amount, 4)
             ELSE 0::numeric
           END
       WHERE id = $1
         AND outcome = 'PENDING'
       RETURNING id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome`,
      [wager.id, outcome]
    );
    if (updatedWager.rowCount === 0) {
      await client.query('ROLLBACK');
      return json(409, { error: 'WAGER_SETTLEMENT_CONFLICT' });
    }

    const settledWager = updatedWager.rows[0];
    const settlementStatus = outcome === 'VOID' ? 'REJECTED' : 'SETTLED';

    const inserted = await client.query(
      `INSERT INTO bet_settlements (
         idempotency_key, session_id, user_id, wager_amount, multiplier,
         payout_amount, status
       )
       VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $7)
       RETURNING id, idempotency_key, session_id, user_id, wager_amount,
                 multiplier, payout_amount, status, created_at`,
      [
        effectiveIdempotencyKey,
        resolvedSessionId,
        targetUserId,
        settledWager.stake_amount,
        settledWager.odds_or_multiplier,
        settledWager.payout_amount,
        settlementStatus,
      ]
    );

    const balance = await client.query(
      `UPDATE user_balances
       SET available_balance = available_balance + $2::numeric,
           updated_at = NOW()
       WHERE user_id = $1
       RETURNING available_balance`,
      [targetUserId, settledWager.payout_amount]
    );
    if (balance.rowCount === 0) {
      await client.query('ROLLBACK');
      return json(404, { error: 'USER_BALANCE_NOT_FOUND' });
    }

    await client.query('COMMIT');
    return json(200, {
      ok: true,
      idempotentReplay: false,
      settlement: inserted.rows[0],
      wager: settledWager,
      availableBalance: balance.rows[0].available_balance,
    });
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback errors after a failed statement or closed connection.
      }
    }

    if (error?.code === '23505') {
      try {
        const replayClient = await getPool().connect();
        try {
          const replayKey = canonicalReplayKey(wagerId, rawIdempotencyKey, sessionId);
          const replay = await findReplay(replayClient, replayKey);
          if (replay.rows.length > 0) {
            const balance = await replayClient.query(
              'SELECT available_balance FROM user_balances WHERE user_id = $1',
              [replay.rows[0].user_id]
            );
            return json(200, {
              ok: true,
              idempotentReplay: true,
              settlement: replay.rows[0],
              availableBalance: balance.rows[0]?.available_balance ?? null,
            });
          }
        } finally {
          replayClient.release();
        }
      } catch (replayError) {
        console.error('settle replay lookup error:', replayError);
      }
      return json(409, { error: 'DUPLICATE_SETTLEMENT' });
    }

    console.error('settle error:', error);
    return json(500, { error: 'SETTLEMENT_FAILED' });
  } finally {
    client?.release();
  }
}
