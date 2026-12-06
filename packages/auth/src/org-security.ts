import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { mfaDeadline } from './org-access.js';
import type { AuthRuntime } from './runtime.js';

/**
 * `org_members_security.list` (F01 §9.5, F01.8): who in the organization has two-step verification,
 * who is inside the grace period, who is past it. Runs in the organization scope, so only its
 * members are visible; it shows factor types, never secrets.
 */
export async function listMembersSecurity(
  runtime: AuthRuntime,
  input: {
    organizationId: string;
    first: number;
    after?: string | undefined;
    withoutMfa?: boolean | undefined;
  },
) {
  const [org] = await db
    .select()
    .from(schema.organization)
    .where(eq(schema.organization.id, input.organizationId))
    .limit(1);
  if (!org) throw new ApiError({ code: 'NOT_FOUND' });
  const after = (() => {
    if (input.after === undefined) return undefined;
    const id = Buffer.from(input.after, 'base64url').toString();
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError({ code: 'INVALID_CURSOR' });
    return id;
  })();

  const rows = await db
    .select({ member: schema.organizationMember, user: schema.userAccount })
    .from(schema.organizationMember)
    .innerJoin(
      schema.userAccount,
      eq(schema.userAccount.id, schema.organizationMember.user_account_id),
    )
    .where(
      and(
        eq(schema.organizationMember.status, 'active'),
        after === undefined ? undefined : gt(schema.organizationMember.id, after),
        input.withoutMfa === true ? eq(schema.userAccount.mfa_enabled, false) : undefined,
      ),
    )
    .orderBy(asc(schema.organizationMember.id))
    .limit(input.first + 1);
  const page = rows.slice(0, input.first);
  const userIds = page.map((r) => r.user.id);
  const factors =
    userIds.length === 0
      ? []
      : await db
          .select({ user: schema.userMfaFactor.user_account_id, type: schema.userMfaFactor.type })
          .from(schema.userMfaFactor)
          .where(
            and(
              inArray(schema.userMfaFactor.user_account_id, userIds),
              eq(schema.userMfaFactor.status, 'active'),
            ),
          );
  const sso =
    userIds.length === 0
      ? []
      : await db
          .select({ user: schema.userIdentity.user_account_id })
          .from(schema.userIdentity)
          .where(
            and(
              inArray(schema.userIdentity.user_account_id, userIds),
              inArray(schema.userIdentity.provider, ['saml', 'oidc']),
            ),
          );
  const now = runtime.now();
  const items = page.map(({ member, user }) => {
    const methods = [...new Set(factors.filter((f) => f.user === user.id).map((f) => f.type))];
    const deadline =
      org.mfa_required && !user.mfa_enabled
        ? mfaDeadline(
            { mfaRequiredSince: org.mfa_required_since, mfaGraceDays: org.mfa_grace_period_days },
            member.joined_at,
          )
        : null;
    const state: 'enabled' | 'due' | 'required' | 'none' = user.mfa_enabled
      ? 'enabled'
      : deadline === null
        ? 'none'
        : now < deadline
          ? 'due'
          : 'required';
    return {
      member_id: encodePublicId('mem', member.id),
      user_id: encodePublicId('usr', user.id),
      email: user.email,
      full_name: user.full_name,
      mfa: state,
      mfa_deadline: deadline?.toISOString() ?? null,
      mfa_methods: methods,
      sso_linked: sso.some((s) => s.user === user.id),
      last_sign_in_at: user.last_login_at?.toISOString() ?? null,
    };
  });
  const last = page.at(-1);
  return {
    items,
    next_cursor:
      rows.length > input.first && last ? Buffer.from(last.member.id).toString('base64url') : null,
  };
}
