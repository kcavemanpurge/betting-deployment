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
    // Use the explicit Neon/PostgreSQL connection string below.
  }
  const connectionString =
    process.env.DATABASE_URL || process.env.NETLIFY_DATABASE_URL || process.env.POSTGRES_URL;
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

function isTrustedSettlementCaller(context, headers) {
  const identityUser = context?.clientContext?.user;
  const roles = Array.isArray(identityUser?.app_metadata?.roles)
    ? identityUser.app_metadata.roles
    : [];
  const hasPrivilegedRole = roles.includes('admin') || roles.includes('settlement_worker');

  const expected = Buffer.from(process.env.SETTLEMENT_SERVICE_KEY || '');
  const provided = Buffer.from(
    getHeader(headers, 'x-settlement-key') ||
      getHeader(headers, 'authorization').replace(/^Bearer\s+/i, '')
  );
  const hasServiceKey =
    expected.length > 0 &&
    expected.length === provided.length &&
    crypto.timingSafeEqual(expected, provided);
  return hasPrivilegedRole || hasServiceKey;
}

function authenticatedUserId(context) {
  const email = context?.clientContext?.user?.email;
  if (typeof email !== 'string' || !email.trim() || !email.includes('@')) return null;
  return `usr_${crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 24)}`;
}

async function getReplay(client, wager, expectedOutcome) {
  const result = await client.query(
    `SELECT id, wager_id, idempotency_key, session_id, user_id, wager_amount,
            multiplier, payout_amount, outcome, status, created_at
     FROM bet_settlements
     WHERE wager_id = $1
     FOR UPDATE`,
    [wager.id]
  );
  const settlement = result.rows[0];
  if (!settlement) return null;
  if (settlement.outcome !== expectedOutcome) return { conflict: true };

  const balance = await client.query(
    'SELECT available_balance FROM user_balances WHERE user_id = $1',
    [wager.user_id]
  );
  return {
    ok: true,
    idempotentReplay: true,
    settlement,
    wager: {
      id: wager.id,
      outcome: wager.outcome,
      payout_amount: wager.payout_amount,
    },
    availableBalance: balance.rows[0]?.available_balance ?? null,
  };
}

async function findConcurrentReplay(poolInstance, wagerId, outcome) {
  const client = await poolInstance.connect();
  try {
    const result = await client.query(
      `SELECT id, wager_id, idempotency_key, session_id, user_id, wager_amount,
              multiplier, payout_amount, outcome, status, created_at
       FROM bet_settlements
       WHERE wager_id = $1`,
      [wagerId]
    );
    const settlement = result.rows[0];
    if (!settlement) return null;
    if (settlement.outcome !== outcome) return { conflict: true };
    const balance = await client.query(
      'SELECT available_balance FROM user_balances WHERE user_id = $1',
      [settlement.user_id]
    );
    return {
      ok: true,
      idempotentReplay: true,
      settlement,
      availableBalance: balance.rows[0]?.available_balance ?? null,
    };
  } finally {
    client.release();
  }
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

  // Settlement must identify one persisted wager. Session-only matching by user/stake is ambiguous.
  const wagerId = String(payload.wagerId ?? payload.wager_id ?? '').trim();
  const requestedSessionId = String(payload.sessionId ?? payload.session_id ?? '').trim();
  const outcome = String(payload.outcome ?? '').trim().toUpperCase();
  const suppliedKey = String(
    payload.idempotencyKey ?? payload.idempotency_key ?? getHeader(event.headers, 'x-idempotency-key') ?? ''
  ).trim();
  if (!/^\d{1,20}$/.test(wagerId)) return json(400, { error: 'VALID_WAGER_ID_REQUIRED' });
  if (requestedSessionId.length > 64) return json(400, { error: 'INVALID_SESSION_ID' });
  if (suppliedKey.length > 128) return json(400, { error: 'INVALID_IDEMPOTENCY_KEY' });
  if (!['WON', 'LOST', 'CRASHED', 'VOID'].includes(outcome)) {
    return json(400, { error: 'INVALID_OUTCOME' });
  }

  let client;
  try {
    client = await getPool().connect();
    await client.query('BEGIN');

    const wagerResult = await client.query(
      `SELECT id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome
       FROM bet_history
       WHERE id = $1::bigint
       FOR UPDATE`,
      [wagerId]
    );
    if (!wagerResult.rows.length) {
      await client.query('ROLLBACK');
      return json(404, { error: 'WAGER_NOT_FOUND' });
    }
    const wager = wagerResult.rows[0];
    const idempotencyKey = `settle:wager:${wager.id}`;
    if (suppliedKey && suppliedKey !== idempotencyKey) {
      await client.query('ROLLBACK');
      return json(409, { error: 'IDEMPOTENCY_KEY_DOES_NOT_MATCH_WAGER' });
    }

    const replay = await getReplay(client, wager, outcome);
    if (replay) {
      await client.query(replay.conflict ? 'ROLLBACK' : 'COMMIT');
      return replay.conflict
        ? json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' })
        : json(200, replay);
    }
    if (wager.outcome !== 'PENDING') {
      await client.query('ROLLBACK');
      return json(409, { error: 'WAGER_ALREADY_SETTLED', currentOutcome: wager.outcome });
    }

    const sessionId = requestedSessionId || `wager_${wager.id}`;
    const update = await client.query(
      `UPDATE bet_history
       SET outcome = $2,
           payout_amount = CASE
             WHEN $2 = 'WON' THEN ROUND(stake_amount * odds_or_multiplier, 4)
             WHEN $2 = 'VOID' THEN stake_amount
             ELSE 0::numeric
           END
       WHERE id = $1::bigint AND outcome = 'PENDING'
       RETURNING id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome`,
      [wager.id, outcome]
    );
    if (!update.rowCount) {
      await client.query('ROLLBACK');
      return json(409, { error: 'WAGER_SETTLEMENT_CONFLICT' });
    }
    const settledWager = update.rows[0];
    const status = outcome === 'VOID' ? 'REJECTED' : 'SETTLED';

    const settlement = await client.query(
      `INSERT INTO bet_settlements (
         wager_id, idempotency_key, session_id, user_id, wager_amount,
         multiplier, payout_amount, outcome, status
       )
       VALUES ($1::bigint, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8, $9)
       RETURNING id, wager_id, idempotency_key, session_id, user_id, wager_amount,
                 multiplier, payout_amount, outcome, status, created_at`,
      [
        settledWager.id,
        idempotencyKey,
        sessionId,
        settledWager.user_id,
        settledWager.stake_amount,
        settledWager.odds_or_multiplier,
        settledWager.payout_amount,
        outcome,
        status,
      ]
    );

    const balance = await client.query(
      `UPDATE user_balances
       SET available_balance = available_balance + $2::numeric,
           updated_at = NOW()
       WHERE user_id = $1
       RETURNING available_balance`,
      [settledWager.user_id, settledWager.payout_amount]
    );
    if (!balance.rowCount) {
      await client.query('ROLLBACK');
      return json(404, { error: 'USER_BALANCE_NOT_FOUND' });
    }

    await client.query('COMMIT');
    return json(200, {
      ok: true,
      idempotentReplay: false,
      settlement: settlement.rows[0],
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
    if (error?.code === '23505' && wagerId) {
      try {
        const replay = await findConcurrentReplay(getPool(), wagerId, outcome);
        if (replay) {
          return replay.conflict
            ? json(409, { error: 'SETTLEMENT_REQUEST_CONFLICT' })
            : json(200, replay);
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
