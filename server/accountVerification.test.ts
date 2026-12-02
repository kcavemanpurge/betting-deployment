import assert from 'node:assert/strict';
import test from 'node:test';
import { decryptKycDocument, encryptKycDocument, isAllowedKycMimeType } from './accountVerification.js';

test('KYC documents are encrypted and authenticated before they are stored', () => {
  const previous = process.env.KYC_ENCRYPTION_KEY;
  process.env.KYC_ENCRYPTION_KEY = '21'.repeat(32);
  try {
    const source = Buffer.from('private identity document');
    const encrypted = encryptKycDocument(source);
    assert.notDeepEqual(encrypted.ciphertext, source);
    assert.deepEqual(
      decryptKycDocument(encrypted.ciphertext, encrypted.iv, encrypted.authTag),
      source
    );
    assert.equal(encrypted.sha256.length, 64);
  } finally {
    if (previous === undefined) delete process.env.KYC_ENCRYPTION_KEY;
    else process.env.KYC_ENCRYPTION_KEY = previous;
  }
});

test('KYC documents reject unsupported media types and missing encryption configuration', () => {
  assert.equal(isAllowedKycMimeType('image/jpeg'), true);
  assert.equal(isAllowedKycMimeType('text/plain'), false);

  const previous = process.env.KYC_ENCRYPTION_KEY;
  delete process.env.KYC_ENCRYPTION_KEY;
  try {
    assert.throws(() => encryptKycDocument(Buffer.from('document')), {
      message: 'Identity verification is temporarily unavailable.'
    });
  } finally {
    if (previous !== undefined) process.env.KYC_ENCRYPTION_KEY = previous;
  }
});
