/**
 * The seams between F01 and platform infrastructure that other slices build. F01.1 ships the
 * interfaces and a stand-in for each; the real adapters replace them without touching F01 code.
 */

export type EmailTemplateKey =
  | 'email_verification'
  | 'signup_existing_account'
  | 'account_locked'
  | 'password_breached'
  | 'password_reset'
  | 'password_changed'
  | 'magic_link'
  | 'email_change_confirm'
  | 'email_change_notice'
  // F01.5/F01.6 second factors, devices and step-up.
  | 'mfa_factor_added'
  | 'mfa_factor_removed'
  | 'recovery_code_used'
  | 'new_device_sign_in'
  | 'suspicious_sign_in_code'
  | 'email_otp_step_up'
  | 'sessions_revoked_everywhere'
  // F02 members, invitations and ownership (F02.5–F02.9).
  | 'member_invitation'
  | 'invitation_accepted'
  | 'member_access_changed'
  | 'member_access_expiring'
  | 'member_access_expired'
  | 'ownership_transfer_requested'
  | 'ownership_transferred'
  | 'member_mfa_reset'
  | 'organization_mfa_required'
  | 'audit_export_ready';

/**
 * One transactional email (F01 §12.13). There is no text here: the mailer renders the F26 message
 * `emails_staff.<template>` in `locale` with `params` (BR-F26, 01 §17). Never put a secret other
 * than the one-time link into `params`.
 */
export type EmailMessage = {
  template: EmailTemplateKey;
  to: string;
  /** The recipient's `dashboard_language`, else the organization default, else `en` (03 C-22). */
  locale: string;
  params: Readonly<Record<string, string>>;
};

/** The platform mailer (F01 §2): platform infrastructure, not F19. Implementations return quickly. */
export type PlatformMailer = {
  send(message: EmailMessage): Promise<void>;
};

/** A domain event as F01 produces it; `DomainEvents` wraps it in the 01 §9.1 envelope. */
export type DomainEventDraft = {
  type: string;
  organizationId: string | null;
  actor: { type: 'user' | 'system'; id: string | null };
  subject: { type: string; id: string };
  data: Readonly<Record<string, unknown>>;
  /** The request id (BR-F04-40). */
  correlationId: string;
};

/**
 * Where F01 hands events to the transactional outbox (01 §9.1, F04.8). Called inside the scoped
 * transaction, so the event commits or rolls back with the state change. Until F04.8 exists the
 * default publisher drops them; tests use `InMemoryDomainEvents`.
 */
export type DomainEvents = {
  publish(event: DomainEventDraft): Promise<void>;
};

/** Where an address is, roughly (F01 §8.6). The platform's GeoIP database implements it. */
export type GeoLocation = {
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
};

export type GeoIp = {
  lookup(ip: string): GeoLocation;
  /** True for addresses with a poor reputation: Tor exits and known abuse (§8.6). */
  poorReputation(ip: string): boolean;
};

/** Sends the text message of an SMS factor (BR-F01-33). Implemented by an SMS provider adapter. */
export type SmsSender = {
  send(input: { to: string; text: string }): Promise<void>;
};

/**
 * What F01.8 needs of F01.9's `sso_connection` and `sso_domain` (BR-F01-58): which connections
 * enforce SSO for a person. The tables arrive with F01.9 (91 rule 3); until then nobody has one.
 */
export type EnforcedSsoConnection = {
  /** Raw id of `sso_connection`. */
  id: string;
  /** Public form (`sso_…`). */
  publicId: string;
  /** Where the dashboard sends the user to sign in through it. */
  startUrl: string;
  allowOwnerBypass: boolean;
};

export type SsoDirectory = {
  /** The active, enforcing connection of an organization that covers `email`'s domain, if any (BR-F01-58). */
  enforcedFor(organizationId: string, email: string): Promise<EnforcedSsoConnection | null>;
  /** The organizations whose enforced SSO covers `email`, for sign-in screens and `me.get`. */
  enforcedConnectionsFor(
    userId: string,
    email: string,
  ): Promise<ReadonlyArray<{ organizationId: string; connection: EnforcedSsoConnection }>>;
};
