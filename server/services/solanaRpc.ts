import { DomainError } from '../settlement.js';
import {
  AccountLayout,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMint,
  TOKEN_PROGRAM_ID,
  unpackAccount
} from '@solana/spl-token';
import {
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  Transaction,
  TransactionInstruction
} from '@solana/web3.js';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const NONCE_PATTERN = /^[A-Za-z0-9:_-]{8,128}$/;
const RPC_TIMEOUT_MS = 10_000;
const CONFIRM_POLL_MS = 1_500;
const CONFIRM_MAX_ATTEMPTS = 40;

export const SOLANA_MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
export const SOLANA_MAINNET_USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KConKY11MccE8BenwNYB';
export const SOLANA_MEMO_PROGRAM_ID = new PublicKey(
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
);

export interface BuiltUsdtTransfer {
  transaction: Transaction;
  blockhash: string;
  lastValidBlockHeight: number;
  sourceTokenAddress: PublicKey;
  destinationTokenAddress: PublicKey;
  destinationExists: boolean;
  estimatedFeeLamports: number;
  destinationRentLamports: number;
  requiredLamports: number;
}

export interface ExecutedUsdtWithdrawal {
  signature: string;
  blockhash: string;
  lastValidBlockHeight: number;
  slot: number;
  confirmationStatus: 'confirmed' | 'finalized';
  sourceTokenAddress: string;
  destinationTokenAddress: string;
}

export interface SolanaFeePayerStatus {
  feePayerAddress: string;
  balanceLamports: number;
  transactionFeeLamports: number;
  tokenAccountRentLamports: number;
  requiredLamports: number;
  sufficientForFeeAndTokenAccountRent: boolean;
}

interface RpcResponse<T> {
  result?: T;
  error?: { code: number; message: string };
}

export function decodeBase58(value: string): Uint8Array {
  if (!value || ![...value].every((character) => BASE58_ALPHABET.includes(character))) {
    throw new DomainError('Enter a valid Base58 value.', 400);
  }

  let decoded = 0n;
  for (const character of value) {
    decoded = decoded * 58n + BigInt(BASE58_ALPHABET.indexOf(character));
  }

  const leadingZeroBytes = value.match(/^1*/)?.[0].length ?? 0;
  const hex = decoded === 0n ? '' : decoded.toString(16).padStart(2, '0');
  const significantBytes = hex.length === 0 ? 0 : Math.ceil(hex.length / 2);
  const bytes = new Uint8Array(leadingZeroBytes + significantBytes);
  for (let index = 0; index < significantBytes; index += 1) {
    const byteOffset = hex.length - ((index + 1) * 2);
    bytes[leadingZeroBytes + significantBytes - index - 1] = Number.parseInt(
      hex.slice(Math.max(0, byteOffset), byteOffset + 2),
      16
    );
  }
  return bytes;
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let value = 0n;
  for (const byte of bytes) value = (value * 256n) + BigInt(byte);
  let encoded = '';
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    value /= 58n;
  }
  let leadingZeroBytes = 0;
  while (leadingZeroBytes < bytes.length && bytes[leadingZeroBytes] === 0) {
    leadingZeroBytes += 1;
  }
  return '1'.repeat(leadingZeroBytes) + encoded;
}

export function validateSolanaPublicKey(address: string): string {
  if (address.length < 32 || address.length > 44 || decodeBase58(address).length !== 32) {
    throw new DomainError('Enter a valid Solana wallet address.', 400);
  }
  try {
    return new PublicKey(address).toBase58();
  } catch {
    throw new DomainError('Enter a valid Solana wallet address.', 400);
  }
}

export function assertValidDispatchNonce(dispatchNonce: string): string {
  const normalized = dispatchNonce.trim();
  if (!NONCE_PATTERN.test(normalized)) {
    throw new DomainError(
      'Withdrawal dispatch nonce must be 8-128 alphanumeric, colon, underscore, or hyphen characters.',
      400
    );
  }
  return normalized;
}

async function rpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch
): Promise<T> {
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`Solana RPC ${method} returned HTTP ${response.status}.`);
  const payload = await response.json() as RpcResponse<T>;
  if (payload.error) {
    throw new Error(`Solana RPC ${method} failed (${payload.error.code}): ${payload.error.message}`);
  }
  if (payload.result === undefined) throw new Error(`Solana RPC ${method} returned no result.`);
  return payload.result;
}

function validateRpcUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SOLANA_RPC_URL must be a valid HTTPS URL.');
  }
  const localHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' ||
    url.hostname === '::1';
  if (url.protocol !== 'https:' && !(localHost && url.protocol === 'http:')) {
    throw new Error('SOLANA_RPC_URL must use HTTPS except for a local development endpoint.');
  }
  return url.toString();
}

export function createSolanaConnection(rpcUrl = process.env.SOLANA_RPC_URL): Connection {
  if (!rpcUrl) throw new Error('SOLANA_RPC_URL is not configured in the runtime environment.');
  return new Connection(validateRpcUrl(rpcUrl), {
    commitment: 'confirmed',
    confirmTransactionInitialTimeout: 60_000
  });
}

export async function assertSolanaMainnet(
  connection: Pick<Connection, 'getGenesisHash'>
): Promise<void> {
  const genesisHash = await connection.getGenesisHash();
  if (genesisHash !== SOLANA_MAINNET_GENESIS_HASH) {
    throw new Error('SOLANA_RPC_URL does not point to Solana Mainnet.');
  }
}

export async function sendRawTransaction(
  connection: Pick<Connection, 'sendRawTransaction'>,
  rawTransactionBase64: string
): Promise<string> {
  const rawTransaction = Buffer.from(rawTransactionBase64, 'base64');
  if (!rawTransaction.length || rawTransaction.toString('base64') !== rawTransactionBase64) {
    throw new Error('The signed Solana transaction is not valid base64.');
  }
  try {
    return await connection.sendRawTransaction(rawTransaction, {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
      maxRetries: 3
    });
  } catch (error) {
    if (error instanceof SendTransactionError && error.logs?.length) {
      throw new Error(
        `Solana preflight/send failed: ${error.logs.join(' | ')}`,
        { cause: error }
      );
    }
    throw error;
  }
}

export async function buildUsdtTransferTransaction(options: {
  connection: Connection;
  feePayer: Keypair;
  mintAddress?: string;
  destinationAddress: string;
  amountTokenUnits: bigint;
  dispatchNonce: string;
}): Promise<BuiltUsdtTransfer> {
  if (options.amountTokenUnits <= 0n || options.amountTokenUnits > (1n << 64n) - 1n) {
    throw new DomainError(
      'The USDT transfer amount is outside the supported token-unit range.',
      400
    );
  }
  const nonce = assertValidDispatchNonce(options.dispatchNonce);
  const mintAddress = validateSolanaPublicKey(options.mintAddress ?? SOLANA_MAINNET_USDT_MINT);
  if (mintAddress !== SOLANA_MAINNET_USDT_MINT) {
    throw new Error('The configured token mint does not match Solana Mainnet USDT.');
  }

  await assertSolanaMainnet(options.connection);
  const mint = new PublicKey(mintAddress);
  const destinationOwner = new PublicKey(validateSolanaPublicKey(options.destinationAddress));
  if (destinationOwner.equals(options.feePayer.publicKey)) {
    throw new DomainError('Destination wallet cannot match the withdrawal fee payer.', 400);
  }

  const mintInfo = await getMint(options.connection, mint, 'confirmed', TOKEN_PROGRAM_ID);
  if (mintInfo.decimals !== 6) {
    throw new Error('The configured Mainnet USDT mint must use six decimals.');
  }

  const sourceTokenAddress = getAssociatedTokenAddressSync(
    mint,
    options.feePayer.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  const destinationTokenAddress = getAssociatedTokenAddressSync(
    mint,
    destinationOwner,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const sourceInfo = await options.connection.getAccountInfo(sourceTokenAddress, 'confirmed');
  if (!sourceInfo) throw new Error('The fee payer has no Mainnet USDT token account.');
  const sourceTokenAccount = unpackAccount(sourceTokenAddress, sourceInfo, TOKEN_PROGRAM_ID);
  if (!sourceTokenAccount.owner.equals(options.feePayer.publicKey) ||
      !sourceTokenAccount.mint.equals(mint)) {
    throw new Error('The fee payer token account does not match the configured USDT mint.');
  }
  if (sourceTokenAccount.amount < options.amountTokenUnits) {
    throw new Error('The fee payer Mainnet USDT balance is insufficient for this withdrawal.');
  }

  const destinationInfo = await options.connection.getAccountInfo(
    destinationTokenAddress,
    'confirmed'
  );
  if (destinationInfo) {
    const destinationTokenAccount = unpackAccount(
      destinationTokenAddress,
      destinationInfo,
      TOKEN_PROGRAM_ID
    );
    if (!destinationTokenAccount.owner.equals(destinationOwner) ||
        !destinationTokenAccount.mint.equals(mint)) {
      throw new Error('The destination token account does not match the configured USDT mint.');
    }
  }

  const transaction = new Transaction();
  if (!destinationInfo) {
    transaction.add(createAssociatedTokenAccountIdempotentInstruction(
      options.feePayer.publicKey,
      destinationTokenAddress,
      destinationOwner,
      mint,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    ));
  }
  transaction.add(createTransferCheckedInstruction(
    sourceTokenAddress,
    mint,
    destinationTokenAddress,
    options.feePayer.publicKey,
    options.amountTokenUnits,
    mintInfo.decimals,
    [],
    TOKEN_PROGRAM_ID
  ));
  transaction.add(new TransactionInstruction({
    programId: SOLANA_MEMO_PROGRAM_ID,
    keys: [{ pubkey: options.feePayer.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(`withdrawal:${nonce}`, 'utf8')
  }));

  transaction.feePayer = options.feePayer.publicKey;
  const latestBlockhash = await options.connection.getLatestBlockhash('confirmed');
  transaction.recentBlockhash = latestBlockhash.blockhash;

  const feeQuote = await options.connection.getFeeForMessage(
    transaction.compileMessage(),
    'confirmed'
  );
  const fee = feeQuote.value;
  if (fee === null || !Number.isSafeInteger(fee) || fee < 0) {
    throw new Error('Solana RPC could not estimate the transaction fee.');
  }
  const destinationRent = destinationInfo
    ? 0
    : await options.connection.getMinimumBalanceForRentExemption(AccountLayout.span, 'confirmed');
  const balance = await options.connection.getBalance(options.feePayer.publicKey, 'confirmed');
  const requiredLamports = fee + destinationRent;
  if (!Number.isSafeInteger(destinationRent) || destinationRent < 0 ||
      !Number.isSafeInteger(balance) || balance < requiredLamports) {
    throw new Error('The fee payer has insufficient SOL for this transfer and recipient account rent.');
  }

  return {
    transaction,
    blockhash: latestBlockhash.blockhash,
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    sourceTokenAddress,
    destinationTokenAddress,
    destinationExists: Boolean(destinationInfo),
    estimatedFeeLamports: fee,
    destinationRentLamports: destinationRent,
    requiredLamports
  };
}

async function confirmTransactionWithExpiry(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number
): Promise<{ slot: number; confirmationStatus: 'confirmed' | 'finalized' }> {
  for (let attempt = 0; attempt < CONFIRM_MAX_ATTEMPTS; attempt += 1) {
    const [statusResp, currentHeight] = await Promise.all([
      connection.getSignatureStatuses([signature], { searchTransactionHistory: false }),
      connection.getBlockHeight('confirmed')
    ]);
    const status = statusResp.value[0];
    if (status?.err) {
      throw new Error(`Solana transaction ${signature} failed on-chain: ${JSON.stringify(status.err)}`);
    }
    if (
      status?.confirmationStatus === 'confirmed' ||
      status?.confirmationStatus === 'finalized'
    ) {
      return {
        slot: status.slot,
        confirmationStatus: status.confirmationStatus
      };
    }
    if (currentHeight > lastValidBlockHeight) {
      throw new Error(
        `Solana blockhash expired before confirmation (current height ${currentHeight} > ${lastValidBlockHeight}).`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
  }
  throw new Error(`Timed out waiting for Solana confirmation of signature ${signature}.`);
}

export async function executeUsdtWithdrawal(options: {
  connection: Connection;
  feePayer: Keypair;
  mintAddress?: string;
  destinationAddress: string;
  amountTokenUnits: bigint;
  dispatchNonce: string;
  onBroadcast?: (signature: string) => Promise<void> | void;
}): Promise<ExecutedUsdtWithdrawal> {
  const built = await buildUsdtTransferTransaction(options);
  built.transaction.sign(options.feePayer);
  const rawBytes = built.transaction.serialize();

  let signature: string;
  try {
    signature = await options.connection.sendRawTransaction(rawBytes, {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
      maxRetries: 3
    });
  } catch (err) {
    if (err instanceof SendTransactionError) {
      const logs = err.logs?.join(' | ') ?? err.message;
      throw new Error(`Solana preflight/send failed: ${logs}`);
    }
    throw err;
  }

  if (options.onBroadcast) {
    await options.onBroadcast(signature);
  }

  const confirmed = await confirmTransactionWithExpiry(
    options.connection,
    signature,
    built.lastValidBlockHeight
  );

  return {
    signature,
    blockhash: built.blockhash,
    lastValidBlockHeight: built.lastValidBlockHeight,
    slot: confirmed.slot,
    confirmationStatus: confirmed.confirmationStatus,
    sourceTokenAddress: built.sourceTokenAddress.toBase58(),
    destinationTokenAddress: built.destinationTokenAddress.toBase58()
  };
}

export async function checkSolanaFeePayerStatus(
  options: {
    rpcUrl: string;
    feePayerAddress: string;
    transactionMessage: Uint8Array;
    requiresTokenAccountRent?: boolean;
    fetchImpl?: typeof fetch;
  }
): Promise<SolanaFeePayerStatus> {
  const rpcUrl = validateRpcUrl(options.rpcUrl);
  const feePayerAddress = validateSolanaPublicKey(options.feePayerAddress);
  if (options.transactionMessage.length === 0) {
    throw new Error('A compiled Solana transaction message is required for fee estimation.');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const includeRent = options.requiresTokenAccountRent ?? true;

  const [balance, tokenAccountRent, fee] = await Promise.all([
    rpcCall<{ value: number }>(rpcUrl, 'getBalance', [feePayerAddress, { commitment: 'confirmed' }], fetchImpl),
    includeRent
      ? rpcCall<number>(
          rpcUrl,
          'getMinimumBalanceForRentExemption',
          [AccountLayout.span, { commitment: 'confirmed' }],
          fetchImpl
        )
      : Promise.resolve(0),
    rpcCall<number | null>(
      rpcUrl,
      'getFeeForMessage',
      [
        Buffer.from(options.transactionMessage).toString('base64'),
        { commitment: 'confirmed' }
      ],
      fetchImpl
    )
  ]);

  if (!Number.isSafeInteger(balance.value) || balance.value < 0 ||
      !Number.isSafeInteger(tokenAccountRent) || tokenAccountRent < 0 ||
      fee === null || !Number.isSafeInteger(fee) || fee < 0) {
    throw new Error('Solana RPC returned invalid balance, rent, or fee data.');
  }

  const requiredLamports = tokenAccountRent + fee;
  return {
    feePayerAddress,
    balanceLamports: balance.value,
    transactionFeeLamports: fee,
    tokenAccountRentLamports: tokenAccountRent,
    requiredLamports,
    sufficientForFeeAndTokenAccountRent: balance.value >= requiredLamports
  };
}