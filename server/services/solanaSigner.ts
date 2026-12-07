import {
  createPrivateKey,
  createPublicKey,
  sign as ed25519Sign,
  timingSafeEqual,
  verify as ed25519Verify
} from 'node:crypto';
import { Keypair, Transaction } from '@solana/web3.js';
import { encodeBase58, validateSolanaPublicKey } from './solanaRpc.js';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface SolanaFeePayer {
  publicKey: string;
  signMessage(message: Uint8Array): Uint8Array;
  verifyMessage(message: Uint8Array, signature: Uint8Array): boolean;
}

export interface SignedSolanaTransaction {
  rawTransactionBase64: string;
  signature: string;
}

function decodeSecretKey(value: string): Uint8Array {
  const trimmed = value.trim();
  const secretKey = Buffer.from(trimmed, 'base64');
  if (secretKey.toString('base64') !== trimmed || secretKey.length !== 64) {
    throw new Error('SOLANA_FEE_PAYER_SECRET_KEY must be a base64-encoded 64-byte Solana keypair.');
  }
  return secretKey;
}

export function loadSolanaKeypair(
  secretKeyBase64 = process.env.SOLANA_FEE_PAYER_SECRET_KEY,
  expectedPublicKey = process.env.SOLANA_FEE_PAYER_PUBLIC_KEY
): Keypair {
  if (!secretKeyBase64) {
    throw new Error('SOLANA_FEE_PAYER_SECRET_KEY is not configured in the runtime environment.');
  }
  const secretKey = decodeSecretKey(secretKeyBase64);
  let keypair: Keypair;
  try {
    keypair = Keypair.fromSecretKey(secretKey);
  } catch {
    throw new Error('SOLANA_FEE_PAYER_SECRET_KEY is not a valid Ed25519 keypair.');
  }
  if (expectedPublicKey) {
    const normalizedExpected = validateSolanaPublicKey(expectedPublicKey);
    if (normalizedExpected !== keypair.publicKey.toBase58()) {
      throw new Error('SOLANA_FEE_PAYER_SECRET_KEY does not match SOLANA_FEE_PAYER_PUBLIC_KEY.');
    }
  }
  return keypair;
}

export function loadSolanaFeePayer(
  secretKeyBase64 = process.env.SOLANA_FEE_PAYER_SECRET_KEY,
  expectedPublicKey = process.env.SOLANA_FEE_PAYER_PUBLIC_KEY
): SolanaFeePayer {
  const keypair = loadSolanaKeypair(secretKeyBase64, expectedPublicKey);
  const secretKey = keypair.secretKey;
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(secretKey.subarray(0, 32))]),
    format: 'der',
    type: 'pkcs8'
  });
  const publicKeyBytes = new Uint8Array(createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' })
    .subarray(-32));
  const storedPublicKey = secretKey.subarray(32);
  if (!timingSafeEqual(Buffer.from(publicKeyBytes), Buffer.from(storedPublicKey))) {
    throw new Error('SOLANA_FEE_PAYER_SECRET_KEY has a public key that does not match its private seed.');
  }

  const publicKey = encodeBase58(publicKeyBytes);
  if (expectedPublicKey) {
    const normalizedExpected = validateSolanaPublicKey(expectedPublicKey);
    if (normalizedExpected !== publicKey) {
      throw new Error('SOLANA_FEE_PAYER_PUBLIC_KEY does not match the configured fee-payer keypair.');
    }
  }

  const publicKeyObject = createPublicKey(privateKey);
  const signMessage = (message: Uint8Array): Uint8Array => {
    const signature = ed25519Sign(null, Buffer.from(message), privateKey);
    if (!ed25519Verify(null, Buffer.from(message), publicKeyObject, signature)) {
      throw new Error('Ed25519 signature self-verification failed.');
    }
    return new Uint8Array(signature);
  };

  return {
    publicKey,
    signMessage,
    verifyMessage(message, signature) {
      if (signature.length !== 64) return false;
      return ed25519Verify(null, Buffer.from(message), publicKeyObject, Buffer.from(signature));
    }
  };
}

export function encodeSolanaSignature(signature: Uint8Array): string {
  if (signature.length !== 64) throw new Error('An Ed25519 signature must be 64 bytes.');
  return encodeBase58(signature);
}

export function signSolanaTransaction(
  transaction: Transaction,
  feePayer: Keypair
): SignedSolanaTransaction {
  if (!transaction.feePayer) {
    throw new Error('The Solana transaction is missing a feePayer public key.');
  }
  if (!transaction.recentBlockhash) {
    throw new Error('The Solana transaction is missing a recentBlockhash.');
  }
  transaction.sign(feePayer);
  const feePayerSig = transaction.signatures.find((item) =>
    item.publicKey.equals(feePayer.publicKey)
  )?.signature;
  const signature = feePayerSig ?? transaction.signature;
  if (!signature) throw new Error('The Solana transaction did not produce a fee-payer signature.');
  const rawTransaction = transaction.serialize({
    requireAllSignatures: true,
    verifySignatures: true
  });
  return {
    rawTransactionBase64: rawTransaction.toString('base64'),
    signature: encodeSolanaSignature(new Uint8Array(signature))
  };
}