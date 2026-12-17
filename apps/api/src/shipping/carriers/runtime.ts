import {
  type AdapterError,
  type ExtensionPoint,
  carrierDescribe,
  carrierValidateCredentials,
  type CarrierCapabilities,
  type CarrierService,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import type { z } from 'zod';
import { emit, type EventContext } from '../../attributes/support.js';
import { accountEventData } from './present.js';

// F17 §9.8 the carrier adapter facade (slice F17.7). A carrier account talks to its carrier through
// its F24 integration connection (`IntegrationService.invoke`, the F24 §9.6.3 method names) or, for
// `custom_app`, through the app's `carrier.*` sync extension points. Every call goes through the
// account's circuit breaker (BR-F17-24) and moves its health (§7.4).

type AccountRow = schema.CarrierAccountRow;

/** The F24 connection behind an account, as F17 needs it. */
export type CarrierConnectionInfo = {
  definitionKey: string;
  category: string;
  mode: 'test' | 'live';
  status: string;
  supportedCountries: readonly string[];
  /** The capabilities enabled on the connection (F24 §9.6.3 names). */
  capabilities: readonly string[];
};

export type ConnectorResult = { ok: true; output: unknown } | { ok: false; error: AdapterError };

/** F24 `IntegrationService` as F17 uses it; bound to the runtime when the integrations module is loaded. */
export interface CarrierConnectors {
  describe(connectionId: string): Promise<CarrierConnectionInfo | null>;
  invoke(
    connectionId: string,
    method: string,
    input: unknown,
    options?: { idempotencyKey?: string; background?: boolean; deadlineMs?: number },
  ): Promise<ConnectorResult>;
}

export class LateBoundCarrierConnectors implements CarrierConnectors {
  #target: CarrierConnectors | undefined;
  bind(target: CarrierConnectors): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  describe(connectionId: string): Promise<CarrierConnectionInfo | null> {
    return this.#target ? this.#target.describe(connectionId) : Promise.resolve(null);
  }
  invoke(...args: Parameters<CarrierConnectors['invoke']>): Promise<ConnectorResult> {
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
    return this.#target.invoke(...args);
  }
}

export type AppCallResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** The `carrier.*` sync extension points of an app carrier (F04.11). */
export interface AppCarriers {
  call<P extends ExtensionPoint>(
    point: P,
    appId: string,
    data: z.input<P['request']>,
  ): Promise<AppCallResult<z.output<P['response']>>>;
}

/** Without the extension client no app carrier answers. */
export class NoAppCarriers implements AppCarriers {
  call<P extends ExtensionPoint>(): Promise<AppCallResult<z.output<P['response']>>> {
    return Promise.resolve({ ok: false, reason: 'unbound' });
  }
}

// ---------------------------------------------------------------------------------------------
// Normalized errors (F17 §9.8)

export type CarrierErrorCode =
  | 'CARRIER_AUTH_FAILED'
  | 'CARRIER_UNAVAILABLE'
  | 'CARRIER_RATE_LIMITED'
  | 'CARRIER_VALIDATION'
  | 'CARRIER_SERVICE_UNAVAILABLE'
  | 'CAPABILITY_NOT_SUPPORTED';

export type CarrierError = {
  code: CarrierErrorCode;
  message: string;
  /** The adapter's own code (F24 §9.6.1 / §9.6.3). */
  adapter_code: string;
};

export type CarrierResult<T = unknown> =
  { ok: true; output: T } | { ok: false; error: CarrierError };

const AUTH_CODES = new Set(['AUTH_FAILED', 'AUTH_EXPIRED', 'FORBIDDEN', 'MODE_MISMATCH']);
const VALIDATION_CODES = new Set([
  'INVALID_REQUEST',
  'ADDRESS_INVALID',
  'WEIGHT_LIMIT_EXCEEDED',
  'DIMENSIONS_EXCEEDED',
  'PICKUP_POINT_UNAVAILABLE',
  'COD_NOT_SUPPORTED',
  'CUSTOMS_DATA_REQUIRED',
  'NOT_FOUND',
  'CONFLICT',
]);

/** The F17 code of an F24 adapter error. */
export function normalizeAdapterError(error: AdapterError): CarrierError {
  const base = { message: error.message, adapter_code: error.code };
  if (AUTH_CODES.has(error.code)) return { code: 'CARRIER_AUTH_FAILED', ...base };
  if (error.code === 'RATE_LIMITED' || error.code === 'QUOTA_EXCEEDED')
    return { code: 'CARRIER_RATE_LIMITED', ...base };
  if (error.code === 'UNSUPPORTED') return { code: 'CAPABILITY_NOT_SUPPORTED', ...base };
  if (error.code === 'SERVICE_UNAVAILABLE') return { code: 'CARRIER_SERVICE_UNAVAILABLE', ...base };
  if (VALIDATION_CODES.has(error.code)) return { code: 'CARRIER_VALIDATION', ...base };
  return { code: 'CARRIER_UNAVAILABLE', ...base };
}

/** Errors that count against the carrier's health (the breaker); business errors do not. */
function isOutage(error: CarrierError): boolean {
  return error.code === 'CARRIER_UNAVAILABLE' || error.code === 'CARRIER_RATE_LIMITED';
}

// ---------------------------------------------------------------------------------------------
// Circuit breaker (BR-F17-24): 5 consecutive failures open it for 60 s; then one probe.

export const CARRIER_BREAKER_FAILURES = 5;
export const CARRIER_BREAKER_OPEN_MS = 60_000;
/** Continuous failures for this long move a degraded account to failing (§7.4). */
export const CARRIER_FAILING_AFTER_MS = 30 * 60_000;

type BreakerEntry = {
  state: 'closed' | 'open' | 'half_open';
  failures: number;
  openedAt: number;
  probing: boolean;
  /** First failure of the current run of failures. */
  failingSince: number | null;
};

export class CarrierBreakers {
  readonly #entries = new Map<string, BreakerEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  #entry(id: string): BreakerEntry {
    let entry = this.#entries.get(id);
    if (!entry) {
      entry = { state: 'closed', failures: 0, openedAt: 0, probing: false, failingSince: null };
      this.#entries.set(id, entry);
    }
    return entry;
  }

  state(id: string): BreakerEntry['state'] {
    return this.#entries.get(id)?.state ?? 'closed';
  }

  /** Whether a call may go out now; an open breaker past 60 s lets one probe through. */
  admit(id: string): boolean {
    const entry = this.#entry(id);
    if (entry.state === 'closed') return true;
    if (entry.state === 'open' && this.now() - entry.openedAt >= CARRIER_BREAKER_OPEN_MS) {
      entry.state = 'half_open';
      entry.probing = true;
      return true;
    }
    if (entry.state === 'half_open' && !entry.probing) {
      entry.probing = true;
      return true;
    }
    return false;
  }

  /** Records an outcome; returns what it changed. */
  record(id: string, ok: boolean): { opened: boolean; closed: boolean; failingForMs: number } {
    const entry = this.#entry(id);
    const now = this.now();
    if (ok) {
      const closed = entry.state !== 'closed';
      entry.state = 'closed';
      entry.failures = 0;
      entry.probing = false;
      entry.failingSince = null;
      return { opened: false, closed, failingForMs: 0 };
    }
    entry.failingSince ??= now;
    entry.failures += 1;
    let opened = false;
    if (entry.state === 'half_open') {
      entry.state = 'open';
      entry.openedAt = now;
      entry.probing = false;
      opened = true;
    } else if (entry.state === 'closed' && entry.failures >= CARRIER_BREAKER_FAILURES) {
      entry.state = 'open';
      entry.openedAt = now;
      opened = true;
    }
    return { opened, closed: false, failingForMs: now - entry.failingSince };
  }

  reset(id: string): void {
    this.#entries.delete(id);
  }
}

// ---------------------------------------------------------------------------------------------
// Health (§7.4)

export type HealthSignal =
  | { kind: 'validated' }
  | { kind: 'validation_failed'; error: string }
  | { kind: 'success' }
  | { kind: 'auth_error'; error: string }
  | { kind: 'breaker_open'; error: string }
  | { kind: 'failure'; error: string; failingForMs: number };

type Health = schema.CarrierHealthStatus;

/** The §7.4 transition of an account's health for a signal (the same status when none applies). */
export function nextHealth(current: Health, signal: HealthSignal): Health {
  switch (signal.kind) {
    case 'validated':
      return 'ok';
    case 'validation_failed':
    case 'auth_error':
      return 'failing';
    case 'success':
      return current === 'degraded' || current === 'unknown' ? 'ok' : current;
    case 'breaker_open':
      return current === 'ok' || current === 'unknown' ? 'degraded' : current;
    case 'failure':
      return current === 'degraded' && signal.failingForMs >= CARRIER_FAILING_AFTER_MS
        ? 'failing'
        : current;
  }
}

/** Redacted, capped error text for `last_error` (§5.12). */
function errorText(error: string): string {
  return error.slice(0, 1000);
}

export type CarrierDescription = {
  capabilities: CarrierCapabilities;
  services: CarrierService[];
};

const PICKUP_SERVICE_TYPES = new Set(['locker', 'parcel_shop', 'post_office']);

type AdapterService = z.output<typeof carrierDescribe.response>['services'][number];

/** §5.12.1 services from the adapter's list (new ones enabled; earlier choices kept). */
export function servicesFrom(
  described: readonly AdapterService[],
  previous: readonly CarrierService[] = [],
): CarrierService[] {
  const before = new Map(previous.map((service) => [service.code, service]));
  return described.map((service) => {
    const kept = before.get(service.code);
    const supports = new Set(service.supports ?? []);
    const dims = service.max_dimensions_mm;
    const maxParcel =
      dims || (service.max_weight_grams !== undefined && service.max_weight_grams !== null)
        ? {
            ...(dims ? { length_mm: dims.l, width_mm: dims.w, height_mm: dims.h } : {}),
            ...(service.max_weight_grams !== undefined && service.max_weight_grams !== null
              ? { weight_grams: service.max_weight_grams }
              : {}),
          }
        : null;
    return {
      code: service.code,
      name: service.name,
      enabled: kept?.enabled ?? true,
      fulfillment_type:
        service.requires_pickup_point === true ||
        (service.type !== undefined && PICKUP_SERVICE_TYPES.has(service.type))
          ? 'pickup_point'
          : 'ship_to_address',
      supports_cod: supports.has('cod'),
      supports_insurance: supports.has('insurance'),
      supports_return: supports.has('return'),
      max_parcel: maxParcel,
      default_package_id: kept?.default_package_id ?? null,
    };
  });
}

/** Fresh services with the merchant's earlier choices (enabled, default package) kept by code. */
export function mergeServices(
  fresh: readonly CarrierService[],
  previous: readonly CarrierService[],
): CarrierService[] {
  const before = new Map(previous.map((service) => [service.code, service]));
  return fresh.map((service) => {
    const kept = before.get(service.code);
    return kept
      ? { ...service, enabled: kept.enabled, default_package_id: kept.default_package_id ?? null }
      : service;
  });
}

/** §5.12 `capabilities` from F24 §9.6.3 capability names. */
export function capabilitiesFrom(
  names: readonly string[],
  labelFormats: readonly string[] | undefined,
): CarrierCapabilities {
  const has = (name: string) => names.includes(name);
  return {
    rates: has('rates.quote'),
    labels: has('labels.purchase'),
    multi_parcel: has('labels.multi_parcel'),
    void: has('labels.void'),
    return_labels: has('labels.return'),
    tracking_webhook: has('tracking.webhook'),
    tracking_poll: has('tracking.poll'),
    pickup_points: has('pickup_points.search'),
    pickup_points_sync: has('pickup_points.sync'),
    cod: has('cod'),
    insurance: has('insurance'),
    label_formats: labelFormats && labelFormats.length > 0 ? [...labelFormats] : ['pdf'],
  };
}

/** Where an account (or an account being created) is bound. */
export type CarrierBinding = {
  id: string | null;
  carrier: string;
  integration_connection_id: string | null;
  app_id: string | null;
  mode: 'test' | 'live';
  custom_sender_address: Record<string, unknown> | null;
};

export type CarrierRuntimeDependencies = {
  connectors: CarrierConnectors;
  apps: AppCarriers;
  breakers: CarrierBreakers;
  now: () => Date;
};

export class CarrierRuntime {
  constructor(private readonly deps: CarrierRuntimeDependencies) {}

  get connectors(): CarrierConnectors {
    return this.deps.connectors;
  }

  get breakers(): CarrierBreakers {
    return this.deps.breakers;
  }

  /** The F24 connection behind a connection id (null when it does not exist or was deleted). */
  connectorInfo(connectionId: string): Promise<CarrierConnectionInfo | null> {
    return this.deps.connectors.describe(connectionId);
  }

  /** `describe()` (§9.8): capabilities and services. No breaker: it runs when an account is set up. */
  async describe(binding: CarrierBinding): Promise<CarrierResult<CarrierDescription>> {
    if (binding.app_id !== null) {
      const answer = await this.deps.apps.call(carrierDescribe, binding.app_id, {
        carrier_account_id: binding.id,
        mode: binding.mode,
      });
      if (!answer.ok) return unavailable(answer.reason);
      return {
        ok: true,
        output: {
          capabilities: capabilitiesFrom(answer.value.capabilities, answer.value.label_formats),
          services: servicesFrom(answer.value.services),
        },
      };
    }
    const connectionId = binding.integration_connection_id;
    if (connectionId === null) return unavailable('unbound');
    const info = await this.deps.connectors.describe(connectionId);
    if (!info) return unavailable('connection_not_found');
    let names = [...info.capabilities];
    let labelFormats: string[] | undefined;
    const narrowed = await this.deps.connectors.invoke(connectionId, 'get_capabilities', {});
    if (narrowed.ok) {
      const output = narrowed.output as {
        capabilities: string[];
        limits?: Record<string, unknown>;
      };
      names = names.filter((name) => output.capabilities.includes(name));
      const formats = output.limits?.['label_formats'];
      if (Array.isArray(formats)) labelFormats = formats.filter((f) => typeof f === 'string');
    } else if (narrowed.error.code !== 'UNSUPPORTED') {
      return { ok: false, error: normalizeAdapterError(narrowed.error) };
    }
    const sender = binding.custom_sender_address?.['country'];
    const origin = typeof sender === 'string' ? sender : info.supportedCountries[0];
    const listed = await this.deps.connectors.invoke(
      connectionId,
      'list_services',
      origin ? { origin_country: origin } : {},
    );
    if (!listed.ok) {
      if (listed.error.code !== 'UNSUPPORTED') {
        return { ok: false, error: normalizeAdapterError(listed.error) };
      }
    }
    const services = listed.ok ? (listed.output as { services: AdapterService[] }).services : [];
    return {
      ok: true,
      output: {
        capabilities: capabilitiesFrom(names, labelFormats),
        services: servicesFrom(services),
      },
    };
  }

  /** `validate_credentials()` (§9.8): F24 `test_connection`, or the app's `carrier.validate_credentials`. */
  async validateCredentials(binding: CarrierBinding): Promise<CarrierResult<{ ok: true }>> {
    if (binding.app_id !== null) {
      const answer = await this.deps.apps.call(carrierValidateCredentials, binding.app_id, {
        carrier_account_id: binding.id,
        mode: binding.mode,
      });
      if (!answer.ok) return unavailable(answer.reason);
      if (!answer.value.ok) {
        return {
          ok: false,
          error: {
            code: 'CARRIER_AUTH_FAILED',
            message: answer.value.error?.message ?? 'The app refused the account.',
            adapter_code: answer.value.error?.code ?? 'AUTH_FAILED',
          },
        };
      }
      return { ok: true, output: { ok: true } };
    }
    const connectionId = binding.integration_connection_id;
    if (connectionId === null) return unavailable('unbound');
    const result = await this.deps.connectors.invoke(connectionId, 'test_connection', {});
    if (!result.ok) return { ok: false, error: normalizeAdapterError(result.error) };
    return { ok: true, output: { ok: true } };
  }

  /**
   * A carrier call on the runtime path (rates, pickup points, labels): through the account's
   * breaker, with the health moved by the outcome. Runs inside the caller's environment scope.
   */
  async call(
    account: AccountRow,
    method: string,
    input: unknown,
    context: EventContext,
    options: {
      appPoint?: ExtensionPoint;
      idempotencyKey?: string;
      background?: boolean;
      /** Gives up after this many ms (a live rate's `timeout_ms`); a timeout is an outage. */
      deadlineMs?: number;
      /** A throw (e.g. the connection is no longer active) answers unavailable instead (checkout path). */
      failOpen?: boolean;
    } = {},
  ): Promise<CarrierResult> {
    const breakers = this.deps.breakers;
    if (!breakers.admit(account.id)) {
      return unavailable('circuit_open');
    }
    let result: CarrierResult;
    try {
      result = await this.#dispatch(account, method, input, options);
    } catch (error) {
      if (!options.failOpen) throw error;
      // A connection that is no longer active (F24 throws) or an unexpected failure: unavailable.
      result = unavailable(error instanceof Error ? error.message.slice(0, 200) : 'error');
    }
    const outage = !result.ok && isOutage(result.error);
    const outcome = breakers.record(account.id, !outage);
    let signal: HealthSignal;
    if (result.ok) signal = { kind: 'success' };
    else if (result.error.code === 'CARRIER_AUTH_FAILED')
      signal = { kind: 'auth_error', error: result.error.message };
    else if (outcome.opened) signal = { kind: 'breaker_open', error: result.error.message };
    else if (outage)
      signal = { kind: 'failure', error: result.error.message, failingForMs: outcome.failingForMs };
    else signal = { kind: 'success' };
    await this.applyHealth(account, signal, context);
    return result;
  }

  async #dispatch(
    account: AccountRow,
    method: string,
    input: unknown,
    options: {
      appPoint?: ExtensionPoint;
      idempotencyKey?: string;
      background?: boolean;
      deadlineMs?: number;
    },
  ): Promise<CarrierResult> {
    let result: CarrierResult;
    if (account.app_id !== null) {
      if (!options.appPoint) {
        result = {
          ok: false,
          error: {
            code: 'CAPABILITY_NOT_SUPPORTED',
            message: `App carriers do not implement "${method}".`,
            adapter_code: 'UNSUPPORTED',
          },
        };
      } else {
        const answer = await this.deps.apps.call(options.appPoint, account.app_id, input);
        result = answer.ok ? { ok: true, output: answer.value } : unavailable(answer.reason);
      }
    } else if (account.integration_connection_id === null) {
      result = unavailable('unbound');
    } else {
      const answer = await this.deps.connectors.invoke(
        account.integration_connection_id,
        method,
        input,
        {
          ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
          ...(options.background ? { background: true } : {}),
          ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
        },
      );
      result = answer.ok
        ? { ok: true, output: answer.output }
        : { ok: false, error: normalizeAdapterError(answer.error) };
    }
    return result;
  }

  /** Moves the account's health for a signal; persists it and emits `carrier_account.health_changed`. */
  async applyHealth(
    account: AccountRow,
    signal: HealthSignal,
    context: EventContext,
    options: { checked?: boolean } = {},
  ): Promise<AccountRow> {
    const to = nextHealth(account.health_status, signal);
    const error = 'error' in signal ? errorText(signal.error) : null;
    const changed = to !== account.health_status;
    if (!changed && !options.checked && (error === null || error === account.last_error)) {
      return account;
    }
    const [row] = await db
      .update(schema.carrierAccount)
      .set({
        health_status: to,
        last_error: to === 'ok' ? null : (error ?? account.last_error),
        ...(options.checked ? { last_health_check_at: this.deps.now() } : {}),
      })
      .where(eq(schema.carrierAccount.id, account.id))
      .returning();
    if (!row) return account;
    if (changed) {
      await emit(context, 'carrier_account.health_changed', row.id, {
        id: accountEventData(row).id,
        from: account.health_status,
        to,
        last_error: row.last_error,
      });
    }
    return row;
  }
}

function unavailable(reason: string): { ok: false; error: CarrierError } {
  return {
    ok: false,
    error: {
      code: 'CARRIER_UNAVAILABLE',
      message: `The carrier did not answer (${reason}).`,
      adapter_code: reason === 'circuit_open' ? 'CIRCUIT_OPEN' : 'UNAVAILABLE',
    },
  };
}
