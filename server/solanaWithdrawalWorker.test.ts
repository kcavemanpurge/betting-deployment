import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import {
  processApprovedSolanaWithdrawals,
  type SignedWithdrawalTransaction,
  type SolanaWithdrawalAdapter
} from './solanaWithdrawalWorker.js';
import { OFFICIAL_SOLANA_USDT_MINT } from './withdrawals.js';

function createPoolAndStatements(options: { returnedSignature?: string } = {}): {
  pool: Pool;
  statements: string[];
} {
  const statements: string[] = [];
  const job = {
    withdrawal_id: 'withdrawal-1',
    user_id: 'user-1',
    amount_units: '1000000',
    destination_address: OFFICIAL_SOLANA_USDT_MINT,
    token_mint: OFFICIAL_SOLANA_USDT_MINT,
    dispatch_nonce: 'nonce-1',
    status: 'APPROVED_PENDING_DISPATCH',
    dispatch_transaction: null,
    dispatch_signature: null,
    dispatch_blockhash: null,
    dispatch_last_valid_block_height: null
  };
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('pg_try_advisory_lock')) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      if (sql.includes('SELECT withdrawal_id, user_id')) {
        return { rows: [job], rowCount: 1 };
      }
      if (sql.includes('pg_advisory_unlock')) {
        return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
      }
      if (sql.includes('RETURNING user_id, amount_units')) {
        return {
          rows: [{ user_id: 'user-1', amount_units: '1000000' }],
          rowCount: 1
        };
      }
      if (sql.includes('INSERT INTO ledger_entries')) {
        return { rows: [{ ledger_entry_id: 'ledger-refund-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async connect() {
      return client;
    }
  } as unknown as Pool;
  return { pool, statements };
}

function createAdapter(
  signature: string,
  broadcastSignature: string = signature
): SolanaWithdrawalAdapter {
  const transaction: SignedWithdrawalTransaction = {
    rawTransactionBase64: Buffer.from([1, 2, 3]).toString('base64'),
    signature,
    blockhash: 'blockhash-1',
    lastValidBlockHeight: 100
  };
  return {
    async assertMainnet() {},
    async signUsdtTransfer(input) {
      assert.equal(input.mintAddress, OFFICIAL_SOLANA_USDT_MINT);
      assert.equal(input.amountTokenUnits, 100000000n);
      assert.equal(input.dispatchNonce, 'nonce-1');
      return transaction;
    },
    async getSignatureStatus() {
      return 'PENDING';
    },
    async getBlockHeight() {
      return 1;
    },
    async sendRawTransaction() {
      return broadcastSignature;
    },
    async confirmTransaction() {
      return 'CONFIRMED';
    }
  };
}

test('approved withdrawal is signed, broadcast, and confirmed with its real signature', async () => {
  const { pool, statements } = createPoolAndStatements();
  const count = await processApprovedSolanaWithdrawals(pool, createAdapter('signature-1'));

  assert.equal(count, 1);
  assert.ok(statements.some((sql) => sql.includes("SET status = 'SIGNED'")));
  assert.ok(statements.some((sql) => sql.includes("SET status = 'BROADCAST'")));
  assert.ok(statements.some((sql) => sql.includes("SET status = 'CONFIRMED'")));
  const queueQuery = statements.find((sql) => sql.includes('SELECT withdrawal_id, user_id'));
  assert.match(queueQuery ?? '', /APPROVED_PENDING_DISPATCH/);
  assert.doesNotMatch(queueQuery ?? '', /PENDING_ADMIN_REVIEW/);
});

test('a mismatched RPC signature is not marked broadcast or confirmed', async () => {
  const { pool, statements } = createPoolAndStatements();
  await processApprovedSolanaWithdrawals(
    pool,
    createAdapter('signed-signature', 'different-signature')
  );

  assert.ok(statements.some((sql) => sql.includes("SET status = 'SIGNED'")));
  assert.equal(statements.some((sql) => sql.includes("SET status = 'BROADCAST'")), false);
  assert.equal(statements.some((sql) => sql.includes("SET status = 'CONFIRMED'")), false);
  assert.ok(statements.some((sql) => sql.includes('dispatch_error')));
});

test('dispatch failures log the sanitized cause and keep database errors generic', async () => {
  const { pool, statements } = createPoolAndStatements();
  const adapter = createAdapter('signature-1');
  adapter.signUsdtTransfer = async () => {
    throw new Error(
      'RPC request failed at https://rpc.example.test/v1?api-key=test-secret',
      { cause: new Error('fee payer has insufficient SOL') }
    );
  };
  const previousSecret = process.env.SOLANA_FEE_PAYER_SECRET_KEY;
  process.env.SOLANA_FEE_PAYER_SECRET_KEY = 'test-secret';
  const errors: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);

  try {
    await processApprovedSolanaWithdrawals(pool, adapter);
  } finally {
    console.error = originalConsoleError;
    if (previousSecret === undefined) delete process.env.SOLANA_FEE_PAYER_SECRET_KEY;
    else process.env.SOLANA_FEE_PAYER_SECRET_KEY = previousSecret;
  }

  const logged = JSON.stringify(errors);
  assert.match(logged, /withdrawal-1/);
  assert.match(logged, /build and sign USDT transfer/);
  assert.match(logged, /fee payer has insufficient SOL/);
  assert.doesNotMatch(logged, /test-secret|rpc\.example\.test/);
  assert.ok(statements.some((sql) =>
    sql.includes('Solana dispatch is pending; the signed transaction will be retried.')
  ));
});

test('an on-chain failure marks the withdrawal failed and refunds its reserved balance', async () => {
  const { pool, statements } = createPoolAndStatements();
  const adapter = createAdapter('signature-1');
  adapter.confirmTransaction = async () => 'FAILED';

  await processApprovedSolanaWithdrawals(pool, adapter);

  assert.ok(statements.some((sql) => sql.includes("SET status = 'FAILED'")));
  assert.ok(statements.some((sql) =>
    sql.includes('INSERT INTO ledger_entries') &&
    sql.includes('ON CONFLICT (user_id, idempotency_key) DO NOTHING')
  ));
  assert.ok(statements.some((sql) =>
    sql.includes('SET withdrawable_balance = withdrawable_balance +')
  ));
});
