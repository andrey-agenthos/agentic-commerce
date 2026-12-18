import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import type { OperationContext } from '../gateway/handlers.js';
import { MemoryHandoffNonces, type HandoffNonces } from './handoff.js';

/** F14's `customer.token_exchange` (03 C-26 d); null when no session can be issued. */
export interface CustomerTokens {
  exchange(
    context: OperationContext,
    customerId: string,
    channelId: string | null,
  ): Promise<string | null>;
}

/** Without F14 wiring: a customer-owned checkout opens on the sign-in notice (BR-F30-24). */
export class NoCustomerTokens implements CustomerTokens {
  exchange(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

// Ports of the F30 hosted checkout module.

export type HostedCheckoutDependencies = {
  audit: AuditWriter;
  /** The secret the per-environment handoff keys derive from (§5.4). */
  secret: string;
  /**
   * The platform checkout URL (§8.1 platform host); the environment is the first path segment
   * until F02 assigns environment handles and checkout domains.
   */
  platformUrl: string;
  /** Single use of handoff tokens: Redis when configured, else this process. */
  nonces: HandoffNonces;
  tokens: CustomerTokens;
  now: () => Date;
};

export type HostedCheckoutModuleOptions = Partial<HostedCheckoutDependencies>;

export const DEFAULT_PLATFORM_CHECKOUT_URL = 'http://localhost:3300';

export function resolveHostedCheckoutDependencies(
  options: HostedCheckoutModuleOptions & { secret: string },
): HostedCheckoutDependencies {
  const now = options.now ?? (() => new Date());
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    secret: options.secret,
    platformUrl: options.platformUrl ?? DEFAULT_PLATFORM_CHECKOUT_URL,
    nonces: options.nonces ?? new MemoryHandoffNonces(now),
    tokens: options.tokens ?? new NoCustomerTokens(),
    now,
  };
}
