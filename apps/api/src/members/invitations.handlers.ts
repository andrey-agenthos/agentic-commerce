import { normalizeEmail } from '@commerce/auth';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type AssignmentInput,
  type Invitation,
  type ListSpec,
  type invitationAccept,
  type invitationCreate,
  type invitationDecline,
  type invitationList,
  type invitationPreview,
  type invitationResend,
  type invitationRevoke,
  type invitationUpdate,
} from '@commerce/contracts';
import { and, db, eq, narrowToOrganization, newId, schema, sql } from '@commerce/db';
import {
  CommittedFailure,
  type OperationContext,
  type OperationHandler,
} from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { organizationError } from '../organizations/errors.js';
import { loadRoles, normalizeAssignments, type NormalizedAssignment } from './assignments.js';
import { checkGrant } from './escalation.js';
import { actorAccess, escalationError, insertAssignmentValues } from './members.handlers.js';
import {
  INVITATION_RESEND_MAX,
  INVITATION_RESEND_MIN_MINUTES,
  INVITATION_TTL_DAYS,
  INVITATIONS_PER_DAY_MAX,
} from './ports.js';
import {
  iso,
  loadAssignments,
  loadEnvironments,
  lockOrganization,
  type UserRow,
} from './queries.js';
import { checkSeats } from './seats.js';
import {
  actingUserId,
  assertOrganizationWritable,
  dateLabel,
  emit,
  mailUser,
  userById,
  writeAudit,
  type MemberDeps,
} from './support.js';
import { generateToken, hashToken } from './tokens.js';

type InvitationRow = typeof schema.invitation.$inferSelect;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_SPEC: ListSpec = {
  sortable: ['created_at', 'expires_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const COLUMNS: SortColumns = {
  id: sql`i.id`,
  created_at: sql`i.created_at`,
  expires_at: sql`i.expires_at`,
};

function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

function invitationId(value: string): string {
  const id = decodePublicId('inv', value);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

async function presentInvitation(row: InvitationRow): Promise<Invitation> {
  const inviter = await userById(row.invited_by_user_id);
  return {
    id: encodePublicId('inv', row.id),
    email: row.email,
    status: row.status,
    assignments: row.assignments as Invitation['assignments'],
    message: row.message,
    requires_sso: row.requires_sso_connection_id !== null,
    invited_by: {
      id: encodePublicId('usr', row.invited_by_user_id),
      email: inviter?.email ?? '',
      full_name: inviter?.full_name ?? null,
    },
    expires_at: iso(row.expires_at) as string,
    send_count: row.send_count,
    last_sent_at: iso(row.last_sent_at) as string,
    last_delivery_status: row.last_delivery_status,
    accepted_at: iso(row.accepted_at),
    created_at: iso(row.created_at) as string,
    version: row.version,
  };
}

function eventData(row: InvitationRow, extra: Record<string, unknown> = {}) {
  return {
    invitation_id: encodePublicId('inv', row.id),
    email: row.email,
    assignments: row.assignments,
    invited_by: encodePublicId('usr', row.invited_by_user_id),
    ...extra,
  };
}

function invitationAudit(row: InvitationRow) {
  return {
    email: row.email,
    status: row.status,
    message: row.message,
    expires_at: row.expires_at.toISOString(),
    send_count: row.send_count,
    assignments: row.assignments.map((a) => `${a.role_id}@${a.scope_type}`),
  };
}

export function invitationHandlers(deps: MemberDeps) {
  const { now } = deps;

  async function sendInvitationEmail(
    row: InvitationRow,
    token: string,
    organization: { name: string },
    inviter: Pick<UserRow, 'full_name' | 'email'>,
    roleSummary: string,
  ): Promise<void> {
    const invitee = await db
      .select({ language: schema.userAccount.dashboard_language })
      .from(schema.userAccount)
      .where(eq(schema.userAccount.email, row.email))
      .limit(1);
    await deps.send({
      template: 'member_invitation',
      to: row.email,
      locale: invitee[0]?.language ?? 'en',
      params: {
        inviter_name: inviter.full_name ?? inviter.email,
        organization_name: organization.name,
        role_summary: roleSummary,
        personal_message: row.message ?? '',
        accept_url: deps.dashboardUrl(`/invitations/accept?token=${token}`),
        expires_on: dateLabel(row.expires_at),
      },
    });
  }

  async function orgRoleName(items: readonly { role_id: string }[]): Promise<string> {
    const ids = items.flatMap((a) => {
      const id = decodePublicId('rol', a.role_id);
      return id === undefined ? [] : [id];
    });
    const roles = await loadRoles(ids);
    return [...roles.values()].find((r) => r.level === 'org')?.name ?? '';
  }

  function roleSummaryOf(assignments: readonly NormalizedAssignment[]): string {
    return assignments.find((a) => a.role.level === 'org')?.role.name ?? '';
  }

  async function findByToken(
    token: string,
  ): Promise<{ row: InvitationRow; organizationId: string }> {
    const found = await db.execute<{ id: string; organization_id: string }>(
      sql`select * from scope_resolution.invitation_by_token(${hashToken(token)})`,
    );
    const hit = found.rows[0];
    if (!hit) throw organizationError('TOKEN_INVALID');
    await narrowToOrganization(hit.organization_id);
    const rows = await db
      .select()
      .from(schema.invitation)
      .where(eq(schema.invitation.id, hit.id))
      .limit(1);
    const row = rows[0];
    if (!row) throw organizationError('TOKEN_INVALID');
    return { row, organizationId: hit.organization_id };
  }

  async function orgRow(organizationId: string) {
    const rows = await db
      .select()
      .from(schema.organization)
      .where(eq(schema.organization.id, organizationId))
      .limit(1);
    const row = rows[0];
    if (!row) throw organizationError('TOKEN_INVALID');
    return row;
  }

  return {
    // BR-F02-20.
    create: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      const actor = await actorAccess(context);
      const assignments = await normalizeAssignments(input.assignments, {
        now: now(),
        entitlements: deps.entitlements,
        organizationId: org.id,
        requireOneOrgRole: true,
      });
      const environments = await loadEnvironments();
      for (const target of assignments) {
        const problem = checkGrant({ actor: actor.assignments, target, environments, now: now() });
        if (problem) throw escalationError(problem);
      }

      const skipped: { email: string; code: string }[] = [];
      const wanted: string[] = [];
      for (const raw of input.emails) {
        const email = normalizeEmail(raw);
        if (email === null) {
          skipped.push({ email: raw, code: 'INVALID_FORMAT' });
        } else if (!wanted.includes(email)) wanted.push(email);
      }
      const domains = org.allowed_email_domains;
      const fresh: string[] = [];
      for (const email of wanted) {
        const domain = email.split('@')[1] ?? '';
        if (domains.length > 0 && !domains.includes(domain)) {
          skipped.push({ email, code: 'EMAIL_DOMAIN_NOT_ALLOWED' });
          continue;
        }
        const member = await db
          .select({ id: schema.organizationMember.id })
          .from(schema.organizationMember)
          .innerJoin(
            schema.userAccount,
            eq(schema.userAccount.id, schema.organizationMember.user_account_id),
          )
          .where(eq(schema.userAccount.email, email))
          .limit(1);
        if (member.length > 0) {
          skipped.push({ email, code: 'ALREADY_MEMBER' });
          continue;
        }
        const pending = await db
          .select({ id: schema.invitation.id, expires_at: schema.invitation.expires_at })
          .from(schema.invitation)
          .where(and(eq(schema.invitation.email, email), eq(schema.invitation.status, 'pending')))
          .limit(1);
        if (pending.length > 0) {
          skipped.push({ email, code: 'UNIQUE' });
          continue;
        }
        fresh.push(email);
      }

      const sent = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from invitation where created_at > ${new Date(now().getTime() - DAY_MS)}`,
      );
      const limit = deps.options.invitationsPerDay ?? INVITATIONS_PER_DAY_MAX;
      if ((sent.rows[0]?.count ?? 0) + fresh.length > limit) {
        throw new ApiError({ code: 'RATE_LIMITED', details: { limit, per: 'day' } });
      }
      if (fresh.length > 0) await checkSeats(deps, org.id, fresh.length);

      const inviter = await userById(actor.userId);
      const roleSummary = roleSummaryOf(assignments);
      const items: Invitation[] = [];
      for (const email of fresh) {
        const token = generateToken();
        const sso = await deps.sso.enforcedConnectionFor(org.id, email);
        const expires = new Date(now().getTime() + INVITATION_TTL_DAYS * DAY_MS);
        const [row] = await db
          .insert(schema.invitation)
          .values({
            id: newId(),
            organization_id: org.id,
            email,
            token_hash: hashToken(token),
            assignments: input.assignments as AssignmentInput[],
            message: input.message ?? null,
            requires_sso_connection_id: sso?.id ?? null,
            invited_by_user_id: actor.userId,
            expires_at: expires,
            last_sent_at: now(),
            created_by_type: 'user',
            created_by_id: actor.userId,
          })
          .returning();
        const created = row as InvitationRow;
        await emit(context, 'invitation.created', { id: created.id }, eventData(created));
        await writeAudit(deps, context, {
          operation: 'invitation.create',
          action: 'create',
          organizationId: org.id,
          resource: { type: 'invitation', id: created.id, display: email },
          before: null,
          after: invitationAudit(created),
        });
        if (inviter) await sendInvitationEmail(created, token, org, inviter, roleSummary);
        items.push(await presentInvitation(created));
      }
      return { items, skipped };
    },

    list: async (input, context) => {
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'invitation.list',
        filter: {
          status: input.status ?? null,
          invited_by: input.invited_by ?? null,
          email: input.email ?? null,
        },
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const invitedBy =
        input.invited_by === undefined ? undefined : decodePublicId('usr', input.invited_by);
      const email = input.email ? `%${input.email.replaceAll(/[%_\\]/g, '\\$&')}%` : undefined;
      // A pending invitation past its expiry is shown as expired even before the sweeper ran.
      const found = await db.execute<InvitationRow>(sql`
        select i.* from invitation i
         where ${input.status ? sql`(case when i.status = 'pending' and i.expires_at <= ${now()} then 'expired' else i.status end) = ${input.status}` : sql`true`}
           and ${invitedBy ? sql`i.invited_by_user_id = ${invitedBy}::uuid` : sql`true`}
           and ${email ? sql`i.email::text ilike ${email}` : sql`true`}
           and ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const items: Invitation[] = [];
      for (const raw of page.items) {
        const row = await db
          .select()
          .from(schema.invitation)
          .where(eq(schema.invitation.id, raw.id))
          .limit(1);
        const loaded = row[0] as InvitationRow;
        const presented = await presentInvitation(loaded);
        items.push(
          loaded.status === 'pending' && loaded.expires_at <= now()
            ? { ...presented, status: 'expired' }
            : presented,
        );
      }
      return { items, page_info: page.page_info };
    },

    update: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      const id = invitationId(input.id);
      const rows = await db
        .select()
        .from(schema.invitation)
        .where(eq(schema.invitation.id, id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      assertExpectedVersion(row.version, input.expected_version);
      if (row.status !== 'pending') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: row.status } });
      }
      let assignments = row.assignments;
      if (input.assignments !== undefined) {
        const normalized = await normalizeAssignments(input.assignments, {
          now: now(),
          entitlements: deps.entitlements,
          organizationId: org.id,
          requireOneOrgRole: true,
        });
        const actor = await actorAccess(context);
        const environments = await loadEnvironments();
        for (const target of normalized) {
          const problem = checkGrant({
            actor: actor.assignments,
            target,
            environments,
            now: now(),
          });
          if (problem) throw escalationError(problem);
        }
        assignments = input.assignments;
      }
      const updated = (
        await db
          .update(schema.invitation)
          .set({
            assignments,
            message: input.message === undefined ? row.message : input.message,
            version: row.version + 1,
            updated_at: now(),
            updated_by_type: context.principal.actor.type,
            updated_by_id: context.principal.actor.id,
          })
          .where(eq(schema.invitation.id, id))
          .returning()
      )[0] as InvitationRow;
      await writeAudit(deps, context, {
        operation: 'invitation.update',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'invitation', id, display: row.email },
        before: invitationAudit(row),
        after: invitationAudit(updated),
      });
      return presentInvitation(updated);
    },

    // BR-F02-21: a new token, 7 days from now, at most 5 sends, 10 minutes apart.
    resend: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      const id = invitationId(input.id);
      const rows = await db
        .select()
        .from(schema.invitation)
        .where(eq(schema.invitation.id, id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      const expiredRecently =
        (row.status === 'expired' || (row.status === 'pending' && row.expires_at <= now())) &&
        now().getTime() - row.expires_at.getTime() <= 30 * DAY_MS;
      if (row.status !== 'pending' && !expiredRecently) {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: row.status } });
      }
      if (row.send_count >= INVITATION_RESEND_MAX) {
        throw organizationError('LIMIT_REACHED', { details: { limit: INVITATION_RESEND_MAX } });
      }
      if (now().getTime() - row.last_sent_at.getTime() < INVITATION_RESEND_MIN_MINUTES * 60_000) {
        throw new ApiError({
          code: 'RATE_LIMITED',
          details: { min_minutes: INVITATION_RESEND_MIN_MINUTES },
        });
      }
      if (row.status === 'expired') await checkSeats(deps, org.id, 1);
      const token = generateToken();
      const updated = (
        await db
          .update(schema.invitation)
          .set({
            token_hash: hashToken(token),
            status: 'pending',
            expires_at: new Date(now().getTime() + INVITATION_TTL_DAYS * DAY_MS),
            send_count: row.send_count + 1,
            last_sent_at: now(),
            last_delivery_status: null,
            version: row.version + 1,
            updated_at: now(),
            updated_by_type: context.principal.actor.type,
            updated_by_id: context.principal.actor.id,
          })
          .where(eq(schema.invitation.id, id))
          .returning()
      )[0] as InvitationRow;
      const inviter = await userById(context.principal.actor.id ?? updated.invited_by_user_id);
      const orgRole = await orgRoleName(updated.assignments);
      if (inviter) await sendInvitationEmail(updated, token, org, inviter, orgRole);
      await emit(context, 'invitation.resent', { id }, eventData(updated));
      await writeAudit(deps, context, {
        operation: 'invitation.resend',
        action: 'execute',
        organizationId: org.id,
        resource: { type: 'invitation', id, display: row.email },
        before: invitationAudit(row),
        after: invitationAudit(updated),
      });
      return presentInvitation(updated);
    },

    revoke: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status, { allowReadOnly: true });
      const id = invitationId(input.id);
      const rows = await db
        .select()
        .from(schema.invitation)
        .where(eq(schema.invitation.id, id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      if (row.status !== 'pending') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: row.status } });
      }
      const updated = await closeInvitation(row, 'revoked', context, actingUserId(context));
      await writeAudit(deps, context, {
        operation: 'invitation.revoke',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'invitation', id, display: row.email },
        before: invitationAudit(row),
        after: invitationAudit(updated),
      });
      return presentInvitation(updated);
    },

    // 12.18: what the accept page shows before sign-in.
    preview: async (input) => {
      const { row, organizationId } = await findByToken(input.token);
      const org = await orgRow(organizationId);
      const inviter = await userById(row.invited_by_user_id);
      const exists = await db
        .select({ id: schema.userAccount.id })
        .from(schema.userAccount)
        .where(eq(schema.userAccount.email, row.email))
        .limit(1);
      const orgRoleId = row.assignments
        .map((a) => decodePublicId('rol', a.role_id))
        .filter(Boolean)[0];
      const roles = orgRoleId
        ? await db.select().from(schema.role).where(eq(schema.role.id, orgRoleId)).limit(1)
        : [];
      const sso = await deps.sso.enforcedConnectionFor(organizationId, row.email);
      const expired = row.status === 'pending' && row.expires_at <= now();
      return {
        organization: { name: org.name, logo_url: null },
        inviter: { name: inviter?.full_name ?? null },
        email_masked: maskEmail(row.email),
        assignments_summary: {
          org_role_name: roles[0]?.name ?? null,
          store_access_count: row.assignments.filter((a) => a.scope_type !== 'organization').length,
        },
        requires_sso: sso !== null,
        status: expired ? ('expired' as const) : row.status,
        expires_at: row.expires_at.toISOString(),
        user_exists: exists.length > 0,
      };
    },

    // §8.5.
    accept: async (input, context) => {
      const userId = actingUserId(context);
      const user = await userById(userId);
      if (!user) throw new ApiError({ code: 'UNAUTHENTICATED' });
      const { row, organizationId } = await findByToken(input.token);
      if (row.status !== 'pending') {
        throw organizationError('INVITATION_NOT_PENDING', { details: { status: row.status } });
      }
      if (row.expires_at <= now()) {
        await db
          .update(schema.invitation)
          .set({ status: 'expired', version: row.version + 1, updated_at: now() })
          .where(eq(schema.invitation.id, row.id));
        throw new CommittedFailure(organizationError('INVITATION_EXPIRED'));
      }
      if (user.email.toLowerCase() !== row.email.toLowerCase() || !user.email_verified_at) {
        throw organizationError('INVITATION_EMAIL_MISMATCH');
      }
      const org = await orgRow(organizationId);
      if (['pending_deletion', 'deleted', 'suspended'].includes(org.status)) {
        throw organizationError('ORG_NOT_ACCEPTING', { details: { status: org.status } });
      }
      const domain = row.email.split('@')[1] ?? '';
      if (org.allowed_email_domains.length > 0 && !org.allowed_email_domains.includes(domain)) {
        throw organizationError('EMAIL_DOMAIN_NOT_ALLOWED');
      }
      const connection = await deps.sso.enforcedConnectionFor(organizationId, user.email);
      if (connection && deps.sso.sessionConnectionId?.(context) !== connection.id) {
        throw organizationError('SSO_REQUIRED', {
          details: { connection_id: connection.id, redirect: connection.startUrl },
        });
      }
      const existing = await db
        .select({ id: schema.organizationMember.id })
        .from(schema.organizationMember)
        .where(eq(schema.organizationMember.user_account_id, userId))
        .limit(1);
      if (existing.length > 0) {
        await db
          .update(schema.invitation)
          .set({
            status: 'revoked',
            revoked_at: now(),
            version: row.version + 1,
            updated_at: now(),
          })
          .where(eq(schema.invitation.id, row.id));
        throw new CommittedFailure(organizationError('ALREADY_MEMBER'));
      }

      // Re-validate each item against today's roles, stores, environments and channels.
      const kept: NormalizedAssignment[] = [];
      const dropped: typeof row.assignments = [];
      for (const item of row.assignments) {
        try {
          const [one] = await normalizeAssignments([item as AssignmentInput], {
            now: now(),
            entitlements: deps.entitlements,
            organizationId,
            requireOneOrgRole: false,
          });
          if (one) kept.push(one);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          dropped.push(item);
        }
      }
      const memberId = newId();
      await db.insert(schema.organizationMember).values({
        id: memberId,
        organization_id: organizationId,
        user_account_id: userId,
        source: 'invitation',
        invitation_id: row.id,
        invited_by_user_id: row.invited_by_user_id,
        created_by_type: 'user',
        created_by_id: userId,
      });
      for (const a of kept) {
        await db.insert(schema.roleAssignment).values({
          id: newId(),
          ...insertAssignmentValues(
            organizationId,
            memberId,
            a,
            row.invited_by_user_id,
            'invitation',
            row.id,
          ),
        });
      }
      if (!kept.some((a) => a.role.level === 'org')) {
        const fallback = await db
          .select()
          .from(schema.role)
          .where(eq(schema.role.key, 'member'))
          .limit(1);
        const role = fallback[0];
        if (role) {
          await db.insert(schema.roleAssignment).values({
            organization_id: organizationId,
            member_id: memberId,
            role_id: role.id,
            scope_type: 'organization',
            source: 'system',
            granted_by_user_id: null,
            created_by_type: 'system',
          });
        }
      }
      const accepted = (
        await db
          .update(schema.invitation)
          .set({
            status: 'accepted',
            accepted_at: now(),
            accepted_user_id: userId,
            member_id: memberId,
            version: row.version + 1,
            updated_at: now(),
            updated_by_type: 'user',
            updated_by_id: userId,
          })
          .where(eq(schema.invitation.id, row.id))
          .returning()
      )[0] as InvitationRow;
      const orgRole = (await loadAssignments([memberId])).find((a) => a.role.level === 'org');
      await emit(
        context,
        'member.joined',
        { id: memberId },
        {
          member_id: encodePublicId('mem', memberId),
          user_id: encodePublicId('usr', userId),
          source: 'invitation',
          org_role: orgRole
            ? {
                id: encodePublicId('rol', orgRole.role.id),
                key: orgRole.role.key,
                name: orgRole.role.name,
              }
            : null,
        },
      );
      await emit(
        context,
        'invitation.accepted',
        { id: row.id },
        {
          invitation_id: encodePublicId('inv', row.id),
          member_id: encodePublicId('mem', memberId),
          user_id: encodePublicId('usr', userId),
          dropped_assignments: dropped,
        },
      );
      await writeAudit(deps, context, {
        operation: 'invitation.accept',
        action: 'execute',
        organizationId,
        resource: { type: 'invitation', id: row.id, display: row.email },
        before: invitationAudit(row),
        after: invitationAudit(accepted),
      });
      const inviter = await userById(row.invited_by_user_id);
      if (inviter) {
        await mailUser(deps, 'invitation_accepted', inviter, {
          member_name: user.full_name ?? user.email,
          organization_name: org.name,
          dropped_note: dropped.length > 0 ? String(dropped.length) : '',
          members_url: deps.dashboardUrl('/members'),
        });
      }
      deps.access.invalidate(organizationId);
      return {
        organization: {
          id: encodePublicId('org', org.id),
          name: org.name,
          slug: org.slug,
        },
        member_id: encodePublicId('mem', memberId),
        dropped_assignments: dropped as AssignmentInput[],
      };
    },

    decline: async (input, context) => {
      const { row, organizationId } = await findByToken(input.token);
      if (row.status !== 'pending') {
        throw organizationError('INVITATION_NOT_PENDING', { details: { status: row.status } });
      }
      const updated = await closeInvitation(row, 'declined', context, null);
      await writeAudit(deps, context, {
        operation: 'invitation.decline',
        action: 'update',
        organizationId,
        resource: { type: 'invitation', id: row.id, display: row.email },
        before: invitationAudit(row),
        after: invitationAudit(updated),
      });
      return { ok: true as const };
    },
  } satisfies {
    create: OperationHandler<typeof invitationCreate>;
    list: OperationHandler<typeof invitationList>;
    update: OperationHandler<typeof invitationUpdate>;
    resend: OperationHandler<typeof invitationResend>;
    revoke: OperationHandler<typeof invitationRevoke>;
    preview: OperationHandler<typeof invitationPreview>;
    accept: OperationHandler<typeof invitationAccept>;
    decline: OperationHandler<typeof invitationDecline>;
  };

  async function closeInvitation(
    row: InvitationRow,
    status: 'revoked' | 'declined',
    context: OperationContext,
    revokedBy: string | null,
  ): Promise<InvitationRow> {
    const updated = (
      await db
        .update(schema.invitation)
        .set({
          status,
          ...(status === 'revoked' ? { revoked_at: now(), revoked_by_user_id: revokedBy } : {}),
          version: row.version + 1,
          updated_at: now(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.invitation.id, row.id))
        .returning()
    )[0] as InvitationRow;
    await emit(
      context,
      status === 'revoked' ? 'invitation.revoked' : 'invitation.declined',
      { id: row.id },
      eventData(updated),
    );
    return updated;
  }
}
