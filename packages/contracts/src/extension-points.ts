import { z } from 'zod';
import { toJsonSchema } from './json-schema.js';

/**
 * Synchronous extension points (F04 §9.6, 01 §9.2). Code is the source of truth: the owning module
 * declares each point once (key, request and response schemas, timeout, cache, multiplicity,
 * failure mode, the permission an app needs to implement it); F04 calls the apps' sync endpoints
 * through `SyncExtensionClient` (apps/api/src/extensions) and exposes the registry read-only with
 * `extension_point.list`.
 */

export const EXTENSION_POINT_PATTERN = /^[a-z_]+(\.[a-z_]+){1,3}$/;
/** 01 §9.2: default 10 s, never more than 20 s. */
export const DEFAULT_EXTENSION_TIMEOUT_MS = 10_000;
export const MAX_EXTENSION_TIMEOUT_MS = 20_000;

/** `exclusive`: one implementation per channel (bound by the owning module). `chain`: every subscribed app, by priority. */
export const EXTENSION_MULTIPLICITIES = ['exclusive', 'chain'] as const;
export type ExtensionMultiplicity = (typeof EXTENSION_MULTIPLICITIES)[number];

/**
 * What the owning module does when the app fails (§9.6 "On failure"). The framework reports the
 * failure; the owner applies the mode with `failOpen` / `failClosed` or its own rule (`deferred`,
 * `configurable`, `owner_defined`).
 */
export const EXTENSION_FAILURE_MODES = [
  'fail_open',
  'fail_closed',
  'deferred',
  'configurable',
  'owner_defined',
] as const;
export type ExtensionFailureMode = (typeof EXTENSION_FAILURE_MODES)[number];

const PERMISSION_PATTERN = /^[a-z][a-z0-9_.]*:[a-z][a-z0-9_]*$/;
const MODULE_PATTERN = /^F\d{2}$/;

export type ExtensionPointInput<Req extends z.ZodType, Res extends z.ZodType> = {
  key: string;
  /** `F12` … : the module that calls the point and decides what a failure means. */
  ownerModule: string;
  description: string;
  multiplicity: ExtensionMultiplicity;
  /** Default 10 s; at most 20 s. */
  timeoutMs?: number;
  /** Responses are cached for this long per endpoint and request hash; 0 (default) = no cache. */
  cacheTtlSeconds?: number;
  failureMode: ExtensionFailureMode;
  /** The app permission needed to subscribe a sync endpoint to the point. */
  requiredPermission: string;
  /** The `data` sent to the app. */
  request: Req;
  /** The app's answer; anything else is `invalid_response`. */
  response: Res;
  /** A rule the schema cannot express (every line answered once…): returns the reason, or null. */
  validate?: (request: z.output<Req>, response: z.output<Res>) => string | null;
};

/** Declared as a method so a point with concrete schemas is still an `ExtensionPoint` (bivariance). */
type Validator<Req, Res> = {
  check(request: Req, response: Res): string | null;
}['check'];

export type ExtensionPoint<
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> = Readonly<
  Required<Omit<ExtensionPointInput<Req, Res>, 'validate'>> & {
    validate: Validator<z.output<Req>, z.output<Res>> | null;
  }
>;

export function defineExtensionPoint<Req extends z.ZodType, Res extends z.ZodType>(
  def: ExtensionPointInput<Req, Res>,
): ExtensionPoint<Req, Res> {
  const fail = (reason: string): never => {
    throw new TypeError(`Extension point "${def.key}": ${reason}`);
  };
  if (!EXTENSION_POINT_PATTERN.test(def.key))
    fail('the key must look like checkout.calculate_taxes.');
  if (!MODULE_PATTERN.test(def.ownerModule)) fail('ownerModule must look like "F12".');
  if (!PERMISSION_PATTERN.test(def.requiredPermission)) {
    fail(`"${def.requiredPermission}" is not a <resource>:<action> permission code.`);
  }
  const timeoutMs = def.timeoutMs ?? DEFAULT_EXTENSION_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_EXTENSION_TIMEOUT_MS) {
    fail('timeoutMs must be between 100 and 20000.');
  }
  const cacheTtlSeconds = def.cacheTtlSeconds ?? 0;
  if (!Number.isInteger(cacheTtlSeconds) || cacheTtlSeconds < 0 || cacheTtlSeconds > 3600) {
    fail('cacheTtlSeconds must be between 0 and 3600.');
  }
  return {
    key: def.key,
    ownerModule: def.ownerModule,
    description: def.description,
    multiplicity: def.multiplicity,
    timeoutMs,
    cacheTtlSeconds,
    failureMode: def.failureMode,
    requiredPermission: def.requiredPermission,
    request: def.request,
    response: def.response,
    validate: def.validate ?? null,
  };
}

export class ExtensionPointRegistry {
  readonly #byKey = new Map<string, ExtensionPoint>();

  define<Req extends z.ZodType, Res extends z.ZodType>(
    def: ExtensionPointInput<Req, Res>,
  ): ExtensionPoint<Req, Res> {
    const point = defineExtensionPoint(def);
    if (this.#byKey.has(point.key)) {
      throw new Error(`Extension point "${point.key}" is already declared.`);
    }
    this.#byKey.set(point.key, point);
    return point;
  }

  get(key: string): ExtensionPoint | undefined {
    return this.#byKey.get(key);
  }

  list(): ExtensionPoint[] {
    return [...this.#byKey.values()];
  }
}

export function createExtensionPointRegistry(): ExtensionPointRegistry {
  return new ExtensionPointRegistry();
}

/** The platform's extension points. Owning modules add theirs in `extension-point-declarations/`. */
export const extensionPointRegistry = createExtensionPointRegistry();

/** What `extension_point.list` and `commerce://schema/extensions` show of a point. */
export const ExtensionPointViewSchema = z.object({
  key: z.string(),
  owner_module: z.string(),
  description: z.string(),
  multiplicity: z.enum(EXTENSION_MULTIPLICITIES),
  timeout_ms: z.number().int(),
  max_timeout_ms: z.number().int(),
  cache_ttl_seconds: z.number().int(),
  failure_mode: z.enum(EXTENSION_FAILURE_MODES),
  required_permission: z.string(),
  request_schema: z.record(z.string(), z.unknown()),
  response_schema: z.record(z.string(), z.unknown()),
});
export type ExtensionPointView = z.infer<typeof ExtensionPointViewSchema>;

export function toExtensionPointView(point: ExtensionPoint): ExtensionPointView {
  return {
    key: point.key,
    owner_module: point.ownerModule,
    description: point.description,
    multiplicity: point.multiplicity,
    timeout_ms: point.timeoutMs,
    max_timeout_ms: MAX_EXTENSION_TIMEOUT_MS,
    cache_ttl_seconds: point.cacheTtlSeconds,
    failure_mode: point.failureMode,
    required_permission: point.requiredPermission,
    request_schema: toJsonSchema(point.request, 'output'),
    response_schema: toJsonSchema(point.response, 'input'),
  };
}
