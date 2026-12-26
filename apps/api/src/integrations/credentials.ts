import { X509Certificate, createPrivateKey } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import {
  ApiError,
  integrationError,
  secretCredentialFields,
  type StandardErrorItem,
} from '@commerce/contracts';
import type { SecretVault } from '@commerce/events';
import { z } from 'zod';

// F24 §5.2, BR-F24-01, BR-F24-02, BR-F24-24: validation against the definition's JSON Schemas,
// the sealed credential blob and the display hints. No function here returns a secret to an API.

type JsonSchema = Record<string, unknown>;

function propertiesOf(schema: JsonSchema): Record<string, unknown> | undefined {
  const properties = schema['properties'];
  return properties !== null && typeof properties === 'object'
    ? (properties as Record<string, unknown>)
    : undefined;
}

/**
 * Validates `value` against a definition schema (JSON Schema 2020-12 via Zod's converter).
 * Unknown properties are rejected (BR-F24-01); `partial` skips `required` (a draft connection
 * whose settings are completed in a later wizard step). Errors name `<prefix>.<path>`.
 */
export function validateAgainstSchema(
  schema: JsonSchema,
  value: Record<string, unknown>,
  prefix: string,
  options: { partial?: boolean } = {},
): void {
  const errors: StandardErrorItem[] = [];
  const properties = propertiesOf(schema) ?? {};
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(properties, key)) {
      errors.push({
        code: 'INVALID',
        field: `${prefix}.${key}`,
        details: { reason: 'unknown_property' },
      });
    }
  }
  const effective: JsonSchema = { ...schema, type: 'object', additionalProperties: true };
  if (options.partial) delete effective['required'];
  const parsed = z.fromJSONSchema(effective).safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const missing = issue.code === 'invalid_type' && issue.message.includes('received undefined');
      errors.push({
        code: missing ? 'REQUIRED' : 'INVALID',
        field: [prefix, ...path].join('.'),
        ...(missing ? {} : { details: { reason: issue.code } }),
      });
    }
  }
  if (errors.length > 0) throw new ApiError(errors.slice(0, 20));
}

export type CredentialBlob = {
  fields: Record<string, unknown>;
  certificate?: { format: 'pem' | 'pkcs12'; data_base64: string; passphrase?: string } | undefined;
  /** OAuth tokens are written by F24.3 into the same blob. */
  oauth?: Record<string, unknown> | undefined;
};

export function sealBlob(vault: SecretVault, blob: CredentialBlob): string {
  return vault.seal(JSON.stringify(blob));
}

export function openBlob(vault: SecretVault, sealed: string | null): CredentialBlob {
  if (sealed === null) return { fields: {} };
  return JSON.parse(vault.open(sealed)) as CredentialBlob;
}

/** `…` plus the last 4 characters of a secret; short secrets show nothing of themselves (AC-F24-02). */
export function secretHint(value: string): string {
  return value.length >= 8 ? `…${value.slice(-4)}` : '…';
}

/** Hints of the credential fields: secrets as `…last4`, non-secret fields in full (§5.2). */
export function credentialHints(
  schema: JsonSchema,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const secret = new Set(secretCredentialFields(schema));
  const hint: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    hint[name] = secret.has(name)
      ? secretHint(typeof value === 'string' ? value : JSON.stringify(value))
      : value;
  }
  return hint;
}

export type CertificateInfo = {
  subject: string;
  issuer: string;
  serial: string;
  not_before: string;
  not_after: string | null;
};

/**
 * Parses an uploaded certificate (BR-F24-24). PEM is read in full: subject, issuer, serial and
 * validity. PKCS#12 is opened with its passphrase to prove it is usable, but Node cannot read its
 * certificate, so subject and expiry stay unknown until an adapter reports them.
 */
export function parseCertificate(
  input: {
    format: 'pem' | 'pkcs12';
    data_base64: string;
    passphrase?: string | undefined;
  },
  now: Date,
  requiresPrivateKey: boolean,
): CertificateInfo {
  const bytes = Buffer.from(input.data_base64, 'base64');
  if (bytes.length === 0) throw integrationError('CERTIFICATE_INVALID', 'certificate');
  try {
    if (input.format === 'pkcs12') {
      createSecureContext({ pfx: bytes, passphrase: input.passphrase ?? '' });
      return {
        subject: 'unknown',
        issuer: 'unknown',
        serial: 'unknown',
        not_before: now.toISOString(),
        not_after: null,
      };
    }
    const pem = bytes.toString('utf8');
    const certificate = new X509Certificate(pem);
    const notBefore = new Date(certificate.validFrom);
    const notAfter = new Date(certificate.validTo);
    if (notBefore.getTime() > now.getTime()) {
      throw integrationError('CERTIFICATE_INVALID', 'certificate', { reason: 'not_yet_valid' });
    }
    if (notAfter.getTime() <= now.getTime()) {
      throw integrationError('CERTIFICATE_INVALID', 'certificate', { reason: 'expired' });
    }
    if (requiresPrivateKey) {
      try {
        createPrivateKey({ key: pem, passphrase: input.passphrase });
      } catch {
        throw integrationError('CERTIFICATE_INVALID', 'certificate', {
          reason: 'private_key_missing',
        });
      }
    }
    return {
      subject: certificate.subject.replaceAll('\n', ', '),
      issuer: certificate.issuer.replaceAll('\n', ', '),
      serial: certificate.serialNumber,
      not_before: notBefore.toISOString(),
      not_after: notAfter.toISOString(),
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw integrationError('CERTIFICATE_INVALID', 'certificate', { reason: 'unreadable' });
  }
}
