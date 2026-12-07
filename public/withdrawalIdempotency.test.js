import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import {
  clearWithdrawalRetryKey,
  getWithdrawalRetryKey
} from './withdrawalIdempotency.js';

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

test('withdrawal retries reuse a key for the same amount and destination', async () => {
  const storage = createStorage();
  const first = await getWithdrawalRetryKey('100.00', 'wallet-address', storage, webcrypto);
  const retry = await getWithdrawalRetryKey('100.0000', 'wallet-address', storage, webcrypto);

  assert.equal(retry.key, first.key);
  assert.equal(retry.storageKey, first.storageKey);
});

test('different withdrawal details get separate keys and success clears the completed key', async () => {
  const storage = createStorage();
  const first = await getWithdrawalRetryKey('100.00', 'wallet-address', storage, webcrypto);
  const differentRequest = await getWithdrawalRetryKey('150.00', 'wallet-address', storage, webcrypto);

  assert.notEqual(differentRequest.key, first.key);
  clearWithdrawalRetryKey(first, storage);
  const afterSuccess = await getWithdrawalRetryKey('100.00', 'wallet-address', storage, webcrypto);
  assert.notEqual(afterSuccess.key, first.key);
  assert.equal(
    (await getWithdrawalRetryKey('150.00', 'wallet-address', storage, webcrypto)).key,
    differentRequest.key
  );
});
