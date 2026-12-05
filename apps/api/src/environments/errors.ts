import { ApiError } from '@commerce/contracts';

/** Domain error codes F02.13 adds (§9.12). The English text is the source of the F26 message `errors.<CODE>`. */
export const ENVIRONMENT_ERRORS = {
  PLAN_LIMIT_EXCEEDED: { status: 402, message: 'The plan does not allow more of these.' },
  PRODUCTION_ENVIRONMENT_EXISTS: {
    status: 409,
    message: 'The store already has a production environment.',
  },
  ENVIRONMENT_NOT_ACTIVE: { status: 409, message: 'The environment is not active.' },
} as const;

export function environmentError(
  code: keyof typeof ENVIRONMENT_ERRORS,
  extra: { field?: string; details?: Record<string, unknown> } = {},
): ApiError {
  const { status, message } = ENVIRONMENT_ERRORS[code];
  return new ApiError({ code, message, ...extra }, { status });
}
