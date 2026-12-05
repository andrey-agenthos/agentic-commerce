import {
  API_VERSIONS,
  ApiError,
  ORG_HOST_ENV_BASE_PATH,
  SURFACE_BASE_PATH,
  buildOpenApiDocument,
  decodePublicId,
  isValidClientRequestId,
  pathParameterNames,
  resolveApiVersion,
  zodErrorToApiError,
  type Operation,
  type OperationRegistry,
  type Surface,
} from '@commerce/contracts';
import { runInScope, type Scope } from '@commerce/db';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sendError } from './errors.js';
import { CommittedFailure, OperationHandlers } from './handlers.js';
import {
  ANONYMOUS_PRINCIPAL,
  type Authenticator,
  type EnvironmentResolver,
  type Principal,
  type ResolvedEnvironment,
} from './ports.js';
import {
  AUTHENTICATOR,
  ENVIRONMENT_RESOLVER,
  GATEWAY_CONFIG,
  OPERATION_REGISTRY,
  type GatewayConfig,
} from './tokens.js';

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
 * Authentication, idempotency, lists, rate limits and audit arrive with later F04/F02 slices and
 * plug in at the marked steps of `handle`.
 */
@Injectable()
export class Gateway implements OnApplicationBootstrap {
  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    @Inject(OPERATION_REGISTRY) private readonly registry: OperationRegistry,
    @Inject(ENVIRONMENT_RESOLVER) private readonly environments: EnvironmentResolver,
    @Inject(AUTHENTICATOR) private readonly authenticator: Authenticator,
    private readonly handlers: OperationHandlers,
  ) {}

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
    try {
      return await this.handle(operation, route, request, reply);
    } catch (error) {
      sendError(request, reply, error, this.config.documentationBaseUrl);
      return reply;
    }
  }

  private async handle(
    operation: Operation,
    route: Route,
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const hostname = this.guardHost(route, request);

    // 1. The environment the host implies (BR-F04-48). Unknown hosts do not exist.
    let hostEnvironment: ResolvedEnvironment | null = null;
    if (route.hostKind === 'environment') {
      hostEnvironment = await this.environments.byHost(hostname);
      if (!hostEnvironment) throw new ApiError({ code: 'NOT_FOUND' });
    }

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

    // 3. The environment of the request, never taken from the body (06 TN-08).
    const environment = await this.selectEnvironment(
      operation,
      route,
      request,
      principal,
      hostEnvironment,
    );
    if (environment && environment.status !== 'active') {
      throw new ApiError({
        code: 'ENVIRONMENT_UNAVAILABLE',
        details: { status: environment.status },
      });
    }

    // 4. API version (8.15).
    const version = resolveApiVersion({
      header: headerValue(request, 'API-Version'),
      pinned: principal.pinnedApiVersion,
      environmentDefault: environment?.defaultApiVersion,
      allowUnstable: environment !== null && environment.kind !== 'production',
      documentationBaseUrl: this.config.documentationBaseUrl,
    });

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

    // 7. Run the handler inside the scope the principal and environment define.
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
    const outcome = await runInScope(scope, async () => {
      try {
        const value = await handler(input, {
          requestId: request.id,
          principal,
          scope,
          environment,
          apiVersion: version.version,
          request: {
            ip: request.ip,
            userAgent: headerValue(request, 'User-Agent') ?? null,
            cookieHeader: headerValue(request, 'Cookie'),
          },
          response: { append: (name, value) => void responseHeaders.push([name, value]) },
        });
        return { ok: true as const, value };
      } catch (error) {
        // A refusal that keeps its writes: commit the transaction, then fail below.
        if (error instanceof CommittedFailure) return { ok: false as const, error: error.error };
        throw error;
      }
    });
    if (!outcome.ok) throw outcome.error;
    const result = outcome.value;

    // 8. Only declared output fields leave the server (BR-F04-51).
    const body = operation.output.parse(result);
    void reply.headers(version.headers);
    for (const [name, value] of responseHeaders) void reply.header(name, value);
    if (operation.surface !== 'storefront') void reply.header('Cache-Control', 'no-store');
    return reply.status(operation.http.success).send(body);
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
    const parsed = operation.input.safeParse(raw);
    if (!parsed.success) throw zodErrorToApiError(parsed.error, raw);
    return parsed.data;
  }
}
