// server/services/unifiedSettlementService.ts
import { Pool, PoolClient } from 'pg';

export type SettlementRail = 'HOT_WALLET' | 'SOLANA' | 'SMART_CHAIN';
export type SettlementActionType = 'WIN_SETTLEMENT' | 'WITHDRAWAL';

export interface ChainSettlementAdapters {
  hotWalletDispatch(params: {
    to: string;
    amount: string;
    rail: SettlementRail;
    referenceId: string;
  }): Promise<{ txHash: string; gasFee: string }>;

  settleSolanaContract(params: {
    userSolanaAddress: string;
    hotWalletSolanaAddress: string;
    programId: string;
    amount: string;
    settlementId: string;
  }): Promise<{ signature: string; feeSol: string }>;

  settleSmartChainContract(params: {
    userEvmAddress: string;
    hotWalletEvmAddress: string;
    contractAddress: string;
    chainId: number;
    amount: string;
    settlementId: string;
  }): Promise<{ txHash: string; gasWei: string }>;
}

export interface SettlementConfig {
  hotWalletAddress: string;
  solanaProgramId: string;
  hotWalletSolanaAddress: string;
  smartChainContractAddress: string;
  smartChainId: number;
  hotWalletEvmAddress: string;
}

export class UnifiedSettlementService {
  private readonly db: Pool;
  private readonly adapters: ChainSettlementAdapters;
  private readonly config: SettlementConfig;

  constructor(db: Pool, adapters: ChainSettlementAdapters, config: SettlementConfig) {
    this.db = db;
    this.adapters = adapters;
    this.config = config;
  }

  private resolveHotWallet(rail: SettlementRail): string {
    if (rail === 'SOLANA') return this.config.hotWalletSolanaAddress;
    if (rail === 'SMART_CHAIN') return this.config.hotWalletEvmAddress;
    return this.config.hotWalletAddress;
  }

  private formatNumeric4(raw: string | number): string {
    const val = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isFinite(val)) {
      throw new Error('SETTLEMENT_INVALID_NUMERIC');
    }
    return val.toFixed(4);
  }

  private async safeRollback(client: PoolClient): Promise<void> {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure on already-aborted or closed transaction
    }
  }

  public async executeAlignedSettlement(params: {
    settlementId: string;
    userId: string;
    amount: number;
    destinationAddress: string;
    rail: SettlementRail;
    actionType: SettlementActionType;
  }): Promise<{ settlementId: string; txRef: string; status: string }> {
    const { settlementId, userId, amount, destinationAddress, rail, actionType } = params;

    if (!settlementId.trim() || !userId.trim() || !destinationAddress.trim()) {
      throw new Error('SETTLEMENT_INVALID_PARAMS');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('SETTLEMENT_INVALID_AMOUNT');
    }

    const amountFormatted = this.formatNumeric4(amount);
    const hotWallet = this.resolveHotWallet(rail);
    const metadataPayload = JSON.stringify({
      settlementId,
      rail,
      destinationAddress,
      solanaProgramId: this.config.solanaProgramId,
      smartChainContractAddress: this.config.smartChainContractAddress,
      smartChainId: this.config.smartChainId,
    });

    // 1. Atomically reserve withdrawal balance and insert a PENDING ledger row before chain dispatch
    const reserveClient = await this.db.connect();
    try {
      await reserveClient.query('BEGIN');

      if (actionType === 'WITHDRAWAL') {
        const debited = await reserveClient.query(
          `UPDATE user_balances
           SET available_balance = available_balance - $2::numeric,
               updated_at = NOW()
           WHERE user_id = $1
             AND available_balance >= $2::numeric
           RETURNING available_balance`,
          [userId, amountFormatted]
        );
        if (debited.rowCount === 0) {
          await reserveClient.query('ROLLBACK');
          throw new Error('INSUFFICIENT_BALANCE');
        }
      }

      await reserveClient.query(
        `INSERT INTO financial_ledger
           (settlement_id, user_id, entry_type, amount, hot_wallet_address, gas_fee_paid, tx_hash, status, metadata)
         VALUES ($1, $2, $3, $4::numeric, $5, 0::numeric, '', 'PENDING', $6::jsonb)`,
        [settlementId, userId, actionType, amountFormatted, hotWallet, metadataPayload]
      );

      await reserveClient.query('COMMIT');
    } catch (err: unknown) {
      await this.safeRollback(reserveClient);
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === '23505') {
        throw new Error(`DUPLICATE_SETTLEMENT_ID:${settlementId}`);
      }
      throw err;
    } finally {
      reserveClient.release();
    }

    // 2. Dispatch to the target chain adapter after balance lock/reservation is committed
    let txRef = '';
    let feePaid = '0';

    try {
      if (rail === 'SOLANA') {
        const solRes = await this.adapters.settleSolanaContract({
          userSolanaAddress: destinationAddress,
          hotWalletSolanaAddress: this.config.hotWalletSolanaAddress,
          programId: this.config.solanaProgramId,
          amount: amountFormatted,
          settlementId,
        });
        txRef = solRes.signature;
        feePaid = solRes.feeSol;
      } else if (rail === 'SMART_CHAIN') {
        const evmRes = await this.adapters.settleSmartChainContract({
          userEvmAddress: destinationAddress,
          hotWalletEvmAddress: this.config.hotWalletEvmAddress,
          contractAddress: this.config.smartChainContractAddress,
          chainId: this.config.smartChainId,
          amount: amountFormatted,
          settlementId,
        });
        txRef = evmRes.txHash;
        feePaid = evmRes.gasWei;
      } else {
        const hwRes = await this.adapters.hotWalletDispatch({
          to: destinationAddress,
          amount: amountFormatted,
          rail,
          referenceId: settlementId,
        });
        txRef = hwRes.txHash;
        feePaid = hwRes.gasFee;
      }
    } catch (dispatchErr) {
      // Compensate/refund reserved withdrawal balance if dispatch failed before broadcast
      const refundClient = await this.db.connect();
      try {
        await refundClient.query('BEGIN');
        if (actionType === 'WITHDRAWAL') {
          await refundClient.query(
            `UPDATE user_balances
             SET available_balance = available_balance + $2::numeric,
                 updated_at = NOW()
             WHERE user_id = $1`,
            [userId, amountFormatted]
          );
        }
        await refundClient.query(
          `UPDATE financial_ledger
           SET status = 'FAILED',
               metadata = metadata || $2::jsonb
           WHERE settlement_id = $1`,
          [
            settlementId,
            JSON.stringify({
              error: dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr),
            }),
          ]
        );
        await refundClient.query('COMMIT');
      } catch (refundErr) {
        await this.safeRollback(refundClient);
        throw refundErr;
      } finally {
        refundClient.release();
      }
      throw dispatchErr;
    }

    // 3. Finalize ledger row as CONFIRMED with tx_hash
    const finalizeClient = await this.db.connect();
    try {
      await finalizeClient.query('BEGIN');
      await finalizeClient.query(
        `UPDATE financial_ledger
         SET tx_hash = $2,
             gas_fee_paid = $3::numeric,
             status = 'CONFIRMED',
             metadata = metadata || $4::jsonb
         WHERE settlement_id = $1`,
        [settlementId, txRef, this.formatNumeric4(feePaid || '0'), JSON.stringify({ rawFee: feePaid })]
      );
      await finalizeClient.query('COMMIT');
      return { settlementId, txRef, status: 'CONFIRMED' };
    } catch (err) {
      await this.safeRollback(finalizeClient);
      throw err;
    } finally {
      finalizeClient.release();
    }
  }
}

// Default simulation adapters for local testing / staging environments only
export const createDefaultAdapters = (): ChainSettlementAdapters => ({
  async hotWalletDispatch({ referenceId }) {
    const txHash = `0xhw_${Date.now().toString(16)}_${Math.random().toString(16).substring(2, 8)}_${referenceId.slice(-6)}`;
    return { txHash, gasFee: '0.0002' };
  },
  async settleSolanaContract({ settlementId }) {
    const signature = `sol_sig_${Date.now()}_${Math.random().toString(36).substring(2, 10)}_${settlementId.slice(-6)}`;
    return { signature, feeSol: '0.0001' };
  },
  async settleSmartChainContract({ settlementId }) {
    const txHash = `0xevm_${Date.now().toString(16)}_${Math.random().toString(16).substring(2, 10)}_${settlementId.slice(-6)}`;
    return { txHash, gasWei: '0.0000' };
  },
});