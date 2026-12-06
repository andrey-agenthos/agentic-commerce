import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Where F01 keeps secrets it must read back later: TOTP secrets (`totp_secret_ref`, F01 §5.4). The
 * table holds a reference, never the secret. A KMS adapter replaces `LocalSecretVault` without
 * touching F01 code (the "KMS/secret store" platform infrastructure of F01 §2).
 */
export type SecretVault = {
  /** Stores `plain` and returns the reference to put in a `*_secret_ref` column. */
  seal(plain: string): Promise<string>;
  /** The secret behind a reference. Throws for a reference this vault did not issue. */
  open(ref: string): Promise<string>;
};

const PREFIX = 'local:v1:';

/**
 * AES-256-GCM with a key derived (HKDF-SHA-256) from the platform secret. The reference carries the
 * ciphertext, so nothing else is stored. Good enough until the KMS adapter exists; rotating
 * `BETTER_AUTH_SECRET` makes existing references unreadable, which a KMS adapter avoids.
 */
export class LocalSecretVault implements SecretVault {
  readonly #key: Buffer;

  constructor(secret: string) {
    this.#key = Buffer.from(
      hkdfSync('sha256', secret, 'commerce-secret-vault', 'user_mfa_factor.totp_secret_ref', 32),
    );
  }

  seal(plain: string): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Promise.resolve(PREFIX + Buffer.concat([iv, tag, body]).toString('base64url'));
  }

  open(ref: string): Promise<string> {
    if (!ref.startsWith(PREFIX)) return Promise.reject(new Error('Unknown secret reference.'));
    const raw = Buffer.from(ref.slice(PREFIX.length), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Promise.resolve(
      Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'),
    );
  }
}
