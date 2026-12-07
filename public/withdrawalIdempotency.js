const STORAGE_PREFIX = 'sovereign.withdrawal.retry.';

export async function getWithdrawalRetryKey(
  amount,
  destinationAddress,
  storage = globalThis.sessionStorage,
  cryptoApi = globalThis.crypto
) {
  if (!cryptoApi?.subtle?.digest || !cryptoApi.randomUUID) {
    throw new Error('Secure withdrawal retries are unavailable in this browser.');
  }

  const [whole, fraction = ''] = amount.split('.');
  const canonicalAmount = `${whole}.${fraction.padEnd(4, '0')}`;
  const fingerprintBytes = await cryptoApi.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([canonicalAmount, destinationAddress]))
  );
  const fingerprint = [...new Uint8Array(fingerprintBytes)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const storageKey = `${STORAGE_PREFIX}${fingerprint}`;
  const existingKey = storage.getItem(storageKey);
  if (existingKey && /^[A-Za-z0-9._:-]{8,128}$/.test(existingKey)) {
    return { key: existingKey, storageKey };
  }

  const key = cryptoApi.randomUUID();
  storage.setItem(storageKey, key);
  return { key, storageKey };
}

export function clearWithdrawalRetryKey(
  retry,
  storage = globalThis.sessionStorage
) {
  if (storage.getItem(retry.storageKey) === retry.key) {
    storage.removeItem(retry.storageKey);
  }
}
