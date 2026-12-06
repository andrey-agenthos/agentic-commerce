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
