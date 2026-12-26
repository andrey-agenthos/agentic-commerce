import {
  API_VERSIONS,
  ApiError,
  ORG_HOST_ENV_BASE_PATH,
  SURFACE_BASE_PATH,
  buildOpenApiDocument,
  actualQueryCost,
  decodePublicId,
  estimateQueryCost,
  isValidClientRequestId,
  parseIfMatch,
  pathParameterNames,
  toErrorBody,
  resolveApiVersion,
  versionEtag,
  zodErrorToApiError,
  type Operation,
  type OperationRegistry,
  type Surface,
} from '@commerce/contracts';
import { db, runInScope, sql, type Scope } from '@commerce/db';
import { Inject, Injectable, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { RequestLogger } from '../developer-logs/request-log.js';
import type { DeveloperSettingsReader } from '../developer-settings/settings.js';
import { createCursorCodec, type CursorCodec } from '../lists/cursor.js';
import {
  STOREFRONT_EXPOSE_HEADERS,
  StorefrontCache,
  storefrontCacheHeaders,
  storefrontPreflightHeaders,
} from '../storefront/cache.js';
import { clientIp, isServerCall, SHOPPER_IP_HEADER } from './client-ip.js';
import { classify, sendError, type ErrorLocalizer } from './errors.js';
import {
  CommittedFailure,
  OperationHandlers,
  type CustomerSessionPrincipal,
  type OperationContext,
} from './handlers.js';
import {
  beginIdempotent,
  completeIdempotent,
  releaseIdempotent,
  requestHash,
  storeIdempotentError,
  validateIdempotencyKey,
  type IdempotencyClaim,
} from './idempotency.js';
import {
  ANONYMOUS_PRINCIPAL,
  type Authenticator,
  type EntitlementReader,
  type EnvironmentResolver,
  type Principal,
  type ResolvedEnvironment,
} from './ports.js';
import {
  AUTHENTICATOR,
  DEVELOPER_SETTINGS_READER,
  ENTITLEMENT_READER,
  ENVIRONMENT_RESOLVER,
  ERROR_LOCALIZER,
  GATEWAY_CONFIG,
  OPERATION_REGISTRY,
  RATE_LIMIT_STORE,
  type GatewayConfig,
} from './tokens.js';
import { runTransaction } from './transaction.js';
import { RateLimiter, rateLimitHeaders, type RateLimitStore } from './rate-limit.js';
import { assertStorableText } from './storable-text.js';

async function capturedEvents(requestId: string): Promise<CapturedEvent[]> {
  const rows = await db.execute<CapturedEvent>(sql`
    select type, subject_type, subject_id, changes, data from domain_event
    where correlation_id = ${requestId} and occurred_at >= now() - interval '10 minutes'
    order by occurred_at, id`);
  return rows.rows;
}

/** What `Gateway.invoke` needs of a call that did not arrive as an HTTP request of its own. */
export type InvokeCall = {
  principal: Principal;
  environment: ResolvedEnvironment;
  /** The operation's input as the caller sent it, before validation. */
  input: unknown;
  requestId: string;
  apiVersion: string;
  ip: string;
  userAgent: string | null;
  /** Set for calls made on someone's behalf, such as an MCP session (`actor_via`, BR-F04-92). */
  via?: Record<string, unknown>;
  /** Set for an MCP session: handlers see actor `agent` (id = the session) acting for the credential (03 R-18). */
  agent?: { id: string };
  /** `Accept-Language` of the caller, for server-rendered text (F26 BR-F26-13). */
  acceptLanguage?: string | undefined;
};

/** An event the operation would have emitted, captured before a dry run rolled back (F04 §8.18). */
export type CapturedEvent = {
  type: string;
  subject_type: string;
  subject_id: string;
  changes: unknown;
  data: unknown;
};

/** What a dry run returns: the would-be result and events; nothing was written. */
export type DryRunOutcome = { result: unknown; events: CapturedEvent[] };

/** Thrown inside the scope to roll the transaction back after a dry run captured its outcome. */
class DryRunRollback extends Error {
  constructor(readonly outcome: DryRunOutcome) {
    super('dry run');
  }
}

/** What `handle` learned about a request, for the request log (F04.23). */
type RequestTrace = {
  principal: Principal | null;
  environment: ResolvedEnvironment | null;
  apiVersion: string | null;
  body: unknown;
  queryCost: number | null;
};

type HostKind = 'environment' | 'organization';
type Route = { surface: Surface; prefix: string; hostKind: HostKind };

/** Where each surface is served (9.1). Admin is on the environment host and, with X-Environment, on the org host. */
const ROUTES: readonly Route[] = [
  { surface: 'admin', prefix: SURFACE_BASE_PATH.admin, hostKind: 'environment' },
  { surface: 'admin', prefix: ORG_HOST_ENV_BASE_PATH, hostKind: 'organization' },
  { surface: 'storefront', prefix: SURFACE_BASE_PATH.storefront, hostKind: 'environment' },
  { surface: 'org', prefix: SURFACE_BASE_PATH.org, hostKind: 'organization' },
];

const ENVIRONMENT_HEADER = 'X-Environment';
/** The shopper session token on the Storefront API (F04 §9.2.1, 06 AU-20). */
const CUSTOMER_TOKEN_HEADER = 'X-Customer-Token';

declare module 'fastify' {
  interface FastifyRequest {
    /** The client's own X-Request-Id, when valid (BR-F04-40). */
    clientRequestId: string | null;
  }
}

function hostnameOf(request: FastifyRequest): string {
  const host = request.headers.host ?? '';
  return host.replace(/:\d+$/, '').toLowerCase();
}

function headerValue(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The API gateway: request ids, error envelope, host and surface routing, environment and scope
 * resolution, API version, permission check, validation and dispatch to the operation's handler.
 * Routes are generated from the registry, so no module writes one by hand (04 §8 rule 1).
 * Authentication, idempotency, lists and rate limits are in; audit arrives with F02 and plugs in
 * at the marked steps of `handle`.
 */
/** Operations a user whose password must change may still call (F01 §8.4). */
const MUST_CHANGE_PASSWORD_ALLOWED: ReadonlySet<string> = new Set([
  'me.change_password',
  'me.get',
  'auth.sign_out',
]);

@Injectable()
export class Gateway implements OnApplicationBootstrap {
  readonly #cursors: CursorCodec;
  readonly #limiter: RateLimiter;
  /** Writes `api_request_log` (F04.23). */
  readonly requestLog: RequestLogger;

  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    @Inject(OPERATION_REGISTRY) private readonly registry: OperationRegistry,
    @Inject(ENVIRONMENT_RESOLVER) private readonly environments: EnvironmentResolver,
    @Inject(AUTHENTICATOR) private readonly authenticator: Authenticator,
    @Inject(ENTITLEMENT_READER) entitlements: EntitlementReader,
    @Inject(RATE_LIMIT_STORE) store: RateLimitStore,
    private readonly handlers: OperationHandlers,
    @Inject(DEVELOPER_SETTINGS_READER) private readonly developerSettings: DeveloperSettingsReader,
    @Optional() @Inject(ERROR_LOCALIZER) private readonly localizer?: ErrorLocalizer,
  ) {
    this.#cursors = createCursorCodec(config.cursorSigningKey);
    this.requestLog = new RequestLogger(developerSettings);
    this.#limiter = new RateLimiter(store, entitlements, (error) => {
      // Rate limits are not worth an outage: a failing store lets requests through.
      console.error('rate limit store unavailable, request not limited', error);
    });
  }

  onApplicationBootstrap(): void {
    this.handlers.assertComplete(this.registry);
  }

  /** Adds request-id handling and one route per operation and host. Call before the app starts. */
  register(fastify: FastifyInstance): void {
    fastify.decorateRequest('clientRequestId', null);
    fastify.addHook('onRequest', (request, reply, done) => {
      void reply.header('X-Request-Id', request.id);
      const client = request.headers['x-request-id'];
      if (typeof client === 'string' && isValidClientRequestId(client)) {
        request.clientRequestId = client;
        void reply.header('X-Client-Request-Id', client);
      }
      done();
    });

    // §8.17: Storefront preflights are answered without a key; the real request checks the origin.
    fastify.options(`${SURFACE_BASE_PATH.storefront}/*`, (request, reply) =>
      reply
        .headers(storefrontPreflightHeaders(headerValue(request, 'Origin')))
        .status(204)
        .send(),
    );

    for (const route of ROUTES) {
      for (const operation of this.registry.list(route.surface)) {
        fastify.route({
          method: operation.http.method,
          url: route.prefix + operation.http.path.replace(/\{([a-z0-9_]+)\}/g, ':$1'),
          handler: (request, reply) => this.dispatch(operation, route, request, reply),
        });
      }
      fastify.get(`${route.prefix}/openapi.json`, (request, reply) => {
        this.guardHost(route, request);
        return reply.send(this.openApi(route));
      });
    }
  }

  readonly #documents = new Map<string, unknown>();

  private openApi(route: Route): unknown {
    const key = route.prefix;
    let document = this.#documents.get(key);
    if (document === undefined) {
      document = buildOpenApiDocument(this.registry, {
        surface: route.surface,
        title: `${route.surface} API`,
        version: API_VERSIONS.latest,
        basePath: route.prefix,
      });
      this.#documents.set(key, document);
    }
    return document;
  }

  private get organizationHost(): string {
    return `api.${this.config.platformDomain}`;
  }

  /** A route answers on its own kind of host only; anywhere else it does not exist. */
  private guardHost(route: Route, request: FastifyRequest): string {
    const hostname = hostnameOf(request);
    if ((route.hostKind === 'organization') !== (hostname === this.organizationHost)) {
      throw new ApiError({ code: 'NOT_FOUND' });
    }
    return hostname;
  }

  private async dispatch(
    operation: Operation,
    route: Route,
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const startedAt = new Date();
    const started = performance.now();
    const trace: RequestTrace = {
      principal: null,
      environment: null,
      apiVersion: null,
      body: undefined,
      queryCost: null,
    };
    let errorCode: string | null = null;
    let responseBody: unknown;
    try {
      return await this.handle(operation, route, request, reply, trace);
    } catch (error) {
      const { error: apiError } = classify(error);
      errorCode = apiError.items[0]?.code ?? null;
      responseBody = toErrorBody(apiError, request.id, this.config.documentationBaseUrl);
      await sendError(request, reply, error, this.config.documentationBaseUrl, this.localizer);
    } finally {
      this.requestLog.record({
        requestId: request.id,
        surface: operation.surface,
        operation: operation.name,
        read: ['get', 'list', 'read_action'].includes(operation.kind),
        method: request.method,
        url: request.url,
        apiVersion: trace.apiVersion,
        statusCode: reply.statusCode,
        errorCode,
        durationMs: performance.now() - started,
        queryCost: trace.queryCost,
        principal: trace.principal,
        environment: trace.environment,
        clientRequestId: request.clientRequestId,
        idempotencyKey: headerValue(request, 'idempotency-key') ?? null,
        ip: request.ip,
        userAgent: headerValue(request, 'User-Agent') ?? null,
        origin: headerValue(request, 'Origin') ?? null,
        requestBody: request.method === 'GET' ? request.query : request.body,
        responseBody: errorCode === null ? trace.body : responseBody,
        startedAt,
      });
    }
    return reply;
  }

  private async handle(
    operation: Operation,
    route: Route,
    request: FastifyRequest,
    reply: FastifyReply,
    trace: RequestTrace,
  ): Promise<FastifyReply> {
    const hostname = this.guardHost(route, request);

    // 1. The environment the host implies (BR-F04-48). Unknown hosts do not exist.
    let hostEnvironment: ResolvedEnvironment | null = null;
    if (route.hostKind === 'environment') {
      hostEnvironment = await this.environments.byHost(hostname);
      if (!hostEnvironment) throw new ApiError({ code: 'NOT_FOUND' });
    }
    trace.environment = hostEnvironment;

    // 2. The credential. Nothing below runs without a principal; public operations (F01 §9.2,
    //    `access: 'public'`) take the anonymous one.
    const principal =
      operation.access === 'public'
        ? ANONYMOUS_PRINCIPAL
        : await this.authenticator.authenticate({
            method: request.method,
            path: request.url.split('?')[0] ?? request.url,
            headers: request.headers,
            surface: operation.surface,
            hostKind: route.hostKind,
            environment: hostEnvironment,
            ip: request.ip,
          });

    trace.principal = principal;
    const shopperIp = headerValue(request, SHOPPER_IP_HEADER);
    const ip = clientIp({
      surface: operation.surface,
      principal,
      connectionIp: request.ip,
      shopperIp,
    });
    const serverCall = isServerCall({ surface: operation.surface, principal, shopperIp });

    // §8.17: the credential accepted the origin (BR-F04-11), so the browser may read the answer.
    const origin = headerValue(request, 'Origin');
    if (operation.surface === 'storefront' && origin !== undefined) {
      void reply.headers({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': STOREFRONT_EXPOSE_HEADERS,
        Vary: 'Origin',
      });
    }

    // F01 §8.4: a session whose password must change can only change it, read itself, or sign out.
    if (
      principal.mustChangePassword === true &&
      !MUST_CHANGE_PASSWORD_ALLOWED.has(operation.name)
    ) {
      throw new ApiError(
        {
          code: 'PASSWORD_POLICY',
          message: 'The password does not meet the password rules.',
          field: 'password',
          details: { reason: 'must_change' },
        },
        { status: 422 },
      );
    }

    // 3. The environment of the request, never taken from the body (06 TN-08).
    const environment = await this.selectEnvironment(
      operation,
      route,
      request,
      principal,
      hostEnvironment,
    );
    trace.environment = environment;
    if (environment && environment.status !== 'active') {
      throw new ApiError({
        code: 'ENVIRONMENT_UNAVAILABLE',
        details: { status: environment.status },
      });
    }

    // F04.15 §5.17: the Storefront traffic switch, and the cache settings of the response.
    const developerSettings =
      operation.surface === 'storefront' && environment
        ? await this.developerSettings.read(environment)
        : null;
    if (developerSettings && !developerSettings.storefront_traffic_enabled) {
      throw new ApiError({ code: 'STOREFRONT_TRAFFIC_DISABLED' });
    }
    // 3b. The shopper of a Storefront request (F04 §8.2): F14 validates `X-Customer-Token` in the
    //     environment scope, in its own transaction, so an expired or revoked session is recorded
    //     even though the request fails.
    const customer = await this.customerSession(operation, request, environment, ip);

    // 4. API version (8.15).
    const version = resolveApiVersion({
      header: headerValue(request, 'API-Version'),
      pinned: principal.pinnedApiVersion,
      environmentDefault: environment?.defaultApiVersion,
      allowUnstable: environment !== null && environment.kind !== 'production',
      documentationBaseUrl: this.config.documentationBaseUrl,
    });

    trace.apiVersion = version.version;

    // 5. Permissions (S-02). Channel restrictions and step-up arrive with F02.
    const missing = operation.permissions.filter((code) => !principal.permissions.has(code));
    if (missing.length > 0) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { missing_permissions: missing, reason: 'missing_permissions' },
      });
    }

    // 6. Input: query or body, with path parameters taking precedence.
    const input = this.parseInput(operation, request);

    // 7. Rate limit (8.4) and query cost (8.5). A request that is invalid or too expensive is
    // refused before anything is charged; the rest pays one request token and its estimated cost
    // up-front, and gets the difference back once the real cost is known.
    if (operation.ipRateLimitPerMinute > 0) {
      await this.#limiter.admitIp(operation.name, ip, operation.ipRateLimitPerMinute);
    }
    const costed = operation.surface !== 'org';
    const estimatedCost = costed ? estimateQueryCost(operation, input) : null;
    const admission = await this.#limiter.admit({
      surface: operation.surface,
      principal,
      environment,
      ip,
      serverCall,
    });
    if (admission) {
      void reply.headers(rateLimitHeaders(admission));
      if (estimatedCost !== null) {
        await this.#limiter.charge(admission, estimatedCost);
        void reply.headers({
          ...rateLimitHeaders(admission),
          'X-Query-Cost-Estimated': String(estimatedCost),
        });
      }
    }

    // 8. Run the handler inside the scope the principal and environment define.
    const handler = this.handlers.get(operation.name);
    if (!handler) throw new Error(`Operation "${operation.name}" has no handler.`);
    // Public and session-only operations act on global (G) tables: the platform scope (06 §2.2).
    const scope: Scope =
      operation.access !== 'permissions'
        ? { kind: 'platform' }
        : environment
          ? {
              kind: 'environment',
              organizationId: environment.organizationId,
              environmentId: environment.id,
            }
          : { kind: 'organization', organizationId: principal.organizationId };
    const responseHeaders: [string, string][] = [];
    const cache = new StorefrontCache();
    const context: OperationContext = {
      requestId: request.id,
      operation: operation.name,
      inputHash: requestHash(operation.name, input).toString('hex'),
      principal,
      scope,
      environment,
      apiVersion: version.version,
      cursors: this.#cursors,
      request: {
        ip,
        userAgent: headerValue(request, 'User-Agent') ?? null,
        cookieHeader: headerValue(request, 'Cookie'),
        acceptLanguage: headerValue(request, 'Accept-Language'),
        stepUpApproval: headerValue(request, 'Step-Up-Approval'),
        channelHeader: headerValue(request, 'X-Channel'),
        localeHeader: headerValue(request, 'X-Locale'),
      },
      response: { append: (name, value) => void responseHeaders.push([name, value]) },
      cache,
      ...(customer ? { customer } : {}),
    };

    // Idempotency (8.6): mutations sent with a key run once; reads ignore the header.
    const rawKey = headerValue(request, 'idempotency-key');
    const mutates = !['get', 'list', 'read_action'].includes(operation.kind);
    let claim: IdempotencyClaim | undefined;
    // Credential operations (platform scope) are never stored for replay.
    if (rawKey !== undefined && mutates && scope.kind !== 'platform') {
      validateIdempotencyKey(rawKey);
      claim = {
        organizationId: scope.organizationId,
        environmentId: environment?.id ?? null,
        fingerprint: `${principal.actor.type}:${principal.actor.id}`,
        key: rawKey,
        operation: operation.name,
        hash: requestHash(operation.name, input),
      };
      const decision = await beginIdempotent(scope, claim);
      if (decision.state === 'replay') {
        void reply.headers(version.headers);
        void reply.header('Idempotent-Replayed', 'true');
        if (operation.surface !== 'storefront') void reply.header('Cache-Control', 'no-store');
        return reply.status(decision.status).type('application/json').send(decision.body);
      }
    }

    // 9. Only declared output fields leave the server (BR-F04-51).
    let body: unknown;
    try {
      const outcome = await runTransaction(operation, scope, async () => {
        responseHeaders.length = 0;
        let value: Awaited<ReturnType<typeof handler>>;
        try {
          value = await handler(input, context);
        } catch (error) {
          // A refusal that keeps its writes: commit the transaction, then fail below.
          if (error instanceof CommittedFailure) return { ok: false as const, error: error.error };
          throw error;
        }
        const result = operation.output.parse(value);
        // Stored in the handler's transaction: the response commits with its effects.
        if (claim) {
          const ref = (result as { id?: unknown } | null)?.id;
          await completeIdempotent(
            claim,
            operation.http.success,
            Buffer.from(JSON.stringify(result)),
            typeof ref === 'string' ? ref : null,
          );
        }
        return { ok: true as const, result };
      });
      if (!outcome.ok) throw outcome.error;
      body = outcome.result;
    } catch (error) {
      if (claim) await this.settleFailedIdempotent(scope, claim, error, request);
      throw error;
    }
    void reply.headers(version.headers);
    for (const [name, value] of responseHeaders) void reply.header(name, value);
    if (admission?.costKey && estimatedCost !== null) {
      const actual = Math.min(actualQueryCost(operation, input, body), estimatedCost);
      await this.#limiter.refund(admission, estimatedCost - actual);
      void reply.headers({ ...rateLimitHeaders(admission), 'X-Query-Cost': String(actual) });
      trace.queryCost = actual;
    }
    trace.body = body;
    if (operation.surface !== 'storefront') {
      void reply.header('Cache-Control', 'no-store');
      // A resource carrying `version` is lockable: hand back the validator for If-Match.
      const version = (body as { version?: unknown } | null)?.version;
      if (operation.kind !== 'list' && Number.isInteger(version)) {
        void reply.header('ETag', versionEtag(version as number));
      }
    } else if (developerSettings && environment) {
      const query = request.query as Record<string, unknown> | undefined;
      const headers = storefrontCacheHeaders({
        method: request.method,
        read: !mutates,
        hasCustomerToken: headerValue(request, 'X-Customer-Token') !== undefined,
        preview: query?.['preview'] === 'true' || query?.['preview'] === true,
        environmentId: environment.id,
        settings: developerSettings,
        cache,
        body,
      });
      void reply.headers(headers);
      const etag = headers['ETag'];
      if (etag !== undefined && headerValue(request, 'If-None-Match') === etag) {
        return reply.status(304).send();
      }
    }
    return reply.status(operation.http.success).send(body);
  }

  /**
   * Runs an Admin operation for a caller that is not an HTTP request of its own, the MCP server
   * (F04.16). The caller has authenticated and chosen the environment; this does what `handle`
   * does from the permission check on: validation, rate limit and query cost, the handler inside
   * its scope, and output stripping. Idempotency keys do not apply: a tool call is not retried by
   * the transport.
   */
  async invoke(operation: Operation, call: InvokeCall): Promise<unknown> {
    return this.run(operation, call, false);
  }

  /**
   * Runs the operation exactly as `invoke` does, then rolls the transaction back (F04 §8.18): no
   * row and no event survives. The events the handler emitted are read back before the rollback.
   */
  async dryRun(operation: Operation, call: InvokeCall): Promise<DryRunOutcome> {
    return (await this.run(operation, call, true)) as DryRunOutcome;
  }

  private async run(operation: Operation, call: InvokeCall, dryRun: boolean): Promise<unknown> {
    // A call made through MCP is the agent's, on behalf of the credential's own actor (03 R-18).
    const principal: Principal = call.agent
      ? {
          ...call.principal,
          actor: { type: 'agent', id: call.agent.id },
          actingAs: call.principal.actor,
        }
      : call.principal;
    const { environment } = call;
    const missing = operation.permissions.filter((code) => !principal.permissions.has(code));
    if (missing.length > 0) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { missing_permissions: missing, reason: 'missing_permissions' },
      });
    }
    assertStorableText(call.input);
    const parsed = operation.input.safeParse(call.input);
    if (!parsed.success) throw zodErrorToApiError(parsed.error, call.input);
    const input = parsed.data;

    const estimatedCost = estimateQueryCost(operation, input);
    const admission = await this.#limiter.admit({
      surface: operation.surface,
      principal,
      environment,
      ip: call.ip,
    });
    if (admission) await this.#limiter.charge(admission, estimatedCost);

    const handler = this.handlers.get(operation.name);
    if (!handler) throw new Error(`Operation "${operation.name}" has no handler.`);
    const scope: Scope =
      operation.access !== 'permissions'
        ? { kind: 'platform' }
        : {
            kind: 'environment',
            organizationId: environment.organizationId,
            environmentId: environment.id,
          };
    const context: OperationContext = {
      requestId: call.requestId,
      operation: operation.name,
      inputHash: requestHash(operation.name, input).toString('hex'),
      principal,
      scope,
      environment,
      apiVersion: call.apiVersion,
      cursors: this.#cursors,
      request: {
        ip: call.ip,
        userAgent: call.userAgent,
        cookieHeader: undefined,
        acceptLanguage: call.acceptLanguage,
      },
      // Response headers have no place in a tool result.
      response: { append: () => undefined },
      ...(call.via ? { via: call.via } : {}),
    };
    let outcome: { ok: true; result: unknown } | { ok: false; error: ApiError };
    try {
      outcome = await runTransaction(operation, scope, async () => {
        try {
          const value = await handler(input, context);
          const result = operation.output.parse(value);
          if (dryRun)
            throw new DryRunRollback({ result, events: await capturedEvents(call.requestId) });
          return { ok: true as const, result };
        } catch (error) {
          if (error instanceof CommittedFailure) return { ok: false as const, error: error.error };
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof DryRunRollback) return error.outcome;
      throw error;
    }
    if (!outcome.ok) throw outcome.error;
    if (admission?.costKey) {
      const actual = Math.min(actualQueryCost(operation, input, outcome.result), estimatedCost);
      await this.#limiter.refund(admission, estimatedCost - actual);
    }
    return outcome.result;
  }

  private async customerSession(
    operation: Operation,
    request: FastifyRequest,
    environment: ResolvedEnvironment | null,
    ip: string,
  ): Promise<CustomerSessionPrincipal | undefined> {
    if (operation.surface !== 'storefront' || !environment) return undefined;
    const token = headerValue(request, CUSTOMER_TOKEN_HEADER);
    if (token === undefined || token === '') return undefined;
    const validator = this.handlers.customerTokens;
    const invalid = new ApiError(
      { code: 'UNAUTHENTICATED', details: { reason: 'customer_token_invalid' } },
      { status: 401 },
    );
    if (!validator || token.length > 200) throw invalid;
    const outcome = await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organizationId,
        environmentId: environment.id,
      },
      () =>
        validator(token, {
          ip,
          userAgent: headerValue(request, 'User-Agent') ?? null,
        }),
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.session;
  }

  /** The API version a caller without a version header gets: the environment's default (8.15). */
  resolveVersion(environment: ResolvedEnvironment, principal: Principal): string {
    return resolveApiVersion({
      header: undefined,
      pinned: principal.pinnedApiVersion,
      environmentDefault: environment.defaultApiVersion,
      allowUnstable: environment.kind !== 'production',
      documentationBaseUrl: this.config.documentationBaseUrl,
    }).version;
  }

  /** 4xx answers are stored; 5xx, RATE_LIMITED and crashes release the key (BR-F04-42). */
  private async settleFailedIdempotent(
    scope: Scope,
    claim: IdempotencyClaim,
    error: unknown,
    request: FastifyRequest,
  ): Promise<void> {
    try {
      if (
        error instanceof ApiError &&
        error.status < 500 &&
        error.items[0]?.code !== 'RATE_LIMITED'
      ) {
        const envelope = toErrorBody(error, request.id, this.config.documentationBaseUrl);
        await storeIdempotentError(
          scope,
          claim,
          error.status,
          Buffer.from(JSON.stringify(envelope)),
        );
      } else {
        await releaseIdempotent(scope, claim);
      }
    } catch (failure) {
      // The original error is what the client needs; an unreleased claim expires with its lock.
      request.log.error({ err: failure }, 'could not settle the idempotency record');
    }
  }

  private async selectEnvironment(
    operation: Operation,
    route: Route,
    request: FastifyRequest,
    principal: Principal,
    hostEnvironment: ResolvedEnvironment | null,
  ): Promise<ResolvedEnvironment | null> {
    // Organization operations act on the organization and ignore X-Environment.
    if (operation.surface === 'org') return null;

    const header = headerValue(request, ENVIRONMENT_HEADER);
    const headerId = header === undefined ? undefined : decodePublicId('env', header);
    if (header !== undefined && headerId === undefined) {
      throw new ApiError({ code: 'INVALID_FORMAT', field: ENVIRONMENT_HEADER });
    }

    if (hostEnvironment) {
      // Environment host: the host implies the environment; a header must agree (BR-F04-48).
      if (headerId !== undefined && headerId !== hostEnvironment.id) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          field: ENVIRONMENT_HEADER,
          details: { reason: 'environment_mismatch' },
        });
      }
      this.assertAccess(principal, hostEnvironment);
      return hostEnvironment;
    }

    // Organization host, Admin operation: the caller names the environment.
    if (headerId === undefined) {
      throw new ApiError({ code: 'ENVIRONMENT_REQUIRED', field: ENVIRONMENT_HEADER });
    }
    const environment = await this.environments.byId(headerId);
    if (environment?.organizationId !== principal.organizationId) {
      // Another organization's environment looks the same as one that does not exist.
      throw new ApiError({ code: 'NOT_FOUND', field: ENVIRONMENT_HEADER });
    }
    this.assertAccess(principal, environment);
    return environment;
  }

  /** The credential's own organization and environment decide; a mismatch is PERMISSION_DENIED (BR-F04-48). */
  private assertAccess(principal: Principal, environment: ResolvedEnvironment): void {
    const insideOrganization = principal.organizationId === environment.organizationId;
    const impliedMatches =
      principal.environmentId === null || principal.environmentId === environment.id;
    const listed =
      principal.environmentAccess === 'all' || principal.environmentAccess.includes(environment.id);
    if (!insideOrganization || !impliedMatches || !listed) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { reason: 'environment_not_allowed' },
      });
    }
  }

  private parseInput(operation: Operation, request: FastifyRequest): Record<string, unknown> {
    const params = request.params as Record<string, string>;
    if (operation.http.method !== 'GET' && request.body !== undefined && request.body !== null) {
      // Fastify also parses text and form bodies; the API speaks JSON only.
      const type =
        (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (type !== 'application/json' && !type.endsWith('+json')) {
        throw new ApiError({
          code: 'UNSUPPORTED_MEDIA_TYPE',
          details: { supported: ['application/json'] },
        });
      }
    }
    const fromBody = operation.http.method === 'GET' ? request.query : request.body;
    if (
      fromBody !== undefined &&
      fromBody !== null &&
      (typeof fromBody !== 'object' || Array.isArray(fromBody))
    ) {
      throw new ApiError(
        { code: 'INVALID', details: { reason: 'body_must_be_an_object' } },
        { status: 400 },
      );
    }
    const raw: Record<string, unknown> = { ...(fromBody as Record<string, unknown> | undefined) };
    for (const name of pathParameterNames(operation.http.path)) raw[name] = params[name];
    if (operation.supportsExpectedVersion) {
      // If-Match: W/"<version>" is the header form of expected_version (BR-F04-41).
      const ifMatch = parseIfMatch(headerValue(request, 'if-match'));
      if (ifMatch !== undefined) {
        if (raw['expected_version'] !== undefined && raw['expected_version'] !== ifMatch) {
          throw new ApiError({
            code: 'INVALID',
            field: 'If-Match',
            details: { reason: 'differs_from_expected_version' },
          });
        }
        raw['expected_version'] = ifMatch;
      }
    }
    assertStorableText(raw);
    const parsed = operation.input.safeParse(raw);
    if (!parsed.success) throw zodErrorToApiError(parsed.error, raw);
    return parsed.data;
  }
}
