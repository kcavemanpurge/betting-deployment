import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  DomainError,
  ensureUser,
  formatUnits,
  hashRequest,
  parseUnits,
  validateIdempotencyKey,
  type UserIdentity
} from './settlement.js';
import { validateSolanaPublicKey } from './services/solanaRpc.js';

export const OFFICIAL_SOLANA_USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KConKY11MccE8BenwNYB';
export const MINIMUM_WITHDRAWAL_UNITS = 1_000_000n;
const MAX_BIGINT = 9_223_372_036_854_775_807n;
export type WithdrawalStatus =
  | 'PENDING_ADMIN_REVIEW'
  | 'APPROVED_PENDING_DISPATCH'
  | 'SIGNED'
  | 'BROADCAST'
  | 'DISPATCHED'
  | 'CONFIRMED'
  | 'FAILED'
  | 'REJECTED';

interface WithdrawalRow extends QueryResultRow {
  withdrawal_id: string;
  amount_units: string;
  destination_address: string;
  token_mint: string;
  status: WithdrawalStatus;
  dispatch_signature: string | null;
  request_hash: string;
  dispatch_nonce: string;
  created_at: Date;
}

interface SqlError extends Error {
  code?: string;
  constraint?: string;
}

export interface WithdrawalInput {
  identity: UserIdentity;
  amount: string;
  destinationAddress: string;
  idempotencyKey: string;
}

export interface WithdrawalResponse {
  withdrawalId: string;
  amount: string;
  destinationAddress: string;
  tokenMint: string;
  status: WithdrawalStatus;
  dispatchNonce: string;
  dispatchSignature: string | null;
  createdAt: string;
  created: boolean;
}

export function usdtRawUnits(amountUnits: string): string {
  return (BigInt(amountUnits) * 100n).toString();
}

export function configuredUsdtMint(): string {
  const configured = process.env.SOLANA_USDT_MINT?.trim() || OFFICIAL_SOLANA_USDT_MINT;
  if (configured !== OFFICIAL_SOLANA_USDT_MINT) {
    throw new Error('SOLANA_USDT_MINT must be the official Solana USDT mint.');
  }
  return configured;
}

export function validateSolanaAddress(address: string): string {
  return validateSolanaPublicKey(address);
}

export function validateWithdrawalAmount(value: string): bigint {
  const amount = parseUnits(value);
  if (amount < MINIMUM_WITHDRAWAL_UNITS) {
    throw new DomainError('The minimum withdrawal is $100.0000.', 400);
  }
  if (amount > MAX_BIGINT) {
    throw new DomainError('Withdrawal amount exceeds the supported range.', 400);
  }
  return amount;
}

function response(row: WithdrawalRow, created: boolean): WithdrawalResponse {
  return {
    withdrawalId: row.withdrawal_id,
    amount: formatUnits(row.amount_units),
    destinationAddress: row.destination_address,
    tokenMint: row.token_mint,
    status: row.status,
    dispatchNonce: row.dispatch_nonce,
    dispatchSignature: row.dispatch_signature,
    createdAt: row.created_at.toISOString(),
    created
  };
}

async function findExisting(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
  requestHash: string
): Promise<WithdrawalRow | null> {
  const result = await client.query<WithdrawalRow>(
    `SELECT withdrawal_id, amount_units, destination_address, token_mint,
            status, request_hash, dispatch_nonce, dispatch_signature, created_at
     FROM withdrawal_requests WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey]
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row.request_hash !== requestHash) {
    throw new DomainError('This idempotency key was already used for a different request.', 409);
  }
  return row;
}

function isRetryableTransactionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const sqlError = error as SqlError;
  return sqlError.code === '40001' || sqlError.code === '40P01' ||
    (sqlError.code === '23505' && sqlError.constraint === 'withdrawal_requests_user_idempotency_key');
}

async function runSerializable<T>(
  pool: Pool,
  action: (client: PoolClient) => Promise<T>
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (!isRetryableTransactionError(error) || attempt === 2) throw error;
    } finally {
      client.release();
    }
  }
  throw new DomainError('The withdrawal could not be safely queued. Retry with the same idempotency key.', 503);
}

export async function requestWithdrawal(pool: Pool, input: WithdrawalInput): Promise<WithdrawalResponse> {
  const amount = validateWithdrawalAmount(input.amount);
  const destinationAddress = validateSolanaAddress(input.destinationAddress);
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const tokenMint = configuredUsdtMint();
  const requestHash = hashRequest({
    amount: amount.toString(),
    destinationAddress,
    tokenMint
  });

  await ensureUser(pool, input.identity);
  return runSerializable(pool, async (client) => {
    const prior = await findExisting(client, input.identity.uid, idempotencyKey, requestHash);
    if (prior) return response(prior, false);

    const verification = await client.query<{ status: string }>(
      `SELECT status
       FROM kyc_submissions
       WHERE firebase_uid = $1
       ORDER BY created_at DESC
       LIMIT 1
       FOR SHARE`,
      [input.identity.uid]
    );
    if (verification.rows[0]?.status !== 'APPROVED') {
      throw new DomainError('Identity verification must be approved before requesting a withdrawal.', 403);
    }

    const user = await client.query<{ withdrawable_balance: string }>(
      `SELECT withdrawable_balance FROM users WHERE firebase_uid = $1 FOR UPDATE`,
      [input.identity.uid]
    );
    if (!user.rows[0]) throw new DomainError('Account not found.', 404);
    if (BigInt(user.rows[0].withdrawable_balance) < amount) {
      throw new DomainError('Insufficient withdrawable balance.', 409);
    }

    const inserted = await client.query<WithdrawalRow>(
      `INSERT INTO withdrawal_requests
        (user_id, amount_units, destination_address, token_mint, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING withdrawal_id, amount_units, destination_address, token_mint,
                 status, request_hash, dispatch_nonce, dispatch_signature, created_at`,
      [
        input.identity.uid,
        amount.toString(),
        destinationAddress,
        tokenMint,
        idempotencyKey,
        requestHash
      ]
    );
    const withdrawal = inserted.rows[0];
    if (!withdrawal) {
      const racedRequest = await findExisting(client, input.identity.uid, idempotencyKey, requestHash);
      if (racedRequest) return response(racedRequest, false);
      throw Object.assign(new Error('Concurrent withdrawal request must be retried.'), { code: '40001' });
    }

    const debit = await client.query(
      `UPDATE users
       SET withdrawable_balance = withdrawable_balance - $2, updated_at = NOW()
       WHERE firebase_uid = $1 AND withdrawable_balance >= $2`,
      [input.identity.uid, amount.toString()]
    );
    if (debit.rowCount !== 1) throw new DomainError('Insufficient withdrawable balance.', 409);

    await client.query(
      `INSERT INTO ledger_entries
        (user_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
       VALUES ($1, 'WITHDRAWAL_REQUEST', 0, $2, $3)`,
      [input.identity.uid, (-amount).toString(), `withdrawal:${withdrawal.withdrawal_id}`]
    );
    return response(withdrawal, true);
  });
}

export async function approveWithdrawalRequest(
  pool: Pool,
  withdrawalId: string,
  adminUid: string
): Promise<{ withdrawalId: string; status: 'APPROVED_PENDING_DISPATCH' }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const request = await client.query<{ status: string; kyc_status: string | null }>(
      `SELECT w.status, k.status AS kyc_status
       FROM withdrawal_requests w
       LEFT JOIN LATERAL (
         SELECT status
         FROM kyc_submissions
         WHERE firebase_uid = w.user_id
         ORDER BY created_at DESC
         LIMIT 1
       ) k ON TRUE
       WHERE w.withdrawal_id = $1
       FOR UPDATE OF w`,
      [withdrawalId]
    );
    if (!request.rows[0]) throw new DomainError('Withdrawal request not found.', 404);
    if (request.rows[0].status !== 'PENDING_ADMIN_REVIEW') {
      throw new DomainError(
        `Withdrawal request cannot be approved from status ${request.rows[0].status}.`,
        409
      );
    }
    if (request.rows[0].kyc_status !== 'APPROVED') {
      throw new DomainError('Latest identity verification must be approved before dispatch.', 403);
    }
    const result = await client.query<{ withdrawal_id: string }>(
      `UPDATE withdrawal_requests
       SET status = 'APPROVED_PENDING_DISPATCH',
           approved_by = $2,
           approved_at = NOW(),
           dispatch_error = NULL
       WHERE withdrawal_id = $1 AND status = 'PENDING_ADMIN_REVIEW'
       RETURNING withdrawal_id`,
      [withdrawalId, adminUid]
    );
    if (!result.rows[0]) {
      throw new DomainError('Withdrawal request changed before it could be approved.', 409);
    }
    await client.query('COMMIT');
    return { withdrawalId, status: 'APPROVED_PENDING_DISPATCH' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectWithdrawalRequest(
  pool: Pool,
  withdrawalId: string,
  adminUid: string,
  rejectionReason: string
): Promise<{ withdrawalId: string; status: 'REJECTED' }> {
  const reason = rejectionReason.trim();
  if (!reason || reason.length > 500) {
    throw new DomainError('A rejection reason between 1 and 500 characters is required.', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{
      user_id: string;
      amount_units: string;
      status: WithdrawalStatus;
    }>(
      `SELECT user_id, amount_units, status
       FROM withdrawal_requests
       WHERE withdrawal_id = $1
       FOR UPDATE`,
      [withdrawalId]
    );
    const withdrawal = result.rows[0];
    if (!withdrawal) throw new DomainError('Withdrawal request not found.', 404);
    if (withdrawal.status !== 'PENDING_ADMIN_REVIEW') {
      throw new DomainError(
        `Withdrawal request cannot be rejected from status ${withdrawal.status}.`,
        409
      );
    }

    const refund = await client.query(
      `UPDATE users
       SET withdrawable_balance = withdrawable_balance + $2, updated_at = NOW()
       WHERE firebase_uid = $1`,
      [withdrawal.user_id, withdrawal.amount_units]
    );
    if (refund.rowCount !== 1) throw new DomainError('Account not found for withdrawal refund.', 404);

    await client.query(
      `INSERT INTO ledger_entries
        (user_id, entry_type, promo_delta, withdrawable_delta, idempotency_key)
       VALUES ($1, 'WITHDRAWAL_REFUND', 0, $2, $3)`,
      [
        withdrawal.user_id,
        withdrawal.amount_units,
        `withdrawal-refund:${withdrawalId}`
      ]
    );

    const rejected = await client.query(
      `UPDATE withdrawal_requests
       SET status = 'REJECTED', rejected_by = $2, rejected_at = NOW(),
           rejection_reason = $3
       WHERE withdrawal_id = $1 AND status = 'PENDING_ADMIN_REVIEW'`,
      [withdrawalId, adminUid, reason]
    );
    if (rejected.rowCount !== 1) {
      throw new DomainError('Withdrawal request changed while it was being reviewed.', 409);
    }

    await client.query('COMMIT');
    return { withdrawalId, status: 'REJECTED' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
