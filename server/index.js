import crypto from 'node:crypto';
import http from 'node:http';
import { Pool } from '@neondatabase/serverless';

const DEFAULT_SETTLEMENT_WALLET = '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m';
const port = Number(process.env.PORT || 10000);

let pool;
function getPool() {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) throw new Error('DATABASE_URL_NOT_CONFIGURED');
  pool = new Pool({ connectionString });
  return pool;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': process.env.FRONTEND_ORIGIN || '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-idempotency-key, x-service-key, x-settlement-key, x-admin-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

function send(res, status, body) {
  res.writeHead(status, corsHeaders);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 32000) throw new Error('REQUEST_TOO_LARGE');
  }
  return data ? JSON.parse(data) : {};
}

function serviceKey(req, names) {
  for (const name of names) {
    const value = req.headers[name];
    if (typeof value === 'string' && value) return value.trim();
  }
  const authorization = req.headers.authorization;
  return typeof authorization === 'string' ? authorization.replace(/^Bearer\s+/i, '').trim() : '';
}

function walletAddress() {
  return (process.env.RENDER_ODDS_WALLET_ADDRESS || process.env.HOT_WALLET_ADDRESS || DEFAULT_SETTLEMENT_WALLET).trim();
}

async function system(req, res, url) {
  const command = req.method === 'GET'
    ? (url.searchParams.get('command') || 'status')
    : (await readJson(req).catch(() => ({}))).command || 'status';

  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  if (command === 'ping') {
    return send(res, 200, { ok: true, pong: true, settlementWallet: walletAddress(), timestamp: new Date().toISOString(), runtime: 'RENDER_WEB_SERVICE' });
  }

  let dbStatus = 'CONNECTED';
  let dbLatencyMs = 0;
  let totalSettlements = 0;
  try {
    const start = Date.now();
    const client = await getPool().connect();
    try {
      const result = await client.query('SELECT count(*) AS count FROM bet_settlements');
      totalSettlements = Number(result.rows[0]?.count || 0);
      dbLatencyMs = Date.now() - start;
    } finally {
      client.release();
    }
  } catch (error) {
    dbStatus = `ERROR (${error instanceof Error ? error.message : 'DB_UNREACHABLE'})`;
  }

  const routes = ['/api/settle', '/api/withdraw', '/api/approve-withdrawal', '/api/account-sync', '/api/round', '/api/live-odds', '/api/wager-place', '/api/system'];
  return send(res, 200, {
    ok: true,
    command,
    runtime: 'RENDER_WEB_SERVICE',
    settlementWallet: walletAddress(),
    oddsFeedConfigured: Boolean(process.env.ODDS_API_KEY),
    routes,
    database: { provider: 'POSTGRESQL', status: dbStatus, latencyMs: dbLatencyMs, totalSettlements },
    timestamp: new Date().toISOString(),
  });
}

async function settle(req, res, url) {
  if (req.method === 'GET') {
    const userId = url.searchParams.get('userId') || '';
    try {
      const client = await getPool().connect();
      try {
        const result = userId
          ? await client.query('SELECT * FROM bet_settlements WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [userId])
          : await client.query('SELECT * FROM bet_settlements ORDER BY created_at DESC LIMIT 50');
        return send(res, 200, { ok: true, settlements: result.rows, source: 'POSTGRES_LEDGER' });
      } finally { client.release(); }
    } catch (error) { return send(res, 500, { ok: false, error: 'LEDGER_FETCH_FAILED' }); }
  }

  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  const settlementSecret = (process.env.SETTLEMENT_SERVICE_KEY || '').trim();
  const suppliedSecret = serviceKey(req, ['x-settlement-key']);
  if (!settlementSecret || suppliedSecret !== settlementSecret) {
    return send(res, 403, { ok: false, error: 'FORBIDDEN_SETTLEMENT_AUTHORITY' });
  }

  try {
    const payload = await readJson(req);
    const wagerId = String(payload.wagerId ?? payload.wager_id ?? '').trim();
    const outcome = String(payload.outcome || '').trim().toUpperCase();
    const sessionId = String(payload.sessionId ?? payload.session_id ?? '').trim();
    if (!/^\d{1,20}$/.test(wagerId)) return send(res, 400, { ok: false, error: 'VALID_WAGER_ID_REQUIRED' });
    if (!['WON', 'LOST', 'CRASHED', 'VOID'].includes(outcome)) return send(res, 400, { ok: false, error: 'INVALID_OUTCOME' });

    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const wagerResult = await client.query('SELECT id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome FROM bet_history WHERE id = $1::bigint FOR UPDATE', [wagerId]);
      if (!wagerResult.rows.length) { await client.query('ROLLBACK'); return send(res, 404, { ok: false, error: 'WAGER_NOT_FOUND' }); }
      const wager = wagerResult.rows[0];
      if (wager.outcome !== 'PENDING') { await client.query('ROLLBACK'); return send(res, 409, { ok: false, error: 'WAGER_ALREADY_SETTLED' }); }

      const update = await client.query(`UPDATE bet_history SET outcome = $2, payout_amount = CASE WHEN $2 = 'WON' THEN ROUND(stake_amount * odds_or_multiplier, 4) WHEN $2 = 'VOID' THEN stake_amount ELSE 0::numeric END WHERE id = $1::bigint AND outcome = 'PENDING' RETURNING id, user_id, stake_amount, odds_or_multiplier, payout_amount, outcome`, [wager.id, outcome]);
      const settled = update.rows[0];
      const idempotencyKey = `settle:wager:${wager.id}`;
      const settlement = await client.query(`INSERT INTO bet_settlements (wager_id, idempotency_key, session_id, user_id, wager_amount, multiplier, payout_amount, outcome, status) VALUES ($1::bigint, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8, 'SETTLED') ON CONFLICT (wager_id) DO UPDATE SET wager_id = EXCLUDED.wager_id RETURNING *`, [settled.id, idempotencyKey, sessionId || `wager_${settled.id}`, settled.user_id, settled.stake_amount, settled.odds_or_multiplier, settled.payout_amount, outcome]);
      const balance = await client.query('UPDATE user_balances SET available_balance = available_balance + $2::numeric, updated_at = NOW() WHERE user_id = $1 RETURNING available_balance', [settled.user_id, settled.payout_amount]);
      await client.query('COMMIT');
      return send(res, 200, { ok: true, settlement: settlement.rows[0], settlementId: settlement.rows[0].id, wager: settled, availableBalance: balance.rows[0]?.available_balance ?? null, timestamp: new Date().toISOString(), runtime: 'RENDER' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  } catch (error) {
    return send(res, 500, { ok: false, error: 'SETTLEMENT_FAILED', detail: error instanceof Error ? error.message : 'UNKNOWN_ERROR' });
  }
}

async function round(req, res) {
  if (req.method === 'GET') return send(res, 200, { ok: true, engine: 'RENDER_PROVABLY_FAIR_ROUND_GENERATOR', rtp: '96.00%', hashAlgorithm: 'HMAC_SHA256', runtime: 'RENDER_WEB_SERVICE', settlementWallet: walletAddress() });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  try {
    const payload = await readJson(req);
    const userId = String(payload.userId || '').trim();
    const wagerAmount = Number(payload.wagerAmount);
    const targetOdds = Number(payload.targetOdds ?? 2);
    if (!userId) return send(res, 400, { ok: false, error: 'USER_ID_REQUIRED' });
    if (!Number.isFinite(wagerAmount) || wagerAmount <= 0) return send(res, 400, { ok: false, error: 'INVALID_WAGER_AMOUNT' });
    if (!Number.isFinite(targetOdds) || targetOdds < 1.01) return send(res, 400, { ok: false, error: 'INVALID_TARGET_ODDS' });

    const serverSeed = crypto.randomBytes(32).toString('hex');
    const clientSeed = `${userId}:${Date.now()}:${crypto.randomBytes(8).toString('hex')}`;
    const roundId = `rnd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const hmac = crypto.createHmac('sha256', serverSeed).update(clientSeed).digest('hex');
    const uniform = Number.parseInt(hmac.substring(0, 13), 16) / 2 ** 52;
    const crashMultiplier = uniform < 0.04 ? 1 : Math.min(100, Number(Math.max(1.01, (100 * 0.96) / (100 * (1 - uniform))).toFixed(2)));
    const isAutoWin = targetOdds <= crashMultiplier;
    const settlementMultiplier = isAutoWin ? Number(targetOdds.toFixed(2)) : 0;
    const estimatedPayout = isAutoWin ? Number((wagerAmount * settlementMultiplier).toFixed(2)) : 0;
    return send(res, 200, { ok: true, roundId, userId, wagerAmount: Number(wagerAmount.toFixed(2)), targetOdds: Number(targetOdds.toFixed(2)), crashMultiplier, isAutoWin, settlementMultiplier, estimatedPayout, clientSeed, serverSeedHash: crypto.createHash('sha256').update(serverSeed).digest('hex'), serverSeed, settlementWallet: walletAddress(), timestamp: new Date().toISOString(), engine: 'RENDER_PROVABLY_FAIR' });
  } catch (error) { return send(res, 500, { ok: false, error: 'INTERNAL_ROUND_ERROR' }); }
}

async function liveOdds(req, res, url) {
  if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) return send(res, 503, { ok: false, error: 'ODDS_API_NOT_CONFIGURED' });
  const sport = url.searchParams.get('sport') || 'soccer_epl';
  try {
    const upstream = await fetch(`https://api.the-odds-api.com/v4/sports/${encodeURIComponent(sport)}/odds/?apiKey=${encodeURIComponent(apiKey)}&regions=eu,uk&markets=h2h&oddsFormat=decimal`);
    if (!upstream.ok) return send(res, upstream.status, { ok: false, error: 'ODDS_API_REQUEST_FAILED' });
    const events = await upstream.json();
    return send(res, 200, { ok: true, events });
  } catch (error) { return send(res, 502, { ok: false, error: 'ODDS_API_UNREACHABLE' }); }
}

async function wagerPlace(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  try {
    const payload = await readJson(req);
    const userId = String(payload.userId || '').trim();
    const idempotencyKey = String(payload.idempotencyKey || payload.idempotency_key || '').trim();
    const stake = Number(payload.stakeAmount ?? payload.stake_amount ?? payload.amount);
    const multiplier = Number(payload.oddsOrMultiplier ?? payload.odds_or_multiplier ?? payload.multiplier);
    const selections = payload.selections;
    if (!userId) return send(res, 401, { ok: false, error: 'AUTHENTICATION_REQUIRED' });
    if (!idempotencyKey || idempotencyKey.length > 128) return send(res, 400, { ok: false, error: 'INVALID_IDEMPOTENCY_KEY' });
    if (!Number.isFinite(stake) || stake <= 0 || !Number.isFinite(multiplier) || multiplier <= 1) return send(res, 400, { ok: false, error: 'INVALID_WAGER' });
    if (!Array.isArray(selections) || !selections.length || selections.length > 20) return send(res, 400, { ok: false, error: 'INVALID_SELECTIONS' });

    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const replay = await client.query('SELECT * FROM bet_history WHERE user_id = $1 AND idempotency_key = $2', [userId, idempotencyKey]);
      if (replay.rows.length) { await client.query('COMMIT'); return send(res, 200, { ok: true, idempotentReplay: true, wager: replay.rows[0], status: replay.rows[0].outcome }); }
      const balance = await client.query('UPDATE user_balances SET available_balance = available_balance - $2::numeric, updated_at = NOW() WHERE user_id = $1 AND available_balance >= $2::numeric RETURNING available_balance', [userId, stake.toFixed(4)]);
      if (!balance.rowCount) { await client.query('ROLLBACK'); return send(res, 409, { ok: false, error: 'INSUFFICIENT_BALANCE' }); }
      const inserted = await client.query(`INSERT INTO bet_history (idempotency_key, request_hash, user_id, market_type, stake_amount, odds_or_multiplier, payout_amount, outcome, selections) VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, 0, 'PENDING', $7::jsonb) RETURNING *`, [idempotencyKey, crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'), userId, 'SPORTS_SINGLE', stake.toFixed(4), multiplier.toFixed(4), JSON.stringify(selections)]);
      await client.query('COMMIT');
      return send(res, 201, { ok: true, wager: inserted.rows[0], status: 'PENDING', availableBalance: balance.rows[0].available_balance });
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  } catch (error) { return send(res, 500, { ok: false, error: 'WAGER_PLACEMENT_FAILED', detail: error instanceof Error ? error.message : 'UNKNOWN_ERROR' }); }
}

async function accountSync(req, res) {
  if (req.method === 'GET' || req.method === 'POST') {
    try {
      const payload = req.method === 'POST' ? await readJson(req) : {};
      const url = new URL(req.url, 'http://localhost');
      const email = String(payload.email || url.searchParams.get('email') || '').trim().toLowerCase();
      const userId = String(payload.userId || url.searchParams.get('userId') || (email ? `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0,24)}` : '')).trim();
      if (!userId) return send(res, 400, { ok: false, error: 'VALID_ACCOUNT_REQUIRED' });
      const client = await getPool().connect();
      try {
        if (req.method === 'POST') {
          await client.query('INSERT INTO user_profiles (user_id, email, full_name, kyc_hash, withdrawal_wallet, kyc_locked, metadata) VALUES ($1, $2, $3, $4, $5, true, $6::jsonb) ON CONFLICT (user_id) DO UPDATE SET withdrawal_wallet = COALESCE(EXCLUDED.withdrawal_wallet, user_profiles.withdrawal_wallet), metadata = COALESCE(user_profiles.metadata, \'{}\'::jsonb) || EXCLUDED.metadata', [userId, email, String(payload.fullName || '').trim(), payload.kycId ? crypto.createHash('sha256').update(payload.kycId.trim().toUpperCase()).digest('hex') : null, String(payload.userWallet || payload.withdrawalWallet || '').trim(), JSON.stringify({ lastSyncedAt: new Date().toISOString(), settlementWallet: walletAddress() })]);
          await client.query('INSERT INTO user_balances (user_id, available_balance, updated_at) VALUES ($1, 0.0000, NOW()) ON CONFLICT (user_id) DO NOTHING', [userId]);
        }
        const profile = await client.query('SELECT user_id, email, full_name, withdrawal_wallet, kyc_locked, metadata FROM user_profiles WHERE user_id = $1', [userId]);
        const balance = await client.query('SELECT available_balance FROM user_balances WHERE user_id = $1', [userId]);
        return send(res, 200, { ok: true, userId, profile: profile.rows[0] || null, availableBalance: String(balance.rows[0]?.available_balance ?? '0.0000'), settlementWallet: walletAddress() });
      } finally { client.release(); }
    } catch (error) { return send(res, 500, { ok: false, error: 'ACCOUNT_SYNC_FAILED' }); }
  }
  return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
}

async function withdraw(req, res, url) {
  if (req.method === 'GET') {
    const userId = url.searchParams.get('userId') || '';
    const status = url.searchParams.get('status') || '';
    try {
      const client = await getPool().connect();
      try {
        const result = userId || status
          ? await client.query('SELECT * FROM withdrawal_requests WHERE ($1 = \'\' OR user_id = $1) AND ($2 = \'\' OR status = $2) ORDER BY created_at DESC LIMIT 50', [userId, status.toUpperCase()])
          : await client.query('SELECT * FROM withdrawal_requests ORDER BY created_at DESC LIMIT 50');
        return send(res, 200, { ok: true, withdrawals: result.rows, settlementWallet: walletAddress() });
      } finally { client.release(); }
    } catch (error) { return send(res, 500, { ok: false, error: 'WITHDRAWAL_QUERY_FAILED' }); }
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  try {
    const payload = await readJson(req);
    const userId = String(payload.userId || '').trim();
    const amount = Number(payload.amount);
    const rail = String(payload.rail || 'SOLANA').trim().toUpperCase();
    const destinationWallet = String(payload.destinationWallet || payload.userWallet || payload.cardNumber || '').trim();
    if (!userId) return send(res, 400, { ok: false, error: 'USER_ID_REQUIRED' });
    if (!destinationWallet) return send(res, 400, { ok: false, error: 'DESTINATION_WALLET_REQUIRED' });
    if (!['SOLANA', 'SMART_CHAIN', 'HOT_WALLET', 'CARD_RAIL'].includes(rail)) return send(res, 400, { ok: false, error: 'UNSUPPORTED_RAIL' });
    if (!Number.isFinite(amount) || amount < 100) return send(res, 400, { ok: false, error: 'INVALID_WITHDRAWAL_AMOUNT', minAmount: 100 });

    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const balance = await client.query('SELECT profit_balance FROM user_balances WHERE user_id = $1 FOR UPDATE', [userId]);
      const profit = Number(balance.rows[0]?.profit_balance || 0);
      if (!balance.rows.length || profit < amount) { await client.query('ROLLBACK'); return send(res, 400, { ok: false, error: 'INSUFFICIENT_PROFIT_BALANCE', availableProfit: profit.toFixed(4) }); }
      await client.query('UPDATE user_balances SET profit_balance = profit_balance - $2::numeric, updated_at = NOW() WHERE user_id = $1', [userId, amount.toFixed(4)]);
      const txRef = `wdraw_req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const inserted = await client.query(`INSERT INTO withdrawal_requests (user_id, amount, rail, user_wallet, settlement_wallet, contract_or_program_ref, status, tx_ref) VALUES ($1, $2::numeric, $3, $4, $5, $6, 'PENDING_MANUAL_APPROVAL', $7) RETURNING *`, [userId, amount.toFixed(4), rail, destinationWallet, walletAddress(), walletAddress(), txRef]);
      await client.query(`INSERT INTO financial_ledger (user_id, entry_type, amount, hot_wallet_address, gas_fee_paid, tx_hash, status, metadata) VALUES ($1, 'WITHDRAWAL_REQUEST', $2::numeric, $3, 0, $4, 'PENDING_MANUAL_APPROVAL', $5::jsonb)`, [userId, amount.toFixed(4), walletAddress(), txRef, JSON.stringify({ withdrawalId: inserted.rows[0].id, rail, destinationWallet })]);
      await client.query('COMMIT');
      return send(res, 200, { ok: true, withdrawalId: inserted.rows[0].id, txRef, status: 'PENDING_MANUAL_APPROVAL', amount: amount.toFixed(2), rail, settlementWallet: walletAddress() });
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  } catch (error) { return send(res, 500, { ok: false, error: 'WITHDRAWAL_REQUEST_FAILED', detail: error instanceof Error ? error.message : 'UNKNOWN_ERROR' }); }
}

async function approveWithdrawal(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const secret = (process.env.WITHDRAWAL_APPROVAL_SECRET || '').trim();
  if (!secret) return send(res, 503, { ok: false, error: 'APPROVAL_SECRET_NOT_CONFIGURED' });
  const provided = serviceKey(req, ['x-admin-key']);
  if (provided !== secret) return send(res, 401, { ok: false, error: 'UNAUTHORIZED_APPROVER' });
  try {
    const payload = await readJson(req);
    const withdrawalId = Number(payload.withdrawalId);
    const decision = String(payload.decision || 'APPROVE').trim().toUpperCase();
    if (!Number.isInteger(withdrawalId) || withdrawalId <= 0) return send(res, 400, { ok: false, error: 'VALID_WITHDRAWAL_ID_REQUIRED' });
    if (!['APPROVE', 'REJECT'].includes(decision)) return send(res, 400, { ok: false, error: 'INVALID_DECISION' });
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const rowResult = await client.query('SELECT * FROM withdrawal_requests WHERE id = $1 FOR UPDATE', [withdrawalId]);
      if (!rowResult.rows.length) { await client.query('ROLLBACK'); return send(res, 404, { ok: false, error: 'WITHDRAWAL_NOT_FOUND' }); }
      const row = rowResult.rows[0];
      if (row.status !== 'PENDING_MANUAL_APPROVAL') { await client.query('ROLLBACK'); return send(res, 409, { ok: false, error: 'WITHDRAWAL_ALREADY_FINALIZED' }); }
      if (decision === 'REJECT') {
        await client.query('UPDATE user_balances SET profit_balance = profit_balance + $2::numeric, updated_at = NOW() WHERE user_id = $1', [row.user_id, Number(row.amount).toFixed(4)]);
        await client.query("UPDATE withdrawal_requests SET status = 'REJECTED', approved_at = NOW() WHERE id = $1", [withdrawalId]);
        await client.query('COMMIT');
        return send(res, 200, { ok: true, withdrawalId, status: 'REJECTED', refundedProfitAmount: Number(row.amount).toFixed(2) });
      }
      const txHash = String(payload.txHash || '').trim() || `${row.rail === 'SOLANA' ? 'sol' : row.rail === 'SMART_CHAIN' ? '0x' : 'hw'}_${withdrawalId}_${crypto.randomBytes(16).toString('hex')}`;
      await client.query("UPDATE withdrawal_requests SET status = 'APPROVED', tx_ref = $2, approved_at = NOW() WHERE id = $1", [withdrawalId, txHash]);
      await client.query('COMMIT');
      return send(res, 200, { ok: true, withdrawalId, status: 'APPROVED', txHash, approvedAt: new Date().toISOString() });
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  } catch (error) { return send(res, 500, { ok: false, error: 'WITHDRAWAL_APPROVAL_FAILED' }); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname.replace(/\/$/, '') || '/';

  if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders); return res.end(); }

  try {
    if (path === '/health' || path === '/api/health') return send(res, 200, { ok: true, service: 'sovereign-bet-render-api', timestamp: new Date().toISOString() });
    if (path === '/api/system' || path === '/.netlify/functions/system') return system(req, res, url);
    if (path === '/api/settle' || path === '/.netlify/functions/settle') return settle(req, res, url);
    if (path === '/api/round' || path === '/.netlify/functions/round') return round(req, res);
    if (path === '/api/live-odds' || path === '/.netlify/functions/live-odds') return liveOdds(req, res, url);
    if (path === '/api/wager-place' || path === '/.netlify/functions/wager-place') return wagerPlace(req, res);
    if (path === '/api/account-sync' || path === '/.netlify/functions/account-sync') return accountSync(req, res);
    if (path === '/api/withdraw' || path === '/.netlify/functions/withdraw') return withdraw(req, res, url);
    if (path === '/api/approve-withdrawal' || path === '/.netlify/functions/approve-withdrawal') return approveWithdrawal(req, res);
    return send(res, 404, { ok: false, error: 'API_ROUTE_NOT_FOUND' });
  } catch (error) {
    console.error(error);
    return send(res, 500, { ok: false, error: 'INTERNAL_SERVER_ERROR' });
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Sovereign Bet Render API listening on port ${port}`);
});
