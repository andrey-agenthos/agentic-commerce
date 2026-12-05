import { createStaffAuth, type StaffAuth } from './staff-auth.js';
import type { DomainEvents, PlatformMailer } from './ports.js';
import { DroppingDomainEvents, NoopMailer } from './stand-ins.js';

export type AuthRuntimeOptions = {
  /** `BETTER_AUTH_SECRET`, at least 32 characters. Signs the session cookie and the CSRF token. */
  secret: string;
  /** Public base URL of the API (`https://api.{platform}`). */
  apiBaseUrl: string;
  /** Where the auth screens live; emailed links point here (F01 §14: platform auth domain only). */
  dashboardBaseUrl: string;
  /** True over HTTPS: `Secure` cookies named `__Host-session`. */
  secureCookies: boolean;
  /** Origins that may send state-changing cookie requests (06 AU-13). */
  allowedOrigins: readonly string[];
  mailer?: PlatformMailer;
  events?: DomainEvents;
  /** For tests. */
  now?: () => Date;
};

/** Everything the F01 services share. Build it once per process with `createAuthRuntime`. */
export type AuthRuntime = {
  auth: StaffAuth;
  secret: string;
  secureCookies: boolean;
  allowedOrigins: readonly string[];
  dashboardBaseUrl: string;
  cookieNames: { session: string; device: string };
  mailer: PlatformMailer;
  events: DomainEvents;
  now: () => Date;
};

export function createAuthRuntime(options: AuthRuntimeOptions): AuthRuntime {
  if (options.secret.length < 32) throw new Error('The auth secret needs at least 32 characters.');
  const session = options.secureCookies ? '__Host-session' : 'session';
  return {
    auth: createStaffAuth({
      secret: options.secret,
      baseUrl: options.apiBaseUrl,
      cookieName: session,
      secureCookies: options.secureCookies,
    }),
    secret: options.secret,
    secureCookies: options.secureCookies,
    allowedOrigins: options.allowedOrigins,
    dashboardBaseUrl: options.dashboardBaseUrl.replace(/\/+$/, ''),
    cookieNames: { session, device: 'cdid' },
    mailer: options.mailer ?? new NoopMailer(),
    events: options.events ?? new DroppingDomainEvents(),
    now: options.now ?? (() => new Date()),
  };
}
