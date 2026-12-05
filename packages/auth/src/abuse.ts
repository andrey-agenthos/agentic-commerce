import { createHash } from 'node:crypto';
import { ApiError } from '@commerce/contracts';
import type { AuthRuntime } from './runtime.js';

/**
 * BR-F01-21: the rate limits of the pre-authentication operations. `[window seconds, attempts]`.
 * The buckets of MFA, step-up, SCIM and domain checks belong to the slices that add those flows.
 */
export const AUTH_LIMITS = {
  signInIpShort: [5 * 60, 30],
  signInIpDay: [24 * 3600, 200],
  signInEmail: [15 * 60, 10],
  /** Reset, magic link and verification emails share the buckets (BR-F01-21). */
  mailEmailShort: [15 * 60, 3],
  mailEmailDay: [24 * 3600, 10],
  mailIp: [3600, 20],
  signUpIp: [3600, 10],
} as const satisfies Record<string, readonly [number, number]>;

/** BR-F01-23: more than 50 distinct emails failing from one IP in 10 minutes puts it in challenge mode for 1 hour. */
export const CHALLENGE_DISTINCT_EMAILS = 50;
export const CHALLENGE_WINDOW_SECONDS = 10 * 60;
export const CHALLENGE_MODE_SECONDS = 3600;

/** What the counters are keyed by: the email is hashed, so the store never holds addresses. */
export function emailKey(email: string): string {
  return createHash('sha256').update(email.normalize('NFC').trim().toLowerCase()).digest('hex');
}

export function rateLimited(
  retryAfterSeconds: number,
  extra: { challengeRequired?: boolean } = {},
): ApiError {
  const retry = Math.max(1, Math.ceil(retryAfterSeconds));
  return new ApiError(
    {
      code: 'RATE_LIMITED',
      details: {
        retry_after_seconds: retry,
        ...(extra.challengeRequired === true ? { challenge_required: true } : {}),
      },
    },
    { headers: { 'Retry-After': String(retry) } },
  );
}

type Limit = readonly [windowSeconds: number, attempts: number];

async function consumeAll(
  runtime: AuthRuntime,
  buckets: ReadonlyArray<readonly [key: string, limit: Limit]>,
): Promise<void> {
  for (const [key, [window, attempts]] of buckets) {
    const result = await runtime.abuse.consume(`auth:${key}`, window, attempts);
    if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
  }
}

/** `auth.sign_in_password`: per IP (30 / 5 min, 200 / day) and per email, existing or not (10 / 15 min). */
export function checkSignInLimits(
  runtime: AuthRuntime,
  input: { ip: string; email: string },
): Promise<void> {
  return consumeAll(runtime, [
    [`signin:ip5:${input.ip}`, AUTH_LIMITS.signInIpShort],
    [`signin:ipd:${input.ip}`, AUTH_LIMITS.signInIpDay],
    [`signin:email:${emailKey(input.email)}`, AUTH_LIMITS.signInEmail],
  ]);
}

/** Verification, reset and magic-link emails: per email (3 / 15 min, 10 / day) and per IP (20 / hour). */
export function checkEmailRequestLimits(
  runtime: AuthRuntime,
  input: { ip: string; email: string },
): Promise<void> {
  const email = emailKey(input.email);
  return consumeAll(runtime, [
    [`mail:email15:${email}`, AUTH_LIMITS.mailEmailShort],
    [`mail:emaild:${email}`, AUTH_LIMITS.mailEmailDay],
    [`mail:ip:${input.ip}`, AUTH_LIMITS.mailIp],
  ]);
}

export function checkSignUpLimits(runtime: AuthRuntime, input: { ip: string }): Promise<void> {
  return consumeAll(runtime, [[`signup:ip:${input.ip}`, AUTH_LIMITS.signUpIp]]);
}

const challengeKey = (ip: string): string => `auth:challenge:${ip}`;

/**
 * BR-F01-23: while the IP is in challenge mode every attempt needs a CAPTCHA token the provider
 * accepts. Without one the answer is `RATE_LIMITED` with `details.challenge_required = true`; the
 * dashboard then renders the widget. A valid token does not end challenge mode.
 */
export async function requireChallengeWhenFlagged(
  runtime: AuthRuntime,
  input: { ip: string; captchaToken?: string | undefined },
): Promise<void> {
  if (!(await runtime.abuse.hasFlag(challengeKey(input.ip)))) return;
  if (
    input.captchaToken !== undefined &&
    (await runtime.captcha.verify(input.captchaToken, input.ip))
  ) {
    return;
  }
  throw rateLimited(CHALLENGE_MODE_SECONDS, { challengeRequired: true });
}

/** Counts a failed primary credential toward the credential-stuffing signal; returns true when the IP just entered challenge mode. */
export async function noteFailedEmail(
  runtime: AuthRuntime,
  input: { ip: string; email: string },
): Promise<boolean> {
  const distinct = await runtime.abuse.addDistinct(
    `auth:stuffing:${input.ip}`,
    emailKey(input.email),
    CHALLENGE_WINDOW_SECONDS,
  );
  if (distinct <= CHALLENGE_DISTINCT_EMAILS) return false;
  const already = await runtime.abuse.hasFlag(challengeKey(input.ip));
  await runtime.abuse.setFlag(challengeKey(input.ip), CHALLENGE_MODE_SECONDS);
  return !already;
}
