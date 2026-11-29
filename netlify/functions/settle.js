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

  const expected = process.env.SETTLEMENT_SERVICE_KEY || '';
  const provided =
    getHeader(headers, 'x-settlement-key') ||
    getHeader(headers, 'authorization').replace(/^Bearer\s+/i, '');
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  const hasValidServiceKey =
    expectedBytes.length > 0 &&
    expectedBytes.length === providedBytes.length &&
    crypto.timingSafeEqual(expectedBytes, providedBytes);

  return hasPrivilegedRole || hasValidServiceKey;
}

async function getSettlementReplay(client, wager, idempotencyKey, requestedOutcome) {
  const replay = await client.query(
    `SELECT id, idempotency_key, session_id, user_id, wager_amount, multiplier,
            payout_amount, status, created_at
     FROM bet_settlements
     WHERE idempotency_key = $1`,
    [idempotencyKey]
  );
  if (replay.rows.length === 0) return null;

  if (wager.outcome !== requestedOutcome) return { conflict: true };
  const balance = await client.query(
    'SELECT available_balance FROM user_balances WHERE user_id = $1',
    [wager.user_id]
  );
  return {
    idempotentReplay: true,
    ok: true,
    settlement: replay.rows[0],
    wager: {
      id: wager.id,
      outcome: wager.outcome,
      payout_amount: wager.payout_amount,
    },
    availableBalance: balance.rows[0]?.available_balance ?? null,
  };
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

  const wagerId = String(payload.wagerId ?? payload.wager_id ?? '').trim();
  const requestedSessionId = String(payload.sessionId ?? payload.session_id ?? '').trim();
  const outcome = String(payload.outcome ?? '').trim().toUpperCase();
  if (!wagerId || wagerId.length > 32) return json(400, { error: 'WAGER_ID_REQUIRED' });
  if (requestedSessionId.length > 64) return json(400, { error: 'INVALID_SESSION_ID' });
  if (!VALID_OUTCOMES.has(outcome)) return json(400, { error: 'INVALID_OUTCOME' });

  let client;
  try {
    client = await getPool().connect();
    await client.query('BEGIN');

    // Wager stake, odds, owner and current state are authoritative in this locked row.
    const wagerResult = await client.query(
      `SELECT id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome
       FROM bet_history
       WHERE id::text = $1
       FOR UPDATE`,
      [wagerId]
    );
    if (wagerResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return json(404, { error: 'WAGER_NOT_FOUND' });
    }
    const wager = wagerResult.rows[0];

    // One deterministic key per wager makes duplicate settlement attempts safe.
    const idempotencyKey = `settle:wager:${wager.id}`;
    const resolvedSessionId = requestedSessionId || `wager_${wager.id}`;
    const existing = await getSettlementReplay(client, wager, idempotencyKey, outcome);
    if (existing) {
      await client.query('COMMIT');
      return existing.conflict
        ? json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' })
        : json(200, existing);
    }

    if (wager.outcome !== 'PENDING') {
      await client.query('ROLLBACK');
      return json(409, { error: 'WAGER_ALREADY_SETTLED', currentOutcome: wager.outcome });
    }

    // Compute using PostgreSQL NUMERIC, not JavaScript floating-point arithmetic.
    const updatedWager = await client.query(
      `UPDATE bet_history
       SET outcome = $2,
           payout_amount = CASE
             WHEN $2 = 'WON' THEN ROUND(stake_amount * odds_or_multiplier, 4)
             WHEN $2 = 'VOID' THEN stake_amount
             ELSE 0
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
    const status = outcome === 'VOID' ? 'REJECTED' : 'SETTLED';
    const inserted = await client.query(
      `INSERT INTO bet_settlements (
         idempotency_key, session_id, user_id, wager_amount, multiplier, payout_amount, status
       )
       VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $7)
       RETURNING id, idempotency_key, session_id, user_id, wager_amount,
                 multiplier, payout_amount, status, created_at`,
      [
        idempotencyKey,
        resolvedSessionId,
        wager.user_id,
        settledWager.stake_amount,
        settledWager.odds_or_multiplier,
        settledWager.payout_amount,
        status,
      ]
    );

    // Credit only inside the same transaction as wager mutation and settlement insert.
    const balance = await client.query(
      `UPDATE user_balances
       SET available_balance = available_balance + $2::numeric,
           updated_at = NOW()
       WHERE user_id = $1
       RETURNING available_balance`,
      [wager.user_id, settledWager.payout_amount]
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
      // A concurrent request may have committed between lookup and insert.
      try {
        const replayClient = await getPool().connect();
        try {
          const wagerResult = await replayClient.query(
            `SELECT id, user_id, payout_amount, outcome
             FROM bet_history
             WHERE id::text = $1`,
            [wagerId]
          );
          const wager = wagerResult.rows[0];
          if (wager) {
            const replay = await getSettlementReplay(
              replayClient,
              wager,
              `settle:wager:${wager.id}`,
              outcome
            );
            if (replay) {
              return replay.conflict
                ? json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' })
                : json(200, replay);
            }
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
