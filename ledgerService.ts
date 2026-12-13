import crypto from "crypto";
import { Pool, PoolClient } from "pg";

export type PaymentRail =
  | "FIAT_BANK_TRANSFER"
  | "FIAT_CARD"
  | "FIAT_USSD"
  | "SOLANA_USDT"
  | "EVM_USDC";

export type WalletBucket =
  | "USER_CASH_DEPOSIT"
  | "USER_PROMO_BONUS"
  | "USER_WITHDRAWABLE"
  | "SYS_FIAT_CLEARING"
  | "SYS_CRYPTO_VAULT"
  | "SYS_GAME_ESCROW"
  | "SYS_HOUSE_REVENUE"
  | "SYS_PROMO_EXPENSE"
  | "SYS_FEE_EXPENSE";

export interface PostingLeg {
  accountId: string;
  /** Positive = DEBIT, Negative = CREDIT. Sum across all legs MUST equal 0. */
  signedAmount: bigint;
}

export interface NormalizedDepositEvent {
  rail: PaymentRail;
  providerEventId: string;
  externalRef: string;
  userId: string;
  currency: string;
  grossAmountMinor: bigint;
  processorFeeMinor: bigint;
  metadata?: Record<string, unknown>;
}

export class SovereignLedgerService {
  constructor(private readonly pool: Pool) {}

  /**
   * Ensures all three user wallet buckets exist for a currency.
   */
  async ensureUserWallets(client: PoolClient, userId: string, currency: string) {
    const buckets: WalletBucket[] = [
      "USER_CASH_DEPOSIT",
      "USER_PROMO_BONUS",
      "USER_WITHDRAWABLE",
    ];

    for (const bucket of buckets) {
      await client.query(
        `INSERT INTO ledger_accounts (owner_type, user_id, bucket, currency)
         VALUES ('USER', $1, $2, $3)
         ON CONFLICT (user_id, bucket, currency) DO NOTHING`,
        [userId, bucket, currency]
      );
    }
  }

  /**
   * Atomic, deadlock-free journal posting chokepoint.
   * Note: User liability/equity accounts are credit-positive (stored balance = -sum(signed_amount)).
   * System asset/clearing accounts are debit-positive (stored balance = +sum(signed_amount)).
   */
  async postJournalEntry(params: {
    client: PoolClient;
    idempotencyKey: string;
    txType: string;
    currency: string;
    rail?: string;
    externalRef?: string;
    metadata?: Record<string, unknown>;
    legs: PostingLeg[];
  }): Promise<{ transactionId: string; duplicate: boolean }> {
    const {
      client,
      idempotencyKey,
      txType,
      currency,
      rail,
      externalRef,
      metadata = {},
      legs,
    } = params;

    // 1. Fast idempotency check
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM ledger_transactions WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    if (existing.rowCount && existing.rows[0]) {
      return { transactionId: existing.rows[0].id, duplicate: true };
    }

    // 2. Verify zero-sum in application layer before touching locks
    const sum = legs.reduce((acc, l) => acc + l.signedAmount, 0n);
    if (legs.length < 2 || sum !== 0n) {
      throw new Error(`Unbalanced journal entry for ${idempotencyKey}: sum=${sum}`);
    }

    // 3. Lock accounts in deterministic UUID order to prevent deadlocks
    const sortedIds = [...new Set(legs.map((l) => l.accountId))].sort();
    const lockedRes = await client.query<{
      id: string;
      owner_type: "USER" | "SYSTEM";
      balance_minor: string;
    }>(
      `SELECT id, owner_type, balance_minor
         FROM ledger_accounts
        WHERE id = ANY($1::uuid[])
        ORDER BY id ASC
        FOR UPDATE`,
      [sortedIds]
    );

    const accountMap = new Map(lockedRes.rows.map((r) => [r.id, r]));

    // 4. Insert header
    const txRes = await client.query<{ id: string }>(
      `INSERT INTO ledger_transactions
         (idempotency_key, tx_type, currency, status, rail, external_ref, metadata)
       VALUES ($1, $2, $3, 'POSTED', $4, $5, $6::jsonb)
       RETURNING id`,
      [idempotencyKey, txType, currency, rail ?? null, externalRef ?? null, JSON.stringify(metadata)]
    );
    const transactionId = txRes.rows[0].id;

    // 5. Insert postings & update cached balances
    for (const leg of legs) {
      const acct = accountMap.get(leg.accountId);
      if (!acct) throw new Error(`Missing ledger account ${leg.accountId}`);

      await client.query(
        `INSERT INTO ledger_postings (transaction_id, account_id, currency, signed_amount)
         VALUES ($1, $2, $3, $4)`,
        [transactionId, leg.accountId, currency, leg.signedAmount.toString()]
      );

      // User wallets are credit-positive (credit < 0 increases user balance).
      // System accounts are debit-positive (debit > 0 increases asset/expense).
      const delta =
        acct.owner_type === "USER" ? -leg.signedAmount : leg.signedAmount;

      const updated = await client.query<{ balance_minor: string }>(
        `UPDATE ledger_accounts
            SET balance_minor = balance_minor + $1
          WHERE id = $2
          RETURNING balance_minor`,
        [delta.toString(), leg.accountId]
      );

      if (acct.owner_type === "USER" && BigInt(updated.rows[0].balance_minor) < 0n) {
        throw new Error(`Insufficient balance on user account ${leg.accountId}`);
      }
    }

    return { transactionId, duplicate: false };
  }

  /**
   * Settles a verified deposit from ANY fiat or crypto rail into USER_CASH_DEPOSIT
   * and creates a 1x AML playthrough requirement.
   */
  async settleConfirmedDeposit(event: NormalizedDepositEvent) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.ensureUserWallets(client, event.userId, event.currency);

      const isCrypto =
        event.rail === "SOLANA_USDT" || event.rail === "EVM_USDC";
      const clearingBucket: WalletBucket = isCrypto
        ? "SYS_CRYPTO_VAULT"
        : "SYS_FIAT_CLEARING";

      const accts = await client.query<{ id: string; bucket: WalletBucket }>(
        `SELECT id, bucket FROM ledger_accounts
          WHERE currency = $1
            AND ((owner_type = 'USER' AND user_id = $2 AND bucket = 'USER_CASH_DEPOSIT')
              OR (owner_type = 'SYSTEM' AND bucket = ANY($3::wallet_bucket[])))`,
        [event.currency, event.userId, [clearingBucket, "SYS_FEE_EXPENSE"]]
      );

      const byBucket = new Map(accts.rows.map((r) => [r.bucket, r.id]));
      const userDepositId = byBucket.get("USER_CASH_DEPOSIT")!;
      const clearingId = byBucket.get(clearingBucket)!;
      const feeExpenseId = byBucket.get("SYS_FEE_EXPENSE")!;

      const netReceived = event.grossAmountMinor - event.processorFeeMinor;
      const legs: PostingLeg[] = [
        // Debit clearing asset (net cash received by processor/vault)
        { accountId: clearingId, signedAmount: netReceived },
        // Credit user deposit liability (full gross credit to user)
        { accountId: userDepositId, signedAmount: -event.grossAmountMinor },
      ];

      if (event.processorFeeMinor > 0n) {
        legs.push({
          accountId: feeExpenseId,
          signedAmount: event.processorFeeMinor,
        });
      }

      const idempotencyKey = `dep:${event.rail}:${event.providerEventId}`;
      const result = await this.postJournalEntry({
        client,
        idempotencyKey,
        txType: "DEPOSIT",
        currency: event.currency,
        rail: event.rail,
        externalRef: event.externalRef,
        metadata: event.metadata,
        legs,
      });

      if (!result.duplicate) {
        // 1x AML playthrough requirement before principal can move to withdrawable
        await client.query(
          `INSERT INTO wagering_requirements
             (user_id, currency, source_tx_id, bucket, required_minor, max_cashout_minor)
           VALUES ($1, $2, $3, 'USER_CASH_DEPOSIT', $4, NULL)`,
          [event.userId, event.currency, result.transactionId, event.grossAmountMinor.toString()]
        );
      }

      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Places an Aviator / Sportsbook stake:
   * Deducts from USER_CASH_DEPOSIT first, or USER_PROMO_BONUS if usePromo is true.
   */
  async lockWagerStake(params: {
    roundOrSlipId: string;
    userId: string;
    currency: string;
    stakeMinor: bigint;
    usePromo: boolean;
  }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const sourceBucket: WalletBucket = params.usePromo
        ? "USER_PROMO_BONUS"
        : "USER_CASH_DEPOSIT";

      const accts = await client.query<{ id: string; bucket: WalletBucket }>(
        `SELECT id, bucket FROM ledger_accounts
          WHERE currency = $1
            AND ((owner_type = 'USER' AND user_id = $2 AND bucket = $3)
              OR (owner_type = 'SYSTEM' AND bucket = 'SYS_GAME_ESCROW'))`,
        [params.currency, params.userId, sourceBucket]
      );

      const byBucket = new Map(accts.rows.map((r) => [r.bucket, r.id]));
      const userAcctId = byBucket.get(sourceBucket)!;
      const escrowId = byBucket.get("SYS_GAME_ESCROW")!;

      const res = await this.postJournalEntry({
        client,
        idempotencyKey: `wager:${params.roundOrSlipId}:${params.userId}`,
        txType: "WAGER_LOCK",
        currency: params.currency,
        metadata: { bucket: sourceBucket },
        legs: [
          // Debit user wallet (reduces liability)
          { accountId: userAcctId, signedAmount: params.stakeMinor },
          // Credit game escrow (holds stake during live flight/match)
          { accountId: escrowId, signedAmount: -params.stakeMinor },
        ],
      });

      await client.query("COMMIT");
      return res;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}

/**
 * Multi-Rail Webhook Normalizer & Signature Verifier
 */
export function verifyHmacSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  algo: "sha512" | "sha256" = "sha512"
): boolean {
  const expected = crypto
    .createHmac(algo, secret)
    .update(rawBody)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}