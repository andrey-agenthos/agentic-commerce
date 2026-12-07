import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Encrypts the secrets of webhook endpoints (`secret_ref`, `custom_headers_ref`) at rest:
 * AES-256-GCM, key derived from the configured material. A KMS-backed store replaces this
 * behind the same two methods.
 */
export type SecretVault = {
  seal(plaintext: string): string;
  open(sealed: string): string;
};

const PREFIX = 'enc:v1:';

export function createSecretVault(keyMaterial: string): SecretVault {
  const key = createHash('sha256').update(keyMaterial).digest();
  return {
    seal(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(sealed) {
      if (!sealed.startsWith(PREFIX)) throw new Error('Not a sealed secret.');
      const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

/** Used when `WEBHOOK_SECRET_KEY` is unset; production refuses to start without a real one. */
export const DEVELOPMENT_WEBHOOK_SECRET_KEY = 'development-only-webhook-secret-key!';
