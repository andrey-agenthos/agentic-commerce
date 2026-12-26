import {
  ApiError,
  isStandardErrorCode,
  STANDARD_ERROR_CODES,
  type ErrorItemInput,
  type LayoutIssue,
  type StandardErrorCode,
} from '@commerce/contracts';
import type { Issue } from '@commerce/layouts';

const MESSAGES = {
  LAYOUT_DEFINITIONS_INVALID: ['The layout definitions are not valid.', 422],
  LAYOUT_DEFINITIONS_BREAKING: [
    'The definitions contain breaking changes that affect existing layouts.',
    409,
  ],
  STOREFRONT_CLIENT_UNKNOWN: ['The storefront client does not exist.', 404],
  CHANNEL_NOT_SERVED: ['The storefront client does not serve this channel.', 422],
  TEMPLATE_UNKNOWN: ['The template does not exist in the active definitions.', 422],
  TEMPLATE_TARGET_MISMATCH: ['The template cannot be used for this target.', 422],
  ZONE_UNKNOWN: ['The zone does not exist in the template.', 422],
  ZONE_FIXED: ['The zone is rendered from code and cannot be edited.', 422],
  ZONE_STRUCTURE_LOCKED: ['Only the content of the sections in this zone can change.', 422],
  ZONE_LIMIT: ['The zone has too many or too few sections.', 422],
  SECTION_TYPE_NOT_ALLOWED: ['The zone does not accept this section type.', 422],
  SECTION_TYPE_UNKNOWN: ['The section type does not exist.', 422],
  SECTION_DEPRECATED: ['The section type is deprecated and cannot be added.', 422],
  BLOCK_UNKNOWN: ['The block type does not exist.', 422],
  BLOCK_DEPRECATED: ['The block type is deprecated and cannot be added.', 422],
  LAYOUT_OPTION_UNKNOWN: ['The section does not have this layout option.', 422],
  LAYOUT_OPTION_DEPRECATED: ['The layout option is deprecated and cannot be chosen.', 422],
  SLOT_UNKNOWN: ['The layout option does not have this slot.', 422],
  SLOT_TYPE_NOT_ALLOWED: ['The slot does not accept this block type.', 422],
  SLOT_REQUIRED: ['A required slot is empty.', 422],
  ASSET_CONSTRAINT: ['The asset does not meet the constraints of the field.', 422],
  REFERENCE_NOT_FOUND: ['The referenced item does not exist.', 422],
  REFERENCE_UNPUBLISHED: ['The referenced item is not published.', 422],
  LINK_SCHEME_FORBIDDEN: ['The link uses a scheme that is not allowed.', 422],
  NEEDS_ATTENTION: [
    'The draft no longer fits the active definitions and must be fixed before publishing.',
    409,
  ],
  INVALID_PREVIEW_TOKEN: ['The preview token is invalid or has expired.', 403],
} as const;

export type LayoutErrorCode = keyof typeof MESSAGES;

const isLayoutCode = (code: string): code is LayoutErrorCode => Object.hasOwn(MESSAGES, code);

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

const codeOf = (code: string): LayoutErrorCode | StandardErrorCode =>
  isLayoutCode(code) || isStandardErrorCode(code) ? code : 'INVALID';

/** A document issue as the API shows it: `errors[]` of `validate`, `warnings[]` of every write. */
export function presentIssue(issue: Issue): LayoutIssue {
  const code = codeOf(issue.code);
  return {
    code,
    field: issue.path,
    message_key: `errors.${code}`,
    ...(issue.details ? { details: issue.details } : {}),
  };
}

/**
 * The issues of a rejected draft write (BR-F27-10): one error per issue, `field` is the document
 * path (`zones.top[0].slots.a`) on every write path, whole-document or granular.
 */
export function documentIssues(issues: readonly Issue[]): ApiError {
  const items = issues.slice(0, 50).map((issue): ErrorItemInput => {
    const code = codeOf(issue.code);
    const rest = {
      ...(issue.path === '' ? {} : { field: issue.path }),
      messageKey: `errors.${code}`,
      details: issue.details ?? {},
    };
    return isLayoutCode(code) ? { code, message: MESSAGES[code][0], ...rest } : { code, ...rest };
  });
  const first = codeOf(issues[0]?.code ?? 'INVALID');
  const status = isLayoutCode(first) ? MESSAGES[first][1] : STANDARD_ERROR_CODES[first].status;
  return new ApiError(items, { status });
}

export function invalid(
  field: string,
  reason: string,
  code: StandardErrorCode = 'INVALID',
): ApiError {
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
