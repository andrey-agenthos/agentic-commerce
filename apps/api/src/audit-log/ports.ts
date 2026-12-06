import { createHash } from 'node:crypto';

export const AUDIT_LOG_OPTIONS = Symbol('AUDIT_LOG_OPTIONS');

/** `audit_log.retention_days` of the plan (F03, BR-F02-93). F03 is not built: a stub answers. */
export type AuditRetention = {
  retentionDays(organizationId: string): Promise<number>;
};

/** Default until F03: 365 days (the Business tier of F03 §6). Tests inject 30 for AC-F02-31. */
export class FixedRetention implements AuditRetention {
  constructor(private readonly days: number = 365) {}
  retentionDays(): Promise<number> {
    return Promise.resolve(this.days);
  }
}

/**
 * Where finished exports are written. Production uses an object store behind a signed URL; the
 * R2 adapter arrives with the platform storage slice, so `InMemoryExportStorage` is the default
 * and the test double (91 rule 3).
 */
export type AuditExportStorage = {
  /** Writes the file from chunks; returns the number of bytes stored. */
  put(key: string, chunks: AsyncIterable<string>, contentType: string): Promise<number>;
  /** A link that downloads the object until `expiresAt`. */
  signedUrl(key: string, expiresAt: Date): Promise<string>;
  delete(key: string): Promise<void>;
};

export class InMemoryExportStorage implements AuditExportStorage {
  readonly objects = new Map<string, { body: string; contentType: string }>();

  async put(key: string, chunks: AsyncIterable<string>, contentType: string): Promise<number> {
    let body = '';
    for await (const chunk of chunks) body += chunk;
    this.objects.set(key, { body, contentType });
    return Buffer.byteLength(body);
  }

  signedUrl(key: string, expiresAt: Date): Promise<string> {
    return Promise.resolve(
      `memory://audit-exports/${key}?expires=${String(expiresAt.getTime())}&sig=${createHash(
        'sha256',
      )
        .update(`${key}|${String(expiresAt.getTime())}`)
        .digest('hex')
        .slice(0, 16)}`,
    );
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}

/** The mailer the export worker tells when a file is ready (`PlatformMailer` of @commerce/auth). */
export type ExportMailer = {
  send(message: {
    template: 'audit_export_ready';
    to: string;
    locale: string;
    params: Readonly<Record<string, string>>;
  }): Promise<void>;
};

export const EXPORT_MAX_ROWS = 1_000_000;
export const EXPORT_LINK_TTL_HOURS = 24;
