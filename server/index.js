import crypto from 'node:crypto';
import http from 'node:http';
import { Pool } from '@neondatabase/serverless';
import { authenticatedUser, handleAuth, initializeAuth } from './auth.js';

const DEFAULT_SETTLEMENT_WALLET = '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m';
const port = Number(process.env.PORT || 10000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL, max: 10 });
const allowedOrigin = process.env.FRONTEND_ORIGIN || '*';
const headers = {
  'Access-Control-Allow-Origin': allowedOrigin,
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-idempotency-key, x-service-key, x-settlement-key, x-admin-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

function send(res, status, body) {
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 32000) throw new Error('REQUEST_TOO_LARGE');
  }
  return raw ? JSON.parse(raw) : {};
}

function sendWithAuthContext(res, status, body) {
  return send(res, status, body);
}

async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname.replace(/\/$/, '') || '/';
  if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
  try {
    const authHandled = await handleAuth(pool, req, res, path, readJson, sendWithAuthContext);
    if (authHandled !== false) return authHandled;

    if (path === '/health' || path === '/api/health') return send(res, 200, { ok: true, service: 'sovereign-bet-render-api', timestamp: new Date().toISOString() });

    if (path === '/api/system') {
      const command = req.method === 'GET' ? (url.searchParams.get('command') || 'status') : ((await readJson(req)).command || 'status');
      let database = { status: 'CONNECTED', latencyMs: 0, totalSettlements: 0 };
      try {
        const start = Date.now();
        const result = await pool.query('SELECT count(*) AS count FROM bet_settlements');
        database = { ...database, latencyMs: Date.now() - start, totalSettlements: Number(result.rows[0]?.count || 0) };
      } catch (error) { database.status = 'ERROR'; }
      return send(res, 200, { ok: true, command, runtime: 'RENDER_WEB_SERVICE', settlementWallet: process.env.RENDER_ODDS_WALLET_ADDRESS || process.env.HOT_WALLET_ADDRESS || DEFAULT_SETTLEMENT_WALLET, oddsFeedConfigured: Boolean(process.env.ODDS_API_KEY), database, timestamp: new Date().toISOString() });
    }

    if (path === '/api/live-odds') {
      if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      if (!process.env.ODDS_API_KEY) return send(res, 503, { error: 'ODDS_API_NOT_CONFIGURED' });
      const sport = url.searchParams.get('sport') || 'soccer_epl';
      const upstream = await fetch(`https://api.the-odds-api.com/v4/sports/${encodeURIComponent(sport)}/odds/?apiKey=${encodeURIComponent(process.env.ODDS_API_KEY)}&regions=eu,uk&markets=h2h&oddsFormat=decimal`);
      const data = await upstream.json().catch(() => ({}));
      return send(res, upstream.status, upstream.ok ? { ok: true, events: data } : { error: 'ODDS_API_REQUEST_FAILED' });
    }

    const user = await authenticatedUser(pool, req);
    if (!user) return send(res, 401, { error: 'AUTHENTICATION_REQUIRED' });

    if (path === '/api/account-sync' && req.method === 'GET') {
      const balance = await pool.query('SELECT available_balance FROM user_balances WHERE user_id = $1', [user.id]);
      return send(res, 200, { ok: true, userId: user.id, email: user.email, availableBalance: String(balance.rows[0]?.available_balance ?? '0.0000') });
    }

    if (path === '/api/account-sync' && req.method === 'POST') {
      const body = await readJson(req);
      const fullName = String(body.fullName || '').trim().slice(0, 160);
      const wallet = String(body.userWallet || body.withdrawalWallet || '').trim().slice(0, 128);
      if (!fullName || !wallet) return send(res, 400, { error: 'FULL_NAME_AND_WALLET_REQUIRED' });
      await pool.query(`INSERT INTO user_profiles (user_id,email,full_name,kyc_hash,withdrawal_wallet,kyc_locked,metadata) VALUES ($1,$2,$3,$4,$5,false,'{}'::jsonb) ON CONFLICT (user_id) DO UPDATE SET full_name=EXCLUDED.full_name, withdrawal_wallet=EXCLUDED.withdrawal_wallet`, [user.id, user.email, fullName, crypto.createHash('sha256').update(`${user.id}:${user.email}`).digest('hex'), wallet]);
      return send(res, 200, { ok: true, userId: user.id, email: user.email });
    }

    if (path === '/api/settle' && req.method === 'GET') {
      const result = await pool.query('SELECT * FROM bet_settlements WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [user.id]);
      return send(res, 200, { ok: true, settlements: result.rows, source: 'POSTGRES_LEDGER' });
    }

    if (path === '/api/withdraw' && req.method === 'GET') {
      const result = await pool.query('SELECT id,user_id,amount,rail,user_wallet,settlement_wallet,status,tx_ref,created_at,approved_at FROM withdrawal_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [user.id]);
      return send(res, 200, { ok: true, withdrawals: result.rows });
    }

    if (path === '/api/withdraw' && req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const rail = String(body.rail || 'SOLANA').toUpperCase();
      const wallet = String(body.destinationWallet || body.userWallet || '').trim();
      if (!Number.isFinite(amount) || amount < 100) return send(res, 400, { error: 'INVALID_WITHDRAWAL_AMOUNT', minAmount: 100 });
      if (!wallet) return send(res, 400, { error: 'DESTINATION_WALLET_REQUIRED' });
      if (!['SOLANA','SMART_CHAIN','HOT_WALLET','CARD_RAIL'].includes(rail)) return send(res, 400, { error: 'UNSUPPORTED_RAIL' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const balance = await client.query('SELECT profit_balance FROM user_balances WHERE user_id=$1 FOR UPDATE', [user.id]);
        if (!balance.rows.length || Number(balance.rows[0].profit_balance) < amount) { await client.query('ROLLBACK'); return send(res, 409, { error: 'INSUFFICIENT_PROFIT_BALANCE' }); }
        await client.query('UPDATE user_balances SET profit_balance=profit_balance-$2::numeric, updated_at=now() WHERE user_id=$1', [user.id, amount.toFixed(4)]);
        const txRef = `wdraw_${crypto.randomUUID()}`;
        const result = await client.query(`INSERT INTO withdrawal_requests (user_id,amount,rail,user_wallet,settlement_wallet,contract_or_program_ref,status,tx_ref) VALUES ($1,$2::numeric,$3,$4,$5,$5,'PENDING_MANUAL_APPROVAL',$6) RETURNING id,status,created_at`, [user.id, amount.toFixed(4), rail, wallet, process.env.HOT_WALLET_ADDRESS || DEFAULT_SETTLEMENT_WALLET, txRef]);
        await client.query('COMMIT');
        return send(res, 201, { ok: true, withdrawalId: result.rows[0].id, txRef, status: result.rows[0].status });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }

    if (path === '/api/wager-place' && req.method === 'POST') {
      const body = await readJson(req);
      const stake = Number(body.stakeAmount ?? body.amount);
      const odds = Number(body.oddsOrMultiplier ?? body.multiplier);
      const key = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
      const selections = Array.isArray(body.selections) ? body.selections : [];
      if (!key || key.length > 128 || !Number.isFinite(stake) || stake <= 0 || !Number.isFinite(odds) || odds <= 1 || selections.length < 1 || selections.length > 20) return send(res, 400, { error: 'INVALID_WAGER' });
      const requestHash = crypto.createHash('sha256').update(JSON.stringify({ stake, odds, selections })).digest('hex');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const previous = await client.query('SELECT * FROM bet_history WHERE user_id=$1 AND idempotency_key=$2', [user.id, key]);
        if (previous.rows.length) { await client.query('COMMIT'); return send(res, 200, { ok: true, wager: previous.rows[0], status: previous.rows[0].outcome, idempotentReplay: true }); }
        const debited = await client.query('UPDATE user_balances SET available_balance=available_balance-$2::numeric, updated_at=now() WHERE user_id=$1 AND available_balance >= $2::numeric RETURNING available_balance', [user.id, stake.toFixed(4)]);
        if (!debited.rowCount) { await client.query('ROLLBACK'); return send(res, 409, { error: 'INSUFFICIENT_BALANCE' }); }
        const wager = await client.query(`INSERT INTO bet_history (user_id,idempotency_key,request_hash,market_type,stake_amount,odds_or_multiplier,payout_amount,outcome,selections) VALUES ($1,$2,$3,$4,$5::numeric,$6::numeric,0,'PENDING',$7::jsonb) RETURNING *`, [user.id,key,requestHash,String(body.marketType || 'SPORTS_SINGLE').slice(0,24),stake.toFixed(4),odds.toFixed(4),JSON.stringify(selections)]);
        await client.query('COMMIT');
        return send(res, 201, { ok: true, wager: wager.rows[0], status: 'PENDING', availableBalance: debited.rows[0].available_balance });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }

    if (path === '/api/round' && req.method === 'GET') return send(res, 200, { ok: true, runtime: 'RENDER_WEB_SERVICE', rtp: '96.00%', hashAlgorithm: 'HMAC_SHA256' });
    if (path === '/api/approve-withdrawal' && req.method === 'POST') {
      const secret = process.env.WITHDRAWAL_APPROVAL_SECRET || '';
      if (!secret || req.headers['x-admin-key'] !== secret) return send(res, 401, { error: 'UNAUTHORIZED_APPROVER' });
      const body = await readJson(req);
      const id = Number(body.withdrawalId);
      const result = await pool.query("UPDATE withdrawal_requests SET status=$2, approved_at=now(), tx_ref=COALESCE($3,tx_ref) WHERE id=$1 AND status='PENDING_MANUAL_APPROVAL' RETURNING id,status", [id, String(body.decision || 'APPROVE').toUpperCase() === 'REJECT' ? 'REJECTED' : 'APPROVED', body.txHash || null]);
      if (!result.rowCount) return send(res, 404, { error: 'WITHDRAWAL_NOT_FOUND_OR_FINALIZED' });
      return send(res, 200, { ok: true, ...result.rows[0] });
    }

    return send(res, 404, { error: 'API_ROUTE_NOT_FOUND' });
  } catch (error) {
    console.error('API error:', error);
    if (error?.message === 'REQUEST_TOO_LARGE') return send(res, 413, { error: 'REQUEST_TOO_LARGE' });
    if (error instanceof SyntaxError) return send(res, 400, { error: 'INVALID_JSON_BODY' });
    return send(res, 500, { error: 'INTERNAL_SERVER_ERROR' });
  }
}

const server = http.createServer(route);
initializeAuth(pool)
  .then(() => server.listen(port, '0.0.0.0', () => console.log(`Sovereign Bet Render API listening on ${port}`)))
  .catch((error) => { console.error('Render API database initialization failed:', error); process.exit(1); });
