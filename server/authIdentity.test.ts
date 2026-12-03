import assert from 'node:assert/strict';
import test from 'node:test';
import { isSupportedVerifiedIdentity } from './authIdentity.js';

const verifiedClaims = {
  uid: 'user-1',
  email: 'user@example.com',
  emailVerified: true
};

test('verified Google and email/password identities are supported', () => {
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, signInProvider: 'google.com' }), true);
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, signInProvider: 'password' }), true);
});

test('unverified, incomplete, and unsupported identities are rejected', () => {
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, emailVerified: false, signInProvider: 'password' }), false);
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, uid: '', signInProvider: 'password' }), false);
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, email: '', signInProvider: 'password' }), false);
  assert.equal(isSupportedVerifiedIdentity({ ...verifiedClaims, signInProvider: 'anonymous' }), false);
});
