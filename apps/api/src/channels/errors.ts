import { ApiError, type StandardErrorCode } from '@commerce/contracts';

const MESSAGES = {
  CHANNEL_NOT_FOUND: ['The channel does not exist.', 404],
  CHANNEL_SLUG_IMMUTABLE: ['The slug of a channel cannot change after its first activation.', 422],
  CHANNEL_CODE_IMMUTABLE: ['The code is used in number formats and cannot change any more.', 422],
  CHANNEL_CURRENCY_LOCKED: ['The currency cannot change while the channel has orders.', 422],
  CHANNEL_DEFAULT_COUNTRY_REQUIRED: ['The default country must be one of the countries.', 422],
  CHANNEL_DEFAULT_LOCALE_REQUIRED: ['The default locale must be one of the locales.', 422],
  CHANNEL_CURRENCY_INACTIVE: ['The currency is not available for new channels.', 422],
  COUNTRY_INACTIVE: ['The country is not available.', 422],
  LOCALE_NOT_ENABLED: ['The locale is not enabled for this environment.', 422],
  CHANNEL_NOT_READY: ['The channel is not ready to be activated.', 409],
  SETTINGS_INCOMPLETE: ['The store settings are incomplete.', 409],
  CHANNEL_INACTIVE: ['The default channel must be an active channel.', 409],
  CHANNEL_BEING_DELETED: ['The channel is being deleted.', 409],
  CHANNEL_IS_DEFAULT: ['The default channel cannot be deleted.', 409],
  CHANNEL_ACTIVE: ['Deactivate the channel first or pass force_deactivate.', 409],
  CHANNEL_HAS_ORDERS: [
    'The channel has orders, checkouts or transactions: give a channel to move them to.',
    409,
  ],
  CHANNEL_MIGRATION_CURRENCY_MISMATCH: [
    'Orders can only move to a channel with the same currency.',
    422,
  ],
  URL_TEMPLATE_UNKNOWN_PLACEHOLDER: [
    'The URL template uses a placeholder that is not allowed.',
    422,
  ],
  URL_TEMPLATE_SYNTAX: ['The URL template has a malformed placeholder.', 422],
  URL_TEMPLATE_INVALID: ['The URL template does not render to a valid URL.', 422],
  URL_TEMPLATE_MISSING: ['The channel and the store define no such URL template.', 422],
  URL_TEMPLATE_VALUE_MISSING: ['A value for the URL template was not given.', 422],
} as const;

export type ChannelErrorCode = keyof typeof MESSAGES;

/** A domain error of F05 §9.2: its own message key `errors.<CODE>`. */
export function channelError(
  code: ChannelErrorCode,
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

export function invalid(
  field: string,
  reason: string,
  code: StandardErrorCode = 'INVALID',
): ApiError {
  return new ApiError({ code, field, details: { reason } });
}

/** A Postgres unique violation (23505), unwrapped from drizzle's query error; returns its constraint. */
export function uniqueConstraint(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (candidate.code === '23505') {
      return typeof candidate.constraint === 'string' ? candidate.constraint : '';
    }
    current = candidate.cause;
  }
  return null;
}

const UNIQUE_FIELDS: Record<string, string> = {
  uq_channel_slug: 'slug',
  uq_channel_code: 'code',
  uq_channel_name: 'name',
  uq_channel_extref: 'external_reference',
};

export function uniqueError(constraint: string): ApiError {
  return new ApiError({
    code: 'UNIQUE',
    field: UNIQUE_FIELDS[constraint] ?? 'name',
    details: { constraint },
  });
}
