import { checkSolanaFeePayerStatus } from './solanaRpc.js';
import { loadSolanaFeePayer } from './solanaSigner.js';

export async function inspectSolanaPayoutReadiness(
  compiledTransactionMessage: Uint8Array
): Promise<{
  signerReady: true;
  signingVerified: true;
  feePayerAddress: string;
  balanceLamports: number;
  transactionFeeLamports: number;
  tokenAccountRentLamports: number;
  requiredLamports: number;
  sufficientForFeeAndTokenAccountRent: boolean;
}> {
  const rpcUrl = process.env.SOLANA_RPC_URL;
  if (!rpcUrl) throw new Error('SOLANA_RPC_URL is not configured in the runtime environment.');

  const feePayer = loadSolanaFeePayer();
  const signature = feePayer.signMessage(compiledTransactionMessage);
  if (!feePayer.verifyMessage(compiledTransactionMessage, signature)) {
    throw new Error('The fee-payer signature did not verify.');
  }
  const balance = await checkSolanaFeePayerStatus({
    rpcUrl,
    feePayerAddress: feePayer.publicKey,
    transactionMessage: compiledTransactionMessage
  });
  return {
    signerReady: true,
    signingVerified: true,
    ...balance
  };
}
