import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import express from 'express';
import type { Pool } from 'pg';
import { createApiRouter } from './router.js';
import type { AdminPushService } from './adminPushService.js';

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

test('all withdrawal review and push registration APIs require an admin claim', async (context) => {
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
