import { z } from 'zod';
import { ERROR_MESSAGES } from './error-messages.js';

/**
 * The standard error codes of 9.3.2 with their HTTP status and whether a retry can help.
 * Where the spec lists two statuses (INVALID 400/422, UNIQUE 409/422, PLAN_LIMIT_EXCEEDED 402/403)
 * the first applicable one for the common case is used; an ApiError can override it.
 */
export const STANDARD_ERROR_CODES = {
  UNAUTHENTICATED: { status: 401, retryable: false },
  MFA_REQUIRED: { status: 401, retryable: false },
  PERMISSION_DENIED: { status: 403, retryable: false },
  INSUFFICIENT_SCOPE: { status: 403, retryable: false },
  IP_NOT_ALLOWED: { status: 403, retryable: false },
  ORIGIN_NOT_ALLOWED: { status: 403, retryable: false },
  CHANNEL_NOT_ALLOWED: { status: 403, retryable: false },
  APP_INACTIVE: { status: 403, retryable: false },
  ENVIRONMENT_UNAVAILABLE: { status: 403, retryable: false },
  MCP_DISABLED: { status: 403, retryable: false },
  NOT_FOUND: { status: 404, retryable: false },
  GONE: { status: 410, retryable: false },
  API_VERSION_SUNSET: { status: 410, retryable: false },
  INVALID: { status: 422, retryable: false },
  REQUIRED: { status: 422, retryable: false },
  UNIQUE: { status: 409, retryable: false },
  TOO_LONG: { status: 422, retryable: false },
  TOO_SHORT: { status: 422, retryable: false },
  OUT_OF_RANGE: { status: 422, retryable: false },
  INVALID_FORMAT: { status: 422, retryable: false },
  INVALID_REFERENCE: { status: 422, retryable: false },
  CONFLICT: { status: 409, retryable: true },
  STATE_TRANSITION: { status: 409, retryable: false },
  DEPENDENCY: { status: 409, retryable: false },
  IDEMPOTENCY_KEY_REUSED: { status: 422, retryable: false },
  IDEMPOTENCY_IN_PROGRESS: { status: 409, retryable: true },
  INVALID_CURSOR: { status: 400, retryable: false },
  UNSUPPORTED_API_VERSION: { status: 400, retryable: false },
  CHANNEL_REQUIRED: { status: 400, retryable: false },
  CHANNEL_INACTIVE: { status: 400, retryable: false },
  LOCALE_NOT_SUPPORTED: { status: 400, retryable: false },
  ENVIRONMENT_REQUIRED: { status: 400, retryable: false },
  QUERY_COST_EXCEEDED: { status: 400, retryable: false },
  QUERY_TOO_COMPLEX: { status: 400, retryable: false },
  TOO_MANY_ITEMS: { status: 400, retryable: false },
  PAYLOAD_TOO_LARGE: { status: 413, retryable: false },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, retryable: false },
  RATE_LIMITED: { status: 429, retryable: true },
  PLAN_LIMIT_EXCEEDED: { status: 402, retryable: false },
  QUOTA_EXCEEDED: { status: 429, retryable: true },
  CONFIRMATION_REQUIRED: { status: 409, retryable: true },
  CONFIRMATION_INVALID: { status: 409, retryable: false },
  CONFIRMATION_DECLINED: { status: 409, retryable: false },
  DRY_RUN_NOT_SUPPORTED: { status: 400, retryable: false },
  EXTENSION_FAILED: { status: 502, retryable: true },
  EXTERNAL_SERVICE_ERROR: { status: 502, retryable: true },
  TIMEOUT: { status: 504, retryable: true },
  STOREFRONT_TRAFFIC_DISABLED: { status: 503, retryable: true },
  MAINTENANCE: { status: 503, retryable: true },
  SERVICE_UNAVAILABLE: { status: 503, retryable: true },
  INTERNAL: { status: 500, retryable: true },
} as const satisfies Record<string, { status: number; retryable: boolean }>;

export type StandardErrorCode = keyof typeof STANDARD_ERROR_CODES;

export function isStandardErrorCode(code: string): code is StandardErrorCode {
  return Object.hasOwn(STANDARD_ERROR_CODES, code);
}

/** A response never lists more than this many field errors (9.3.1). */
export const MAX_ERRORS_PER_RESPONSE = 50;

/** One entry of the response's `errors` array (9.3.1). */
export const ErrorItemSchema = z.object({
  code: z.string(),
  /** JSON path into the operation input, or a header name. */
  field: z.string().optional(),
  /** English text, rendered in the request language once F26 is in. Never contains secrets. */
  message: z.string(),
  message_key: z.string(),
  params: z.record(z.string(), z.string()).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ErrorItem = z.infer<typeof ErrorItemSchema>;

/** The body of every failed response (9.3.1). */
export const ErrorBodySchema = z.object({
  errors: z.array(ErrorItemSchema).min(1).max(MAX_ERRORS_PER_RESPONSE),
  request_id: z.string(),
  documentation_url: z.string(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

type ErrorItemFields = {
  field?: string;
  params?: Record<string, string>;
  details?: Record<string, unknown>;
  /** Overrides `errors.<CODE>` for a domain code's own message. */
  messageKey?: string;
};

/** A standard code has a message and a status of its own; `message` overrides the first. */
export type StandardErrorItem = ErrorItemFields & { code: StandardErrorCode; message?: string };

/** A standard code, or a domain code the owning module documents in its spec, with its message. */
export type ErrorItemInput =
  StandardErrorItem | (ErrorItemFields & { code: string; message: string });

type ApiErrorOptions = { headers?: Record<string, string>; cause?: unknown };

/**
 * The one way to fail an operation. Handlers throw it; the gateway renders the envelope.
 * Domain codes (`INSUFFICIENT_STOCK`) must give `status` and `message`; the types require it.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly items: readonly ErrorItem[];
  /** Extra response headers, e.g. Retry-After. */
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    items: StandardErrorItem | readonly StandardErrorItem[],
    options?: ApiErrorOptions & { status?: number },
  );
  constructor(
    items: ErrorItemInput | readonly ErrorItemInput[],
    options: ApiErrorOptions & { status: number },
  );
  constructor(
    items: ErrorItemInput | readonly ErrorItemInput[],
    options: ApiErrorOptions & { status?: number } = {},
  ) {
    const list = Array.isArray(items)
      ? (items as readonly ErrorItemInput[])
      : [items as ErrorItemInput];
    if (list.length === 0) throw new TypeError('ApiError needs at least one error.');
    const first = list[0] as ErrorItemInput;
    super(first.message ?? messageFor(first.code), { cause: options.cause });
    this.name = 'ApiError';
    this.items = list.slice(0, MAX_ERRORS_PER_RESPONSE).map(toErrorItem);
    this.status = options.status ?? statusFor(first.code);
    this.headers = options.headers ?? {};
  }
}

function messageFor(code: string): string {
  if (isStandardErrorCode(code)) return ERROR_MESSAGES[code];
  throw new TypeError(`Domain error code "${code}" needs an explicit message.`);
}

function statusFor(code: string): number {
  if (isStandardErrorCode(code)) return STANDARD_ERROR_CODES[code].status;
  throw new TypeError(`Domain error code "${code}" needs an explicit status.`);
}

function toErrorItem(input: ErrorItemInput): ErrorItem {
  return {
    code: input.code,
    ...(input.field === undefined ? {} : { field: input.field }),
    message: input.message ?? messageFor(input.code),
    message_key: input.messageKey ?? `errors.${input.code}`,
    ...(input.params === undefined ? {} : { params: input.params }),
    ...(input.details === undefined ? {} : { details: input.details }),
  };
}

/** The response body for an ApiError. `documentationBaseUrl` is `https://docs.{platform}`. */
export function toErrorBody(
  error: ApiError,
  requestId: string,
  documentationBaseUrl: string,
): ErrorBody {
  const code = (error.items[0] as ErrorItem).code;
  return {
    errors: [...error.items],
    request_id: requestId,
    documentation_url: `${documentationBaseUrl}/errors/${code}`,
  };
}

/**
 * Turns Zod issues into field errors with the standard codes, all at once (9.3.1). `input` is the
 * value that was validated; it is only read to tell a missing value from a wrong one.
 */
export function zodErrorToApiError(error: z.ZodError, input: unknown): ApiError {
  const items = error.issues
    .slice(0, MAX_ERRORS_PER_RESPONSE)
    .map((issue) => issueToItem(issue, input));
  return new ApiError(items);
}

/** The value at a path of the validated input; undefined when any step is absent. */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let current = input;
  for (const part of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<PropertyKey, unknown>)[part];
  }
  return current;
}

function fieldPath(path: readonly PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path.reduce<string>((acc, part, index) => {
    if (typeof part === 'number') return `${acc}[${part}]`;
    const key = String(part);
    return index === 0 ? key : `${acc}.${key}`;
  }, '');
}

function issueToItem(issue: z.core.$ZodIssue, input: unknown): StandardErrorItem {
  const field = fieldPath(issue.path);
  const base = field === undefined ? {} : { field };
  switch (issue.code) {
    case 'invalid_type':
      // Zod leaves `issue.input` out, so look the value up: absent is REQUIRED, wrong type INVALID.
      return valueAt(input, issue.path) === undefined
        ? { code: 'REQUIRED', ...base }
        : { code: 'INVALID', ...base, details: { expected: issue.expected } };
    case 'too_small':
      return issue.origin === 'string' || issue.origin === 'array'
        ? { code: 'TOO_SHORT', ...base, details: { min: String(issue.minimum) } }
        : { code: 'OUT_OF_RANGE', ...base, details: { min: String(issue.minimum) } };
    case 'too_big':
      return issue.origin === 'string' || issue.origin === 'array'
        ? { code: 'TOO_LONG', ...base, details: { max: String(issue.maximum) } }
        : { code: 'OUT_OF_RANGE', ...base, details: { max: String(issue.maximum) } };
    case 'invalid_format':
      return { code: 'INVALID_FORMAT', ...base, details: { format: issue.format } };
    case 'invalid_value':
      return { code: 'INVALID', ...base, details: { allowed: issue.values.map(String) } };
    case 'custom':
    case 'invalid_element':
    case 'invalid_key':
    case 'invalid_union':
    case 'not_multiple_of':
    case 'unrecognized_keys':
      return { code: 'INVALID', ...base };
  }
}
