import {
  AdapterErrorSchema,
  COMMON_METHOD_TIMEOUTS_MS,
  TestConnectionOutputSchema,
  type AdapterError,
  type CommonAdapterMethod,
  type IntegrationCategory,
} from '@commerce/contracts';
import { z } from 'zod';

// F24 §8.1, §9.6: what an adapter is, how a category contract names its methods, and the result
// shape `IntegrationService.invoke` returns to host modules.

/** Runtime information every adapter call receives (§3 "Adapter context"). */
export type AdapterContext = {
  connectionId: string;
  environmentId: string;
  organizationId: string;
  definitionKey: string;
  mode: 'test' | 'live';
  settings: Readonly<Record<string, unknown>>;
  /** Decrypted credential fields; handed to built-in adapters only and never logged. */
  credentials: Readonly<Record<string, unknown>>;
  /** Epoch ms after which the call must give up. */
  deadlineAt: number;
  idempotencyKey: string;
  requestId: string;
  locale?: string;
};

/**
 * A connector. `call` returns the method's output or `{ error: AdapterError }` (§9.6.1); it may also
 * throw, which the runtime maps to `UNAVAILABLE` (retryable) so one broken adapter cannot crash a caller.
 */
export type Adapter = {
  call(method: string, context: AdapterContext, input: unknown): Promise<unknown>;
};

export type AdapterResult<T = unknown> =
  { ok: true; output: T } | { ok: false; error: AdapterError };

/** Built-in adapters by definition key. Connector slices register theirs at startup. */
export class AdapterRegistry {
  readonly #adapters = new Map<string, Adapter>();

  register(definitionKey: string, adapter: Adapter): this {
    if (this.#adapters.has(definitionKey)) {
      throw new Error(`An adapter for "${definitionKey}" is already registered.`);
    }
    this.#adapters.set(definitionKey, adapter);
    return this;
  }

  get(definitionKey: string): Adapter | undefined {
    return this.#adapters.get(definitionKey);
  }
}

export type MethodContract = {
  /** The capability that must be enabled on the connection for the method (§8.1). */
  capability?: string;
  timeoutMs: number;
  /** `write` calls are always logged; successful `read` calls are sampled (§5.5). */
  effect: 'read' | 'write';
  /** Validates a successful output; an invalid one becomes `PROVIDER_ERROR` (`invalid_adapter_output`). */
  output?: z.ZodType;
  /** Longest wait for a consumer on a synchronous path (checkout, 20 s, §8.1). */
  syncPath?: boolean;
};

const HealthCheckOutput = z.object({
  ok: z.boolean(),
  latency_ms: z.number().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const COMMON: Record<CommonAdapterMethod, MethodContract> = {
  test_connection: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.test_connection,
    effect: 'read',
    output: TestConnectionOutputSchema,
  },
  health_check: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.health_check,
    effect: 'read',
    output: HealthCheckOutput,
  },
  get_capabilities: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.get_capabilities,
    effect: 'read',
    output: z.object({
      capabilities: z.array(z.string()),
      limits: z.record(z.string(), z.unknown()).optional(),
    }),
  },
  list_values: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.list_values,
    effect: 'read',
    output: z.object({
      values: z.array(
        z.object({
          id: z.string(),
          value: z.string(),
          label: z.string(),
          parent_id: z.string().optional(),
        }),
      ),
      next_cursor: z.string().optional(),
    }),
  },
  register_webhooks: { timeoutMs: COMMON_METHOD_TIMEOUTS_MS.register_webhooks, effect: 'write' },
  unregister_webhooks: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.unregister_webhooks,
    effect: 'write',
  },
  verify_webhook: { timeoutMs: COMMON_METHOD_TIMEOUTS_MS.verify_webhook, effect: 'read' },
  verify_webhook_challenge: {
    timeoutMs: COMMON_METHOD_TIMEOUTS_MS.verify_webhook_challenge,
    effect: 'read',
  },
  parse_webhook: { timeoutMs: COMMON_METHOD_TIMEOUTS_MS.parse_webhook, effect: 'read' },
};

/**
 * The adapter contracts (§9.6): the common methods every adapter implements plus each category's
 * own. Host modules register their category's methods when their slice lands
 * (`contracts.defineCategory('shipping', { get_rates: {...} })`), so F24.4 stays free of host knowledge.
 */
export class AdapterContracts {
  readonly #byCategory = new Map<IntegrationCategory, Map<string, MethodContract>>();

  defineCategory(category: IntegrationCategory, methods: Record<string, MethodContract>): this {
    const existing = this.#byCategory.get(category) ?? new Map<string, MethodContract>();
    for (const [name, contract] of Object.entries(methods)) existing.set(name, contract);
    this.#byCategory.set(category, existing);
    return this;
  }

  method(category: IntegrationCategory, name: string): MethodContract | undefined {
    if (Object.hasOwn(COMMON, name)) return COMMON[name as CommonAdapterMethod];
    return this.#byCategory.get(category)?.get(name);
  }
}

/** The adapter's `{ error }` answer, or undefined when `value` is an output. */
export function adapterErrorOf(value: unknown): AdapterError | undefined {
  if (value === null || typeof value !== 'object' || !('error' in value)) return undefined;
  const parsed = AdapterErrorSchema.safeParse(value.error);
  if (parsed.success) return parsed.data;
  return {
    code: 'PROVIDER_ERROR',
    message: 'The adapter returned a malformed error.',
    retryable: false,
  };
}
