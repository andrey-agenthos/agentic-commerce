import { recordSecurityEvent } from '@commerce/auth';
import {
  ApiError,
  PERMISSION_CATALOG,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type PersonalAccessToken,
  type personalAccessTokenList,
  type personalAccessTokenListForOrg,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import type { AccessResolver } from '../access/resolver.js';
import type { EnvironmentResolver } from '../gateway/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { StepUp } from '../members/ports.js';
import type { ApiKeyOptions } from './ports.js';
import { generateUnscopedToken, hashToken } from './token.js';

/** F04 §5.2: at most 25 active tokens per user. */
export const MAX_ACTIVE_TOKENS_PER_USER = 25;
const DAY_MS = 86_400_000;

type Row = typeof schema.personalAccessToken.$inferSelect;

const KNOWN_CODES: ReadonlySet<string> = new Set(PERMISSION_CATALOG.map((p) => p.code));
const LIST_SPEC: ListSpec = { sortable: ['name', 'created_at', 'last_used_at', 'expires_at'] };
const COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`name`,
  created_at: sql`created_at`,
  last_used_at: sql`last_used_at`,
  expires_at: sql`expires_at`,
};

function invalid(field: string, reason: string, details: Record<string, unknown> = {}): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason, ...details } });
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export function presentToken(row: Row): PersonalAccessToken {
  return {
    id: encodePublicId('pat', row.id),
    user_id: encodePublicId('usr', row.user_account_id),
    name: row.name,
    purpose: row.purpose,
    token_prefix: row.token_prefix,
    token_hint: row.token_hint,
    organization_ids: row.organization_ids?.map((id) => encodePublicId('org', id)) ?? null,
    environment_ids: row.environment_ids?.map((id) => encodePublicId('env', id)) ?? null,
    permissions: row.permissions,
    read_only: row.read_only,
    status: row.status,
    expires_at: iso(row.expires_at) as string,
    last_used_at: iso(row.last_used_at),
    revoked_at: iso(row.revoked_at),
    revoke_reason: row.revoke_reason,
    created_at: iso(row.created_at) as string,
  };
}

/**
 * BR-F04-12: removing a member ends the tokens they hold for that organization. A token limited to
 * this organization is revoked (`user_removed`); one limited to several loses it from its list and
 * keeps working in the others; one without a limit already stops working here because the user's
 * membership is read on every request.
 */
export async function revokePersonalTokensForMember(
  userId: string,
  organizationId: string,
  at: Date = new Date(),
): Promise<void> {
  const token = schema.personalAccessToken;
  await db
    .update(token)
    .set({
      status: 'revoked',
      revoked_at: at,
      revoke_reason: 'user_removed',
      version: sql`${token.version} + 1`,
    })
    .where(
      sql`${token.user_account_id} = ${userId} and ${token.status} = 'active'
        and ${token.organization_ids} = array[${organizationId}]::uuid[]`,
    );
  await db
    .update(token)
    .set({
      organization_ids: sql`array_remove(${token.organization_ids}, ${organizationId}::uuid)`,
      version: sql`${token.version} + 1`,
    })
    .where(
      sql`${token.user_account_id} = ${userId} and ${token.status} = 'active'
        and ${organizationId}::uuid = any(${token.organization_ids})`,
    );
}

export type PersonalTokenDeps = {
  options: ApiKeyOptions;
  access?: AccessResolver | undefined;
  environments?: EnvironmentResolver | undefined;
  stepUp: StepUp;
  now?: () => Date;
};

export function personalTokenHandlers(deps: PersonalTokenDeps) {
  const now = deps.now ?? (() => new Date());

  function userOf(context: OperationContext): string {
    const { actor } = context.principal;
    if (actor.type !== 'user' || actor.id === null) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { reason: 'personal_tokens_belong_to_users' },
      });
    }
    return actor.id;
  }

  async function isMember(userId: string, organizationId: string): Promise<boolean> {
    if (!deps.access) return false;
    return (await deps.access.membership(userId, organizationId))?.status === 'active';
  }

  async function load(publicId: string): Promise<Row> {
    const id = decodePublicId('pat', publicId);
    if (!id) throw new ApiError({ code: 'NOT_FOUND' });
    const rows = await db
      .select()
      .from(schema.personalAccessToken)
      .where(sql`${schema.personalAccessToken.id} = ${id}`)
      .limit(1);
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  async function page(
    operation: string,
    input: { status?: string | undefined; user_id?: string | undefined },
    where: ReturnType<typeof sql>,
    context: OperationContext,
    from: ReturnType<typeof sql>,
  ) {
    const list = resolveList(input as never, LIST_SPEC);
    if (list.filter) throw invalid('filter', 'not_supported');
    const cursorQuery = {
      op: operation,
      filter: { status: input.status, user_id: input.user_id },
      search: list.search,
      channel: undefined,
      sort: list.sort,
    };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const result = await db.execute<Row>(sql`
      select pat.* from ${from}
      where ${where}
        ${input.status ? sql`and pat.status = ${input.status}` : sql``}
        ${list.search ? sql`and pat.name ilike ${`%${list.search.replaceAll(/[\\%_]/g, '\\$&')}%`}` : sql``}
        ${after ? sql`and ${keysetWhere(list.sort, after, prefixed(COLUMNS))}` : sql``}
      order by ${orderBy(list.sort, prefixed(COLUMNS))}
      limit ${list.first + 1}`);
    // Raw rows carry snake_case columns with text timestamps.
    const rows = result.rows.map(
      (r) =>
        ({
          ...r,
          expires_at: new Date(r.expires_at),
          last_used_at: r.last_used_at && new Date(r.last_used_at),
          revoked_at: r.revoked_at && new Date(r.revoked_at),
          created_at: new Date(r.created_at),
        }),
    );
    const built = buildPage(rows, list, cursorQuery, context.cursors);
    return { ...built, items: built.items.map(presentToken) };
  }

  return {
    list: (input: z.output<typeof personalAccessTokenList.input>, context: OperationContext) => {
      const userId = userOf(context);
      return page(
        'personal_access_token.list',
        input,
        sql`pat.user_account_id = ${userId}`,
        context,
        sql`personal_access_token pat`,
      );
    },

    listForOrg: (
      input: z.output<typeof personalAccessTokenListForOrg.input>,
      context: OperationContext,
    ) => {
      const organizationId = context.principal.organizationId;
      let userFilter = sql``;
      if (input.user_id) {
        const raw = decodePublicId('usr', input.user_id);
        if (!raw) throw invalid('user_id', 'invalid_id');
        userFilter = sql` and pat.user_account_id = ${raw}`;
      }
      return page(
        'personal_access_token.list_for_org',
        input,
        sql`(pat.organization_ids is null or ${organizationId}::uuid = any(pat.organization_ids))${userFilter}`,
        context,
        // Only active members' tokens can act here.
        sql`personal_access_token pat join organization_member om on om.user_account_id = pat.user_account_id and om.organization_id = ${organizationId}`,
      );
    },

    create: async (
      input: {
        name: string;
        purpose: 'cli' | 'mcp' | 'ci' | 'other';
        expires_in_days: number;
        organization_ids?: string[] | undefined;
        environment_ids?: string[] | undefined;
        permissions?: string[] | undefined;
        read_only: boolean;
      },
      context: OperationContext,
    ) => {
      const userId = userOf(context);
      // A token cannot mint tokens: that would let a leaked one outlive its own revocation.
      if (context.principal.personalToken) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { reason: 'token_cannot_create_token' },
        });
      }
      await deps.stepUp.require(context);

      const organizationIds = input.organization_ids
        ? [
            ...new Set(
              input.organization_ids.map((id, i) => {
                const raw = decodePublicId('org', id);
                if (!raw) throw invalid(`organization_ids[${String(i)}]`, 'invalid_id');
                return raw;
              }),
            ),
          ]
        : null;
      for (const [i, id] of (organizationIds ?? []).entries()) {
        if (!(await isMember(userId, id))) {
          throw new ApiError({ code: 'NOT_FOUND', field: `organization_ids[${String(i)}]` });
        }
      }
      const environmentIds = input.environment_ids
        ? [
            ...new Set(
              input.environment_ids.map((id, i) => {
                const raw = decodePublicId('env', id);
                if (!raw) throw invalid(`environment_ids[${String(i)}]`, 'invalid_id');
                return raw;
              }),
            ),
          ]
        : null;
      for (const [i, id] of (environmentIds ?? []).entries()) {
        const environment = await deps.environments?.byId(id);
        const reachable =
          environment &&
          (organizationIds
            ? organizationIds.includes(environment.organizationId)
            : await isMember(userId, environment.organizationId));
        if (!reachable) {
          throw new ApiError({ code: 'NOT_FOUND', field: `environment_ids[${String(i)}]` });
        }
      }
      let permissions: string[] | null = null;
      if (input.permissions) {
        const unknown = input.permissions.filter((code) => !KNOWN_CODES.has(code));
        if (unknown.length > 0) throw invalid('permissions', 'unknown_permission', { unknown });
        // A ceiling, not a grant: what the token may do is still what the user holds when it is used.
        permissions = [...new Set(input.permissions)];
      }

      const rows = await db.execute<{ count: string; same_name: string | null }>(sql`
        select count(*)::text as count,
               (array_agg(id) filter (where name = ${input.name}))[1]::text as same_name
        from personal_access_token where user_account_id = ${userId} and status = 'active'`);
      const counts = rows.rows[0];
      if (counts?.same_name) {
        throw new ApiError({
          code: 'UNIQUE',
          field: 'name',
          details: { conflicting_id: encodePublicId('pat', counts.same_name) },
        });
      }
      if (Number(counts?.count ?? 0) >= MAX_ACTIVE_TOKENS_PER_USER) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: {
            limit: 'personal_access_tokens.max_per_user',
            max: MAX_ACTIVE_TOKENS_PER_USER,
          },
        });
      }

      const at = now();
      const generated = generateUnscopedToken('personal');
      const inserted = await db
        .insert(schema.personalAccessToken)
        .values({
          id: newId(),
          user_account_id: userId,
          name: input.name,
          token_hint: generated.hint,
          secret_hash: hashToken(generated.token, deps.options.pepper.secret),
          hash_key_id: deps.options.pepper.id,
          organization_ids: organizationIds,
          environment_ids: environmentIds,
          permissions,
          read_only: input.read_only,
          purpose: input.purpose,
          created_at: at,
          expires_at: new Date(at.getTime() + input.expires_in_days * DAY_MS),
        })
        .returning();
      const row = inserted[0] as Row;
      await recordSecurityEvent({
        type: 'personal_access_token.created',
        userId,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
        details: { token_id: encodePublicId('pat', row.id), purpose: row.purpose },
      });
      return { ...presentToken(row), secret: generated.token };
    },

    revoke: async (input: { id: string }, context: OperationContext) => {
      const current = await load(input.id);
      const { principal } = context;
      const own = principal.actor.type === 'user' && principal.actor.id === current.user_account_id;
      // An administrator may revoke a member's token that is limited to this organization.
      const forced =
        !own &&
        principal.permissions.has('org.members:write') &&
        current.organization_ids?.length === 1 &&
        current.organization_ids[0] === principal.organizationId;
      if (!own && !forced) throw new ApiError({ code: 'NOT_FOUND' });
      if (current.status === 'revoked') return presentToken(current);
      const rows = await db
        .update(schema.personalAccessToken)
        .set({
          status: 'revoked',
          revoked_at: now(),
          revoke_reason: own ? 'manual' : 'org_policy',
          version: sql`${schema.personalAccessToken.version} + 1`,
        })
        .where(sql`${schema.personalAccessToken.id} = ${current.id}`)
        .returning();
      const row = rows[0] as Row;
      await recordSecurityEvent({
        type: 'personal_access_token.revoked',
        userId: current.user_account_id,
        organizationId: forced ? principal.organizationId : null,
        actorType: principal.actor.type === 'user' ? 'user' : 'system',
        actorId: principal.actor.id,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
        details: { token_id: encodePublicId('pat', row.id), reason: row.revoke_reason },
      });
      return presentToken(row);
    },
  };
}

/** The list columns as the aliased `pat.` columns of a raw query. */
function prefixed(columns: SortColumns): SortColumns {
  return Object.fromEntries(
    Object.keys(columns).map((key) => [key, sql.raw(`pat.${key}`)]),
  );
}
