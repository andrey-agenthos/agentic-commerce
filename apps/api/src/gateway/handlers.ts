import type { ApiError, Operation, OperationRegistry } from '@commerce/contracts';
import type { Scope } from '@commerce/db';
import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { CursorCodec } from '../lists/cursor.js';
import type { StorefrontCache } from '../storefront/cache.js';
import type { Principal, ResolvedEnvironment } from './ports.js';

/** What a handler may read of the HTTP request, for operations that start sessions (F01). */
export type RequestDetails = {
  ip: string;
  userAgent: string | null;
  /** The raw `Cookie` header. */
  cookieHeader: string | undefined;
  /** The raw `Accept-Language` header: the language of server-rendered text (F26 BR-F26-13). */
  acceptLanguage?: string | undefined;
  /** The `Step-Up-Approval` header: the reference of an approval a user gave in the dashboard (F01 BR-F01-52). */
  stepUpApproval?: string | undefined;
  /** Storefront `X-Channel` and `X-Locale` (BR-F04-46, BR-F04-47). */
  channelHeader?: string | undefined;
  localeHeader?: string | undefined;
};

/** Headers a handler adds to a successful response, such as `Set-Cookie`. */
export type ResponseHeaders = {
  append(name: string, value: string): void;
};

/**
 * Throw this from a handler to fail the request but keep what the handler wrote: the transaction
 * commits, then the gateway answers with `error`. For a refusal that must leave a trace, such as
 * the `login.failed` security event (F01 §8.1). An ordinary `ApiError` rolls everything back.
 */
export class CommittedFailure extends Error {
  constructor(readonly error: ApiError) {
    super(error.message, { cause: error });
    this.name = 'CommittedFailure';
  }
}

/**
 * The shopper behind an `X-Customer-Token` on a Storefront request (F04 §8.2, F14 §8.7): F14
 * validates the session before the handler runs. Ids are raw UUIDs.
 */
export type CustomerSessionPrincipal = {
  customerId: string;
  loginId: string;
  sessionId: string;
  kind: 'standard' | 'impersonation';
  impersonatorUserId: string | null;
  expiresAt: Date;
  /** When the session was created: the time of the sign-in that started it. */
  authenticatedAt: Date;
};

/**
 * Validates a customer token inside the environment scope (F14 owns it). Returns the failure
 * instead of throwing it, so the writes it made (an expired session marked, a disabled customer's
 * sessions revoked) commit before the request fails.
 */
export type CustomerTokenValidator = (
  token: string,
  request: { ip: string; userAgent: string | null },
) => Promise<{ ok: true; session: CustomerSessionPrincipal } | { ok: false; error: ApiError }>;

/** What a handler knows about the request. The scope is already open around it (06 TN-08). */
export type OperationContext = {
  /** `req_…`; also the `correlation_id` of every event the handler emits (BR-F04-40). */
  requestId: string;
  /** The operation being run and the SHA-256 (hex) of its canonical parsed input: what a step-up approval is bound to. */
  operation: string;
  inputHash: string;
  principal: Principal;
  scope: Scope;
  /** The environment of the request; null for organization operations. */
  environment: ResolvedEnvironment | null;
  apiVersion: string;
  request: RequestDetails;
  response: ResponseHeaders;
  /** Signs and verifies the pagination cursors of this deployment (8.7). */
  cursors: CursorCodec;
  /** Who the caller acts through, e.g. `{ mcp_session_id }`; handlers pass it as `actorVia` to `emitEvent` (BR-F04-92). */
  via?: Record<string, unknown>;
  /** Storefront operations tag what they render here (F04 §8.16); absent outside an HTTP request. */
  cache?: StorefrontCache;
  /** Storefront only: the signed-in shopper of a valid `X-Customer-Token` (F14 §8.7). */
  customer?: CustomerSessionPrincipal;
};

export type OperationHandler<O extends Operation> = (
  input: z.output<O['input']>,
  context: OperationContext,
) => Promise<z.input<O['output']>>;

/**
 * Where modules bind the code of their operations. The contract lives in `@commerce/contracts`;
 * the handler lives with the module that owns it. A module calls `implement` from `onModuleInit`.
 */
@Injectable()
export class OperationHandlers {
  readonly #byName = new Map<string, OperationHandler<Operation>>();
  #customerTokens: CustomerTokenValidator | undefined;

  /** F14 binds the validator of `X-Customer-Token` (F04 §8.2) from its `onModuleInit`. */
  useCustomerTokens(validator: CustomerTokenValidator): void {
    if (this.#customerTokens) throw new Error('A customer token validator is already bound.');
    this.#customerTokens = validator;
  }

  get customerTokens(): CustomerTokenValidator | undefined {
    return this.#customerTokens;
  }

  implement<O extends Operation>(operation: O, handler: OperationHandler<O>): void {
    if (this.#byName.has(operation.name)) {
      throw new Error(`Operation "${operation.name}" already has a handler.`);
    }
    this.#byName.set(operation.name, handler);
  }

  get(name: string): OperationHandler<Operation> | undefined {
    return this.#byName.get(name);
  }

  /** Fails startup when an operation is declared but nothing serves it, or the reverse. */
  assertComplete(registry: OperationRegistry): void {
    const declared = new Set(registry.list().map((operation) => operation.name));
    const missing = [...declared].filter((name) => !this.#byName.has(name));
    const orphaned = [...this.#byName.keys()].filter((name) => !declared.has(name));
    if (missing.length > 0 || orphaned.length > 0) {
      throw new Error(
        `Operation registry and handlers disagree. Without handler: [${missing.join(', ')}]. Without operation: [${orphaned.join(', ')}].`,
      );
    }
  }
}
