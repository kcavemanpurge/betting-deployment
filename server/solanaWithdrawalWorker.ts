import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { Connection, Keypair } from '@solana/web3.js';
import { configuredUsdtMint } from './withdrawals.js';
import {
  assertSolanaMainnet,
  buildUsdtTransferTransaction,
  createSolanaConnection,
  sendRawTransaction
} from './services/solanaRpc.js';
import {
  loadSolanaKeypair,
  signSolanaTransaction
} from './services/solanaSigner.js';
import { workerHealth } from './workerHealth.js';

const SOLANA_WITHDRAWAL_LOCK_ID = 8_741_953_102;
const SOLANA_WITHDRAWAL_BATCH_SIZE = 10;
const SOLANA_WITHDRAWAL_POLL_INTERVAL_MS = 15_000;

interface WithdrawalJob extends QueryResultRow {
  withdrawal_id: string;
  user_id: string;
  amount_units: string;
  destination_address: string;
  token_mint: string;
  dispatch_nonce: string;
  status: 'APPROVED_PENDING_DISPATCH' | 'SIGNED' | 'BROADCAST';
  dispatch_transaction: string | null;
  dispatch_signature: string | null;
  dispatch_blockhash: string | null;
  dispatch_last_valid_block_height: string | null;
}

export interface SignedWithdrawalTransaction {
  rawTransactionBase64: string;
  signature: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

export type SolanaTransactionStatus = 'CONFIRMED' | 'FAILED' | 'PENDING' | 'NOT_FOUND';

export interface SolanaWithdrawalAdapter {
  assertMainnet(): Promise<void>;
  signUsdtTransfer(input: {
    destinationAddress: string;
    mintAddress: string;
    amountTokenUnits: bigint;
    dispatchNonce: string;
  }): Promise<SignedWithdrawalTransaction>;
  getSignatureStatus(signature: string): Promise<SolanaTransactionStatus>;
  getBlockHeight(): Promise<number>;
  sendRawTransaction(rawTransactionBase64: string): Promise<string>;
  confirmTransaction(transaction: SignedWithdrawalTransaction): Promise<SolanaTransactionStatus>;
}

class WithdrawalDispatchFailure extends Error {
  constructor(readonly phase: string, cause: unknown) {
    super(`Withdrawal dispatch failed during ${phase}.`, { cause });
    this.name = 'WithdrawalDispatchFailure';
  }
}

async function atDispatchPhase<T>(
  phase: string,
  operation: () => T | Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw new WithdrawalDispatchFailure(phase, error);
  }
}

function redactDispatchErrorMessage(message: string): string {
  let redacted = message;
  for (const key of [
    'SOLANA_FEE_PAYER_SECRET_KEY',
    'SOLANA_RPC_URL',
    'DATABASE_URL',
    'KYC_ENCRYPTION_KEY',
    'VAPID_PRIVATE_KEY'
  ]) {
    const secret = process.env[key]?.trim();
    if (secret) redacted = redacted.split(secret).join('[REDACTED]');
  }
  return redacted
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .replace(
      /\b((?:api[-_]?key|token|secret|password|authorization)\s*[:=]\s*)[^\s,;]+/gi,
      '$1[REDACTED]'
    )
    .slice(0, 1000);
}

function dispatchErrorChain(error: unknown): Array<{ type: string; message: string }> {
  const chain: Array<{ type: string; message: string }> = [];
  let current = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      chain.push({
        type: current.name,
        message: redactDispatchErrorMessage(current.message)
      });
      current = current.cause;
    } else {
      chain.push({
        type: 'UnknownError',
        message: redactDispatchErrorMessage(String(current))
      });
      break;
    }
  }
  return chain;
}

function logDispatchFailure(
  error: unknown,
  context: { withdrawalId?: string; queuedStatus?: string; phase?: string } = {}
): void {
  const failure = error instanceof WithdrawalDispatchFailure ? error : null;
  console.error('[WITHDRAWAL] Solana dispatch failure.', {
    ...context,
    phase: failure?.phase ?? context.phase ?? 'dispatcher_cycle',
    errors: dispatchErrorChain(error)
  });
}

export function createSolanaWithdrawalAdapter(
  connection: Connection = createSolanaConnection(),
  feePayer: Keypair = loadSolanaKeypair()
): SolanaWithdrawalAdapter {
  return {
    assertMainnet: () => assertSolanaMainnet(connection),
    async signUsdtTransfer(input) {
      const built = await buildUsdtTransferTransaction({
        connection,
        feePayer,
        ...input
      });
      return {
        ...signSolanaTransaction(built.transaction, feePayer),
        blockhash: built.blockhash,
        lastValidBlockHeight: built.lastValidBlockHeight
      };
    },
    async getSignatureStatus(signature) {
      const response = await connection.getSignatureStatuses(
        [signature],
        { searchTransactionHistory: true }
      );
      const status = response.value[0];
      if (!status) return 'NOT_FOUND';
      if (status.err) return 'FAILED';
      return status.confirmationStatus === 'confirmed' ||
        status.confirmationStatus === 'finalized' ||
        status.confirmations === null
        ? 'CONFIRMED'
        : 'PENDING';
    },
    getBlockHeight: () => connection.getBlockHeight('confirmed'),
    sendRawTransaction: (raw) => sendRawTransaction(connection, raw),
    async confirmTransaction(transaction) {
      const response = await connection.confirmTransaction({
        signature: transaction.signature,
        blockhash: transaction.blockhash,
        lastValidBlockHeight: transaction.lastValidBlockHeight
      }, 'confirmed');
      return response.value.err ? 'FAILED' : 'CONFIRMED';
    }
  };
}

function storedTransaction(job: WithdrawalJob): SignedWithdrawalTransaction | null {
  if (!job.dispatch_transaction || !job.dispatch_signature ||
      !job.dispatch_blockhash || !job.dispatch_last_valid_block_height) {
    return null;
  }
  const lastValidBlockHeight = Number(job.dispatch_last_valid_block_height);
  if (!Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight < 0) return null;
  return {
    rawTransactionBase64: job.dispatch_transaction,
    signature: job.dispatch_signature,
    blockhash: job.dispatch_blockhash,
    lastValidBlockHeight
  };
}

async function saveSignedTransaction(
  client: PoolClient,
  job: WithdrawalJob,
  transaction: SignedWithdrawalTransaction
): Promise<void> {
  const result = await client.query(
    `UPDATE withdrawal_requests
     SET status = 'SIGNED',
         dispatch_transaction = $2,
         dispatch_signature = $3,
         dispatch_blockhash = $4,
         dispatch_last_valid_block_height = $5,
         dispatch_error = NULL
     WHERE withdrawal_id = $1
       AND status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST')`,
    [
      job.withdrawal_id,
      transaction.rawTransactionBase64,
      transaction.signature,
      transaction.blockhash,
      transaction.lastValidBlockHeight
    ]
  );
  if (result.rowCount !== 1) throw new Error('The withdrawal is no longer eligible for dispatch.');
}

async function markBroadcast(
  client: PoolClient,
  job: WithdrawalJob,
  signature: string
): Promise<void> {
  const result = await client.query(
    `UPDATE withdrawal_requests
     SET status = 'BROADCAST', dispatch_signature = $2,
         broadcast_at = COALESCE(broadcast_at, NOW()), dispatch_error = NULL
     WHERE withdrawal_id = $1
       AND status IN ('SIGNED', 'BROADCAST')
       AND dispatch_signature = $2`,
    [job.withdrawal_id, signature]
  );
  if (result.rowCount !== 1) throw new Error('The broadcast signature did not match the signed withdrawal.');
}

async function markConfirmed(
  client: PoolClient,
  withdrawalId: string,
  signature: string
): Promise<void> {
  const result = await client.query(
    `UPDATE withdrawal_requests
     SET status = 'CONFIRMED', dispatch_signature = $2,
         confirmed_at = COALESCE(confirmed_at, NOW()), dispatch_error = NULL
     WHERE withdrawal_id = $1
       AND status IN ('SIGNED', 'BROADCAST')
       AND dispatch_signature = $2`,
    [withdrawalId, signature]
  );
  if (result.rowCount !== 1) {
    throw new Error('The withdrawal could not be confirmed from its current status.');
  }
}

async function markFailedAndRefund(
  pool: Pool,
  withdrawalId: string,
  signature: string
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const request = await client.query<{
      user_id: string;
      amount_units: string;
    }>(
      `UPDATE withdrawal_requests
       SET status = 'FAILED',
           dispatch_error = 'Solana confirmed this transaction with an on-chain error.'
       WHERE withdrawal_id = $1
         AND dispatch_signature = $2
         AND status IN ('SIGNED', 'BROADCAST')
       RETURNING user_id, amount_units`,
      [withdrawalId, signature]
    );
    if (request.rows[0]) {
      const refund = await client.query(
        `INSERT INTO ledger_entries
           (user_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
         VALUES ($1, 'WITHDRAWAL_REFUND', 0, $2, $3)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING
         RETURNING ledger_entry_id`,
        [
          request.rows[0].user_id,
          request.rows[0].amount_units,
          `withdrawal-refund:${withdrawalId}`
        ]
      );
      if (refund.rowCount === 1) {
        await client.query(
          `UPDATE users
           SET withdrawable_balance = withdrawable_balance + $2, updated_at = NOW()
           WHERE firebase_uid = $1`,
          [request.rows[0].user_id, request.rows[0].amount_units]
        );
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function recordRetryableError(
  client: PoolClient,
  withdrawalId: string
): Promise<void> {
  await client.query(
    `UPDATE withdrawal_requests
     SET dispatch_error = 'Solana dispatch is pending; the signed transaction will be retried.'
     WHERE withdrawal_id = $1
       AND status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST')`,
    [withdrawalId]
  );
}

async function processWithdrawal(
  pool: Pool,
  client: PoolClient,
  job: WithdrawalJob,
  adapter: SolanaWithdrawalAdapter
): Promise<void> {
  const expectedMint = await atDispatchPhase(
    'validate configured USDT mint',
    configuredUsdtMint
  );
  if (job.token_mint !== expectedMint) {
    throw new WithdrawalDispatchFailure(
      'validate queued USDT mint',
      new Error('The queued withdrawal does not use the official Mainnet USDT mint.')
    );
  }

  let transaction = storedTransaction(job);
  if (transaction) {
    const stored = transaction;
    const status = await atDispatchPhase(
      'check stored transaction signature',
      () => adapter.getSignatureStatus(stored.signature)
    );
    if (status === 'CONFIRMED') {
      await atDispatchPhase(
        'persist existing transaction confirmation',
        () => markConfirmed(client, job.withdrawal_id, stored.signature)
      );
      return;
    }
    if (status === 'FAILED') {
      await atDispatchPhase(
        'record failed transaction and refund',
        () => markFailedAndRefund(pool, job.withdrawal_id, stored.signature)
      );
      return;
    }
    if (status === 'NOT_FOUND' &&
        await atDispatchPhase('check transaction blockhash expiry', adapter.getBlockHeight) >
          stored.lastValidBlockHeight) {
      transaction = null;
    }
  }

  if (!transaction) {
    const signedTransaction = await atDispatchPhase(
      'build and sign USDT transfer',
      () => adapter.signUsdtTransfer({
        destinationAddress: job.destination_address,
        mintAddress: job.token_mint,
        amountTokenUnits: BigInt(job.amount_units) * 100n,
        dispatchNonce: job.dispatch_nonce
      })
    );
    transaction = signedTransaction;
    await atDispatchPhase(
      'persist signed USDT transfer',
      () => saveSignedTransaction(client, job, signedTransaction)
    );
  }

  if (!transaction) {
    throw new WithdrawalDispatchFailure(
      'load signed transaction',
      new Error('The withdrawal has no transaction to dispatch.')
    );
  }
  const activeTransaction = transaction;
  const observedStatus = await atDispatchPhase(
    'check signed transaction status',
    () => adapter.getSignatureStatus(activeTransaction.signature)
  );
  if (observedStatus === 'CONFIRMED') {
    await atDispatchPhase(
      'persist transaction confirmation',
      () => markConfirmed(client, job.withdrawal_id, activeTransaction.signature)
    );
    return;
  }
  if (observedStatus === 'FAILED') {
    await atDispatchPhase(
      'record failed transaction and refund',
      () => markFailedAndRefund(pool, job.withdrawal_id, activeTransaction.signature)
    );
    return;
  }

  const broadcastSignature = await atDispatchPhase(
    'broadcast signed transaction',
    () => adapter.sendRawTransaction(activeTransaction.rawTransactionBase64)
  );
  if (broadcastSignature !== activeTransaction.signature) {
    throw new WithdrawalDispatchFailure(
      'verify broadcast signature',
      new Error('Solana RPC returned a signature that differs from the signed transaction.')
    );
  }
  await atDispatchPhase(
    'persist broadcast status',
    () => markBroadcast(client, job, broadcastSignature)
  );

  const confirmation = await atDispatchPhase(
    'confirm broadcast transaction',
    () => adapter.confirmTransaction(activeTransaction)
  );
  if (confirmation === 'CONFIRMED') {
    await atDispatchPhase(
      'persist transaction confirmation',
      () => markConfirmed(client, job.withdrawal_id, activeTransaction.signature)
    );
  } else if (confirmation === 'FAILED') {
    await atDispatchPhase(
      'record failed transaction and refund',
      () => markFailedAndRefund(pool, job.withdrawal_id, activeTransaction.signature)
    );
  }
}

export async function processApprovedSolanaWithdrawals(
  pool: Pool,
  adapter: SolanaWithdrawalAdapter
): Promise<number> {
  const client = await pool.connect();
  let lockAcquired = false;
  try {
    const lock = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [SOLANA_WITHDRAWAL_LOCK_ID]
    );
    lockAcquired = lock.rows[0]?.locked === true;
    if (!lockAcquired) return 0;

    await atDispatchPhase('verify Solana Mainnet RPC', adapter.assertMainnet);
    const queue = await client.query<WithdrawalJob>(
      `SELECT withdrawal_id, user_id, amount_units, destination_address, token_mint,
              dispatch_nonce, status, dispatch_transaction, dispatch_signature,
              dispatch_blockhash, dispatch_last_valid_block_height
       FROM withdrawal_requests
       WHERE status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST')
       ORDER BY created_at
       LIMIT $1`,
      [SOLANA_WITHDRAWAL_BATCH_SIZE]
    );

    let cycleError: unknown = null;
    for (const job of queue.rows) {
      try {
        await processWithdrawal(pool, client, job, adapter);
      } catch (error) {
        cycleError = error;
        logDispatchFailure(error, {
          withdrawalId: job.withdrawal_id,
          queuedStatus: job.status
        });
        try {
          await atDispatchPhase(
            'persist retryable dispatch state',
            () => recordRetryableError(client, job.withdrawal_id)
          );
        } catch (recordError) {
          logDispatchFailure(recordError, {
            withdrawalId: job.withdrawal_id,
            queuedStatus: job.status
          });
          cycleError = recordError;
        }
      }
    }
    if (cycleError) workerHealth.failure('withdrawal-dispatch', cycleError);
    else workerHealth.success('withdrawal-dispatch');
    return queue.rows.length;
  } finally {
    if (lockAcquired) {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [SOLANA_WITHDRAWAL_LOCK_ID]);
    }
    client.release();
  }
}

function waitForNextCycle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, SOLANA_WITHDRAWAL_POLL_INTERVAL_MS);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

export async function runSolanaWithdrawalLoop(pool: Pool, signal: AbortSignal): Promise<void> {
  workerHealth.start('withdrawal-dispatch');
  while (!signal.aborted) {
    try {
      const pending = await pool.query<{ has_pending: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM withdrawal_requests
           WHERE status IN ('APPROVED_PENDING_DISPATCH', 'SIGNED', 'BROADCAST')
         ) AS has_pending`
      );
      if (pending.rows[0]?.has_pending) {
        const adapter = await atDispatchPhase(
          'initialize Solana RPC connection and fee-payer signer',
          createSolanaWithdrawalAdapter
        );
        await processApprovedSolanaWithdrawals(pool, adapter);
      } else workerHealth.success('withdrawal-dispatch');
    } catch (error) {
      workerHealth.failure('withdrawal-dispatch', error);
      logDispatchFailure(error);
    }
    await waitForNextCycle(signal);
  }
  workerHealth.stop('withdrawal-dispatch');
}
