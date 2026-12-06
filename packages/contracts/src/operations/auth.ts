import { z } from 'zod';
import { registry } from './registry.js';

// F01 §9.2 pre-authentication operations and the session operations of slice F01.1. They live on
// the organization API (§9.1). Credentials never become MCP tools (§9.1), hence `mcp.exclude`.

const Email = z.string().min(1).max(254);
/** Generous on purpose: the policy of BR-F01-10 (12 to 128 characters) is applied by the handler. */
const Password = z.string().min(1).max(1024);
const Timestamp = z.iso.datetime();

const PRE_AUTH = {
  surface: 'org',
  kind: 'action',
  access: 'public',
  permissions: [],
  mcp: { exclude: true, notes: 'Credential operations are never MCP tools (F01 §9.1).' },
} as const;

export const authSignUp = registry.define({
  ...PRE_AUTH,
  name: 'auth.sign_up',
  title: 'Sign up',
  summary:
    'Creates a user with email and password and sends the verification email. The answer is the same when the email already has an account.',
  input: z.object({
    email: Email,
    password: Password,
    full_name: z.string().trim().min(1).max(128),
    accept_terms: z.literal(true),
    terms_version: z.string().min(1).max(64),
    marketing_opt_in: z.boolean().default(false),
    dashboard_language: z.string().min(2).max(35).optional(),
    timezone: z.string().min(1).max(64).optional(),
    /** Required while the caller's IP is in challenge mode (BR-F01-23). */
    captcha_token: z.string().min(1).max(4096).optional(),
  }),
  output: z.object({ status: z.literal('verification_sent') }),
});

export const authResendVerification = registry.define({
  ...PRE_AUTH,
  name: 'auth.resend_verification',
  title: 'Resend verification email',
  summary: 'Sends a new verification link to an unverified account. Always succeeds.',
  input: z.object({ email: Email }),
  output: z.object({ ok: z.literal(true) }),
});

export const authVerifyEmail = registry.define({
  ...PRE_AUTH,
  name: 'auth.verify_email',
  title: 'Verify email',
  summary:
    'Confirms the email address with the emailed token. Signs the user in when the link is opened in the browser that signed up.',
  input: z.object({ token: z.string().min(1).max(256) }),
  output: z.object({
    status: z.literal('verified'),
    signed_in: z.boolean(),
    session_id: z.string().optional(),
    session_expires_at: Timestamp.optional(),
    csrf_token: z.string().optional(),
  }),
});

/** The factor summaries of the MFA challenge (§9.2 example): which second factors the user can use. */
export const MfaFactorSummarySchema = z.object({
  id: z.string(),
  type: z.enum(['totp', 'webauthn', 'sms']),
  name: z.string(),
});

/** What every primary sign-in answers (§8.1 `establish_session`): a session, or the MFA challenge to finish first. */
export const SignInOutputSchema = z.object({
  status: z.enum(['signed_in', 'password_change_required', 'mfa_required']),
  session_id: z.string().optional(),
  session_expires_at: Timestamp.optional(),
  csrf_token: z.string().optional(),
  mfa_token: z.string().optional(),
  mfa_token_expires_at: Timestamp.optional(),
  factors: z.array(MfaFactorSummarySchema).optional(),
  default_factor_id: z.string().nullable().optional(),
  recovery_code_available: z.boolean().optional(),
  /** `email_code` when the sign-in looked suspicious and the user has no factor (BR-F01-47). */
  challenge: z.enum(['factor', 'email_code']).optional(),
});

export const authSignInPassword = registry.define({
  ...PRE_AUTH,
  name: 'auth.sign_in_password',
  title: 'Sign in with password',
  summary:
    'Signs in with email and password and sets the session cookie. `password_change_required` means the session exists but the password was found in a breach and must be changed. `mfa_required` means no session exists yet: finish with `auth.mfa_verify` and the `mfa_token`.',
  input: z.object({
    email: Email,
    password: Password,
    remember: z.boolean().default(true),
    /** Required while the caller's IP is in challenge mode (BR-F01-23). */
    captcha_token: z.string().min(1).max(4096).optional(),
  }),
  output: SignInOutputSchema,
});

export const authSignOut = registry.define({
  surface: 'org',
  kind: 'action',
  access: 'authenticated',
  permissions: [],
  name: 'auth.sign_out',
  title: 'Sign out',
  summary: 'Ends the current session and clears its cookie.',
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
  mcp: { exclude: true, notes: 'Credential operations are never MCP tools (F01 §9.1).' },
});

export const authUnlock = registry.define({
  ...PRE_AUTH,
  name: 'auth.unlock',
  title: 'Unlock account',
  summary: 'Ends the lockout of an account with the token from the "account locked" email.',
  input: z.object({ token: z.string().min(1).max(256) }),
  output: z.object({ ok: z.literal(true) }),
});

const CaptchaToken = z.string().min(1).max(4096);

export const authPasswordResetRequest = registry.define({
  ...PRE_AUTH,
  name: 'auth.password_reset_request',
  title: 'Request a password reset',
  summary:
    'Mails a reset link (60 minutes) when the address has an account; always answers the same. Accounts without a password get a link to set one.',
  input: z.object({ email: Email, captcha_token: CaptchaToken.optional() }),
  output: z.object({ ok: z.literal(true) }),
});

export const authPasswordResetComplete = registry.define({
  ...PRE_AUTH,
  name: 'auth.password_reset_complete',
  title: 'Complete a password reset',
  summary:
    'Sets a new password with the emailed token, ends every session and clears the lockout. The user signs in again and still completes MFA.',
  input: z.object({ token: z.string().min(1).max(256), new_password: Password }),
  output: z.object({ ok: z.literal(true) }),
});

export const authReportNotMe = registry.define({
  ...PRE_AUTH,
  name: 'auth.report_not_me',
  title: 'Report "This wasn\'t me"',
  summary:
    'Ends every session and disables the account until the password is reset; mails a reset link.',
  input: z.object({ token: z.string().min(1).max(256) }),
  output: z.object({ ok: z.literal(true), next: z.literal('reset_password') }),
});

export const authMagicLinkRequest = registry.define({
  ...PRE_AUTH,
  name: 'auth.magic_link_request',
  title: 'Request a magic link',
  summary:
    'Mails a sign-in link (15 minutes) when the address has an account; always answers the same. The `request_id` is polled by the browser that asked.',
  input: z.object({
    email: Email,
    return_to: z.string().max(512).optional(),
    captcha_token: CaptchaToken.optional(),
  }),
  output: z.object({ ok: z.literal(true), request_id: z.string() }),
});

const MagicLinkStatus = z.enum([
  'signed_in',
  'password_change_required',
  'mfa_required',
  'approval_required',
  'approved_other_device',
  'declined',
]);

export const authMagicLinkConsume = registry.define({
  ...PRE_AUTH,
  name: 'auth.magic_link_consume',
  title: 'Use a magic link',
  summary:
    'Signs the browser in that asked for the link. In another browser it answers `approval_required`; `action: approve` lets the asking browser sign in, `decline` ends the request.',
  input: z.object({
    token: z.string().min(1).max(256),
    action: z.enum(['approve', 'decline']).optional(),
  }),
  output: z.object({
    status: MagicLinkStatus,
    session_id: z.string().optional(),
    session_expires_at: Timestamp.optional(),
    csrf_token: z.string().optional(),
    return_to: z.string().optional(),
    mfa_token: z.string().optional(),
    mfa_token_expires_at: Timestamp.optional(),
    factors: z.array(MfaFactorSummarySchema).optional(),
    default_factor_id: z.string().nullable().optional(),
    recovery_code_available: z.boolean().optional(),
    challenge: z.enum(['factor', 'email_code']).optional(),
    requester: z
      .object({
        ip: z.string(),
        user_agent: z.string().nullable(),
        requested_at: Timestamp,
      })
      .optional(),
  }),
});

export const authMagicLinkPoll = registry.define({
  ...PRE_AUTH,
  name: 'auth.magic_link_poll',
  title: 'Poll a magic link request',
  summary:
    'Asked by the browser that requested the link: `pending` until it is approved elsewhere, then the sign-in; `expired` for anything else.',
  input: z.object({ request_id: z.string().min(1).max(64) }),
  output: z.object({
    status: z.enum(['pending', 'expired', 'signed_in', 'password_change_required', 'mfa_required']),
    session_id: z.string().optional(),
    session_expires_at: Timestamp.optional(),
    csrf_token: z.string().optional(),
    return_to: z.string().optional(),
    mfa_token: z.string().optional(),
    mfa_token_expires_at: Timestamp.optional(),
    factors: z.array(MfaFactorSummarySchema).optional(),
    default_factor_id: z.string().nullable().optional(),
    recovery_code_available: z.boolean().optional(),
    challenge: z.enum(['factor', 'email_code']).optional(),
  }),
});

export const authEmailChangeConfirm = registry.define({
  ...PRE_AUTH,
  name: 'auth.email_change_confirm',
  title: 'Confirm an email change',
  summary:
    'Confirms the new address with the token mailed to it, and ends every session but the one that asked.',
  input: z.object({ token: z.string().min(1).max(256) }),
  output: z.object({ ok: z.literal(true) }),
});

export const authEmailChangeRevert = registry.define({
  ...PRE_AUTH,
  name: 'auth.email_change_revert',
  title: 'Revert an email change',
  summary:
    'Restores the old address with the token mailed to it, ends every session, disables the password and mails a reset link.',
  input: z.object({ token: z.string().min(1).max(256) }),
  output: z.object({ ok: z.literal(true), next: z.literal('reset_password') }),
});

export const meChangeEmail = registry.define({
  stepUp: true,
  surface: 'org',
  kind: 'action',
  access: 'authenticated',
  permissions: [],
  name: 'me.change_email',
  title: 'Change my email',
  summary:
    'Starts an email change: the new address gets a confirmation link, the old one a notice with a revert link. Needs a recent sign-in.',
  input: z.object({ new_email: Email }),
  output: z.object({ status: z.literal('confirmation_sent') }),
  mcp: { exclude: true, notes: 'Credential operations are never MCP tools (F01 §9.1).' },
});

// ---------------------------------------------------------------------------------------------
// F01.5: MFA at sign-in (§9.2 `auth.mfa_*`, `auth.passkey_options`, `auth.sign_in_passkey`)
// ---------------------------------------------------------------------------------------------

/** `PublicKeyCredentialRequestOptionsJSON` / `PublicKeyCredentialCreationOptionsJSON` of WebAuthn: passed through to the browser. */
const WebAuthnOptions = z.record(z.string(), z.unknown());
/** The browser's `AuthenticationResponseJSON` / `RegistrationResponseJSON`. */
const WebAuthnResponse = z.record(z.string(), z.unknown());

export const authMfaChallenge = registry.define({
  ...PRE_AUTH,
  name: 'auth.mfa_challenge',
  title: 'Start a second-factor challenge',
  summary:
    'For a WebAuthn factor returns the request options and a `challenge_id`; for SMS sends the code (1 per minute).',
  input: z.object({ mfa_token: z.string().min(1).max(256), factor_id: z.string().min(1).max(64) }),
  output: z.object({
    challenge_id: z.string().optional(),
    options: WebAuthnOptions.optional(),
    sent_to: z.string().optional(),
  }),
});

export const authMfaVerify = registry.define({
  ...PRE_AUTH,
  name: 'auth.mfa_verify',
  title: 'Finish a sign-in with a second factor',
  summary:
    'Completes the sign-in started by `auth.sign_in_password` or a magic link: a TOTP code, a WebAuthn assertion, a recovery code or an emailed code. Five wrong attempts burn the token.',
  input: z.object({
    mfa_token: z.string().min(1).max(256),
    method: z.enum(['totp', 'webauthn', 'recovery_code', 'sms', 'email_code']),
    code: z.string().min(1).max(64).optional(),
    challenge_id: z.string().min(1).max(64).optional(),
    assertion: WebAuthnResponse.optional(),
  }),
  output: SignInOutputSchema.extend({
    /** Set after a recovery code: how many are left (§12.3). */
    recovery_codes_remaining: z.number().int().min(0).optional(),
  }),
});

export const authPasskeyOptions = registry.define({
  ...PRE_AUTH,
  name: 'auth.passkey_options',
  title: 'Passkey sign-in options',
  summary:
    'Request options for a discoverable passkey sign-in (empty allowCredentials, user verification required) and the `challenge_id` to send back.',
  input: z.object({}),
  output: z.object({ challenge_id: z.string(), options: WebAuthnOptions }),
});

export const authSignInPasskey = registry.define({
  ...PRE_AUTH,
  name: 'auth.sign_in_passkey',
  title: 'Sign in with a passkey',
  summary: 'Signs in with a passkey assertion; the session is at assurance level 2.',
  input: z.object({
    challenge_id: z.string().min(1).max(64),
    assertion: WebAuthnResponse,
    remember: z.boolean().default(true),
  }),
  output: SignInOutputSchema,
});

export const authStepUpApprove = registry.define({
  surface: 'org',
  kind: 'action',
  access: 'authenticated',
  permissions: [],
  name: 'auth.step_up_approve',
  title: 'Approve a step-up request',
  summary:
    'In a dashboard session that has just stepped up: approves the pending request of a token-based client (an MCP client or PAT) so it can retry with the `Step-Up-Approval` header (BR-F01-52).',
  input: z.object({ approval_ref: z.string().min(1).max(256) }),
  output: z.object({
    operation: z.string(),
    client: z.string().nullable(),
    expires_at: Timestamp,
  }),
  mcp: { exclude: true, notes: 'Credential operations are never MCP tools (F01 §9.1).' },
});
