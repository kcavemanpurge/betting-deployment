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

// Parse decimal strings exactly; never use floating-point arithmetic for ledger values.
function parseDecimal(value, { min, maxIntegerDigits }) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(raw);
  if (!match || match[1].length > maxIntegerDigits) return null;

  const integer = match[1].replace(/^0+(?=\d)/, '');
  const fraction = (match[2] || '').padEnd(4, '0');
  const scaled = BigInt(integer) * 10000n + BigInt(fraction || '0');
  if (scaled < min) return null;

  return `${integer}.${fraction}`;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

function authenticatedUserId(context) {
  // Netlify populates this only after validating a Netlify Identity JWT.
  const email = context?.clientContext?.user?.email;
  if (typeof email !== 'string' || !email.trim() || !email.includes('@')) return null;
  return `usr_${crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 24)}`;
}

function validateSelections(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
  const normalized = [];

  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const eventId = typeof item.eventId === 'string' ? item.eventId.trim() : '';
    const match = typeof item.match === 'string' ? item.match.trim() : '';
    const league = typeof item.league === 'string' ? item.league.trim() : '';
    const outcome = typeof item.outcome === 'string' ? item.outcome.trim() : '';
    const price = parseDecimal(item.price, { min: 10001n, maxIntegerDigits: 6 });

    if (
      !eventId || eventId.length > 128 ||
      !match || match.length > 256 ||
      !league || league.length > 128 ||
      !outcome || outcome.length > 128 ||
      !price
    ) return null;

    normalized.push({ eventId, match, league, outcome, price });
  }

  if (JSON.stringify(normalized).length > 16000) return null;
  return normalized;
}

async function getReplay(client, userId, idempotencyKey, requestHash) {
  const result = await client.query(
    `SELECT id, idempotency_key, user_id, market_type, stake_amount, odds_or_multiplier,
            payout_amount, outcome, selections, created_at, request_hash
     FROM bet_history
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey]
  );
  const wager = result.rows[0];
  if (!wager) return null;
  if (wager.request_hash !== requestHash) return { conflict: true };

  const balance = await client.query(
    'SELECT available_balance FROM user_balances WHERE user_id = $1',
    [userId]
  );
  delete wager.request_hash;
  return {
    idempotentReplay: true,
    ok: true,
    status: wager.outcome,
    wager,
    availableBalance: balance.rows[0]?.available_balance ?? null,
  };
}

export async function handler(event, context) {
  if (event.httpMethod !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });
  if (typeof event.body === 'string' && event.body.length > 32000) {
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

  const userId = authenticatedUserId(context);
  if (!userId) return json(401, { error: 'AUTHENTICATION_REQUIRED' });

  const headers = event.headers || {};
  const headerIdempotencyKey = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === 'x-idempotency-key'
  )?.[1];
  const idempotencyKey = String(
    payload.idempotencyKey ?? payload.idempotency_key ?? headerIdempotencyKey ?? ''
  ).trim();
  const marketType = String(payload.marketType ?? payload.market_type ?? 'SPORTS_SINGLE')
    .trim()
    .toUpperCase();
  const stake = parseDecimal(payload.stakeAmount ?? payload.stake_amount ?? payload.amount, {
    min: 1n,
    maxIntegerDigits: 10,
  });
  const multiplier = parseDecimal(
    payload.oddsOrMultiplier ?? payload.odds_or_multiplier ?? payload.multiplier,
    { min: 10001n, maxIntegerDigits: 6 }
  );
  const selections = validateSelections(payload.selections);

  if (!idempotencyKey || idempotencyKey.length > 128) {
    return json(400, { error: 'INVALID_IDEMPOTENCY_KEY' });
  }
  if (!['SPORTS_SINGLE', 'SPORTS_ACCUMULATOR'].includes(marketType)) {
    return json(400, { error: 'INVALID_MARKET_TYPE' });
  }
  if (!stake) return json(400, { error: 'INVALID_STAKE_AMOUNT' });
  if (!multiplier) return json(400, { error: 'INVALID_MULTIPLIER' });
  if (!selections || (marketType === 'SPORTS_SINGLE' && selections.length !== 1) ||
      (marketType === 'SPORTS_ACCUMULATOR' && selections.length < 2)) {
    return json(400, { error: 'INVALID_SELECTIONS' });
  }

  const requestHash = crypto.createHash('sha256').update(JSON.stringify(canonicalize({
    marketType,
    stake,
    multiplier,
    selections,
  }))).digest('hex');

  let client;
  try {
    client = await getPool().connect();
    await client.query('BEGIN');

    const existing = await getReplay(client, userId, idempotencyKey, requestHash);
    if (existing) {
      await client.query('COMMIT');
      return existing.conflict
        ? json(409, { error: 'IDEMPOTENCY_KEY_REUSED' })
        : json(200, existing);
    }

    const balanceUpdate = await client.query(
      `UPDATE user_balances
       SET available_balance = available_balance - $2::numeric,
           updated_at = NOW()
       WHERE user_id = $1
         AND available_balance >= $2::numeric
       RETURNING available_balance`,
      [userId, stake]
    );

    if (balanceUpdate.rowCount === 0) {
      const exists = await client.query(
        'SELECT 1 FROM user_balances WHERE user_id = $1',
        [userId]
      );
      await client.query('ROLLBACK');
      return exists.rowCount === 0
        ? json(404, { error: 'USER_BALANCE_NOT_FOUND' })
        : json(409, { error: 'INSUFFICIENT_BALANCE' });
    }

    const inserted = await client.query(
      `INSERT INTO bet_history (
         idempotency_key, request_hash, user_id, market_type, stake_amount,
         odds_or_multiplier, payout_amount, outcome, selections
       )
       VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, 0, 'PENDING', $7::jsonb)
       RETURNING id, idempotency_key, user_id, market_type, stake_amount,
                 odds_or_multiplier, payout_amount, outcome, selections, created_at`,
      [idempotencyKey, requestHash, userId, marketType, stake, multiplier, JSON.stringify(selections)]
    );

    await client.query('COMMIT');
    return json(201, {
      ok: true,
      idempotentReplay: false,
      status: 'PENDING',
      wager: inserted.rows[0],
      availableBalance: balanceUpdate.rows[0].available_balance,
    });
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback errors after a failed statement or connection.
      }
    }

    if (error?.code === '23505') {
      try {
        const replayClient = await getPool().connect();
        try {
          const replay = await getReplay(replayClient, userId, idempotencyKey, requestHash);
          if (replay) {
            return replay.conflict
              ? json(409, { error: 'IDEMPOTENCY_KEY_REUSED' })
              : json(200, replay);
          }
        } finally {
          replayClient.release();
        }
      } catch (replayError) {
        console.error('wager-place replay lookup error:', replayError);
      }
      return json(409, { error: 'DUPLICATE_WAGER_KEY' });
    }

    console.error('wager-place error:', error);
    return json(500, { error: 'WAGER_PLACEMENT_FAILED' });
  } finally {
    client?.release();
  }
}
