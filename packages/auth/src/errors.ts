import { ApiError } from '@commerce/contracts';

/**
 * Domain error codes of F01 (§9). The English text is the source of the F26 message
 * `errors.<CODE>`; none of them reveals whether an account exists (BR-F01-16).
 */
export const AUTH_ERRORS = {
  INVALID_CREDENTIALS: { status: 401, message: 'The email or password is not correct.' },
  ACCOUNT_DISABLED: { status: 403, message: 'This account is disabled.' },
  EMAIL_NOT_VERIFIED: { status: 403, message: 'Verify your email address first.' },
  PASSWORD_POLICY: { status: 422, message: 'The password does not meet the password rules.' },
  PASSWORD_BREACHED: {
    status: 422,
    message: 'This password appears in a known data breach. Choose another one.',
  },
  STEP_UP_REQUIRED: { status: 403, message: 'Confirm your identity again to continue.' },
  SESSION_EXPIRED: { status: 401, message: 'The session has ended. Sign in again.' },
  TOKEN_INVALID: { status: 400, message: 'The link or code is not valid.' },
  TOKEN_EXPIRED: { status: 410, message: 'The link or code has expired.' },
  MFA_INVALID_CODE: { status: 401, message: 'That code did not work.' },
  MFA_ENROLLMENT_REQUIRED: {
    status: 403,
    message: 'Your organization requires two-step verification.',
  },
  LAST_LOGIN_METHOD: { status: 409, message: 'This is your only way to sign in.' },
  FEATURE_DISABLED: { status: 403, message: 'This feature is not available.' },
  SESSION_REAUTH_REQUIRED: { status: 401, message: 'Sign in again to use this organization.' },
  SSO_REQUIRED: { status: 403, message: 'Your organization requires single sign-on.' },
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERRORS;

export function authError(
  code: AuthErrorCode,
  extra: { field?: string; details?: Record<string, unknown> } = {},
): ApiError {
  const { status, message } = AUTH_ERRORS[code];
  return new ApiError({ code, message, ...extra }, { status });
}

/** BR-F01-10: `PASSWORD_POLICY` with the reasons the password failed. */
export function passwordPolicyError(reasons: readonly string[]): ApiError {
  return authError('PASSWORD_POLICY', { field: 'password', details: { reasons } });
}
