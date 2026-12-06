import { ApiError, EVENT_ACTOR_TYPES, type EventActorType } from '@commerce/contracts';
import type { EmailMessage } from '@commerce/auth';
import { db, eq, schema } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { AccessResolver } from '../access/resolver.js';
import type { AuditEntry, AuditWriter } from '../audit/ports.js';
import type { Entitlements } from '../entitlements/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { organizationError } from '../organizations/errors.js';
import type { MemberOptions, MfaAdmin, SsoPolicy, StepUp } from './ports.js';
import { DEFAULT_DASHBOARD_BASE_URL } from './ports.js';
import type { UserRow } from './queries.js';

export type MemberDeps = {
  audit: AuditWriter;
  entitlements: Entitlements;
  access: AccessResolver;
  stepUp: StepUp;
  mfa: MfaAdmin;
  sso: SsoPolicy;
  options: MemberOptions;
  now: () => Date;
  send: (message: EmailMessage) => Promise<void>;
  dashboardUrl: (path: string) => string;
};

export function dashboardUrl(options: MemberOptions, path: string): string {
  const base = (options.dashboardBaseUrl ?? DEFAULT_DASHBOARD_BASE_URL).replace(/\/$/, '');
  return `${base}${path}`;
}

/** The user behind a dashboard session or a user-bound token (`actingAs` for MCP sessions). */
export function actingUserId(context: OperationContext): string {
  const { actor, actingAs } = context.principal;
  const who = actor.type === 'agent' && actingAs ? actingAs : actor;
  if (who.type !== 'user' || who.id === null) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'user_required' } });
  }
  return who.id;
}

export function eventActor(context: OperationContext): { type: EventActorType; id: string | null } {
  const { type, id } = context.principal.actor;
  const known = (EVENT_ACTOR_TYPES as readonly string[]).includes(type);
  return { type: known ? (type as EventActorType) : 'system', id };
}

export function holds(context: OperationContext, code: string): boolean {
  return context.principal.permissions.has(code);
}

export function requireCode(context: OperationContext, code: string): void {
  if (!holds(context, code)) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { missing: code } });
  }
}

/** Writes are refused unless the organization is `active` (F03 §13.1, E25 allows removal in read-only). */
export function assertOrganizationWritable(
  status: string,
  options: { allowReadOnly?: boolean } = {},
): void {
  if (status === 'active') return;
  if (status === 'read_only' && options.allowReadOnly) return;
  switch (status) {
    case 'read_only':
      throw organizationError('ORG_READ_ONLY');
    case 'suspended':
      throw organizationError('ORG_SUSPENDED');
    case 'pending_deletion':
      throw organizationError('ORG_PENDING_DELETION');
    default:
      throw new ApiError({ code: 'NOT_FOUND' });
  }
}

export async function emit(
  context: OperationContext,
  type: string,
  subject: { id: string },
  data: unknown,
  extra: { changes?: Record<string, unknown> } = {},
): Promise<void> {
  await emitOrganizationEvent({
    type,
    subject,
    data,
    ...(extra.changes ? { changes: extra.changes } : {}),
    actor: eventActor(context),
    actorVia: context.via,
    correlationId: context.requestId,
  });
}

export async function writeAudit(
  deps: MemberDeps,
  context: OperationContext,
  entry: Pick<
    AuditEntry,
    'operation' | 'action' | 'resource' | 'before' | 'after' | 'category' | 'context' | 'schema'
  > & { organizationId: string },
): Promise<void> {
  await deps.audit.write({
    ...entry,
    actor: context.principal.actor,
    requestId: context.requestId,
    ip: context.request.ip,
    userAgent: context.request.userAgent,
    via: context.via,
  });
}

/** Renders nothing: the mailer renders the F26 message `emails_staff.<template>.*` in the recipient's language. */
export async function mailUser(
  deps: MemberDeps,
  template: EmailMessage['template'],
  user: Pick<UserRow, 'email' | 'dashboard_language'>,
  params: Record<string, string>,
): Promise<void> {
  await deps.send({ template, to: user.email, locale: user.dashboard_language, params });
}

export async function userById(id: string): Promise<UserRow | undefined> {
  const rows = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, id))
    .limit(1);
  return rows[0];
}

export function dateLabel(date: Date): string {
  return date.toISOString().slice(0, 10);
}
