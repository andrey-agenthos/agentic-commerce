import { hash, verify } from '@node-rs/argon2';
import { db, newId, schema } from '@commerce/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';

// The shopper side of 06 §6: Better Auth on the F14 environment tables. It is an engine behind the
// F14 operations (AU-02): handlers apply F14's rules, then call `internalAdapter` in-process. Its
// HTTP routes are never mounted.

/** BR-F14-16: argon2id, 19 456 KiB, two passes, one lane, 16-byte salt (the library's default). */
// `Algorithm` is an ambient const enum, which verbatimModuleSyntax cannot import: 2 is Argon2id.
const SHOPPER_ARGON2 = { algorithm: 2 as never, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const CURRENT_PARAMS = 'm=19456,t=2,p=1';

/** BR-F14-17: passwords are compared in Unicode NFC. */
export function normalizeShopperPassword(password: string): string {
  return password.normalize('NFC');
}

export function hashShopperPassword(password: string): Promise<string> {
  return hash(normalizeShopperPassword(password), SHOPPER_ARGON2);
}

/** Verifies an argon2 PHC string. A hash this library cannot parse (legacy import, AU-07) is no match. */
export async function verifyShopperPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, normalizeShopperPassword(password));
  } catch {
    return false;
  }
}

/** BR-F14-16: a hash made with other parameters (or another algorithm) is replaced after a sign-in. */
export function shopperHashOutdated(passwordHash: string): boolean {
  return !passwordHash.startsWith('$argon2id$') || !passwordHash.includes(`$${CURRENT_PARAMS}$`);
}

export const SHOPPER_PASSWORD_MAX_LENGTH = 128;

export type ShopperPasswordProblem = 'too_short' | 'too_long' | 'similar_to_email';

/**
 * BR-F14-17 without the network: length `minLength`..128 in code points (NFC), and the password must
 * not equal the email or contain its local part (4 characters or more). No composition rules.
 */
export function checkShopperPassword(
  password: string,
  email: string,
  minLength: number,
): ShopperPasswordProblem | null {
  const normalized = normalizeShopperPassword(password);
  // eslint-disable-next-line @typescript-eslint/no-misused-spread -- BR-F14-17 counts code points on purpose
  const length = [...normalized].length;
  if (length < minLength) return 'too_short';
  if (length > SHOPPER_PASSWORD_MAX_LENGTH) return 'too_long';
  const lowered = normalized.toLowerCase();
  const address = email.toLowerCase();
  const local = address.split('@')[0] ?? '';
  if (lowered === address || (local.length >= 4 && lowered.includes(local))) {
    return 'similar_to_email';
  }
  return null;
}

/** Better Auth's session lifetime is never used: every session we create sets its own `expiresAt`. */
const SESSION_CEILING_SECONDS = 365 * 24 * 3600;

export type ShopperAuthOptions = {
  /** `BETTER_AUTH_SECRET`; the shopper instance signs nothing a shopper sees, but the library requires one. */
  secret: string;
  baseUrl: string;
};

/**
 * The shopper Better Auth instance (06 AU-01) on `customer_login`, `customer_identity` and
 * `customer_session`, always on the `db` proxy so every query runs in the caller's scoped
 * transaction and RLS confines it to one environment (AU-03, AU-23).
 *
 * One instance serves every environment (06 AT-01, settled by F14.3 for passwords and sessions):
 * the per-environment password rules and session lifetimes of `customer_account_settings` are
 * applied by the F14 handlers around the library call, and each session's lifetime is passed in
 * when it is created. Per-environment social providers and passkey domains are F14.4's question.
 */
export function createShopperAuth(options: ShopperAuthOptions) {
  return betterAuth({
    appName: 'Commerce storefront',
    baseURL: options.baseUrl,
    secret: options.secret,
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        customer_login: schema.customerLogin,
        customer_identity: schema.customerIdentity,
        customer_session: schema.customerSession,
      },
    }),
    // 06 §6.2 table mapping. Values are the property names of our Drizzle tables.
    user: {
      modelName: 'customer_login',
      fields: {
        emailVerified: 'is_email_confirmed',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      additionalFields: {
        customer_id: { type: 'string', required: true, input: false },
      },
    },
    account: {
      modelName: 'customer_identity',
      fields: {
        accountId: 'provider_subject',
        providerId: 'provider',
        userId: 'customer_login_id',
        password: 'password_hash',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    session: {
      modelName: 'customer_session',
      fields: {
        expiresAt: 'expires_at',
        token: 'token',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        userId: 'customer_login_id',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      expiresIn: SESSION_CEILING_SECONDS,
      updateAge: SESSION_CEILING_SECONDS,
      // F14 §5.5 columns, passed by our session code (never from client input).
      additionalFields: {
        customer_id: { type: 'string', required: true, input: false },
        kind: { type: 'string', required: true, input: false },
        auth_method: { type: 'string', required: true, input: false },
        remember_me: { type: 'boolean', required: true, input: false },
        channel_id: { type: 'string', required: false, input: false },
        last_ip_address: { type: 'string', required: false, input: false },
        device_label: { type: 'string', required: false, input: false },
        last_used_at: { type: 'date', required: true, input: false },
        absolute_expires_at: { type: 'date', required: true, input: false },
        impersonator_user_id: { type: 'string', required: false, input: false },
        impersonation_reason: { type: 'string', required: false, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      minPasswordLength: 1,
      maxPasswordLength: 4096,
      password: {
        hash: (password: string) => hashShopperPassword(password),
        verify: ({ hash: passwordHash, password }: { hash: string; password: string }) =>
          verifyShopperPassword(passwordHash, password),
      },
    },
    advanced: {
      // Our tables hold more than the library writes (F14 columns), and one-time tokens live in
      // `customer_token`, not in Better Auth's `verification` model (06 AU-05).
      database: { generateId: () => newId(), validateSchema: false },
    },
  });
}

export type ShopperAuth = ReturnType<typeof createShopperAuth>;
