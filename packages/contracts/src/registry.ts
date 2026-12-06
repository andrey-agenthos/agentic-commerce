import type { z } from 'zod';
import { ExpectedVersionSchema } from './list.js';
import type { OperationCost } from './query-cost.js';

/**
 * The operation registry (04 §4.2): every Admin, Storefront and Org operation is defined once, as
 * Zod schemas plus metadata. Routes, OpenAPI, the TS client and MCP tools are generated from it.
 * Handlers live in the module that owns the operation (apps/api), never here, so the frontend can
 * import the registry.
 */

export const SURFACES = ['admin', 'storefront', 'org'] as const;
/**
 * `admin` operations run on one environment, via the environment host or via the org host with
 * `X-Environment` (9.1). `org` operations run on the organization. `storefront` operations take a
 * publishable key.
 */
export type Surface = (typeof SURFACES)[number];

export const OPERATION_KINDS = [
  'get',
  'list',
  'create',
  'update',
  'delete',
  'action',
  'read_action',
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

/**
 * Who may call an operation. `permissions` (the default): a credential that holds every code in
 * `permissions`. `authenticated`: any valid credential, no permission code (the `me.*` and
 * `auth.sign_out` operations act on the caller themselves). `public`: no credential (the
 * pre-authentication `auth.*` operations of F01 §9.2). Both of the last two run in the platform
 * scope; `public` lives on the `org` surface, `authenticated` on `org` or `admin` (global reference data).
 */
export const ACCESS_MODES = ['permissions', 'authenticated', 'public'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

const READ_KINDS: readonly OperationKind[] = ['get', 'list', 'read_action'];

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Where an operation is served below its surface's base path. `{name}` segments are input keys. */
export type HttpBinding = {
  method: HttpMethod;
  path: string;
  /** Success status. Default: 201 for `create`, else 200. */
  success: number;
};

export type OperationInput = z.ZodObject;

export type OperationDefinition<I extends OperationInput, O extends z.ZodType> = {
  /** `<resource>.<verb>` (01 §2). The MCP tool name is this with `_` for `.`. */
  name: string;
  surface: Surface;
  kind: OperationKind;
  /** "Create product". Shown in docs and MCP. */
  title: string;
  summary: string;
  /**
   * Path parameters, query (GET) or body (everything else), merged into one object. Path
   * parameters win. GET queries are flat strings, so numbers and booleans use `z.coerce`.
   */
  input: I;
  output: O;
  /** Required permission codes, `<resource>:<action>` (01 §10). All must be held (S-02). */
  permissions: readonly string[];
  /** Default `permissions`. See `ACCESS_MODES`. */
  access?: AccessMode;
  http?: Partial<HttpBinding>;
  /** Defaults to true for reads, update and delete; false otherwise (8.18 idempotentHint). */
  idempotent?: boolean;
  destructive?: boolean;
  /** Sends messages, calls a PSP or carrier, posts to webhooks (8.18 openWorldHint). */
  externalEffects?: boolean;
  moneyMoving?: boolean;
  bulk?: boolean;
  /** Takes a `channel` argument and is subject to channel restrictions (BR-F04-46). */
  channelScoped?: boolean;
  /** Accepts `expected_version` / `If-Match` (BR-F04-41). */
  supportsExpectedVersion?: boolean;
  /** Needs MFA step-up re-authentication (S-02). */
  stepUp?: boolean;
  /**
   * A public operation's limit per client IP, requests per minute (F04 §8.4, e.g. F02 `invitation.preview`
   * 30/min). Enforced by the gateway in a bucket of its own, in addition to the surface buckets.
   */
  ipRateLimitPerMinute?: number;
  /** MCP toolsets the tool belongs to (R-02). */
  toolsets?: readonly string[];
  /** `dryRun: false` marks an operation whose effects cannot be rolled back (`DRY_RUN_NOT_SUPPORTED`, F04.17). */
  mcp?: { exclude?: boolean; notes?: string; dryRun?: boolean };
  /** Query cost (8.5): overrides and relations the estimator needs. Defaults follow from `kind` and `bulk`. */
  cost?: OperationCost;
};

/** A registered operation: every optional field resolved. */
export type Operation<
  I extends OperationInput = OperationInput,
  O extends z.ZodType = z.ZodType,
> = Readonly<
  Required<Omit<OperationDefinition<I, O>, 'http' | 'mcp' | 'cost'>> & {
    http: HttpBinding;
    cost: OperationCost;
    mcp: { exclude: boolean; notes: string; dryRun: boolean };
  }
>;

const NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const PERMISSION_PATTERN = /^[a-z][a-z0-9_.]*:[a-z][a-z0-9_]*$/;
const MCP_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

export function mcpToolName(operationName: string): string {
  return operationName.replace('.', '_');
}

function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((match) => match[1] as string);
}

function segment(text: string): string {
  return text.replaceAll('_', '-');
}

/**
 * Default REST binding (04 §4.2). `get`/`update`/`delete` use `/{resource}/{id}`, `list` and
 * `create` the collection, and an `action` `/{resource}/{id}/{verb}` when its input has an `id`,
 * else `/{resource}/{verb}`. Override with `http` where this does not fit.
 */
function deriveHttp(def: OperationDefinition<OperationInput, z.ZodType>): HttpBinding {
  const [resource = '', verb = ''] = def.name.split('.');
  const base = `/${segment(resource)}`;
  const withId = Object.hasOwn(def.input.shape, 'id');
  switch (def.kind) {
    case 'get':
      return { method: 'GET', path: `${base}/{id}`, success: 200 };
    case 'list':
      return { method: 'GET', path: base, success: 200 };
    case 'create':
      return { method: 'POST', path: base, success: 201 };
    case 'update':
      return { method: 'PATCH', path: `${base}/{id}`, success: 200 };
    case 'delete':
      return { method: 'DELETE', path: `${base}/{id}`, success: 200 };
    case 'action':
      return {
        method: 'POST',
        path: withId ? `${base}/{id}/${segment(verb)}` : `${base}/${segment(verb)}`,
        success: 200,
      };
    case 'read_action':
      return {
        method: withId ? 'GET' : 'POST',
        path: withId ? `${base}/{id}/${segment(verb)}` : `${base}/${segment(verb)}`,
        success: 200,
      };
  }
}

/** The input of an `update`: the fields plus the optional lock (BR-F04-41). */
export type WithExpectedVersion<I extends OperationInput> = z.ZodObject<
  I['shape'] & { expected_version: z.ZodOptional<z.ZodNumber> }
>;

/** `update` operations take `expected_version`; other kinds add it to their input themselves. */
type InputOf<I extends OperationInput, K extends OperationKind> = K extends 'update'
  ? WithExpectedVersion<I>
  : I;

/** Validates a definition and fills in the defaults. Throws on the first mistake. */
export function defineOperation<
  I extends OperationInput,
  O extends z.ZodType,
  K extends OperationKind = OperationKind,
>(def: OperationDefinition<I, O> & { kind: K }): Operation<InputOf<I, K>, O> {
  const fail = (reason: string): never => {
    throw new TypeError(`Operation "${def.name}": ${reason}`);
  };
  if (!NAME_PATTERN.test(def.name)) fail('name must be <resource>.<verb> in snake_case.');
  const toolName = mcpToolName(def.name);
  if (toolName.length > 64 || !MCP_TOOL_NAME_PATTERN.test(toolName)) {
    fail('the MCP tool name must match ^[a-z][a-z0-9_]*$ and be at most 64 characters.');
  }
  if (def.title.trim() === '' || def.summary.trim() === '') fail('title and summary are required.');
  for (const permission of def.permissions) {
    if (!PERMISSION_PATTERN.test(permission)) {
      fail(`"${permission}" is not a <resource>:<action> permission code.`);
    }
  }
  const access = def.access ?? 'permissions';
  if (access === 'permissions') {
    if (def.surface !== 'storefront' && def.permissions.length === 0) {
      fail('Admin and Org operations declare at least one permission (S-02).');
    }
  } else {
    // Reference data (F05.1) is read on the admin surface by any credential, in platform scope.
    if (def.surface === 'storefront' || (access === 'public' && def.surface !== 'org'))
      fail(
        `access "${access}" is only for operations on the org surface${access === 'authenticated' ? ' or the admin surface' : ''}.`,
      );
    if (def.permissions.length > 0) fail(`access "${access}" operations declare no permissions.`);
  }

  const derived = deriveHttp(def);
  const http: HttpBinding = { ...derived, ...def.http };
  if (!http.path.startsWith('/')) fail('http.path must start with "/".');
  const params = pathParams(http.path);
  for (const param of params) {
    if (!Object.hasOwn(def.input.shape, param)) {
      fail(`path parameter {${param}} is not a key of the input schema.`);
    }
  }
  if (new Set(params).size !== params.length) fail('a path parameter appears twice.');
  const readOnly = READ_KINDS.includes(def.kind);
  if (readOnly && http.method !== 'GET' && http.method !== 'POST') {
    fail('a read operation is served with GET (or POST for a large input).');
  }
  if (!readOnly && http.method === 'GET') fail('only read operations are served with GET.');

  const supportsExpectedVersion = def.supportsExpectedVersion ?? def.kind === 'update';
  // BR-F04-41: a mutation that supports optimistic locking takes `expected_version` (or If-Match).
  const input = (
    supportsExpectedVersion && !Object.hasOwn(def.input.shape, 'expected_version')
      ? def.input.extend({ expected_version: ExpectedVersionSchema.optional() })
      : def.input
  ) as InputOf<I, K>;

  return {
    name: def.name,
    surface: def.surface,
    kind: def.kind,
    title: def.title,
    summary: def.summary,
    input,
    output: def.output,
    permissions: def.permissions,
    access,
    http,
    idempotent: def.idempotent ?? (readOnly || def.kind === 'update' || def.kind === 'delete'),
    destructive: def.destructive ?? false,
    externalEffects: def.externalEffects ?? false,
    moneyMoving: def.moneyMoving ?? false,
    bulk: def.bulk ?? false,
    channelScoped: def.channelScoped ?? false,
    supportsExpectedVersion,
    stepUp: def.stepUp ?? false,
    ipRateLimitPerMinute: def.ipRateLimitPerMinute ?? 0,
    toolsets: def.toolsets ?? [],
    mcp: {
      exclude: def.mcp?.exclude ?? false,
      notes: def.mcp?.notes ?? '',
      dryRun: def.mcp?.dryRun ?? true,
    },
    cost: def.cost ?? {},
  };
}

export class OperationRegistry {
  readonly #byName = new Map<string, Operation>();
  readonly #routes = new Set<string>();

  /** Adds an operation. Duplicate names and duplicate routes on one surface are mistakes. */
  register<I extends OperationInput, O extends z.ZodType>(
    operation: Operation<I, O>,
  ): Operation<I, O> {
    if (this.#byName.has(operation.name)) {
      throw new Error(`Operation "${operation.name}" is already registered.`);
    }
    const route = `${operation.surface} ${operation.http.method} ${operation.http.path.replace(/\{[a-z0-9_]+\}/g, '{}')}`;
    if (this.#routes.has(route)) {
      throw new Error(`Operation "${operation.name}" reuses the route ${route}.`);
    }
    this.#byName.set(operation.name, operation);
    this.#routes.add(route);
    return operation;
  }

  /** Shorthand for `register(defineOperation(def))`: how modules declare their operations. */
  define<I extends OperationInput, O extends z.ZodType, K extends OperationKind = OperationKind>(
    def: OperationDefinition<I, O> & { kind: K },
  ): Operation<InputOf<I, K>, O> {
    return this.register(defineOperation(def));
  }

  get(name: string): Operation | undefined {
    return this.#byName.get(name);
  }

  /** All operations in registration order, optionally one surface. */
  list(surface?: Surface): readonly Operation[] {
    const all = [...this.#byName.values()];
    return surface === undefined ? all : all.filter((operation) => operation.surface === surface);
  }
}

/** The platform registry. Modules register into it from `operations/index.ts`. */
export function createRegistry(): OperationRegistry {
  return new OperationRegistry();
}
