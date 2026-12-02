import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { checkSolanaFeePayerStatus, decodeBase58, encodeBase58, validateSolanaPublicKey } from './services/solanaRpc.js';
import { loadSolanaFeePayer } from './services/solanaSigner.js';
import { OFFICIAL_SOLANA_USDT_MINT } from './withdrawals.js';

test('Solana public keys Base58-decode to exactly 32 bytes', () => {
  assert.equal(validateSolanaPublicKey(OFFICIAL_SOLANA_USDT_MINT), OFFICIAL_SOLANA_USDT_MINT);
  assert.equal(decodeBase58(OFFICIAL_SOLANA_USDT_MINT).length, 32);
  assert.equal(encodeBase58(new Uint8Array(32)), '1'.repeat(32));
  assert.throws(() => validateSolanaPublicKey('not-a-solana-address'));
  assert.throws(() => validateSolanaPublicKey(encodeBase58(new Uint8Array(33))));
});

test('fee payer validates its Ed25519 keypair and signs verifiable messages', () => {
  const generated = generateKeyPairSync('ed25519');
  const seed = generated.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const publicKeyBytes = generated.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const secretKey = Buffer.concat([seed, publicKeyBytes]).toString('base64');
  const publicKey = encodeBase58(publicKeyBytes);
  const feePayer = loadSolanaFeePayer(secretKey, publicKey);
  const message = Buffer.from('compiled Solana transaction message');
  const signature = feePayer.signMessage(message);

  assert.equal(feePayer.publicKey, publicKey);
  assert.equal(signature.length, 64);
  assert.equal(feePayer.verifyMessage(message, signature), true);
  assert.equal(feePayer.verifyMessage(Buffer.from('different message'), signature), false);
  assert.throws(() => loadSolanaFeePayer(secretKey, OFFICIAL_SOLANA_USDT_MINT));
});

test('fee payer RPC check estimates balance, transaction fee, and token-account rent', async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    calls.push(request.method);
    const result = request.method === 'getBalance'
      ? { context: { slot: 1 }, value: 3_000_000 }
      : request.method === 'getMinimumBalanceForRentExemption'
        ? 2_039_280
        : 5_000;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const result = await checkSolanaFeePayerStatus({
    rpcUrl: 'https://rpc.example.test',
    feePayerAddress: OFFICIAL_SOLANA_USDT_MINT,
    transactionMessage: new Uint8Array([1, 2, 3]),
    fetchImpl
  });

  assert.deepEqual(calls.sort(), [
    'getBalance',
    'getFeeForMessage',
    'getMinimumBalanceForRentExemption'
  ]);
  assert.equal(result.requiredLamports, 2_044_280);
  assert.equal(result.sufficientForFeeAndTokenAccountRent, true);
});

test('fee payer RPC check rejects an underfunded wallet and stale fee quote', async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    const result = request.method === 'getBalance'
      ? { context: { slot: 1 }, value: 10 }
      : request.method === 'getMinimumBalanceForRentExemption'
        ? 20
        : null;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  await assert.rejects(
    checkSolanaFeePayerStatus({
      rpcUrl: 'https://rpc.example.test',
      feePayerAddress: OFFICIAL_SOLANA_USDT_MINT,
      transactionMessage: new Uint8Array([1]),
      fetchImpl
    }),
    /invalid balance, rent, or fee data/
  );
});
