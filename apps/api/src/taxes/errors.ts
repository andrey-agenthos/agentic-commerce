import { ApiError, type StandardErrorCode } from '@commerce/contracts';

const MESSAGES = {
  TAX_CLASS_IS_DEFAULT: [
    'The default tax class cannot be deleted. Make another class the default first.',
    409,
  ],
  TAX_CLASS_LIMIT: ['An environment can have at most 100 tax classes.', 422],
  RATE_NOT_ALLOWED: ['A tax class that is not taxable cannot have rates.', 422],
  RATE_PERIOD_OVERLAP: [
    'The validity period overlaps an existing rate of the same class and country.',
    422,
  ],
  COUNTRY_INACTIVE: ['The country is not available.', 422],
  TAX_PROVIDER_REQUIRED: [
    'A tax app or connection is required when taxes are calculated by an app.',
    422,
  ],
  TAX_PROVIDER_INVALID: ['The tax app or connection cannot calculate taxes.', 422],
  PRICE_CONVERSION_REQUIRED: [
    'Changing how prices are entered needs a decision for the existing prices.',
    409,
  ],
  TAX_RATE_MISSING: ['No tax rate is configured for this class and country.', 422],
  COUNTRY_EXCEPTION_DUPLICATE: ['This country already has an exception.', 422],
  OSS_MEMBER_STATE_REQUIRED: ['OSS registration needs the member state of identification.', 422],
  ORIGIN_NOT_EU: ['OSS registration needs an origin country that is an EU member state.', 422],
} as const;

export type TaxErrorCode = keyof typeof MESSAGES;

/** A domain error of F12 §9: its own message key `errors.<CODE>`. */
export function taxError(
  code: TaxErrorCode,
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
  uq_tax_class_name: 'name',
  uq_tax_class_code: 'code',
  uq_tax_class_extref: 'external_reference',
};

export function uniqueError(constraint: string): ApiError {
  return new ApiError({
    code: 'UNIQUE',
    field: UNIQUE_FIELDS[constraint] ?? 'name',
    details: { constraint },
  });
}
