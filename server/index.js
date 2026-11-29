import crypto from 'node:crypto';
import http from 'node:http';
import { Pool } from '@neondatabase/serverless';
import { authenticatedUser, handleAuth, initializeAuth } from './auth.js';

const WALLET = process.env.RENDER_ODDS_WALLET_ADDRESS || process.env.HOT_WALLET_ADDRESS || '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m';
const pool = new Pool({ connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL, max: 10 });
const port = Number(process.env.PORT || 10000);
const responseHeaders = {
  'Access-Control-Allow-Origin': process.env.FRONTEND_ORIGIN || '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-idempotency-key, x-admin-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};
function send(res, status, body) {
  res.writeHead(status, responseHeaders);
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 32000) throw Object.assign(new Error('REQUEST_TOO_LARGE'), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}
const decimal = (n) => Number(n).toFixed(4);

async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  let path = url.pathname.replace(/\/$/, '') || '/';
  if (path.startsWith('/.netlify/functions/')) path = `/api/${path.slice('/.netlify/functions/'.length)}`;
  if (req.method === 'OPTIONS') { res.writeHead(204, responseHeaders); return res.end(); }
  try {
    const authResult = await handleAuth(pool, req, path, readJson, (status, body) => send(res, status, body));
    if (authResult !== false) return;

    if (path === '/health' || path === '/api/health') return send(res, 200, { ok: true, service: 'sovereign-bet-render-api' });
    if (path === '/api/system') {
      const command = req.method === 'GET' ? (url.searchParams.get('command') || 'status') : (await readJson(req)).command || 'status';
      let database = { status: 'CONNECTED', latencyMs: 0, totalSettlements: 0 };
      try {
        const start = Date.now();
        const query = await pool.query('SELECT count(*) AS count FROM bet_settlements');
        database.latencyMs = Date.now() - start;
        database.totalSettlements = Number(query.rows[0]?.count || 0);
      } catch { database.status = 'ERROR'; }
      return send(res, 200, { ok: true, command, runtime: 'RENDER_WEB_SERVICE', settlementWallet: WALLET, oddsFeedConfigured: Boolean(process.env.ODDS_API_KEY), database });
    }
    if (path === '/api/live-odds' || path === '/api/live-events' || path === '/api/sports-catalog') {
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
      const balance = await pool.query('SELECT available_balance FROM user_balances WHERE user_id=$1', [user.id]);
      return send(res, 200, { ok: true, userId: user.id, email: user.email, availableBalance: String(balance.rows[0]?.available_balance ?? 0) });
    }
    if (path === '/api/account-sync' && req.method === 'POST') {
      const body = await readJson(req);
      const fullName = String(body.fullName || '').trim().slice(0, 160);
      const wallet = String(body.userWallet || body.withdrawalWallet || '').trim().slice(0, 128);
      if (!fullName || !wallet) return send(res, 400, { error: 'FULL_NAME_AND_WALLET_REQUIRED' });
      const kycHash = crypto.createHash('sha256').update(`${user.id}:${user.email}`).digest('hex');
      await pool.query(`INSERT INTO user_profiles (user_id,email,full_name,kyc_hash,withdrawal_wallet,kyc_locked,metadata) VALUES ($1,$2,$3,$4,$5,false,'{}'::jsonb) ON CONFLICT (user_id) DO UPDATE SET full_name=EXCLUDED.full_name,withdrawal_wallet=EXCLUDED.withdrawal_wallet`, [user.id,user.email,fullName,kycHash,wallet]);
      return send(res, 200, { ok: true, userId: user.id });
    }
    if (path === '/api/settle' && req.method === 'GET') {
      const result = await pool.query('SELECT * FROM bet_settlements WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [user.id]);
      return send(res, 200, { ok: true, settlements: result.rows, source: 'POSTGRES_LEDGER' });
    }
    if (path === '/api/settle' && req.method === 'POST') {
      const body = await readJson(req);
      const sessionId = String(body.sessionId || body.session_id || '').trim();
      const stake = Number(body.wagerAmount ?? body.stakeAmount);
      const multiplier = Number(body.multiplier);
      if (!sessionId || sessionId.length > 64 || !Number.isFinite(stake) || stake <= 0 || !Number.isFinite(multiplier) || multiplier < 1 || multiplier > 10000) return send(res, 400, { error: 'INVALID_SETTLEMENT' });
      const key = `flight:${user.id}:${sessionId}`;
      const existing = await pool.query('SELECT * FROM bet_settlements WHERE idempotency_key=$1', [key]);
      if (existing.rows.length) return send(res, 200, { ok: true, settlement: existing.rows[0], settlementId: existing.rows[0].id, idempotentReplay: true });
      const payout = decimal(stake * multiplier);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const current = await client.query('SELECT available_balance FROM user_balances WHERE user_id=$1 FOR UPDATE', [user.id]);
        if (!current.rows.length || Number(current.rows[0].available_balance) < stake) { await client.query('ROLLBACK'); return send(res, 409, { error: 'INSUFFICIENT_BALANCE' }); }
        const updated = await client.query('UPDATE user_balances SET available_balance=available_balance-$2::numeric+$3::numeric, profit_balance=profit_balance+GREATEST($3::numeric-$2::numeric,0), updated_at=now() WHERE user_id=$1 RETURNING available_balance', [user.id,decimal(stake),payout]);
        const record = await client.query(`INSERT INTO bet_settlements (idempotency_key,session_id,user_id,wager_amount,multiplier,payout_amount,outcome,status) VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6::numeric,'WON','SETTLED') RETURNING *`, [key,sessionId,user.id,decimal(stake),decimal(multiplier),payout]);
        await client.query('COMMIT');
        return send(res, 200, { ok: true, settlement: record.rows[0], settlementId: record.rows[0].id, availableBalance: updated.rows[0].available_balance, timestamp: record.rows[0].created_at });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }
    if (path === '/api/round' && req.method === 'GET') return send(res, 200, { ok: true, runtime: 'RENDER_WEB_SERVICE', rtp: '96.00%', hashAlgorithm: 'HMAC_SHA256' });
    if (path === '/api/round' && req.method === 'POST') {
      const body = await readJson(req);
      const stake = Number(body.wagerAmount);
      const target = Number(body.targetOdds || 2);
      if (!Number.isFinite(stake) || stake <= 0 || !Number.isFinite(target) || target < 1.01) return send(res, 400, { error: 'INVALID_ROUND_REQUEST' });
      const seed = crypto.randomBytes(32).toString('hex');
      const clientSeed = `${user.id}:${crypto.randomUUID()}`;
      const hmac = crypto.createHmac('sha256', seed).update(clientSeed).digest('hex');
      const roll = Number.parseInt(hmac.slice(0, 13), 16) / 2 ** 52;
      const crashMultiplier = roll < 0.04 ? 1 : Math.min(100, Number((0.96 / (1 - roll)).toFixed(2)));
      return send(res, 200, { ok: true, roundId: crypto.randomUUID(), userId: user.id, wagerAmount: stake, targetOdds: target, crashMultiplier, isAutoWin: target <= crashMultiplier, clientSeed, serverSeedHash: crypto.createHash('sha256').update(seed).digest('hex'), serverSeed: seed, timestamp: new Date().toISOString() });
    }
    if (path === '/api/wager-place' && req.method === 'POST') {
      const body = await readJson(req);
      const stake = Number(body.stakeAmount ?? body.amount);
      const odds = Number(body.oddsOrMultiplier ?? body.multiplier);
      const key = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
      const selections = Array.isArray(body.selections) ? body.selections : [];
      if (!key || key.length > 128 || !Number.isFinite(stake) || stake <= 0 || !Number.isFinite(odds) || odds <= 1 || selections.length < 1 || selections.length > 20) return send(res, 400, { error: 'INVALID_WAGER' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const existing = await client.query('SELECT * FROM bet_history WHERE user_id=$1 AND idempotency_key=$2', [user.id,key]);
        if (existing.rows.length) { await client.query('COMMIT'); return send(res, 200, { ok: true, wager: existing.rows[0], status: existing.rows[0].outcome, idempotentReplay: true }); }
        const balance = await client.query('UPDATE user_balances SET available_balance=available_balance-$2::numeric, updated_at=now() WHERE user_id=$1 AND available_balance >= $2::numeric RETURNING available_balance', [user.id,decimal(stake)]);
        if (!balance.rowCount) { await client.query('ROLLBACK'); return send(res, 409, { error: 'INSUFFICIENT_BALANCE' }); }
        const hash = crypto.createHash('sha256').update(JSON.stringify({ stake, odds, selections })).digest('hex');
        const wager = await client.query(`INSERT INTO bet_history (user_id,idempotency_key,request_hash,market_type,stake_amount,odds_or_multiplier,payout_amount,outcome,selections) VALUES ($1,$2,$3,$4,$5::numeric,$6::numeric,0,'PENDING',$7::jsonb) RETURNING *`, [user.id,key,hash,String(body.marketType || 'SPORTS_SINGLE').slice(0,24),decimal(stake),decimal(odds),JSON.stringify(selections)]);
        await client.query('COMMIT');
        return send(res, 201, { ok: true, wager: wager.rows[0], status: 'PENDING', availableBalance: balance.rows[0].available_balance });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }
    if (path === '/api/withdraw' && req.method === 'GET') {
      const result = await pool.query('SELECT * FROM withdrawal_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [user.id]);
      return send(res, 200, { ok: true, withdrawals: result.rows });
    }
    if (path === '/api/withdraw' && req.method === 'POST') {
      const body = await readJson(req);
      const amount = Number(body.amount);
      const rail = String(body.rail || 'SOLANA').toUpperCase();
      const destination = String(body.destinationWallet || body.userWallet || body.cardNumber || '').trim();
      if (!Number.isFinite(amount) || amount < 100) return send(res, 400, { error: 'INVALID_WITHDRAWAL_AMOUNT', minAmount: 100 });
      if (!destination) return send(res, 400, { error: 'DESTINATION_WALLET_REQUIRED' });
      if (!['SOLANA','SMART_CHAIN','HOT_WALLET','CARD_RAIL'].includes(rail)) return send(res, 400, { error: 'UNSUPPORTED_RAIL' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const balance = await client.query('SELECT profit_balance FROM user_balances WHERE user_id=$1 FOR UPDATE', [user.id]);
        if (!balance.rows.length || Number(balance.rows[0].profit_balance) < amount) { await client.query('ROLLBACK'); return send(res, 409, { error: 'INSUFFICIENT_PROFIT_BALANCE' }); }
        await client.query('UPDATE user_balances SET profit_balance=profit_balance-$2::numeric, updated_at=now() WHERE user_id=$1', [user.id,decimal(amount)]);
        const txRef = `wdraw_${crypto.randomUUID()}`;
        const inserted = await client.query(`INSERT INTO withdrawal_requests (user_id,amount,rail,user_wallet,settlement_wallet,contract_or_program_ref,status,tx_ref) VALUES ($1,$2::numeric,$3,$4,$5,$5,'PENDING_MANUAL_APPROVAL',$6) RETURNING id,status`, [user.id,decimal(amount),rail,destination,WALLET,txRef]);
        await client.query('COMMIT');
        return send(res, 201, { ok: true, withdrawalId: inserted.rows[0].id, txRef, status: inserted.rows[0].status });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
    }
    if (path === '/api/approve-withdrawal' && req.method === 'POST') {
      if (!process.env.WITHDRAWAL_APPROVAL_SECRET || req.headers['x-admin-key'] !== process.env.WITHDRAWAL_APPROVAL_SECRET) return send(res, 401, { error: 'UNAUTHORIZED_APPROVER' });
      const body = await readJson(req);
      const result = await pool.query("UPDATE withdrawal_requests SET status=$2,approved_at=now(),tx_ref=COALESCE($3,tx_ref) WHERE id=$1 AND status='PENDING_MANUAL_APPROVAL' RETURNING id,status", [Number(body.withdrawalId),String(body.decision).toUpperCase()==='REJECT'?'REJECTED':'APPROVED',body.txHash || null]);
      if (!result.rowCount) return send(res, 404, { error: 'WITHDRAWAL_NOT_FOUND_OR_FINALIZED' });
      return send(res, 200, { ok: true, ...result.rows[0] });
    }
    return send(res, 404, { error: 'API_ROUTE_NOT_FOUND' });
  } catch (error) {
    console.error('Render API error:', error);
    return send(res, error.status || (error instanceof SyntaxError ? 400 : 500), { error: error.status === 413 ? 'REQUEST_TOO_LARGE' : error instanceof SyntaxError ? 'INVALID_JSON_BODY' : 'INTERNAL_SERVER_ERROR' });
  }
}

const server = http.createServer(route);
initializeAuth(pool)
  .then(() => server.listen(port, '0.0.0.0', () => console.log(`Sovereign Bet Render API listening on ${port}`)))
  .catch((error) => { console.error('Database initialization failed:', error); process.exit(1); });
