import { promises as dns } from 'node:dns';
import type { AdapterError } from '@commerce/contracts';

// Ports of the F19 messaging configuration (slice F19.7): DNS lookups, the F24 runtime for the
// provider calls and the staff alert sink. Tests inject fakes.

export interface DnsResolver {
  /** TXT records of `host` (chunks joined); [] when there are none. */
  txt(host: string): Promise<string[]>;
  /** CNAME targets of `host` (lower-case, no trailing dot); [] when there are none. */
  cname(host: string): Promise<string[]>;
  /** MX exchanges of `host` (lower-case, no trailing dot); [] when there are none. */
  mx(host: string): Promise<string[]>;
}

const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ENONAME', 'NXDOMAIN']);
async function orEmpty<T>(lookup: () => Promise<T[]>): Promise<T[]> {
  try {
    return await lookup();
  } catch (error) {
    if (NOT_FOUND.has((error as { code?: string }).code ?? '')) return [];
    throw error;
  }
}

export class SystemDnsResolver implements DnsResolver {
  async txt(host: string): Promise<string[]> {
    const records = await orEmpty(() => dns.resolveTxt(host));
    return records.map((chunks) => chunks.join(''));
  }
  async cname(host: string): Promise<string[]> {
    const records = await orEmpty(() => dns.resolveCname(host));
    return records.map((target) => target.toLowerCase().replace(/\.$/, ''));
  }
  async mx(host: string): Promise<string[]> {
    const records = await orEmpty(() => dns.resolveMx(host));
    return records.map((record) => record.exchange.toLowerCase().replace(/\.$/, ''));
  }
}

export type ProviderConnection = {
  definitionKey: string;
  category: string;
  status: string;
  /** Enabled capabilities of the connection (`email.domains`, …). */
  capabilities: readonly string[];
};
export type ProviderResult = { ok: true; output: unknown } | { ok: false; error: AdapterError };

/** The F24 runtime as F19 needs it (`IntegrationService.invoke` / `findConnectionInfo`). */
export interface MessagingProviders {
  describe(connectionId: string): Promise<ProviderConnection | null>;
  invoke(connectionId: string, method: string, input: unknown): Promise<ProviderResult>;
}

/** Bound to the F24 `IntegrationService` when the integrations module is loaded. */
export class LateBoundProviders implements MessagingProviders {
  #target: MessagingProviders | undefined;
  bind(target: MessagingProviders): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  describe(connectionId: string): Promise<ProviderConnection | null> {
    return this.#target ? this.#target.describe(connectionId) : Promise.resolve(null);
  }
  invoke(connectionId: string, method: string, input: unknown): Promise<ProviderResult> {
    if (!this.#target) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'UNSUPPORTED',
          message: 'The integrations runtime is not loaded.',
          retryable: false,
        },
      });
    }
    return this.#target.invoke(connectionId, method, input);
  }
}

export type SenderAlert = {
  environmentId: string;
  /** F19 §8.16 `staff.integration_error`. */
  type: 'staff.integration_error';
  senderIdentityId: string;
  status: string;
  failingRecords: { type: string; host: string; purpose: string }[];
};

/** Delivers F19 staff alerts (F25 inbox, F05 preferences). Not built: the default drops them. */
export interface SenderAlertSink {
  send(alert: SenderAlert): Promise<void>;
}
export class NoSenderAlerts implements SenderAlertSink {
  send(): Promise<void> {
    return Promise.resolve();
  }
}
