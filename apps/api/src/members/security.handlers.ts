import { BlockList, isIP } from 'node:net';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  type organizationAcceptOwnership,
  type organizationCancelOwnershipTransfer,
  type organizationGetOwnershipTransfer,
  type organizationPreviewSecurityPolicy,
  type organizationTransferOwnership,
  type organizationUpdateSecurityPolicy,
  type SecurityImpact,
} from '@commerce/contracts';
import { and, db, eq, narrowToOrganization, schema, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import { organizationError } from '../organizations/errors.js';
import { auditSnapshot, eventSnapshot, presentOrganization } from '../organizations/present.js';
import { actorAccess } from './members.handlers.js';
import { OWNERS_PER_ORG_MAX, OWNERSHIP_TRANSFER_HOURS } from './ports.js';
import {
  activeOwnerIds,
  iso,
  loadAssignments,
  lockOrganization,
  outsideAllowedDomains,
} from './queries.js';
import { generateToken, hashToken } from './tokens.js';
import {
  assertOrganizationWritable,
  dateLabel,
  emit,
  mailUser,
  requireCode,
  userById,
  writeAudit,
  type MemberDeps,
} from './support.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

type OrgRow = typeof schema.organization.$inferSelect;

type PolicyInput = {
  mfa_required?: boolean | undefined;
  mfa_grace_period_days?: number | undefined;
  mfa_allowed_methods?: ('totp' | 'webauthn')[] | undefined;
  session_idle_timeout_minutes?: number | null | undefined;
  session_absolute_lifetime_hours?: number | null | undefined;
  ip_allowlist?: string[] | undefined;
  allowed_email_domains?: string[] | undefined;
  support_access_enabled?: boolean | undefined;
};

const POLICY_FIELDS = [
  'mfa_required',
  'mfa_grace_period_days',
  'mfa_allowed_methods',
  'session_idle_timeout_minutes',
  'session_absolute_lifetime_hours',
  'ip_allowlist',
  'allowed_email_domains',
  'support_access_enabled',
] as const;

function invalid(field: string, reason: string, details: Record<string, unknown> = {}): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason, ...details } });
}

/** `203.0.113.0/24`, `2001:db8::/32` or a single address. */
export function ipInList(ip: string, list: readonly string[]): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  const blocks = new BlockList();
  for (const entry of list) {
    const [address, prefix] = entry.split('/');
    const entryFamily = address === undefined ? 0 : isIP(address);
    if (address === undefined || entryFamily === 0) continue;
    const type = entryFamily === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) blocks.addAddress(address, type);
    else blocks.addSubnet(address, Number(prefix), type);
  }
  return blocks.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

function validateCidr(entry: string): boolean {
  const [address, prefix, extra] = entry.split('/');
  if (extra !== undefined || address === undefined) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

function canonicalDomain(domain: string): string {
  return domain.replace(/^@/, '').toLowerCase();
}

function memberIdOf(value: string): string {
  const id = decodePublicId('mem', value);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

export function securityHandlers(deps: MemberDeps) {
  const { now } = deps;

  function assertTargetsThisOrganization(value: string, organizationId: string): void {
    const id = decodePublicId('org', value);
    if (id !== undefined && id !== organizationId) throw new ApiError({ code: 'NOT_FOUND' });
  }

  async function impactOf(next: {
    mfa_required: boolean;
    allowed_email_domains: readonly string[];
  }): Promise<SecurityImpact> {
    const rows = await db.execute<{ id: string; email: string; mfa_enabled: boolean }>(sql`
      select m.id, u.email::text as email, u.mfa_enabled
        from organization_member m join user_account u on u.id = m.user_account_id
       where m.status = 'active' order by u.email limit 5000`);
    const members = rows.rows.map((r) => {
      const reasons: ('no_mfa' | 'outside_domain')[] = [];
      if (next.mfa_required && !r.mfa_enabled) reasons.push('no_mfa');
      if (outsideAllowedDomains(r.email, next.allowed_email_domains))
        reasons.push('outside_domain');
      return { member_id: encodePublicId('mem', r.id), email: r.email, reasons };
    });
    const affected = members.filter((m) => m.reasons.length > 0);
    return {
      members_without_mfa: affected.filter((m) => m.reasons.includes('no_mfa')).length,
      members_outside_domains: affected.filter((m) => m.reasons.includes('outside_domain')).length,
      members: affected.slice(0, 100),
    };
  }

  function merged(org: OrgRow, input: PolicyInput) {
    return {
      mfa_required: input.mfa_required ?? org.mfa_required,
      mfa_grace_period_days: input.mfa_grace_period_days ?? org.mfa_grace_period_days,
      mfa_allowed_methods: input.mfa_allowed_methods ?? org.mfa_allowed_methods,
      session_idle_timeout_minutes:
        input.session_idle_timeout_minutes === undefined
          ? org.session_idle_timeout_minutes
          : input.session_idle_timeout_minutes,
      session_absolute_lifetime_hours:
        input.session_absolute_lifetime_hours === undefined
          ? org.session_absolute_lifetime_hours
          : input.session_absolute_lifetime_hours,
      ip_allowlist: input.ip_allowlist ?? org.ip_allowlist,
      allowed_email_domains: (input.allowed_email_domains ?? org.allowed_email_domains).map(
        canonicalDomain,
      ),
      support_access_enabled: input.support_access_enabled ?? org.support_access_enabled,
    };
  }

  /** BR-F02-05: the entitlement of every policy that is turned on or changed. */
  async function assertEntitled(org: OrgRow, input: PolicyInput): Promise<void> {
    const need: [string, boolean][] = [
      ['security.mfa_enforcement', input.mfa_required === true && !org.mfa_required],
      [
        'security.session_policy',
        (input.session_idle_timeout_minutes ?? null) !== null ||
          (input.session_absolute_lifetime_hours ?? null) !== null,
      ],
      ['security.ip_allowlist', (input.ip_allowlist?.length ?? 0) > 0],
    ];
    for (const [key, required] of need) {
      if (required && !(await deps.entitlements.has(org.id, key))) {
        throw new ApiError(
          {
            code: 'FEATURE_NOT_IN_PLAN',
            message: 'Your plan does not include this security setting.',
            details: { feature: key },
          },
          { status: 402 },
        );
      }
    }
  }

  async function assertNoLockOut(
    context: Parameters<OperationHandler<typeof organizationUpdateSecurityPolicy>>[1],
    next: ReturnType<typeof merged>,
    input: PolicyInput,
  ): Promise<void> {
    const ip = context.request.ip;
    if (input.ip_allowlist !== undefined && next.ip_allowlist.length > 0 && ip) {
      if (!ipInList(ip, next.ip_allowlist)) {
        throw invalid('ip_allowlist', 'actor_ip_not_listed', { ip });
      }
    }
    const { userId } = await actorAccess(context);
    if (input.mfa_allowed_methods !== undefined) {
      const methods = next.mfa_allowed_methods;
      if (
        methods.length === 1 &&
        methods[0] === 'webauthn' &&
        !(await deps.mfa.hasPasskey(userId))
      ) {
        throw invalid('mfa_allowed_methods', 'actor_has_no_passkey');
      }
    }
    if (input.allowed_email_domains !== undefined && next.allowed_email_domains.length > 0) {
      const user = await userById(userId);
      if (user && outsideAllowedDomains(user.email, next.allowed_email_domains)) {
        throw invalid('allowed_email_domains', 'actor_domain_not_listed');
      }
    }
  }

  function checkShape(input: PolicyInput): void {
    for (const entry of input.ip_allowlist ?? []) {
      if (!validateCidr(entry)) throw invalid('ip_allowlist', 'invalid_cidr', { value: entry });
    }
    for (const domain of input.allowed_email_domains ?? []) {
      if (!/^@?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(domain)) {
        throw invalid('allowed_email_domains', 'invalid_domain', { value: domain });
      }
    }
  }

  function transferOf(org: OrgRow) {
    if (!org.ownership_transfer_to_member_id || !org.ownership_transfer_expires_at) return null;
    if (org.ownership_transfer_expires_at <= now()) return null;
    return {
      target_member_id: encodePublicId('mem', org.ownership_transfer_to_member_id),
      requested_by_user_id: encodePublicId('usr', org.ownership_transfer_requested_by ?? ''),
      demote_to_role_id: org.ownership_transfer_demote_to_role_id
        ? encodePublicId('rol', org.ownership_transfer_demote_to_role_id)
        : null,
      expires_at: iso(org.ownership_transfer_expires_at) as string,
    };
  }

  const clearTransfer = {
    ownership_transfer_to_member_id: null,
    ownership_transfer_requested_by: null,
    ownership_transfer_expires_at: null,
    ownership_transfer_demote_to_role_id: null,
    ownership_transfer_token_hash: null,
  } as const;

  async function saveOrg(
    org: OrgRow,
    context: Parameters<OperationHandler<typeof organizationUpdateSecurityPolicy>>[1],
    set: Partial<typeof schema.organization.$inferInsert>,
  ): Promise<OrgRow> {
    const rows = await db
      .update(schema.organization)
      .set({
        ...set,
        version: org.version + 1,
        updated_at: now(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.organization.id, org.id))
      .returning();
    return rows[0] as OrgRow;
  }

  async function orgRoleOf(memberId: string) {
    const loaded = await loadAssignments([memberId]);
    return loaded.find((l) => l.role.level === 'org' && l.assignment.scope_type === 'organization');
  }

  return {
    updateSecurityPolicy: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertTargetsThisOrganization(input.id, org.id);
      assertOrganizationWritable(org.status);
      assertExpectedVersion(org.version, input.expected_version);
      await deps.stepUp.require(context);
      const policy: PolicyInput = input;
      checkShape(policy);
      await assertEntitled(org, policy);
      const next = merged(org, policy);
      await assertNoLockOut(context, next, policy);

      const turnedOn = next.mfa_required && !org.mfa_required;
      const set: Partial<typeof schema.organization.$inferInsert> = {};
      for (const field of POLICY_FIELDS) {
        if (policy[field] !== undefined) {
          (set as Record<string, unknown>)[field] = next[field];
        }
      }
      if (turnedOn) set.mfa_required_since = now();
      if (!next.mfa_required && org.mfa_required) set.mfa_required_since = null;
      const after = await saveOrg(org, context, set);
      const impact = await impactOf(next);

      await emit(context, 'organization.updated', { id: org.id }, eventSnapshot(after), {
        changes: Object.fromEntries(
          POLICY_FIELDS.filter((f) => policy[f] !== undefined).map((f) => [
            f,
            { from: org[f], to: after[f] },
          ]),
        ),
      });
      await writeAudit(deps, context, {
        operation: 'organization.update_security_policy',
        action: 'update',
        category: 'access',
        organizationId: org.id,
        resource: { type: 'organization', id: org.id, display: org.name },
        before: { ...auditSnapshot(org), ...pick(org) },
        after: { ...auditSnapshot(after), ...pick(after) },
        schema: {
          types: {
            mfa_allowed_methods: 'array',
            ip_allowlist: 'array',
            allowed_email_domains: 'array',
          },
        },
      });

      if (turnedOn) {
        const deadline = new Date(now().getTime() + next.mfa_grace_period_days * DAY_MS);
        const members = await db.execute<{ email: string; dashboard_language: string }>(sql`
          select u.email::text as email, u.dashboard_language
            from organization_member m join user_account u on u.id = m.user_account_id
           where m.status = 'active' and not u.mfa_enabled`);
        for (const user of members.rows) {
          await mailUser(deps, 'organization_mfa_required', user, {
            organization_name: org.name,
            deadline: dateLabel(deadline),
            security_url: deps.dashboardUrl('/account/security'),
          });
        }
      }
      deps.access.invalidate(org.id);
      return { ...presentOrganization(after), impact };
    },

    previewSecurityPolicy: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertTargetsThisOrganization(input.id, org.id);
      const policy: PolicyInput = input;
      checkShape(policy);
      return { impact: await impactOf(merged(org, policy)) };
    },

    transferOwnership: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertTargetsThisOrganization(input.id, org.id);
      assertOrganizationWritable(org.status);
      await deps.stepUp.require(context);
      const actor = await actorAccess(context);
      const actorMember = actor.memberId;
      const owners = await activeOwnerIds();
      if (actorMember === null || !owners.includes(actorMember)) {
        throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'owner_required' } });
      }
      if (transferOf(org)) {
        throw new ApiError({ code: 'CONFLICT', details: { reason: 'transfer_pending' } });
      }
      const targetId = memberIdOf(input.target_member_id);
      if (targetId === actorMember) throw invalid('target_member_id', 'self');
      const rows = await db
        .select({ member: schema.organizationMember, user: schema.userAccount })
        .from(schema.organizationMember)
        .innerJoin(
          schema.userAccount,
          eq(schema.userAccount.id, schema.organizationMember.user_account_id),
        )
        .where(eq(schema.organizationMember.id, targetId))
        .limit(1);
      const target = rows[0];
      if (!target) throw new ApiError({ code: 'NOT_FOUND' });
      if (target.member.status !== 'active') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: target.member.status } });
      }
      if (target.user.email_verified_at === null)
        throw invalid('target_member_id', 'email_not_verified');
      if (org.mfa_required && !target.user.mfa_enabled)
        throw invalid('target_member_id', 'mfa_not_enrolled');
      if (owners.includes(targetId)) throw invalid('target_member_id', 'already_owner');
      if (owners.length >= OWNERS_PER_ORG_MAX && input.demote_self_to_role_id === undefined) {
        throw invalid('target_member_id', 'owners_limit', { limit: OWNERS_PER_ORG_MAX });
      }
      let demoteTo: string | null = null;
      if (input.demote_self_to_role_id !== undefined) {
        demoteTo = decodePublicId('rol', input.demote_self_to_role_id) ?? null;
        if (demoteTo === null) throw new ApiError({ code: 'NOT_FOUND' });
        const roles = await db
          .select()
          .from(schema.role)
          .where(eq(schema.role.id, demoteTo))
          .limit(1);
        const role = roles[0];
        if (!role) throw new ApiError({ code: 'NOT_FOUND' });
        if (role.level !== 'org' || role.key === 'owner') {
          throw invalid('demote_self_to_role_id', 'not_an_org_role');
        }
      }
      const token = generateToken();
      const expires = new Date(now().getTime() + OWNERSHIP_TRANSFER_HOURS * HOUR_MS);
      await saveOrg(org, context, {
        ownership_transfer_to_member_id: targetId,
        ownership_transfer_requested_by: actor.userId,
        ownership_transfer_expires_at: expires,
        ownership_transfer_demote_to_role_id: demoteTo,
        ownership_transfer_token_hash: hashToken(token),
      });
      const requester = await userById(actor.userId);
      await mailUser(deps, 'ownership_transfer_requested', target.user, {
        owner_name: requester?.full_name ?? requester?.email ?? '',
        organization_name: org.name,
        accept_url: deps.dashboardUrl(`/ownership/accept?token=${token}`),
        expires_on: dateLabel(expires),
      });
      await emit(
        context,
        'organization.ownership_transfer_requested',
        { id: org.id },
        {
          target_member_id: encodePublicId('mem', targetId),
          expires_at: expires.toISOString(),
        },
      );
      await writeAudit(deps, context, {
        operation: 'organization.transfer_ownership',
        action: 'update',
        category: 'access',
        organizationId: org.id,
        resource: { type: 'organization', id: org.id, display: org.name },
        before: { ownership_transfer: null },
        after: { ownership_transfer: target.user.email },
      });
      return { pending_until: expires.toISOString() };
    },

    acceptOwnership: async (input, context) => {
      const found = await db.execute<{ organization_id: string }>(
        sql`select * from scope_resolution.organization_by_ownership_token(${hashToken(input.token)})`,
      );
      const hit = found.rows[0];
      if (!hit) throw organizationError('TOKEN_INVALID');
      await narrowToOrganization(hit.organization_id);
      await deps.stepUp.require(context);
      const org = await lockOrganization(hit.organization_id);
      if (!org.ownership_transfer_to_member_id || !org.ownership_transfer_expires_at) {
        throw organizationError('TOKEN_INVALID');
      }
      if (org.ownership_transfer_expires_at <= now()) throw organizationError('TOKEN_EXPIRED');
      assertOrganizationWritable(org.status);
      const userId = context.principal.actor.id;
      const targetRows = await db
        .select()
        .from(schema.organizationMember)
        .where(eq(schema.organizationMember.id, org.ownership_transfer_to_member_id))
        .limit(1);
      const target = targetRows[0];
      if (!target || target.user_account_id !== userId) {
        throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'not_the_target' } });
      }
      if (target.status !== 'active') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: target.status } });
      }
      const ownerRole = (
        await db
          .select()
          .from(schema.role)
          .where(and(eq(schema.role.key, 'owner'), eq(schema.role.is_system, true)))
          .limit(1)
      )[0];
      if (!ownerRole) throw new ApiError({ code: 'INTERNAL' });

      // The target's previous organization role is replaced; store assignments stay.
      const previous = await orgRoleOf(target.id);
      if (previous)
        await db
          .delete(schema.roleAssignment)
          .where(eq(schema.roleAssignment.id, previous.assignment.id));
      await db.insert(schema.roleAssignment).values({
        organization_id: org.id,
        member_id: target.id,
        role_id: ownerRole.id,
        scope_type: 'organization',
        source: 'manual',
        granted_by_user_id: org.ownership_transfer_requested_by,
        created_by_type: 'user',
        created_by_id: userId,
      });
      // Demote the requester when they asked for it.
      let demotedTo: string | null = null;
      const requesterId = org.ownership_transfer_requested_by;
      if (org.ownership_transfer_demote_to_role_id && requesterId) {
        const requester = (
          await db
            .select()
            .from(schema.organizationMember)
            .where(eq(schema.organizationMember.user_account_id, requesterId))
            .limit(1)
        )[0];
        if (requester) {
          const owners = await activeOwnerIds();
          if (owners.filter((id) => id !== requester.id).length > 0) {
            const current = await orgRoleOf(requester.id);
            if (current?.role.key === 'owner') {
              await db
                .delete(schema.roleAssignment)
                .where(eq(schema.roleAssignment.id, current.assignment.id));
              await db.insert(schema.roleAssignment).values({
                organization_id: org.id,
                member_id: requester.id,
                role_id: org.ownership_transfer_demote_to_role_id,
                scope_type: 'organization',
                source: 'manual',
                granted_by_user_id: userId,
                created_by_type: 'user',
                created_by_id: userId,
              });
              demotedTo = org.ownership_transfer_demote_to_role_id;
            }
          }
        }
      }
      const owners = await activeOwnerIds();
      if (owners.length > OWNERS_PER_ORG_MAX) {
        throw invalid('target_member_id', 'owners_limit', { limit: OWNERS_PER_ORG_MAX });
      }
      const after = await saveOrg(org, context, { ...clearTransfer });
      await emit(
        context,
        'organization.ownership_transferred',
        { id: org.id },
        {
          from_user_id: encodePublicId('usr', requesterId ?? ''),
          to_user_id: encodePublicId('usr', userId),
          demoted_to_role_id: demotedTo ? encodePublicId('rol', demotedTo) : null,
        },
      );
      deps.access.invalidate(org.id);
      await writeAudit(deps, context, {
        operation: 'organization.accept_ownership',
        action: 'update',
        category: 'access',
        organizationId: org.id,
        resource: { type: 'organization', id: org.id, display: org.name },
        before: { owner_count: owners.length - (demotedTo ? 0 : 1) },
        after: { owner_count: owners.length },
      });
      const newOwner = userId ? await userById(userId) : undefined;
      const recipients = [newOwner, requesterId ? await userById(requesterId) : undefined];
      for (const user of recipients) {
        if (!user) continue;
        await mailUser(deps, 'ownership_transferred', user, {
          organization_name: org.name,
          new_owner_name: newOwner?.full_name ?? newOwner?.email ?? '',
        });
      }
      return presentOrganization(after);
    },

    cancelOwnershipTransfer: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertTargetsThisOrganization(input.id, org.id);
      if (!org.ownership_transfer_to_member_id) {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'no_transfer' } });
      }
      requireCode(context, 'org.ownership:transfer');
      const after = await saveOrg(org, context, { ...clearTransfer });
      await writeAudit(deps, context, {
        operation: 'organization.cancel_ownership_transfer',
        action: 'update',
        category: 'access',
        organizationId: org.id,
        resource: { type: 'organization', id: org.id, display: org.name },
        before: { ownership_transfer: 'pending' },
        after: { ownership_transfer: null },
      });
      return presentOrganization(after);
    },

    getOwnershipTransfer: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertTargetsThisOrganization(input.id, org.id);
      return { transfer: transferOf(org) };
    },
  } satisfies {
    updateSecurityPolicy: OperationHandler<typeof organizationUpdateSecurityPolicy>;
    previewSecurityPolicy: OperationHandler<typeof organizationPreviewSecurityPolicy>;
    transferOwnership: OperationHandler<typeof organizationTransferOwnership>;
    acceptOwnership: OperationHandler<typeof organizationAcceptOwnership>;
    cancelOwnershipTransfer: OperationHandler<typeof organizationCancelOwnershipTransfer>;
    getOwnershipTransfer: OperationHandler<typeof organizationGetOwnershipTransfer>;
  };
}

function pick(org: OrgRow) {
  return {
    mfa_required: org.mfa_required,
    mfa_grace_period_days: org.mfa_grace_period_days,
    mfa_allowed_methods: org.mfa_allowed_methods,
    session_idle_timeout_minutes: org.session_idle_timeout_minutes,
    session_absolute_lifetime_hours: org.session_absolute_lifetime_hours,
    ip_allowlist: org.ip_allowlist,
    allowed_email_domains: org.allowed_email_domains,
    support_access_enabled: org.support_access_enabled,
  };
}
