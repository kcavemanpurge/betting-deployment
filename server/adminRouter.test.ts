import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import express from 'express';
import type { Pool } from 'pg';
import { createApiRouter } from './router.js';
import type { AdminPushService } from './adminPushService.js';
import { OFFICIAL_SOLANA_USDT_MINT } from './withdrawals.js';

function regularUserToken(): DecodedIdToken {
  return {
    aud: 'test-project',
    auth_time: 1,
    uid: 'user-1',
    email: 'user@example.test',
    email_verified: true,
    exp: 999_999_999,
    iat: 1,
    iss: 'https://securetoken.google.com/test-project',
    sub: 'user-1',
    firebase: {
      identities: { email: ['user@example.test'] },
      sign_in_provider: 'password'
    }
  };
}

function adminUserToken(): DecodedIdToken {
  return { ...regularUserToken(), admin: true };
}

test('all admin review, operations, and push APIs require an admin claim', async (context) => {
  const app = express();
  app.use(express.json());
  const pushService = {
    getPublicKey: () => 'unused',
    saveSubscription: async () => {},
    removeSubscription: async () => {},
    notifyWithdrawal: async () => {}
  } as unknown as AdminPushService;
  app.use('/api', createApiRouter(
    {} as Pool,
    async (token) => {
      if (token !== 'valid-user-token') throw new Error('Invalid token.');
      return regularUserToken();
    },
    () => 0.06,
    pushService,
    async () => {}
  ));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  context.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const unauthenticated = await fetch(`${baseUrl}/api/admin/withdrawals/pending`);
  assert.equal(unauthenticated.status, 401);

  const requests: Array<{ path: string; method: string; body?: object }> = [
    { path: '/api/admin/operations/health', method: 'GET' },
    { path: '/api/admin/withdrawals/activity', method: 'GET' },
    { path: '/api/admin/withdrawals/pending', method: 'GET' },
    { path: '/api/admin/push/vapid-public-key', method: 'GET' },
    { path: '/api/admin/push/subscriptions', method: 'POST', body: {} },
    {
      path: '/api/admin/withdrawals/00000000-0000-4000-8000-000000000001/approve',
      method: 'POST',
      body: {}
    },
    {
      path: '/api/admin/withdrawals/00000000-0000-4000-8000-000000000001/reject',
      method: 'POST',
      body: { reason: 'Reason' }
    }
  ];

  for (const request of requests) {
    const response = await fetch(`${baseUrl}${request.path}`, {
      method: request.method,
      headers: {
        Authorization: 'Bearer valid-user-token',
        ...(request.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: request.body ? JSON.stringify(request.body) : undefined
    });
    assert.equal(response.status, 403, `${request.method} ${request.path} must reject non-admin users`);
  }
});

test('admin withdrawal activity exposes lifecycle state without signed transaction bytes', async (context) => {
  let queriedSql = '';
  const pool = {
    async query(sql: string) {
      queriedSql = sql;
      return {
        rows: [{
          withdrawal_id: '00000000-0000-4000-8000-000000000001',
          user_id: 'user-1',
          amount_units: '1000000',
          destination_address: 'SolanaDestination1111111111111111111111111',
          status: 'BROADCAST',
          created_at: new Date('2026-01-01T00:00:00.000Z'),
          approved_by: 'admin-1',
          approved_at: new Date('2026-01-01T00:01:00.000Z'),
          rejected_by: null,
          rejected_at: null,
          rejection_reason: null,
          dispatch_signature: 'solana-signature',
          broadcast_at: new Date('2026-01-01T00:02:00.000Z'),
          confirmed_at: null,
          dispatch_error: null,
          email: 'user@example.test',
          first_name: 'Test',
          last_name: 'User'
        }],
        rowCount: 1
      };
    }
  } as unknown as Pool;
  const pushService = {
    getPublicKey: () => 'unused',
    saveSubscription: async () => {},
    removeSubscription: async () => {},
    notifyWithdrawal: async () => {}
  } as unknown as AdminPushService;
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter(
    pool,
    async (token) => {
      if (token !== 'valid-admin-token') throw new Error('Invalid token.');
      return adminUserToken();
    },
    () => 0.06,
    pushService,
    async () => {}
  ));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  context.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/withdrawals/activity`, {
    headers: { Authorization: 'Bearer valid-admin-token' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const payload = await response.json() as {
    withdrawals: Array<Record<string, unknown>>;
  };
  assert.equal(payload.withdrawals[0]?.status, 'BROADCAST');
  assert.equal(payload.withdrawals[0]?.amount, '100.0000');
  assert.equal(payload.withdrawals[0]?.dispatchSignature, 'solana-signature');
  assert.equal(payload.withdrawals[0]?.broadcastAt, '2026-01-01T00:02:00.000Z');
  assert.equal('dispatchTransaction' in (payload.withdrawals[0] ?? {}), false);
  assert.match(queriedSql, /WHERE w\.status <> 'PENDING_ADMIN_REVIEW'/i);
  assert.doesNotMatch(queriedSql, /dispatch_transaction/i);
});

test('admin operations health reports SQL failure without exposing raw error details', async (context) => {
  const app = express();
  const pushService = {
    getPublicKey: () => 'unused',
    saveSubscription: async () => {},
    removeSubscription: async () => {},
    notifyWithdrawal: async () => {}
  } as unknown as AdminPushService;
  app.use('/api', createApiRouter(
    {
      async query() {
        throw new Error('private database connection string');
      }
    } as unknown as Pool,
    async (token) => {
      if (token !== 'valid-admin-token') throw new Error('Invalid token.');
      return adminUserToken();
    },
    () => 0.06,
    pushService,
    async () => {}
  ));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  context.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/operations/health`, {
    headers: { Authorization: 'Bearer valid-admin-token' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const responseText = await response.text();
  assert.doesNotMatch(responseText, /private database connection string/);
  const payload = JSON.parse(responseText) as {
    status: string;
    database: { status: string; latencyMs: number | null };
    workers: Array<{ name: string; state: string }>;
  };
  assert.equal(payload.status, 'degraded');
  assert.equal(payload.database.status, 'unavailable');
  assert.equal(payload.database.latencyMs, null);
  assert.ok(payload.workers.some((worker) => worker.name === 'sports-results'));
});

test('withdrawal API returns 201 for a new request and 200 for an idempotent retry', async (context) => {
  let savedWithdrawal: Record<string, unknown> | null = null;
  let withdrawalStatus = 'PENDING_ADMIN_REVIEW';
  let insertCount = 0;
  let debitCount = 0;
  let ledgerCount = 0;
  const client = {
    async query(sql: string, values?: unknown[]) {
      if (sql.includes('INSERT INTO users')) return { rows: [], rowCount: 0 };
      if (sql.includes('UPDATE users SET email')) {
        return {
          rows: [{
            firebase_uid: 'user-1',
            email: 'user@example.test',
            promo_balance: '10000000',
            withdrawable_balance: '2000000'
          }],
          rowCount: 1
        };
      }
      if (sql.startsWith('SELECT withdrawal_id, amount_units')) {
        return {
          rows: savedWithdrawal ? [savedWithdrawal] : [],
          rowCount: savedWithdrawal ? 1 : 0
        };
      }
      if (sql.includes('SELECT withdrawable_balance')) {
        return { rows: [{ withdrawable_balance: '2000000' }], rowCount: 1 };
      }
      if (sql.includes('SELECT w.status, k.status AS kyc_status')) {
        return {
          rows: [{ status: withdrawalStatus, kyc_status: 'APPROVED' }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM kyc_submissions')) {
        return { rows: [{ status: 'APPROVED' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO withdrawal_requests')) {
        insertCount += 1;
        savedWithdrawal = {
          withdrawal_id: '00000000-0000-4000-8000-000000000001',
          amount_units: values?.[1],
          destination_address: values?.[2],
          token_mint: values?.[3],
          status: 'PENDING_ADMIN_REVIEW',
          request_hash: values?.[5],
          dispatch_nonce: '00000000-0000-4000-8000-000000000002',
          dispatch_signature: null,
          created_at: new Date('2026-12-01T00:00:00.000Z')
        };
        return { rows: [savedWithdrawal], rowCount: 1 };
      }
      if (sql.includes('SET withdrawable_balance = withdrawable_balance -')) {
        debitCount += 1;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO ledger_entries')) {
        ledgerCount += 1;
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE withdrawal_requests')) {
        withdrawalStatus = 'APPROVED_PENDING_DISPATCH';
        return {
          rows: [{ withdrawal_id: '00000000-0000-4000-8000-000000000001' }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const pushService = {
    getPublicKey: () => 'unused',
    saveSubscription: async () => {},
    removeSubscription: async () => {},
    notifyWithdrawal: async () => {}
  } as unknown as AdminPushService;
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter(
    pool,
    async (token) => {
      if (token === 'valid-user-token') return regularUserToken();
      if (token === 'valid-admin-token') return adminUserToken();
      throw new Error('Invalid token.');
    },
    () => 0.06,
    pushService,
    async () => {}
  ));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  context.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const request = () => fetch(`http://127.0.0.1:${address.port}/api/wallet/withdraw`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer valid-user-token',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'withdrawal-flow-200-test'
    },
    body: JSON.stringify({
      amount: '100.0000',
      destinationAddress: OFFICIAL_SOLANA_USDT_MINT
    })
  });

  const created = await request();
  const retry = await request();
  assert.equal(created.status, 201);
  assert.equal(retry.status, 200);
  const createdPayload = await created.json() as { withdrawal: { withdrawalId: string } };
  const retryPayload = await retry.json() as { withdrawal: { withdrawalId: string } };
  assert.equal(retryPayload.withdrawal.withdrawalId, createdPayload.withdrawal.withdrawalId);
  assert.equal(insertCount, 1);
  assert.equal(debitCount, 1);
  assert.equal(ledgerCount, 1);

  const approval = await fetch(
    `http://127.0.0.1:${address.port}/api/admin/withdrawals/00000000-0000-4000-8000-000000000001/approve`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json'
      },
      body: '{}'
    }
  );
  assert.equal(approval.status, 202);
  const approvalPayload = await approval.json() as { withdrawal: { status: string } };
  assert.equal(approvalPayload.withdrawal.status, 'APPROVED_PENDING_DISPATCH');
});
