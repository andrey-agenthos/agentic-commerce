import { db, newId, schema } from '@commerce/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { SESSION_ABSOLUTE_SECONDS } from './constants.js';
import { passwordHasher } from './password.js';
import { currentSessionDraft } from './session-context.js';

export type StaffAuthOptions = {
  /** `BETTER_AUTH_SECRET`: signs the session cookie value. At least 32 characters. */
  secret: string;
  /** Public base URL of the API host Better Auth believes it runs on. */
  baseUrl: string;
  /** Name of the session cookie (`__Host-session` over HTTPS, F04 §9.2.1). */
  cookieName: string;
  /** True over HTTPS: the cookie gets the `Secure` attribute. */
  secureCookies: boolean;
  /** The clock of the session columns (`authenticated_at` and friends). For tests. */
  now?: () => Date;
};

/**
 * The staff Better Auth instance (06 AU-01): one per process, on the F01 G tables, always on the
 * `db` proxy so every query runs in the caller's scoped transaction (AU-03). Its HTTP routes are
 * never mounted; handlers call `auth.api.*` in-process (AU-02).
 */
export function createStaffAuth(options: StaffAuthOptions) {
  return betterAuth({
    appName: 'Commerce',
    baseURL: options.baseUrl,
    secret: options.secret,
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user_account: schema.userAccount,
        user_identity: schema.userIdentity,
        user_session: schema.userSession,
      },
    }),
    // 06 §5.3 table mapping. Values are the property names of our Drizzle tables.
    user: {
      modelName: 'user_account',
      fields: {
        name: 'full_name',
        emailVerified: 'email_verified_at',
        image: 'avatar_url',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    account: {
      modelName: 'user_identity',
      fields: {
        accountId: 'provider_subject',
        providerId: 'provider',
        userId: 'user_account_id',
        password: 'password_hash',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    session: {
      modelName: 'user_session',
      fields: {
        expiresAt: 'expires_at',
        token: 'token',
        ipAddress: 'created_ip',
        userAgent: 'user_agent',
        userId: 'user_account_id',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      // The idle timeout is ours (BR-F01-40): it differs per session and per organization.
      // Better Auth's expiry is the absolute lifetime, and it never slides it (06 AU-12, amended).
      expiresIn: SESSION_ABSOLUTE_SECONDS,
      updateAge: SESSION_ABSOLUTE_SECONDS,
      // F01 columns Better Auth fills through our `create.before` hook (never from client input).
      additionalFields: {
        auth_method: { type: 'string', required: true, input: false },
        device_id: { type: 'string', required: true, input: false },
        last_ip: { type: 'string', required: true, input: false },
        idle_timeout_minutes: { type: 'number', required: true, input: false },
        is_remembered: { type: 'boolean', required: true, input: false },
        authenticated_at: { type: 'date', required: true, input: false },
        last_refreshed_at: { type: 'date', required: true, input: false },
        last_active_at: { type: 'date', required: true, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      minPasswordLength: 1,
      maxPasswordLength: 4096,
      password: passwordHasher,
    },
    advanced: {
      // validateSchema is off on purpose: our tables hold more than the library writes (F01
      // columns, 06 §5.3) and F01 keeps its own one-time tokens in `user_token` instead of
      // Better Auth's `verification` model. test/staff-auth.test.ts covers what we do call.
      database: { generateId: () => newId(), validateSchema: false },
      useSecureCookies: options.secureCookies,
      cookies: { session_token: { name: options.cookieName } },
    },
    databaseHooks: {
      session: {
        create: {
          before: (session) => {
            const draft = currentSessionDraft();
            if (!draft) throw new Error('A staff session was created outside withSessionDraft.');
            const now = (options.now ?? (() => new Date()))();
            return Promise.resolve({
              data: {
                ...session,
                expiresAt: draft.expiresAt,
                auth_method: draft.authMethod,
                device_id: draft.deviceId,
                ipAddress: draft.ip,
                userAgent: draft.userAgent,
                last_ip: draft.ip,
                idle_timeout_minutes: draft.idleTimeoutMinutes,
                is_remembered: draft.remember,
                authenticated_at: now,
                last_refreshed_at: now,
                last_active_at: now,
              },
            });
          },
        },
      },
    },
  });
}

export type StaffAuth = ReturnType<typeof createStaffAuth>;
