import { MemoryAbuseStore, type AbuseStore } from './abuse-store.js';
import { UnavailableBreachChecker, type BreachChecker } from './breach.js';
import { RejectingCaptchaVerifier, type CaptchaVerifier } from './captcha.js';
import { createStaffAuth, type StaffAuth } from './staff-auth.js';
import { MemoryOrgActivityStore, type OrgActivityStore } from './org-access.js';
import type { DomainEvents, GeoIp, PlatformMailer, SmsSender, SsoDirectory } from './ports.js';
import { LocalSecretVault, type SecretVault } from './secrets.js';
import {
  DroppingDomainEvents,
  NoSsoDirectory,
  NoopMailer,
  NoopSmsSender,
  UnknownGeoIp,
} from './stand-ins.js';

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
  /** Counters behind the abuse limits (F01.2). Memory when omitted; production passes Redis. */
  abuseStore?: AbuseStore;
  /** Verifies CAPTCHA tokens while an IP is in challenge mode. Omitted: every token is refused. */
  captcha?: CaptchaVerifier;
  /** Asks the breached-password corpus. Omitted: always `unknown`, so checks fail open (BR-F01-12). */
  breachChecker?: BreachChecker;
  /** Keeps TOTP secrets. A local AES-GCM vault keyed from `secret` when omitted. */
  vault?: SecretVault;
  /** Locates addresses for the risk checks (BR-F01-46/47). Unknown locations when omitted. */
  geo?: GeoIp;
  /** WebAuthn relying party (BR-F01-31). Defaults to the host of `dashboardBaseUrl` and `allowedOrigins`. */
  webauthn?: { rpId?: string; rpName?: string; origins?: readonly string[] };
  /** `PLATFORM_SMS_MFA_ENABLED` (BR-F01-33): the SMS factor, off by default. */
  smsMfaEnabled?: boolean;
  sms?: SmsSender;
  /** Enforced SSO connections (F01.9 provides it; F01.8 reads it). Nobody enforces SSO when omitted. */
  sso?: SsoDirectory;
  /** Last activity per (session, organization) for the org idle timeout. Memory when omitted. */
  orgActivity?: OrgActivityStore;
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
  abuse: AbuseStore;
  captcha: CaptchaVerifier;
  breach: BreachChecker;
  vault: SecretVault;
  geo: GeoIp;
  webauthn: { rpId: string; rpName: string; origins: readonly string[] };
  smsMfaEnabled: boolean;
  sms: SmsSender;
  sso: SsoDirectory;
  orgActivity: OrgActivityStore;
  now: () => Date;
};

export function createAuthRuntime(options: AuthRuntimeOptions): AuthRuntime {
  if (options.secret.length < 32) throw new Error('The auth secret needs at least 32 characters.');
  const now = options.now ?? (() => new Date());
  const session = options.secureCookies ? '__Host-session' : 'session';
  return {
    auth: createStaffAuth({
      secret: options.secret,
      baseUrl: options.apiBaseUrl,
      cookieName: session,
      secureCookies: options.secureCookies,
      now,
    }),
    secret: options.secret,
    secureCookies: options.secureCookies,
    allowedOrigins: options.allowedOrigins,
    dashboardBaseUrl: options.dashboardBaseUrl.replace(/\/+$/, ''),
    cookieNames: { session, device: 'cdid' },
    mailer: options.mailer ?? new NoopMailer(),
    events: options.events ?? new DroppingDomainEvents(),
    abuse: options.abuseStore ?? new MemoryAbuseStore(),
    captcha: options.captcha ?? new RejectingCaptchaVerifier(),
    breach: options.breachChecker ?? new UnavailableBreachChecker(),
    vault: options.vault ?? new LocalSecretVault(options.secret),
    geo: options.geo ?? new UnknownGeoIp(),
    webauthn: {
      rpId: options.webauthn?.rpId ?? new URL(options.dashboardBaseUrl).hostname,
      rpName: options.webauthn?.rpName ?? 'Commerce',
      origins: options.webauthn?.origins ?? options.allowedOrigins,
    },
    smsMfaEnabled: options.smsMfaEnabled ?? false,
    sms: options.sms ?? new NoopSmsSender(),
    sso: options.sso ?? new NoSsoDirectory(),
    orgActivity: options.orgActivity ?? new MemoryOrgActivityStore(),
    now,
  };
}
