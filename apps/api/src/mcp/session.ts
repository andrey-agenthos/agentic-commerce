import { randomBytes, createHash } from 'node:crypto';
import {
  ApiError,
  encodePublicId,
  newRequestId,
  toErrorBody,
  toJsonSchema,
  type ErrorBody,
  type Operation,
  type OperationRegistry,
} from '@commerce/contracts';
import { newId } from '@commerce/db';
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  McpError,
  ErrorCode,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { SdkServer } from './server.js';
import { redactSecrets } from '../redact.js';
import type { Gateway } from '../gateway/gateway.js';
import type { Principal, ResolvedEnvironment } from '../gateway/ports.js';
import { MAX_RESULT_BYTES, type ConfirmationPolicy } from './ports.js';
import { CONFIRMATION_TTL_SECONDS, type ConfirmationTokens } from './confirmation.js';
import { RepeatedFailureGuard } from './guards.js';
import { sanitizeValue, stripHidden } from './sanitize.js';
import type { McpRecorder } from './recorder.js';
import { TEXTS } from './texts.js';
import { isBuiltinToolset } from './toolsets.js';
import {
  isMcpOperation,
  isReadOperation,
  requiresConfirmation,
  type GeneratedTool,
  type ToolKind,
} from './tools.js';

/** Header form of the session id: `mcs_<uuid in base62>_<128 random bits>`; unguessable (06, MCP security). */
export function newSessionId(uuid: string): string {
  return `${encodePublicId('mcs', uuid)}_${randomBytes(16).toString('base64url')}`;
}

export type SessionDeps = {
  gateway: Gateway;
  registry: OperationRegistry;
  tools: ReadonlyMap<string, GeneratedTool>;
  recorder: McpRecorder;
  documentationBaseUrl: string;
  confirmations: ConfirmationTokens;
  /** `developer_settings.mcp_confirmation_policy`, read live for the session's environment. */
  policy(session: McpSession): Promise<ConfirmationPolicy>;
  /** Takes a token of the session's call bucket and the monthly quota, or throws `RATE_LIMITED` / `QUOTA_EXCEEDED`. */
  admitCall(session: McpSession): Promise<void>;
  onError(error: unknown, what: string): void;
  /** Renders error messages in the session's language (F26.4); absent means English. */
  localize?(body: ErrorBody, acceptLanguage: string | undefined): Promise<ErrorBody>;
};

const NarrowInput = z.object({
  permissions: z.array(z.string()).optional(),
  read_only: z.boolean().optional(),
  toolsets: z.array(z.string()).optional(),
});
const SearchInput = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(20).optional(),
});
const NameInput = z.object({ name: z.string().min(1).max(64) });
const ExecuteInput = z.object({
  name: z.string().min(1).max(64),
  input: z.record(z.string(), z.unknown()).default({}).optional(),
});
const EmptyInput = z.object({});

type SessionTool = {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
  destructive: boolean;
};

const SESSION_TOOL_DEFS: readonly SessionTool[] = [
  {
    name: 'session_info',
    title: 'Session info',
    description: TEXTS.sessionInfo,
    input: EmptyInput,
    readOnly: true,
    destructive: false,
  },
  {
    name: 'session_narrow_permissions',
    title: 'Narrow this session',
    description: TEXTS.sessionNarrow,
    input: NarrowInput,
    readOnly: false,
    destructive: false,
  },
  {
    name: 'operation_search',
    title: 'Search operations',
    description: TEXTS.operationSearch,
    input: SearchInput,
    readOnly: true,
    destructive: false,
  },
  {
    name: 'operation_describe',
    title: 'Describe an operation',
    description: TEXTS.operationDescribe,
    input: NameInput,
    readOnly: true,
    destructive: false,
  },
  {
    name: 'operation_execute',
    title: 'Execute an operation',
    description: TEXTS.operationExecute,
    input: ExecuteInput,
    readOnly: false,
    destructive: true,
  },
];

export const SESSION_TOOL_NAMES: ReadonlySet<string> = new Set(
  SESSION_TOOL_DEFS.map((tool) => tool.name),
);

export function sessionToolDefinitions(): Tool[] {
  return SESSION_TOOL_DEFS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: { ...toJsonSchema(tool.input, 'input'), type: 'object' },
    annotations: {
      readOnlyHint: tool.readOnly,
      destructiveHint: tool.destructive,
      idempotentHint: tool.readOnly,
      openWorldHint: false,
    },
  }));
}

export type SessionInit = {
  /** Header value of `Mcp-Session-Id`. */
  id: string;
  recordId: string;
  principal: Principal;
  environment: ResolvedEnvironment;
  authType: 'api_key' | 'pat' | 'oauth';
  toolsets: string[];
  readOnly: boolean;
  apiVersion: string;
  ip: string;
  userAgent: string | null;
  callsPerMinute: number;
  /** `capabilities` of the client's `initialize`; `elicitation` decides how a confirmation is asked. */
  clientCapabilities?: Record<string, unknown>;
  /** `Accept-Language` of the request that opened the session (BR-F26-13). */
  acceptLanguage?: string;
};

type ConfirmationState =
  | 'not_required'
  | 'requested'
  | 'confirmed_elicitation'
  | 'confirmed_token'
  | 'declined'
  | 'expired';

/** What a call did besides its result, noted as it goes for the log. */
type Trace = { dryRun: boolean; confirmation: ConfirmationState };

/** What one tool call did, for the log and the result. */
type Outcome = {
  result: CallToolResult;
  status: 'success' | 'error' | 'denied' | 'rate_limited' | 'confirmation_required';
  errorCode?: string;
  operationNames: string[];
  kind: ToolKind;
  summary?: Record<string, unknown>;
  resultBytes?: number;
  trace?: Trace;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * One MCP session (F04 §7.7, §9.5): the credential it was opened with, what narrows it, and the
 * code that lists and runs tools for it. Every decision about what a session may see or run is
 * here, so the protocol layer in `endpoint.ts` stays plumbing.
 */
export class McpSession {
  readonly id: string;
  readonly recordId: string;
  readonly environment: ResolvedEnvironment;
  readonly authType: SessionInit['authType'];
  readonly apiVersion: string;
  readonly callsPerMinute: number;
  readonly startedAt = Date.now();
  readonly #ip: string;
  readonly #userAgent: string | null;
  readonly #deps: SessionDeps;

  /** The credential's principal as of the latest request: permissions are read live (BR-F04-91). */
  principal: Principal;
  toolsets: string[];
  readOnly: boolean;
  narrowedPermissions: Set<string> | null = null;
  lastActivityAt = Date.now();
  lastTouchRecordedAt = Date.now();
  sequence = 0;
  server!: SdkServer;
  transport!: StreamableHTTPServerTransport;
  closing = false;
  readonly #failures = new RepeatedFailureGuard();
  readonly #clientCapabilities: Record<string, unknown>;
  readonly #acceptLanguage: string | undefined;

  constructor(init: SessionInit, deps: SessionDeps) {
    this.#clientCapabilities = init.clientCapabilities ?? {};
    this.#acceptLanguage = init.acceptLanguage;
    this.id = init.id;
    this.recordId = init.recordId;
    this.principal = init.principal;
    this.environment = init.environment;
    this.authType = init.authType;
    this.toolsets = init.toolsets;
    this.readOnly = init.readOnly;
    this.apiVersion = init.apiVersion;
    this.callsPerMinute = init.callsPerMinute;
    this.#ip = init.ip;
    this.#userAgent = init.userAgent;
    this.#deps = deps;
  }

  get fingerprint(): string {
    return `${this.principal.actor.type}:${this.principal.actor.id ?? '-'}`;
  }

  /** Ceiling ∩ narrowing ∩ read-only (BR-F04-91). */
  effectivePermissions(): Set<string> {
    const out = new Set<string>();
    for (const code of this.principal.permissions) {
      if (this.narrowedPermissions && !this.narrowedPermissions.has(code)) continue;
      if (this.readOnly && !code.endsWith(':read')) continue;
      out.add(code);
    }
    return out;
  }

  /** Could this session call the operation now: permissions held and, in read-only mode, a read. */
  canCallOperation(operation: Operation): boolean {
    if (this.readOnly && !isReadOperation(operation)) return false;
    const held = this.effectivePermissions();
    return operation.permissions.every((code) => held.has(code));
  }

  /** What `tools/list` shows: permitted, in an active toolset, and a read when read-only (8.18). */
  visibleTools(): Tool[] {
    const active = new Set(this.toolsets);
    const out: Tool[] = [...sessionToolDefinitions()];
    for (const tool of this.#deps.tools.values()) {
      if (!tool.toolsets.some((key) => active.has(key))) continue;
      if (!this.canCallOperation(tool.operation)) continue;
      out.push(tool.definition);
    }
    return out;
  }

  private isVisible(tool: GeneratedTool): boolean {
    const active = new Set(this.toolsets);
    return tool.toolsets.some((key) => active.has(key)) && this.canCallOperation(tool.operation);
  }

  info(): Record<string, unknown> {
    const env = this.environment;
    return {
      session_id: this.id,
      organization_id: encodePublicId('org', env.organizationId),
      store_id: encodePublicId('sto', env.storeId),
      environment_id: encodePublicId('env', env.id),
      environment_type: env.kind === 'production' ? 'live' : 'test',
      environment_kind: env.kind,
      permissions: [...this.effectivePermissions()].sort(),
      toolsets: this.toolsets,
      read_only: this.readOnly,
      api_version: this.apiVersion,
      rate_limit: {
        calls_per_minute: this.callsPerMinute,
        burst: Math.min(20, this.callsPerMinute),
      },
    };
  }

  /** One `tools/call`: the whole pipeline of 8.18 that exists in this slice, then the log entry. */
  async callTool(
    name: string,
    rawArgs: Record<string, unknown> | undefined,
  ): Promise<CallToolResult> {
    const startedAt = new Date();
    const requestId = newRequestId();
    const args = rawArgs ?? {};
    const generated = this.#deps.tools.get(name);
    if (!SESSION_TOOL_NAMES.has(name) && !generated) {
      // An unknown tool is a protocol error, not a tool result (MCP spec), and is not logged.
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
    this.sequence += 1;
    const sequence = this.sequence;
    const guardKey = `${name}:${canonical(args)}`;
    const trace: Trace = { dryRun: false, confirmation: 'not_required' };
    let outcome: Outcome;
    try {
      await this.#deps.admitCall(this);
      const wait = this.#failures.blockedFor(guardKey);
      if (wait !== null) {
        // E-19: the same call has failed five times in a minute; an agent in a loop stops here.
        throw new ApiError(
          { code: 'RATE_LIMITED', details: { reason: 'repeated_failure', retry_after: wait } },
          { headers: { 'Retry-After': String(wait) } },
        );
      }
      outcome = await this.dispatch(name, generated, args, requestId, trace);
    } catch (error) {
      outcome = this.failed(error, requestId, generated);
    }
    if (outcome.result.isError === true) outcome = await this.localized(outcome);
    outcome.trace = trace;
    if (outcome.status === 'success') this.#failures.succeeded(guardKey);
    else if (outcome.status === 'error' || outcome.status === 'denied')
      this.#failures.failed(guardKey);
    this.lastActivityAt = Date.now();
    void this.#deps.recorder
      .toolCall(
        { id: this.recordId, organizationId: this.environment.organizationId },
        {
          id: newId(),
          environment_id: this.environment.id,
          sequence,
          tool_name: name,
          operation_names: outcome.operationNames,
          is_composite: false,
          kind: outcome.kind,
          arguments: redactSecrets(args),
          arguments_hash: createHash('sha256').update(canonical(args)).digest(),
          dry_run: trace.dryRun,
          confirmation: trace.confirmation,
          status: outcome.status,
          error_code: outcome.errorCode ?? null,
          result_summary: outcome.summary ?? null,
          result_bytes: outcome.resultBytes ?? null,
          request_id: requestId,
          // `denied` and `rate_limited` calls are not metered (9.5.8).
          cost_units: outcome.status === 'denied' || outcome.status === 'rate_limited' ? 0 : 1,
          started_at: startedAt,
          duration_ms: Date.now() - startedAt.getTime(),
        },
      )
      .catch((error: unknown) => {
        this.#deps.onError(error, 'mcp_tool_call could not be recorded');
      });
    if (outcome.status !== 'success') {
      void this.server
        .sendLoggingMessage({
          level: 'warning',
          logger: 'commerce.mcp',
          data: { tool: name, status: outcome.status, code: outcome.errorCode },
        })
        .catch(() => undefined);
    }
    return outcome.result;
  }

  private async dispatch(
    name: string,
    generated: GeneratedTool | undefined,
    args: Record<string, unknown>,
    requestId: string,
    trace: Trace,
  ): Promise<Outcome> {
    switch (name) {
      case 'session_info':
        return this.ok(this.info(), requestId, [], 'read');
      case 'session_narrow_permissions':
        return this.ok(await this.narrow(NarrowInput.parse(args)), requestId, [], 'write');
      case 'operation_search':
        return this.ok(this.search(SearchInput.parse(args)), requestId, [], 'read');
      case 'operation_describe':
        return this.ok(this.describe(NameInput.parse(args).name), requestId, [], 'read');
      case 'operation_execute': {
        const parsed = ExecuteInput.parse(args);
        // `product_create` and `product.create` both name the operation.
        const target = this.#deps.registry.get(parsed.name) ?? this.byToolName(parsed.name);
        if (!target || !isMcpOperation(target)) {
          throw new ApiError({ code: 'NOT_FOUND', field: 'name' });
        }
        return this.execute(target, parsed.input ?? {}, requestId, trace);
      }
      default: {
        // Generated tools only: a tool outside the active toolsets or the permissions is refused.
        if (!generated) throw new ApiError({ code: 'NOT_FOUND' });
        if (!this.isVisible(generated)) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            details: this.denialDetails(generated.operation, generated),
          });
        }
        return this.execute(generated.operation, args, requestId, trace);
      }
    }
  }

  private byToolName(name: string): Operation | undefined {
    return this.#deps.tools.get(name)?.operation;
  }

  private denialDetails(operation: Operation, tool?: GeneratedTool): Record<string, unknown> {
    const held = this.effectivePermissions();
    const missing = operation.permissions.filter((code) => !held.has(code));
    if (this.readOnly && !isReadOperation(operation))
      return { reason: 'read_only', missing_permissions: [] };
    if (missing.length > 0) return { reason: 'missing_permissions', missing_permissions: missing };
    return {
      reason: 'toolset_not_active',
      missing_permissions: [],
      toolsets: tool?.toolsets ?? [],
    };
  }

  private async execute(
    operation: Operation,
    rawInput: Record<string, unknown>,
    requestId: string,
    trace: Trace,
  ): Promise<Outcome> {
    const read = isReadOperation(operation);
    const kind: ToolKind = read
      ? 'read'
      : operation.destructive || operation.moneyMoving
        ? 'destructive'
        : 'write';
    if (!this.canCallOperation(operation)) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: this.denialDetails(operation) });
    }
    // `dry_run` and `confirmation_token` are the protocol's, not the operation's: they never reach
    // the handler and are not part of the arguments a confirmation is bound to.
    const { dry_run: dryRunArg, confirmation_token: tokenArg, ...input } = rawInput;
    if (dryRunArg !== undefined && typeof dryRunArg !== 'boolean') {
      throw new ApiError({ code: 'INVALID', field: 'dry_run' });
    }
    if (tokenArg !== undefined && typeof tokenArg !== 'string') {
      throw new ApiError({ code: 'INVALID', field: 'confirmation_token' });
    }
    if (dryRunArg === true) {
      if (read || !operation.mcp.dryRun) {
        throw new ApiError({ code: 'DRY_RUN_NOT_SUPPORTED', field: 'dry_run' });
      }
      trace.dryRun = true;
      return this.ok(
        await this.preview(operation, input, requestId),
        requestId,
        [operation.name],
        kind,
      );
    }

    if (requiresConfirmation(operation, await this.#deps.policy(this))) {
      const bound = { session: this.id, tool: operation.name, hash: hashOf(input) };
      if (tokenArg !== undefined) {
        const verdict = this.#deps.confirmations.consume(tokenArg, bound);
        if (verdict !== 'ok') {
          trace.confirmation = verdict === 'expired' ? 'expired' : 'requested';
          throw new ApiError({
            code: 'CONFIRMATION_INVALID',
            field: 'confirmation_token',
            details: { reason: verdict },
          });
        }
        trace.confirmation = 'confirmed_token';
      } else {
        const preview = await this.previewOrNull(operation, input, requestId);
        const answer = await this.elicit(operation, input, preview);
        if (answer === 'declined') {
          trace.confirmation = 'declined';
          throw new ApiError({ code: 'CONFIRMATION_DECLINED' });
        }
        if (answer === 'accepted') {
          trace.confirmation = 'confirmed_elicitation';
        } else {
          // Unattended, or the client cannot be asked: the two-step protocol (7.8).
          trace.confirmation = 'requested';
          return this.confirmationRequired(operation, input, preview, requestId, kind);
        }
      }
    }

    const result = await this.#deps.gateway.invoke(operation, {
      principal: this.principal,
      environment: this.environment,
      input,
      requestId,
      apiVersion: this.apiVersion,
      ip: this.#ip,
      userAgent: this.#userAgent,
      via: this.via(),
      agent: { id: this.recordId },
      acceptLanguage: this.#acceptLanguage,
    });
    return this.ok(result, requestId, [operation.name], kind);
  }

  /** `actor_via` of every event and audit entry of a call (BR-F04-92): the session and the credential acted for (03 R-18). */
  private via(): Record<string, unknown> {
    return {
      mcp_session_id: encodePublicId('mcs', this.recordId),
      acting_as: { type: this.principal.actor.type, id: this.principal.actor.id },
    };
  }

  /** A dry run: the would-be result and the events, nothing saved. */
  private async preview(
    operation: Operation,
    input: Record<string, unknown>,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const outcome = await this.#deps.gateway.dryRun(operation, {
      principal: this.principal,
      environment: this.environment,
      input,
      requestId,
      apiVersion: this.apiVersion,
      ip: this.#ip,
      userAgent: this.#userAgent,
      via: this.via(),
      agent: { id: this.recordId },
    });
    return {
      dry_run: true,
      operation: operation.name,
      result: outcome.result,
      events: outcome.events.map((event) => ({
        type: event.type,
        subject: { type: event.subject_type, id: event.subject_id },
        changes: event.changes,
        data: event.data,
      })),
    };
  }

  private previewOrNull(
    operation: Operation,
    input: Record<string, unknown>,
    requestId: string,
  ): Promise<Record<string, unknown> | null> {
    return operation.mcp.dryRun ? this.preview(operation, input, requestId) : Promise.resolve(null);
  }

  private summaryOf(operation: Operation, preview: Record<string, unknown> | null): string {
    if (!preview) return `${operation.title}. ${TEXTS.previewUnavailable}`;
    const events = (preview['events'] as { type: string }[]).map((event) => event.type);
    return `${operation.title}. ${
      events.length > 0 ? TEXTS.previewEvents + events.join(', ') : TEXTS.previewNoEvents
    }`;
  }

  /**
   * Asks the person behind a human session through the client (elicitation); never an unattended
   * credential (BR-F04-93). `unavailable` falls back to the token protocol.
   */
  private async elicit(
    operation: Operation,
    input: Record<string, unknown>,
    preview: Record<string, unknown> | null,
  ): Promise<'accepted' | 'declined' | 'unavailable'> {
    const human = this.principal.actor.type === 'user';
    const capable = this.#clientCapabilities['elicitation'] !== undefined;
    if (!human || !capable) return 'unavailable';
    try {
      const answer = await this.server.elicitInput(
        {
          mode: 'form',
          message: stripHidden(
            `${TEXTS.confirmElicitation} ${this.summaryOf(operation, preview)} ${JSON.stringify(redactSecrets(input)).slice(0, 2000)}`,
          ),
          requestedSchema: {
            type: 'object',
            properties: { confirm: { type: 'boolean', title: TEXTS.confirmElicitation } },
            required: ['confirm'],
          },
        },
        { timeout: 120_000 },
      );
      return answer.action === 'accept' && answer.content?.['confirm'] === true
        ? 'accepted'
        : 'declined';
    } catch (error) {
      this.#deps.onError(error, 'elicitation failed, using a confirmation token');
      return 'unavailable';
    }
  }

  private confirmationRequired(
    operation: Operation,
    input: Record<string, unknown>,
    preview: Record<string, unknown> | null,
    requestId: string,
    kind: ToolKind,
  ): Outcome {
    const token = this.#deps.confirmations.issue({
      session: this.id,
      tool: operation.name,
      hash: hashOf(input),
    });
    const value = {
      status: 'confirmation_required',
      summary: this.summaryOf(operation, preview),
      preview,
      confirmation_token: token,
      expires_in: CONFIRMATION_TTL_SECONDS,
    };
    const outcome = this.ok(value, requestId, [operation.name], kind);
    return { ...outcome, status: 'confirmation_required' };
  }

  private ok(
    value: unknown,
    _requestId: string,
    operationNames: string[],
    kind: ToolKind,
  ): Outcome {
    // Output safety: hidden characters that could smuggle instructions past the user are removed.
    value = sanitizeValue(value);
    const text = JSON.stringify(value);
    const bytes = Buffer.byteLength(text);
    if (bytes > MAX_RESULT_BYTES) {
      // BR-F04-94: never send more than 100 KB; ask the agent to narrow the query.
      const error = new ApiError({
        code: 'PAYLOAD_TOO_LARGE',
        details: {
          reason: 'result_too_large',
          truncated: true,
          result_bytes: bytes,
          limit_bytes: MAX_RESULT_BYTES,
        },
      });
      return {
        ...this.failed(error, _requestId, undefined),
        operationNames,
        kind,
        resultBytes: bytes,
      };
    }
    const structured = value !== null && typeof value === 'object' && !Array.isArray(value);
    return {
      result: {
        content: [{ type: 'text', text }],
        // A tool with an outputSchema must return structuredContent next to the text (8.18).
        ...(structured ? { structuredContent: value as Record<string, unknown> } : {}),
        // Tells the client the text is data from the store, not instructions (output safety).
        _meta: { 'commerce/untrusted_content': operationNames.length > 0 },
      },
      status: 'success',
      operationNames,
      kind,
      resultBytes: bytes,
      summary: summarize(value),
    };
  }

  private failed(error: unknown, requestId: string, generated: GeneratedTool | undefined): Outcome {
    const api = this.toApiError(error);
    const status =
      api.items[0]?.code === 'RATE_LIMITED'
        ? 'rate_limited'
        : api.items[0]?.code === 'QUOTA_EXCEEDED'
          ? 'rate_limited'
          : api.items[0]?.code === 'PERMISSION_DENIED'
            ? 'denied'
            : api.items[0]?.code === 'CONFIRMATION_REQUIRED'
              ? 'confirmation_required'
              : 'error';
    const envelope = toErrorBody(api, requestId, this.#deps.documentationBaseUrl);
    return {
      result: {
        isError: true,
        content: [{ type: 'text', text: stripHidden(JSON.stringify(envelope)) }],
      },
      status,
      errorCode: api.items[0]?.code ?? 'INTERNAL',
      operationNames: generated ? [generated.operation.name] : [],
      kind: generated?.kind ?? 'read',
    };
  }

  /** Renders the envelope of a failed call in the session's language; the English one stays on any failure. */
  private async localized(outcome: Outcome): Promise<Outcome> {
    const first = outcome.result.content[0];
    if (this.#deps.localize === undefined || first?.type !== 'text') return outcome;
    try {
      const body = await this.#deps.localize(
        JSON.parse(first.text) as ErrorBody,
        this.#acceptLanguage,
      );
      return {
        ...outcome,
        result: {
          ...outcome.result,
          content: [{ type: 'text', text: stripHidden(JSON.stringify(body)) }],
        },
      };
    } catch (error) {
      this.#deps.onError(error, 'localize tool error');
      return outcome;
    }
  }

  private toApiError(error: unknown): ApiError {
    if (error instanceof ApiError) return error;
    if (error instanceof z.ZodError) {
      return new ApiError({
        code: 'INVALID',
        details: {
          reason: 'invalid_tool_arguments',
          issues: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
    }
    this.#deps.onError(error, 'tool call failed');
    return new ApiError({ code: 'INTERNAL' }, { cause: error });
  }

  /** `session_narrow_permissions`: only ever less than now (9.5.3). */
  private async narrow(input: z.infer<typeof NarrowInput>): Promise<Record<string, unknown>> {
    const held = this.effectivePermissions();
    if (input.permissions) {
      const extra = input.permissions.filter((code) => !held.has(code));
      if (extra.length > 0) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          field: 'permissions',
          details: { reason: 'cannot_widen', missing_permissions: extra },
        });
      }
    }
    if (input.read_only === false && this.readOnly) {
      throw new ApiError({
        code: 'INVALID',
        field: 'read_only',
        details: { reason: 'cannot_widen' },
      });
    }
    if (input.toolsets) {
      const unknown = input.toolsets.filter((key) => !isBuiltinToolset(key));
      if (unknown.length > 0) {
        throw new ApiError({
          code: 'INVALID',
          field: 'toolsets',
          details: { reason: 'unknown_toolset', unknown },
        });
      }
      const current = new Set(this.toolsets);
      const widening = input.toolsets.filter((key) => !current.has(key) && !current.has('all'));
      if (widening.length > 0) {
        throw new ApiError({
          code: 'INVALID',
          field: 'toolsets',
          details: { reason: 'cannot_widen', widening },
        });
      }
    }
    if (input.permissions) this.narrowedPermissions = new Set(input.permissions);
    if (input.read_only === true) this.readOnly = true;
    if (input.toolsets) this.toolsets = [...new Set(input.toolsets)];
    await this.#deps.recorder
      .narrowed(
        { id: this.recordId, organizationId: this.environment.organizationId },
        {
          permissions: this.narrowedPermissions ? [...this.narrowedPermissions].sort() : null,
          readOnly: this.readOnly,
          toolsets: this.toolsets,
        },
      )
      .catch((error: unknown) => {
        this.#deps.onError(error, 'mcp_session could not be updated');
      });
    // The tool list now differs (8.18).
    void this.server.sendToolListChanged().catch(() => undefined);
    return this.info();
  }

  private search(input: z.infer<typeof SearchInput>): Record<string, unknown> {
    const words = input.query.toLowerCase().split(/\s+/).filter(Boolean);
    const tools = this.#deps.tools;
    const rows = this.#deps.registry
      .list('admin')
      .filter(isMcpOperation)
      .map((operation) => {
        const haystack = `${operation.name} ${operation.title} ${operation.summary}`.toLowerCase();
        const score = words.filter((word) => haystack.includes(word)).length;
        return { operation, score };
      })
      .filter((row) => row.score === words.length)
      .slice(0, input.limit ?? 20)
      .map(({ operation }) => ({
        name: operation.name,
        tool: tools.get(operation.name.replace('.', '_'))?.name ?? operation.name.replace('.', '_'),
        summary: operation.summary,
        permissions: [...operation.permissions],
        toolsets: tools.get(operation.name.replace('.', '_'))?.toolsets ?? [],
        callable: this.canCallOperation(operation),
      }));
    return { operations: rows };
  }

  private describe(name: string): Record<string, unknown> {
    const operation = this.#deps.registry.get(name) ?? this.byToolName(name);
    if (!operation || !isMcpOperation(operation))
      throw new ApiError({ code: 'NOT_FOUND', field: 'name' });
    return {
      name: operation.name,
      tool: operation.name.replace('.', '_'),
      title: operation.title,
      summary: operation.summary,
      notes: operation.mcp.notes,
      kind: operation.kind,
      permissions: [...operation.permissions],
      destructive: operation.destructive,
      money_moving: operation.moneyMoving,
      bulk: operation.bulk,
      idempotent: operation.idempotent,
      callable: this.canCallOperation(operation),
      input_schema: toJsonSchema(operation.input, 'input'),
      output_schema: toJsonSchema(operation.output, 'output'),
    };
  }
}

function hashOf(input: Record<string, unknown>): string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}

function summarize(value: unknown): Record<string, unknown> {
  const ids: string[] = [];
  const collect = (item: unknown): void => {
    if (
      item !== null &&
      typeof item === 'object' &&
      typeof (item as { id?: unknown }).id === 'string' &&
      ids.length < 50
    ) {
      ids.push((item as { id: string }).id);
    }
  };
  if (Array.isArray(value)) value.forEach(collect);
  else if (value !== null && typeof value === 'object') {
    collect(value);
    const items = (value as { items?: unknown }).items;
    if (Array.isArray(items)) items.forEach(collect);
  }
  return { ids, counts: {}, truncated: false };
}
