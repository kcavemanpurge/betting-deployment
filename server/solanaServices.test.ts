import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import {
  AccountLayout,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  MintLayout,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync
} from '@solana/spl-token';
import {
  Keypair,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  type Connection
} from '@solana/web3.js';
import {
  buildUsdtTransferTransaction,
  checkSolanaFeePayerStatus,
  decodeBase58,
  encodeBase58,
  SOLANA_MAINNET_GENESIS_HASH,
  SOLANA_MEMO_PROGRAM_ID,
  sendRawTransaction,
  validateSolanaPublicKey
} from './services/solanaRpc.js';
import { loadSolanaFeePayer, signSolanaTransaction } from './services/solanaSigner.js';
import {
  configuredUsdtMint,
  OFFICIAL_SOLANA_USDT_MINT
} from './withdrawals.js';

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

  const solanaKeypair = Keypair.fromSeed(new Uint8Array(seed));
  const transaction = new Transaction({
    feePayer: solanaKeypair.publicKey,
    recentBlockhash: PublicKey.default.toBase58()
  }).add(SystemProgram.transfer({
    fromPubkey: solanaKeypair.publicKey,
    toPubkey: Keypair.generate().publicKey,
    lamports: 1
  }));
  const signedTransaction = signSolanaTransaction(transaction, solanaKeypair);
  assert.equal(
    Transaction.from(Buffer.from(signedTransaction.rawTransactionBase64, 'base64'))
      .verifySignatures(),
    true
  );
});

test('USDT mint defaults to the canonical Mainnet mint and rejects overrides', () => {
  assert.equal(OFFICIAL_SOLANA_USDT_MINT, 'Es9vMFrzaCERmJfrF4H2FYD4KConKY11MccE8BenwNYB');
  const configuredMint = process.env.SOLANA_USDT_MINT;
  try {
    delete process.env.SOLANA_USDT_MINT;
    assert.equal(configuredUsdtMint(), OFFICIAL_SOLANA_USDT_MINT);
    process.env.SOLANA_USDT_MINT = 'invalid-mint';
    assert.throws(configuredUsdtMint, /official Solana USDT mint/);
  } finally {
    if (configuredMint === undefined) delete process.env.SOLANA_USDT_MINT;
    else process.env.SOLANA_USDT_MINT = configuredMint;
  }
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

test('signed transaction broadcast validates base64 and returns the RPC signature', async () => {
  const expectedTransaction = Buffer.from([1, 2, 3]);
  let sentTransaction = Buffer.alloc(0);
  const result = await sendRawTransaction({
    async sendRawTransaction(transaction, options) {
      sentTransaction = Buffer.from(transaction);
      assert.equal(options?.skipPreflight, false);
      assert.equal(options?.preflightCommitment, 'confirmed');
      return 'on-chain-signature';
    }
  }, expectedTransaction.toString('base64'));

  assert.equal(result, 'on-chain-signature');
  assert.deepEqual(sentTransaction, expectedTransaction);
  await assert.rejects(sendRawTransaction({
    async sendRawTransaction() {
      throw new Error('RPC must not be called for invalid base64.');
    }
  }, 'not base64!'), /not valid base64/);

  await assert.rejects(sendRawTransaction({
    async sendRawTransaction() {
      throw new SendTransactionError({
        action: 'send',
        signature: 'signature',
        transactionMessage: 'compiled transaction',
        logs: ['Program failed: insufficient funds']
      });
    }
  }, expectedTransaction.toString('base64')), /insufficient funds/);
});

test('USDT transfer builder emits checked transfer, recipient ATA creation, and nonce memo', async () => {
  const feePayer = Keypair.generate();
  const destination = Keypair.generate().publicKey;
  const mint = new PublicKey(OFFICIAL_SOLANA_USDT_MINT);
  const sourceTokenAddress = getAssociatedTokenAddressSync(mint, feePayer.publicKey);
  const mintData = Buffer.alloc(MintLayout.span);
  MintLayout.encode({
    mintAuthorityOption: 0,
    mintAuthority: PublicKey.default,
    supply: 1_000_000_000n,
    decimals: 6,
    isInitialized: true,
    freezeAuthorityOption: 0,
    freezeAuthority: PublicKey.default
  }, mintData);
  const sourceData = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({
    mint,
    owner: feePayer.publicKey,
    amount: 200_000_000n,
    delegateOption: 0,
    delegate: PublicKey.default,
    state: 1,
    isNativeOption: 0,
    isNative: 0n,
    delegatedAmount: 0n,
    closeAuthorityOption: 0,
    closeAuthority: PublicKey.default
  }, sourceData);

  const connection = {
    async getGenesisHash() {
      return SOLANA_MAINNET_GENESIS_HASH;
    },
    async getAccountInfo(address: PublicKey) {
      const data = address.equals(mint)
        ? mintData
        : address.equals(sourceTokenAddress)
          ? sourceData
          : null;
      return data ? {
        data,
        executable: false,
        lamports: 1,
        owner: TOKEN_PROGRAM_ID,
        rentEpoch: 0
      } : null;
    },
    async getLatestBlockhash() {
      return { blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 100 };
    },
    async getFeeForMessage() {
      return { context: { slot: 1 }, value: 5_000 };
    },
    async getMinimumBalanceForRentExemption() {
      return 1_488_440;
    },
    async getBalance() {
      return 2_000_000;
    }
  };
  const built = await buildUsdtTransferTransaction({
    connection: connection as unknown as Connection,
    feePayer,
    mintAddress: OFFICIAL_SOLANA_USDT_MINT,
    destinationAddress: destination.toBase58(),
    amountTokenUnits: 100_000_000n,
    dispatchNonce: 'withdrawal-nonce-1'
  });

  assert.equal(built.transaction.instructions.length, 3);
  assert.equal(
    built.transaction.instructions[0]?.programId.toBase58(),
    ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()
  );
  const transfer = built.transaction.instructions[1];
  assert.equal(transfer?.programId.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  assert.equal(transfer?.data[0], 12);
  assert.equal(transfer?.data.readBigUInt64LE(1), 100_000_000n);
  assert.equal(transfer?.data[9], 6);
  assert.equal(
    built.transaction.instructions[2]?.programId.toBase58(),
    SOLANA_MEMO_PROGRAM_ID.toBase58()
  );
  assert.equal(
    built.transaction.instructions[2]?.data.toString(),
    'withdrawal:withdrawal-nonce-1'
  );
  assert.equal(built.blockhash, PublicKey.default.toBase58());
});
