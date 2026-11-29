import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const TOKEN_TTL_DAYS = 30;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export async function initializeAuth(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS render_users (
      id text PRIMARY KEY,
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      display_name text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS render_sessions (
      token_hash text PRIMARY KEY,
      user_id text NOT NULL REFERENCES render_users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS render_sessions_expiry_idx ON render_sessions(expires_at);
  `);
}

async function hashPassword(password, salt) {
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return key.toString('hex');
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function bearer(req) {
  const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(req.headers.authorization || '');
  return match?.[1] || '';
}

export async function authenticatedUser(pool, req) {
  const token = bearer(req);
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name
       FROM render_sessions s JOIN render_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenDigest(token)]
  );
  return result.rows[0] || null;
}

export async function handleAuth(pool, req, res, path, readJson, send) {
  if (path === '/api/auth/register' && req.method === 'POST') {
    let body;
    try { body = await readJson(req); } catch { return send(res, 400, { error: 'INVALID_REQUEST' }); }
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.displayName || '').trim().slice(0, 100);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return send(res, 400, { error: 'VALID_EMAIL_REQUIRED' });
    if (password.length < 10 || password.length > 128) return send(res, 400, { error: 'PASSWORD_MUST_BE_10_TO_128_CHARACTERS' });
    const userId = `usr_${crypto.randomUUID().replaceAll('-', '')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = `${salt}:${await hashPassword(password, salt)}`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO render_users (id, email, password_hash, display_name) VALUES ($1, $2, $3, $4)', [userId, email, passwordHash, displayName]);
      await client.query('INSERT INTO user_balances (user_id, available_balance, updated_at) VALUES ($1, 0, now()) ON CONFLICT (user_id) DO NOTHING', [userId]);
      await client.query('COMMIT');
      return await createSession(pool, res, { id: userId, email, display_name: displayName });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') return send(res, 409, { error: 'EMAIL_ALREADY_REGISTERED' });
      console.error('Registration failed:', error);
      return send(res, 500, { error: 'ACCOUNT_CREATION_FAILED' });
    } finally { client.release(); }
  }

  if (path === '/api/auth/login' && req.method === 'POST') {
    let body;
    try { body = await readJson(req); } catch { return send(res, 400, { error: 'INVALID_REQUEST' }); }
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const result = await pool.query('SELECT id, email, password_hash, display_name FROM render_users WHERE email = $1', [email]);
    const user = result.rows[0];
    if (!user || password.length > 128) return send(res, 401, { error: 'INVALID_EMAIL_OR_PASSWORD' });
    const [salt, expected] = user.password_hash.split(':');
    const actual = await hashPassword(password, salt);
    const valid = expected && expected.length === actual.length && crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
    if (!valid) return send(res, 401, { error: 'INVALID_EMAIL_OR_PASSWORD' });
    return createSession(pool, res, user);
  }

  if (path === '/api/auth/me' && req.method === 'GET') {
    const user = await authenticatedUser(pool, req);
    if (!user) return send(res, 401, { error: 'AUTHENTICATION_REQUIRED' });
    const balance = await pool.query('SELECT available_balance FROM user_balances WHERE user_id = $1', [user.id]);
    return send(res, 200, { ok: true, user: publicUser(user, balance.rows[0]?.available_balance) });
  }

  if (path === '/api/auth/logout' && req.method === 'POST') {
    const token = bearer(req);
    if (token) await pool.query('DELETE FROM render_sessions WHERE token_hash = $1', [tokenDigest(token)]);
    return send(res, 200, { ok: true });
  }

  return false;
}

function publicUser(user, balance) {
  return { id: user.id, userId: user.id, email: user.email, displayName: user.display_name || '', balance: String(balance ?? '0.0000') };
}

async function createSession(pool, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO render_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 * interval \'1 day\'))', [tokenDigest(token), user.id, TOKEN_TTL_DAYS]);
  const balance = await pool.query('SELECT available_balance FROM user_balances WHERE user_id = $1', [user.id]);
  return res._send(201, { ok: true, token, expiresInDays: TOKEN_TTL_DAYS, user: publicUser(user, balance.rows[0]?.available_balance) });
}
