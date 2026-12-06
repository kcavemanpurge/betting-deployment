import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { WebSocket, type RawData } from 'ws';
import { AdminRealtime } from './adminRealtime.js';

function decodedToken(admin: boolean): DecodedIdToken {
  return {
    aud: 'test-project',
    auth_time: 1,
    uid: admin ? 'admin-1' : 'user-1',
    email: 'operator@example.test',
    email_verified: true,
    phone_number: '+15555550123',
    admin,
    exp: 999_999_999,
    iat: 1,
    iss: 'https://securetoken.google.com/test-project',
    sub: admin ? 'admin-1' : 'user-1',
    firebase: {
      identities: { email: ['operator@example.test'] },
      sign_in_provider: 'password'
    }
  } as DecodedIdToken;
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for admin event.')), 2000);
    socket.once('message', (data: RawData) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()));
    });
  });
}

function nextClose(socket: WebSocket): Promise<{ code: number }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for socket close.')), 2000);
    socket.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code });
    });
  });
}

test('admin WebSocket rejects non-admins and broadcasts only after an admin handshake', async (context) => {
  const server = createServer();
  const realtime = new AdminRealtime(
    server,
    new Set(),
    async (token) => {
      if (token === 'admin-token') return decodedToken(true);
      if (token === 'user-token') return decodedToken(false);
      throw new Error('Invalid token.');
    }
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `ws://127.0.0.1:${address.port}/ws/admin`;

  context.after(async () => {
    realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const denied = new WebSocket(url);
  await new Promise<void>((resolve) => denied.once('open', resolve));
  const deniedClosed = nextClose(denied);
  denied.send(JSON.stringify({ type: 'authenticate', token: 'user-token' }));
  assert.equal((await deniedClosed).code, 1008);

  const admin = new WebSocket(url);
  await new Promise<void>((resolve) => admin.once('open', resolve));
  const ready = nextMessage(admin);
  admin.send(JSON.stringify({ type: 'authenticate', token: 'admin-token' }));
  assert.deepEqual(await ready, { type: 'ready' });

  const alert = nextMessage(admin);
  realtime.publish({
    type: 'NEW_WITHDRAWAL_REQUEST',
    withdrawalId: 'request-1',
    createdAt: '2026-12-03T00:00:00.000Z'
  });
  assert.deepEqual(await alert, {
    type: 'NEW_WITHDRAWAL_REQUEST',
    withdrawalId: 'request-1',
    createdAt: '2026-12-03T00:00:00.000Z'
  });
  admin.close();
});
