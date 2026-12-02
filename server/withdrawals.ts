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

export const OFFICIAL_SOLANA_USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const MINIMUM_WITHDRAWAL_UNITS = 1_000_000n;
const MAX_BIGINT = 9_223_372_036_854_775_807n;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

interface WithdrawalRow extends QueryResultRow {
  withdrawal_id: string;
  amount_units: string;
  destination_address: string;
  token_mint: string;
  status: 'PENDING_ADMIN_REVIEW';
  request_hash: string;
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
  status: 'PENDING_ADMIN_REVIEW';
  createdAt: string;
  created: boolean;
}

export function configuredUsdtMint(): string {
  const configured = process.env.SOLANA_USDT_MINT?.trim() || OFFICIAL_SOLANA_USDT_MINT;
  if (configured !== OFFICIAL_SOLANA_USDT_MINT) {
    throw new Error('SOLANA_USDT_MINT must be the official Solana USDT mint.');
  }
  return configured;
}

export function validateSolanaAddress(address: string): string {
  if (address.length < 32 || address.length > 44 ||
      ![...address].every((character) => BASE58_ALPHABET.includes(character))) {
    throw new DomainError('Enter a valid Solana wallet address.', 400);
  }
  let decoded = 0n;
  for (const character of address) {
    decoded = decoded * 58n + BigInt(BASE58_ALPHABET.indexOf(character));
  }
  const leadingZeroBytes = address.match(/^1*/)?.[0].length ?? 0;
  const decodedBytes = decoded === 0n ? 0 : Math.ceil(decoded.toString(2).length / 8);
  if (leadingZeroBytes + decodedBytes !== 32) {
    throw new DomainError('Enter a valid Solana wallet address.', 400);
  }
  return address;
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
            status, request_hash, created_at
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
                 status, request_hash, created_at`,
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
