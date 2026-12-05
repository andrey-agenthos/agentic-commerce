import { ApiError, encodePublicId, type OperationRegistry } from '@commerce/contracts';
import { newId } from '@commerce/db';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  SUPPORTED_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  SetLevelRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sendError, type ErrorLocalizer } from '../gateway/errors.js';
import { Gateway } from '../gateway/gateway.js';
import type {
  Authenticator,
  EntitlementReader,
  EnvironmentResolver,
  Principal,
  ResolvedEnvironment,
} from '../gateway/ports.js';
import type { RateLimitStore } from '../gateway/rate-limit.js';
import {
  AUTHENTICATOR,
  ENTITLEMENT_READER,
  ENVIRONMENT_RESOLVER,
  GATEWAY_CONFIG,
  OPERATION_REGISTRY,
  ERROR_LOCALIZER,
  RATE_LIMIT_STORE,
  type GatewayConfig,
} from '../gateway/tokens.js';
import {
  DEFAULT_MCP_CONFIG,
  TOOLS_PAGE_SIZE,
  type McpConfig,
  type McpSettings,
  type McpSettingsReader,
} from './ports.js';
import { ConfirmationTokens } from './confirmation.js';
import { ENTITLEMENT_MONTHLY_HARD_CAP, type McpQuota } from './quota.js';
import type { McpRecorder } from './recorder.js';
import { createSdkServer } from './server.js';
import { McpSession, newSessionId } from './session.js';
import { TEXTS } from './texts.js';
import { parseToolsetList } from './toolsets.js';
import { generateTools } from './tools.js';

export const MCP_CONFIG = Symbol('MCP_CONFIG');
export const MCP_RECORDER = Symbol('MCP_RECORDER');
export const MCP_SETTINGS = Symbol('MCP_SETTINGS');
export const MCP_QUOTA = Symbol('MCP_QUOTA');

/** The path of the environment endpoint on the environment host (9.1). */
export const MCP_PATH = '/mcp';
const SERVER_VERSION = '0.1.0';
/** `Mcp-Session-Id` and `last_activity_at` are written to the log at most this often per session. */
const TOUCH_INTERVAL_MS = 60_000;
/** Plan entitlement keys (14.2). F03 defines them; until then the Starter values apply. */
const ENTITLEMENT_CALLS_PER_MINUTE = 'mcp.calls_per_minute';
const ENTITLEMENT_MAX_SESSIONS = 'mcp.max_sessions';
const STARTER_CALLS_PER_MINUTE = 60;
const CALL_BURST = 20;

function headerValue(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function queryValue(request: FastifyRequest, name: string): string | undefined {
  const value = (request.query as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

type InitializeBody = {
  method: 'initialize';
  params?: {
    protocolVersion?: string;
    clientInfo?: { name?: string; version?: string };
    capabilities?: Record<string, unknown>;
  };
};

function isInitialize(body: unknown): body is InitializeBody {
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    (body as { method?: unknown }).method === 'initialize'
  );
}

/**
 * The MCP server of an environment (F04 §9.5): Streamable HTTP on `/mcp` of the environment host.
 * It authenticates every request with the gateway's authenticator, keeps one SDK `Server` per
 * session, and lets `McpSession` decide what that session sees and runs. Tools are generated from
 * the operation registry; nothing here knows an operation by name.
 */
@Injectable()
export class McpEndpoint implements OnModuleDestroy {
  readonly #sessions = new Map<string, McpSession>();
  readonly #confirmations = new ConfirmationTokens();
  readonly #tools;
  readonly #sweeper: NodeJS.Timeout;

  constructor(
    @Inject(GATEWAY_CONFIG) private readonly gatewayConfig: GatewayConfig,
    @Inject(OPERATION_REGISTRY) private readonly registry: OperationRegistry,
    @Inject(ENVIRONMENT_RESOLVER) private readonly environments: EnvironmentResolver,
    @Inject(AUTHENTICATOR) private readonly authenticator: Authenticator,
    @Inject(ENTITLEMENT_READER) private readonly entitlements: EntitlementReader,
    @Inject(RATE_LIMIT_STORE) private readonly limits: RateLimitStore,
    @Inject(MCP_CONFIG) private readonly config: McpConfig,
    @Inject(MCP_RECORDER) private readonly recorder: McpRecorder,
    @Inject(MCP_SETTINGS) private readonly settings: McpSettingsReader,
    @Inject(MCP_QUOTA) private readonly quota: McpQuota,
    private readonly gateway: Gateway,
    @Optional() @Inject(ERROR_LOCALIZER) private readonly localizer?: ErrorLocalizer,
  ) {
    this.#tools = new Map(generateTools(registry).map((tool) => [tool.name, tool]));
    this.#sweeper = setInterval(() => void this.sweep(), 60_000);
    this.#sweeper.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.#sweeper);
    await Promise.all([...this.#sessions.values()].map((session) => session.transport.close()));
  }

  /** Adds the route. Call before the app starts, next to `Gateway.register`. */
  register(fastify: FastifyInstance): void {
    fastify.route({
      method: ['GET', 'POST', 'DELETE'],
      url: MCP_PATH,
      handler: (request, reply) => this.dispatch(request, reply),
    });
  }

  /** Sessions currently open, for tests and the developer health strip (12.1). */
  get activeSessions(): number {
    return this.#sessions.size;
  }

  /** Ends every session of an environment, e.g. when MCP is disabled or the environment deleted (BR-F04-13, 90). */
  async terminateEnvironment(
    environmentId: string,
    reason: 'terminated_by_admin' | 'credential_revoked' = 'terminated_by_admin',
  ): Promise<void> {
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => session.environment.id === environmentId)
        .map((session) => this.end(session, 'terminated', reason)),
    );
  }

  /** Ends one session by its record id, e.g. `mcp_session.terminate` (9.4.7). */
  async terminate(recordId: string): Promise<boolean> {
    const session = [...this.#sessions.values()].find(
      (candidate) => candidate.recordId === recordId,
    );
    if (!session) return false;
    await this.end(session, 'terminated', 'terminated_by_admin');
    return true;
  }

  /** Tells every session of an environment its tool list may have changed, e.g. after a role change (E-17). */
  async notifyToolsChanged(environmentId: string): Promise<void> {
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => session.environment.id === environmentId)
        .map((session) => session.server.sendToolListChanged().catch(() => undefined)),
    );
  }

  private async dispatch(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    try {
      return await this.handle(request, reply);
    } catch (error) {
      if (!reply.sent) {
        await sendError(
          request,
          reply,
          error,
          this.gatewayConfig.documentationBaseUrl,
          this.localizer,
        );
      }
      return reply;
    }
  }

  private unauthenticated(error: ApiError): ApiError {
    // RFC 9728: tell an OAuth client where to find the authorization server (AC-F04-07, M4).
    const challenge = this.config.oauthEnabled
      ? 'Bearer resource_metadata="/.well-known/oauth-protected-resource/mcp"'
      : 'Bearer realm="mcp"';
    return new ApiError(
      { code: 'UNAUTHENTICATED', details: error.items[0]?.details ?? {} },
      { headers: { ...error.headers, 'WWW-Authenticate': challenge } },
    );
  }

  private async authenticate(
    request: FastifyRequest,
    environment: ResolvedEnvironment,
  ): Promise<Principal> {
    if (headerValue(request, 'authorization') === undefined) {
      throw this.unauthenticated(
        new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } }),
      );
    }
    try {
      // The endpoint takes bearer credentials only: a dashboard cookie never opens an MCP session.
      const principal = await this.authenticator.authenticate({
        method: request.method,
        path: MCP_PATH,
        headers: { ...request.headers, cookie: undefined },
        surface: 'admin',
        hostKind: 'environment',
        environment,
        ip: request.ip,
      });
      if (principal.dashboardSession) {
        throw new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'invalid_token' } });
      }
      return principal;
    } catch (error) {
      throw error instanceof ApiError && error.items[0]?.code === 'UNAUTHENTICATED'
        ? this.unauthenticated(error)
        : error;
    }
  }

  private async handle(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const hostname = (request.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    const environment = await this.environments.byHost(hostname);
    if (!environment) throw new ApiError({ code: 'NOT_FOUND' });

    const sessionId = headerValue(request, 'mcp-session-id');
    let principal: Principal;
    try {
      principal = await this.authenticate(request, environment);
    } catch (error) {
      // A revoked or expired credential ends the sessions it opened (7.7).
      const existing = sessionId ? this.#sessions.get(sessionId) : undefined;
      const reason = error instanceof ApiError ? error.items[0]?.details?.['reason'] : undefined;
      if (existing && (reason === 'token_revoked' || reason === 'token_expired')) {
        await this.end(existing, 'terminated', 'credential_revoked');
      }
      throw error;
    }
    if (environment.status !== 'active') {
      throw new ApiError({
        code: 'ENVIRONMENT_UNAVAILABLE',
        details: { status: environment.status },
      });
    }
    if (principal.environmentId !== null && principal.environmentId !== environment.id) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { reason: 'environment_not_allowed' },
      });
    }
    const settings = await this.settings.read(environment.id);
    if (!settings.enabled) {
      await this.terminateEnvironment(environment.id);
      throw new ApiError({ code: 'MCP_DISABLED' });
    }
    if (!settings.allowKeyAuth) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'key_auth_disabled' } });
    }

    let session: McpSession | undefined;
    if (sessionId === undefined) {
      if (request.method !== 'POST' || !isInitialize(request.body)) {
        throw new ApiError(
          { code: 'INVALID', details: { reason: 'session_required' } },
          { status: 400 },
        );
      }
      session = await this.open(request, environment, principal, settings, request.body);
    } else {
      session = this.#sessions.get(sessionId);
      // Another credential's session id looks like any unknown one (the client re-initializes).
      if (
        !session ||
        session.closing ||
        session.environment.id !== environment.id ||
        this.owner(principal) !== session.fingerprint
      ) {
        throw new ApiError({ code: 'NOT_FOUND', details: { reason: 'unknown_session' } });
      }
      session.principal = principal;
    }
    this.touch(session);

    // The SDK transport writes the response itself, so Fastify hands the socket over.
    void reply.hijack();
    reply.raw.setHeader('X-Request-Id', request.id);
    await session.transport.handleRequest(request.raw, reply.raw, request.body);
    return reply;
  }

  private owner(principal: Principal): string {
    return `${principal.actor.type}:${principal.actor.id ?? '-'}`;
  }

  private touch(session: McpSession): void {
    const now = Date.now();
    session.lastActivityAt = now;
    if (now - session.lastTouchRecordedAt < TOUCH_INTERVAL_MS) return;
    session.lastTouchRecordedAt = now;
    void this.recorder
      .touched({ id: session.recordId, organizationId: session.environment.organizationId })
      .catch((error: unknown) => {
        this.report(error, 'mcp_session activity could not be recorded');
      });
  }

  private report(error: unknown, what: string): void {
    console.error(`mcp: ${what}`, error);
  }

  /** Plan limits for the session: calls per minute (a lower environment override wins) and concurrency. */
  private async callsPerMinute(organizationId: string, settings: McpSettings): Promise<number> {
    const plan =
      (await this.entitlements.number(organizationId, ENTITLEMENT_CALLS_PER_MINUTE)) ??
      STARTER_CALLS_PER_MINUTE;
    return Math.max(1, Math.min(plan, settings.callsPerMinute ?? plan));
  }

  private async open(
    request: FastifyRequest,
    environment: ResolvedEnvironment,
    principal: Principal,
    settings: McpSettings,
    body: InitializeBody,
  ): Promise<McpSession> {
    const requested = parseToolsetList(
      queryValue(request, 'toolsets') ?? headerValue(request, 'x-mcp-toolsets'),
    );
    if (requested.unknown.length > 0) {
      throw new ApiError({
        code: 'INVALID',
        field: 'toolsets',
        details: { reason: 'unknown_toolset', unknown: requested.unknown },
      });
    }
    const toolsets = requested.keys.length > 0 ? requested.keys : [...settings.defaultToolsets];
    const readOnlyFlag =
      queryValue(request, 'read_only') ?? headerValue(request, 'x-mcp-read-only');

    // Concurrency (9.5.8): per credential and per environment. Counted in this process.
    const mine = [...this.#sessions.values()].filter((s) => s.environment.id === environment.id);
    const maxSessions =
      (await this.entitlements.number(environment.organizationId, ENTITLEMENT_MAX_SESSIONS)) ??
      this.config.maxSessionsPerEnvironment;
    const owner = this.owner(principal);
    if (
      mine.length >= maxSessions ||
      mine.filter((s) => s.fingerprint === owner).length >= this.config.maxSessionsPerCredential
    ) {
      throw new ApiError(
        { code: 'RATE_LIMITED', details: { bucket: 'mcp_session', retry_after: 60 } },
        { headers: { 'Retry-After': '60' } },
      );
    }

    const uuid = newId();
    const id = newSessionId(uuid);
    const callsPerMinute = await this.callsPerMinute(environment.organizationId, settings);
    const session = new McpSession(
      {
        id,
        recordId: uuid,
        principal,
        environment,
        authType: principal.actor.type === 'api_key' ? 'api_key' : 'pat',
        toolsets,
        readOnly: readOnlyFlag === 'true',
        apiVersion: this.gateway.resolveVersion(environment, principal),
        ip: request.ip,
        userAgent: headerValue(request, 'user-agent') ?? null,
        callsPerMinute,
        clientCapabilities: body.params?.capabilities ?? {},
        ...(headerValue(request, 'accept-language') === undefined
          ? {}
          : { acceptLanguage: headerValue(request, 'accept-language') as string }),
      },
      {
        gateway: this.gateway,
        registry: this.registry,
        tools: this.#tools,
        recorder: this.recorder,
        documentationBaseUrl: this.gatewayConfig.documentationBaseUrl,
        confirmations: this.#confirmations,
        policy: async (target) =>
          (await this.settings.read(target.environment.id)).confirmationPolicy,
        admitCall: (target) => this.admitCall(target),
        onError: (error, what) => {
          this.report(error, what);
        },
        ...(this.localizer === undefined
          ? {}
          : {
              localize: (body, header) => (this.localizer as ErrorLocalizer).localize(body, header),
            }),
      },
    );

    const requestedVersion = body.params?.protocolVersion ?? '';
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : LATEST_PROTOCOL_VERSION;
    const server = createSdkServer(
      {
        name: `commerce-${encodePublicId('sto', environment.storeId)}-${environment.id.slice(0, 8)}`,
        version: SERVER_VERSION,
      },
      {
        instructions: `${environment.kind === 'production' ? TEXTS.instructionsLive : TEXTS.instructionsTest} ${TEXTS.instructionsRules}`,
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => id,
      enableJsonResponse: true,
      onsessioninitialized: () => {
        this.#sessions.set(id, session);
        void this.recorder
          .started({
            id: uuid,
            organization_id: environment.organizationId,
            environment_id: environment.id,
            endpoint: 'environment',
            auth_type: session.authType,
            user_account_id: principal.actor.type === 'user' ? principal.actor.id : null,
            api_key_id: principal.actor.type === 'api_key' ? principal.actor.id : null,
            pat_id: null,
            client_name: body.params?.clientInfo?.name?.slice(0, 128) ?? null,
            client_version: body.params?.clientInfo?.version?.slice(0, 128) ?? null,
            protocol_version: protocolVersion,
            client_capabilities: body.params?.capabilities ?? {},
            toolsets,
            read_only: session.readOnly,
            granted_permissions: [...principal.permissions].sort(),
            ip: request.ip,
            user_agent: (headerValue(request, 'user-agent') ?? '').slice(0, 256) || null,
          })
          .catch((error: unknown) => {
            this.report(error, 'mcp_session could not be recorded');
          });
      },
    });
    session.server = server;
    session.transport = transport;
    this.wire(session);
    // A client that closes the connection without DELETE leaves the session to idle expiry.
    transport.onclose = () => {
      if (!session.closing) void this.end(session, 'closed', 'client_closed');
    };
    await server.connect(transport);
    return session;
  }

  private wire(session: McpSession): void {
    const { server } = session;
    server.setRequestHandler(ListToolsRequestSchema, (request) => {
      const all = session.visibleTools();
      const cursor = request.params?.cursor;
      const start = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isInteger(start) || start < 0 || start > all.length) {
        throw new McpError(ErrorCode.InvalidParams, 'Invalid cursor');
      }
      const end = start + TOOLS_PAGE_SIZE;
      return {
        tools: all.slice(start, end),
        ...(end < all.length ? { nextCursor: String(end) } : {}),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, (request) =>
      session.callTool(request.params.name, request.params.arguments),
    );
    server.setRequestHandler(SetLevelRequestSchema, () => ({}));
  }

  /** The per-session call bucket (9.5.8): 60 a minute with a burst of 20, from the plan. */
  private async admitCall(session: McpSession): Promise<void> {
    await this.admitQuota(session);
    try {
      const burst = Math.min(CALL_BURST, session.callsPerMinute);
      const taken = await this.limits.take(
        `mcp_session:${session.environment.id}:${session.recordId}`,
        session.callsPerMinute / 60,
        burst,
        1,
      );
      if (taken.allowed) return;
      const retryAfter = Math.max(1, taken.retryAfterSeconds);
      throw new ApiError(
        { code: 'RATE_LIMITED', details: { bucket: 'mcp_session', retry_after: retryAfter } },
        { headers: { 'Retry-After': String(retryAfter) } },
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // A failing store never takes MCP down (04 §5.1).
      this.report(error, 'rate limit store unavailable, call not limited');
    }
  }

  /** The monthly hard cap of trial plans (9.5.8): `QUOTA_EXCEEDED` with the time the meter resets. */
  private async admitQuota(session: McpSession): Promise<void> {
    try {
      const cap = await this.entitlements.number(
        session.environment.organizationId,
        ENTITLEMENT_MONTHLY_HARD_CAP,
      );
      const resetsAt = await this.quota.admit(session.environment, cap);
      if (resetsAt) {
        throw new ApiError({
          code: 'QUOTA_EXCEEDED',
          details: { meter: 'mcp_calls', limit: cap, resets_at: resetsAt.toISOString() },
        });
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Counting must not take MCP down; the call goes through unmetered.
      this.report(error, 'mcp quota could not be checked, call not limited');
    }
  }

  private async end(
    session: McpSession,
    status: 'closed' | 'expired' | 'terminated',
    reason:
      | 'client_closed'
      | 'idle_timeout'
      | 'max_lifetime'
      | 'terminated_by_admin'
      | 'credential_revoked',
  ): Promise<void> {
    if (session.closing) return;
    session.closing = true;
    this.#sessions.delete(session.id);
    await this.recorder
      .ended(
        { id: session.recordId, organizationId: session.environment.organizationId },
        { status, reason },
      )
      .catch((error: unknown) => {
        this.report(error, 'mcp_session end could not be recorded');
      });
    await session.transport.close().catch(() => undefined);
  }

  /** Expires idle and over-age sessions (7.7). */
  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const session of [...this.#sessions.values()]) {
      if (now - session.startedAt >= this.config.maxLifetimeMs)
        await this.end(session, 'expired', 'max_lifetime');
      else if (now - session.lastActivityAt >= this.config.idleTimeoutMs)
        await this.end(session, 'expired', 'idle_timeout');
    }
  }
}

export { DEFAULT_MCP_CONFIG };
