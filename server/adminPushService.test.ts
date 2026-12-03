import assert from 'node:assert/strict';
import test from 'node:test';
import { DomainError } from './settlement.js';
import { parseAdminPushSubscription } from './adminPushService.js';

const subscription = {
  endpoint: 'https://fcm.googleapis.com/subscription/opaque',
  expirationTime: null,
  keys: {
    p256dh: 'public-key',
    auth: 'auth-secret'
  }
};

test('admin push subscriptions accept HTTPS endpoints with browser keys', () => {
  assert.deepEqual(parseAdminPushSubscription(subscription), subscription);
});

test('admin push subscriptions reject insecure endpoints and extra fields', () => {
  assert.throws(
    () => parseAdminPushSubscription({ ...subscription, endpoint: 'http://fcm.googleapis.com/sub' }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
  assert.throws(
    () => parseAdminPushSubscription({ ...subscription, endpoint: 'https://internal.example.test/sub' }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
  assert.throws(
    () => parseAdminPushSubscription({ ...subscription, extra: 'unexpected' }),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
});
