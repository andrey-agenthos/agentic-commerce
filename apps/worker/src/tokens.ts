import type { EventRegistry } from '@commerce/contracts';
import type { ConsumerDefinition } from '@commerce/events';

export const WORKER_CONFIG = Symbol('WORKER_CONFIG');
export const WORKER_OPTIONS = Symbol('WORKER_OPTIONS');

/** What differs between production and a test; production uses the defaults. */
export type WorkerOptions = {
  consumers: readonly ConsumerDefinition[];
  /** Event declarations to seed. Default: the platform registry. */
  events?: EventRegistry;
  attempts?: number;
  backoffMs?: (attempt: number) => number;
  relayMinAgeMs?: number;
  relayIdleDelayMs?: number;
  maintenanceIntervalMs?: number;
};
