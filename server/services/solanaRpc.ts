import { DomainError } from '../settlement.js';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TOKEN_ACCOUNT_SIZE = 165;
const RPC_TIMEOUT_MS = 10_000;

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
  return address;
}

interface RpcResponse<T> {
  result?: T;
  error?: { code: number; message: string };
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

export interface SolanaFeePayerStatus {
  feePayerAddress: string;
  balanceLamports: number;
  transactionFeeLamports: number;
  tokenAccountRentLamports: number;
  requiredLamports: number;
  sufficientForFeeAndTokenAccountRent: boolean;
}

export async function checkSolanaFeePayerStatus(
  options: {
    rpcUrl: string;
    feePayerAddress: string;
    transactionMessage: Uint8Array;
    fetchImpl?: typeof fetch;
  }
): Promise<SolanaFeePayerStatus> {
  const rpcUrl = validateRpcUrl(options.rpcUrl);
  const feePayerAddress = validateSolanaPublicKey(options.feePayerAddress);
  if (options.transactionMessage.length === 0) {
    throw new Error('A compiled Solana transaction message is required for fee estimation.');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const [balance, tokenAccountRent, fee] = await Promise.all([
    rpcCall<{ value: number }>(rpcUrl, 'getBalance', [feePayerAddress, { commitment: 'confirmed' }], fetchImpl),
    rpcCall<number>(
      rpcUrl,
      'getMinimumBalanceForRentExemption',
      [TOKEN_ACCOUNT_SIZE, { commitment: 'confirmed' }],
      fetchImpl
    ),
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
