import type { EventRegistry } from '@commerce/contracts';
import type { BrokenChain } from '@commerce/db';
import type {
  ConsumerDefinition,
  HostResolver,
  ScheduledJob,
  SecretVault,
  Sender,
  WebhookNotifier,
} from '@commerce/events';

export const WORKER_CONFIG = Symbol('WORKER_CONFIG');
export const WORKER_OPTIONS = Symbol('WORKER_OPTIONS');

/** What differs between production and a test; production uses the defaults. */
export type WorkerOptions = {
  consumers: readonly ConsumerDefinition[];
  /** Scheduled jobs to keep on the clock (`jobs/index.ts`). Default: none. */
  jobs?: readonly ScheduledJob[];
  /** Event declarations to seed. Default: the platform registry. */
  events?: EventRegistry;
  /** Webhook dispatcher (F04.9). Default: the real transport and DNS, the vault from `WEBHOOK_SECRET_KEY`. */
  webhooks?: {
    vault?: SecretVault;
    send?: Sender;
    resolve?: HostResolver;
    notifier?: WebhookNotifier;
    /** Tick of the dispatcher loop; 0 turns it off. Default 1000 ms. */
    intervalMs?: number;
  };
  attempts?: number;
  backoffMs?: (attempt: number) => number;
  relayMinAgeMs?: number;
  relayIdleDelayMs?: number;
  maintenanceIntervalMs?: number;
  /** `audit_log.retention_days` per organization (F03); until F03 every organization keeps 365 days. */
  auditRetentionDays?: (organizationId: string) => number | Promise<number>;
  /** Called for every audit hash chain that fails verification (BR-F02-92): platform incident and Owner notice. */
  onAuditChainBroken?: (broken: BrokenChain) => void | Promise<void>;
};
