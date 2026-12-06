import { db, schema } from '@commerce/db';

export type SecurityEventInput = {
  type: string;
  severity?: (typeof schema.SECURITY_EVENT_SEVERITIES)[number];
  outcome?: (typeof schema.SECURITY_EVENT_OUTCOMES)[number];
  userId?: string | null;
  organizationId?: string | null;
  emailAttempted?: string | null;
  sessionId?: string | null;
  authMethod?: string | null;
  failureCode?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  actorType?: (typeof schema.SECURITY_EVENT_ACTOR_TYPES)[number];
  actorId?: string | null;
  details?: Record<string, unknown>;
};

/**
 * Appends one row to `security_event` (F01 §5.9) in the caller's transaction. Never put secrets in
 * `details`. Failures are written by operations that commit and then fail (see CommittedFailure in
 * the gateway), so the log keeps what was refused.
 */
export async function recordSecurityEvent(input: SecurityEventInput): Promise<void> {
  await db.insert(schema.securityEvent).values({
    type: input.type,
    severity: input.severity ?? 'info',
    outcome: input.outcome ?? 'success',
    user_account_id: input.userId ?? null,
    organization_id: input.organizationId ?? null,
    email_attempted: input.emailAttempted ?? null,
    session_id: input.sessionId ?? null,
    auth_method: input.authMethod ?? null,
    failure_code: input.failureCode ?? null,
    ip: input.ip ?? null,
    user_agent: input.userAgent?.slice(0, 1024) ?? null,
    device_id: input.deviceId ?? null,
    actor_type: input.actorType ?? 'user',
    actor_id: input.actorId ?? null,
    details: input.details ?? {},
  });
}
