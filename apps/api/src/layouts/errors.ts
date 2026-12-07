import { ApiError } from '@commerce/contracts';

const MESSAGES = {
  LAYOUT_DEFINITIONS_INVALID: ['The layout definitions are not valid.', 422],
  LAYOUT_DEFINITIONS_BREAKING: [
    'The definitions contain breaking changes that affect existing layouts.',
    409,
  ],
  STOREFRONT_CLIENT_UNKNOWN: ['The storefront client does not exist.', 404],
} as const;

export type LayoutErrorCode = keyof typeof MESSAGES;

/** A domain error of F27 §9: its own message key `errors.<CODE>`. */
export function layoutError(
  code: LayoutErrorCode,
  field?: string,
  details: Record<string, unknown> = {},
): ApiError {
  const [message, status] = MESSAGES[code];
  return new ApiError(
    {
      code,
      ...(field === undefined ? {} : { field }),
      message,
      messageKey: `errors.${code}`,
      details,
    },
    { status },
  );
}

/** One error item per definition issue, with the path in `details`. */
export function invalidDefinitions(
  issues: readonly { code: string; path: string; details?: Record<string, unknown> | undefined }[],
): ApiError {
  const items = issues.slice(0, 50).map((issue) => ({
    code: 'LAYOUT_DEFINITIONS_INVALID',
    field: `definitions${issue.path === '' ? '' : `.${issue.path}`}`,
    message: 'The layout definitions are not valid.',
    messageKey: 'errors.LAYOUT_DEFINITIONS_INVALID',
    details: { issue: issue.code, ...(issue.details ?? {}) },
  }));
  return new ApiError(items, { status: 422 });
}

export function invalid(field: string, reason: string, code = 'INVALID'): ApiError {
  return new ApiError({ code, field, details: { reason } });
}

/** A Postgres unique violation (23505), unwrapped from drizzle's query error. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === '23505') return true;
    current = candidate.cause;
  }
  return false;
}
