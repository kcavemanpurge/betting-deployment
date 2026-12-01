import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

test('Firebase ID token verification initializes with only a project ID', async () => {
  const app = initializeApp({ projectId: 'sovereign-bet-auth-test' }, 'firebase-auth-test');
  try {
    await assert.rejects(
      getAuth(app).verifyIdToken('not-a-jwt'),
      (error: unknown) => error instanceof Error &&
        'code' in error && error.code === 'auth/argument-error'
    );
  } finally {
    await deleteApp(app);
  }
});
