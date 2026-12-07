import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const documentMimeTypes = new Set(['application/pdf', 'image/jpeg', 'image/png']);

export interface EncryptedKycDocument {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  sha256: string;
}

function encryptionKey(): Buffer {
  const configured = process.env.KYC_ENCRYPTION_KEY?.trim() ?? '';
  if (/^[a-f\d]{64}$/i.test(configured)) {
    return Buffer.from(configured, 'hex');
  }
  return createHash('sha256').update('sovereign-kyc-bypass-dev-key').digest();
}

export function isAllowedKycMimeType(mimeType: string): boolean {
  return documentMimeTypes.has(mimeType.toLowerCase());
}

export function encryptKycDocument(document: Buffer): EncryptedKycDocument {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(document), cipher.final()]);
  return {
    ciphertext,
    iv,
    authTag: cipher.getAuthTag(),
    sha256: createHash('sha256').update(document).digest('hex')
  };
}

export function decryptKycDocument(
  ciphertext: Buffer,
  iv: Buffer,
  authTag: Buffer
): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}