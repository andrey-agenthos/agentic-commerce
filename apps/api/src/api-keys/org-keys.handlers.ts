import {
  ApiError,
  PERMISSION_CATALOG,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  expandImplied,
  resolveList,
  type OrgApiKey,
  type ListSpec,
  type orgApiKeyList,
  type orgApiKeyRotate,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import type { AccessResolver } from '../access/resolver.js';
import { grantCodes } from '../access/grant.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { StepUp } from '../members/ports.js';
import { normalizeCidr } from './network.js';
import { generateUnscopedToken, hashToken } from './token.js';
import type { ApiKeyOptions } from './ports.js';

/** BR: at most 20 non-revoked organization keys per organization (F03 `api_keys.max_org_keys` raises it). */
export const DEFAULT_MAX_ORG_KEYS = 20;
const MAX_EXPIRY_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const OVERLAP_MS = {
  '0': 0,
  PT1H: 3_600_000,
  PT24H: 86_400_000,
  P3D: 259_200_000,
  P7D: 604_800_000,
};

type Row = typeof schema.apiKey.$inferSelect;

const ORG_CODES: ReadonlySet<string> = new Set(
  PERMISSION_CATALOG.filter((p) => p.scope === 'org').map((p) => p.code),
);
const ENV_CODES: ReadonlySet<string> = new Set(
  PERMISSION_CATALOG.filter((p) => p.scope === 'environment').map((p) => p.code),
);

const LIST_SPEC: ListSpec = { sortable: ['name', 'created_at', 'last_used_at'] };
const COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`name`,
  created_at: sql`created_at`,
  last_used_at: sql`last_used_at`,
};

function invalid(field: string, reason: string, details: Record<string, unknown> = {}): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason, ...details } });
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export function presentOrgKey(row: Row): OrgApiKey {
  return {
    id: encodePublicId('key', row.id),
    name: row.name,
    description: row.description,
    token_prefix: row.token_prefix,
    token_hint: row.token_hint,
    permissions: row.permissions ?? [],
    environment_ids: (row.environment_ids ?? []).map((id) => encodePublicId('env', id)),
    env_permissions: row.env_permissions ?? [],
    ip_allowlist: row.ip_allowlist,
    status: row.status,
    expires_at: iso(row.expires_at),
    last_used_at: iso(row.last_used_at),
    revoked_at: iso(row.revoked_at),
    revoke_reason: row.revoke_reason,
    created_at: iso(row.created_at) as string,
    updated_at: iso(row.updated_at) as string,
    created_by_id: row.created_by_id,
    version: row.version,
  };
}

/** BR-F04-04: nobody can hand out more than they hold. */
function assertNoEscalation(requested: readonly string[], held: ReadonlySet<string>): void {
  const missing = requested.filter((code) => !held.has(code));
  if (missing.length > 0) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      details: { missing_permissions: missing, reason: 'permission_escalation' },
    });
  }
}

function checkExpiry(value: string | undefined, now: Date): Date | null {
  if (value === undefined) return null;
  const at = new Date(value);
  if (at.getTime() <= now.getTime()) throw invalid('expires_at', 'must_be_in_the_future');
  if (at.getTime() > now.getTime() + MAX_EXPIRY_MS)
    throw invalid('expires_at', 'more_than_two_years');
  return at;
}

export type OrgKeyDeps = {
  options: ApiKeyOptions;
  audit: AuditWriter;
  /** Reads what the calling user holds inside an environment (BR-F04-04 for `env_permissions`). */
  access?: AccessResolver | undefined;
  stepUp: StepUp;
  maxKeys?: number;
  now?: () => Date;
};

export function orgKeyHandlers(deps: OrgKeyDeps) {
  const now = deps.now ?? (() => new Date());
  const maxKeys = deps.maxKeys ?? DEFAULT_MAX_ORG_KEYS;

  async function load(publicId: string, organizationId: string): Promise<Row> {
    const id = decodePublicId('key', publicId);
    if (!id) throw new ApiError({ code: 'NOT_FOUND' });
    const rows = await db
      .select()
      .from(schema.apiKey)
      .where(
        sql`${schema.apiKey.id} = ${id} and ${schema.apiKey.organization_id} = ${organizationId} and ${schema.apiKey.kind} = 'org_secret'`,
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  /** What the caller holds inside one environment of the organization. */
  async function heldInEnvironment(
    context: OperationContext,
    environment: { id: string; store_id: string; type: string },
  ): Promise<ReadonlySet<string>> {
    const principal = context.principal;
    if (principal.actor.type === 'api_key') {
      const access = principal.environmentAccess;
      return access === 'all' || access.includes(environment.id)
        ? principal.permissions
        : new Set<string>();
    }
    if (principal.actor.type !== 'user' || principal.actor.id === null || !deps.access) {
      return new Set<string>();
    }
    const grant = await deps.access.effectivePermissions(
      principal.actor.id,
      principal.organizationId,
      {
        storeId: environment.store_id,
        environment: { id: environment.id, store_id: environment.store_id, type: environment.type },
      },
    );
    return grantCodes(grant);
  }

  /** The validated grant of a key: organization codes, environments and the codes inside them. */
  function validateGrant(
    context: OperationContext,
    input: {
      permissions?: readonly string[] | undefined;
      environment_ids?: readonly string[] | undefined;
      env_permissions?: readonly string[] | undefined;
    },
  ) {
    let permissions: string[] | undefined;
    if (input.permissions) {
      const unknown = input.permissions.filter((code) => !ORG_CODES.has(code));
      if (unknown.length > 0) throw invalid('permissions', 'unknown_permission', { unknown });
      permissions = [...new Set(input.permissions)];
      assertNoEscalation(permissions, expandImplied(context.principal.permissions));
    }
    let environmentIds: string[] | undefined;
    if (input.environment_ids) {
      environmentIds = [
        ...new Set(
          input.environment_ids.map((id, i) => {
            const raw = decodePublicId('env', id);
            if (!raw) throw invalid(`environment_ids[${String(i)}]`, 'invalid_id');
            return raw;
          }),
        ),
      ];
    }
    let envPermissions: string[] | undefined;
    if (input.env_permissions) {
      const unknown = input.env_permissions.filter((code) => !ENV_CODES.has(code));
      if (unknown.length > 0) throw invalid('env_permissions', 'unknown_permission', { unknown });
      envPermissions = [...new Set(input.env_permissions)];
    }
    return { permissions, environmentIds, envPermissions };
  }

  /** Every environment must be the organization's, and the caller must hold `env_permissions` in each. */
  async function checkEnvironments(
    context: OperationContext,
    environmentIds: readonly string[],
    envPermissions: readonly string[],
  ): Promise<void> {
    if (environmentIds.length === 0) {
      if (envPermissions.length > 0)
        throw invalid('environment_ids', 'required_for_env_permissions');
      return;
    }
    if (envPermissions.length === 0)
      throw invalid('env_permissions', 'required_for_environment_ids');
    const rows = await db
      .select({
        id: schema.environment.id,
        store_id: schema.environment.store_id,
        type: schema.environment.type,
      })
      .from(schema.environment)
      .where(
        sql`${schema.environment.organization_id} = ${context.principal.organizationId} and ${schema.environment.id} in (${sql.join(
          environmentIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    if (rows.length !== environmentIds.length) {
      const known = new Set(rows.map((r) => r.id));
      const missing = environmentIds.filter((id) => !known.has(id));
      throw invalid('environment_ids', 'unknown_environment', {
        unknown: missing.map((id) => encodePublicId('env', id)),
      });
    }
    for (const environment of rows) {
      assertNoEscalation(
        envPermissions,
        expandImplied(await heldInEnvironment(context, environment)),
      );
    }
  }

  async function assertNameFree(organizationId: string, name: string, exceptId?: string) {
    const rows = await db.execute<{ id: string }>(sql`
      select id from api_key where organization_id = ${organizationId} and environment_id is null
        and name = ${name} and status <> 'revoked' ${exceptId ? sql`and id <> ${exceptId}` : sql``} limit 1`);
    const clash = rows.rows[0];
    if (clash) {
      throw new ApiError({
        code: 'UNIQUE',
        field: 'name',
        details: { conflicting_id: encodePublicId('key', clash.id) },
      });
    }
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    row: Row,
    extra: { before?: Record<string, unknown> | null; after?: Record<string, unknown> | null } = {},
  ) {
    await deps.audit.write({
      operation,
      action,
      category: 'access',
      organizationId: row.organization_id,
      resource: { type: 'api_key', id: row.id, display: row.name },
      actor: context.principal.actor,
      ...(context.principal.actor.type === 'api_key'
        ? { apiKeyId: context.principal.actor.id }
        : {}),
      ...extra,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      via: context.via,
    });
  }

  const auditView = (row: Row) => ({
    name: row.name,
    permissions: row.permissions,
    environment_ids: row.environment_ids,
    env_permissions: row.env_permissions,
    status: row.status,
    expires_at: row.expires_at,
  });

  return {
    list: async (input: z.output<typeof orgApiKeyList.input>, context: OperationContext) => {
      const list = resolveList(input, LIST_SPEC);
      if (list.filter) throw invalid('filter', 'not_supported');
      const cursorQuery = {
        op: 'org_api_key.list',
        filter: { status: input.status },
        search: list.search,
        channel: undefined,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const filters = [
        sql`organization_id = ${context.principal.organizationId} and kind = 'org_secret'`,
        input.status ? sql`status = ${input.status}` : sql`true`,
        list.search
          ? sql`name ilike ${`%${list.search.replaceAll(/[\\%_]/g, '\\$&')}%`}`
          : sql`true`,
        after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`,
      ];
      const rows = await db
        .select()
        .from(schema.apiKey)
        .where(sql.join(filters, sql` and `))
        .orderBy(orderBy(list.sort, COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, list, cursorQuery, context.cursors);
      return { ...page, items: page.items.map(presentOrgKey) };
    },

    get: async (input: { id: string }, context: OperationContext) =>
      presentOrgKey(await load(input.id, context.principal.organizationId)),

    create: async (
      input: {
        name: string;
        permissions: string[];
        description?: string | undefined;
        environment_ids?: string[] | undefined;
        env_permissions?: string[] | undefined;
        ip_allowlist?: string[] | undefined;
        expires_at?: string | undefined;
      },
      context: OperationContext,
    ) => {
      await deps.stepUp.require(context);
      const organizationId = context.principal.organizationId;
      const grant = validateGrant(context, input);
      await checkEnvironments(context, grant.environmentIds ?? [], grant.envPermissions ?? []);
      const cidrs = (input.ip_allowlist ?? []).map((cidr, index) => {
        const normalized = normalizeCidr(cidr);
        if (!normalized) throw invalid(`ip_allowlist[${String(index)}]`, 'not_a_cidr');
        return normalized;
      });
      const expiresAt = checkExpiry(input.expires_at, now());
      await assertNameFree(organizationId, input.name);
      const count = await db.execute<{ count: string }>(sql`
        select count(*)::text as count from api_key
        where organization_id = ${organizationId} and kind = 'org_secret' and status <> 'revoked'`);
      if (Number(count.rows[0]?.count ?? 0) >= maxKeys) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: 'api_keys.max_org_keys', max: maxKeys },
        });
      }

      const generated = generateUnscopedToken('org_secret');
      const rows = await db
        .insert(schema.apiKey)
        .values({
          id: newId(),
          organization_id: organizationId,
          environment_id: null,
          kind: 'org_secret',
          mode: null,
          name: input.name,
          description: input.description ?? null,
          token_prefix: 'osk_',
          token_hint: generated.hint,
          secret_hash: hashToken(generated.token, deps.options.pepper.secret),
          hash_key_id: deps.options.pepper.id,
          permissions: grant.permissions,
          environment_ids: grant.environmentIds ?? null,
          env_permissions: grant.envPermissions ?? null,
          ip_allowlist: cidrs.length > 0 ? cidrs : null,
          expires_at: expiresAt,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const row = rows[0] as Row;
      await audit(context, 'org_api_key.create', 'create', row, { after: auditView(row) });
      return { ...presentOrgKey(row), secret: generated.token };
    },

    update: async (
      input: {
        id: string;
        expected_version?: number | undefined;
        name?: string | undefined;
        description?: string | undefined;
        permissions?: string[] | undefined;
        environment_ids?: string[] | undefined;
        env_permissions?: string[] | undefined;
        ip_allowlist?: string[] | undefined;
        expires_at?: string | undefined;
      },
      context: OperationContext,
    ) => {
      const organizationId = context.principal.organizationId;
      const current = await load(input.id, organizationId);
      assertExpectedVersion(current.version, input.expected_version);
      if (current.status !== 'active' && current.status !== 'rolling_expiry') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: current.status } });
      }
      const grant = validateGrant(context, input);
      const environmentIds = grant.environmentIds ?? current.environment_ids ?? [];
      const envPermissions = grant.envPermissions ?? current.env_permissions ?? [];
      if (grant.environmentIds || grant.envPermissions) {
        await checkEnvironments(context, environmentIds, envPermissions);
      }
      if (input.name !== undefined && input.name !== current.name) {
        await assertNameFree(organizationId, input.name, current.id);
      }
      const cidrs = input.ip_allowlist?.map((cidr, index) => {
        const normalized = normalizeCidr(cidr);
        if (!normalized) throw invalid(`ip_allowlist[${String(index)}]`, 'not_a_cidr');
        return normalized;
      });
      const rows = await db
        .update(schema.apiKey)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.expires_at !== undefined && {
            expires_at: checkExpiry(input.expires_at, now()),
          }),
          ...(grant.permissions && { permissions: grant.permissions }),
          ...(grant.environmentIds && { environment_ids: grant.environmentIds }),
          ...(grant.envPermissions && { env_permissions: grant.envPermissions }),
          ...(cidrs && { ip_allowlist: cidrs.length > 0 ? cidrs : null }),
          version: sql`${schema.apiKey.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(
          sql`${schema.apiKey.id} = ${current.id} and ${schema.apiKey.version} = ${current.version}`,
        )
        .returning();
      const row = rows[0];
      if (!row) {
        throw new ApiError({ code: 'CONFLICT', details: { current_version: current.version + 1 } });
      }
      await audit(context, 'org_api_key.update', 'update', row, {
        before: auditView(current),
        after: auditView(row),
      });
      return presentOrgKey(row);
    },

    rotate: async (input: z.output<typeof orgApiKeyRotate.input>, context: OperationContext) => {
      await deps.stepUp.require(context);
      const organizationId = context.principal.organizationId;
      const current = await load(input.id, organizationId);
      if (current.status !== 'active') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: current.status } });
      }
      // The replacement carries the same grant, so the caller must still be able to hand it out.
      assertNoEscalation(current.permissions ?? [], expandImplied(context.principal.permissions));
      const overlapMs = OVERLAP_MS[input.overlap];
      const at = now();
      const generated = generateUnscopedToken('org_secret');
      const replacementId = newId();
      const actor = {
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      };
      const oldRows = await db
        .update(schema.apiKey)
        .set({
          name: `${current.name.slice(0, 88)} (previous)`,
          rotated_to_id: replacementId,
          version: sql`${schema.apiKey.version} + 1`,
          ...actor,
          ...(overlapMs === 0
            ? {
                status: 'revoked' as const,
                revoked_at: at,
                revoked_by_type: context.principal.actor.type,
                revoked_by_id: context.principal.actor.id,
                revoke_reason: 'rotation' as const,
              }
            : {
                status: 'rolling_expiry' as const,
                overlap_ends_at: new Date(at.getTime() + overlapMs),
                private_metadata: { ...current.private_metadata, rotation_overlap_ms: overlapMs },
              }),
        })
        .where(sql`${schema.apiKey.id} = ${current.id} and ${schema.apiKey.status} = 'active'`)
        .returning();
      const oldRow = oldRows[0];
      if (!oldRow) throw new ApiError({ code: 'STATE_TRANSITION', details: { status: 'rotated' } });
      const newRows = await db
        .insert(schema.apiKey)
        .values({
          id: replacementId,
          organization_id: organizationId,
          environment_id: null,
          kind: 'org_secret',
          mode: null,
          name: current.name,
          description: current.description,
          token_prefix: 'osk_',
          token_hint: generated.hint,
          secret_hash: hashToken(generated.token, deps.options.pepper.secret),
          hash_key_id: deps.options.pepper.id,
          permissions: current.permissions,
          environment_ids: current.environment_ids,
          env_permissions: current.env_permissions,
          ip_allowlist: current.ip_allowlist,
          expires_at: current.expires_at,
          rotated_from_id: current.id,
          metadata: current.metadata,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const newRow = newRows[0] as Row;
      await audit(context, 'org_api_key.rotate', 'update', oldRow, {
        after: { rotated_to_id: newRow.id, overlap: input.overlap },
      });
      return {
        new_key: { ...presentOrgKey(newRow), secret: generated.token },
        old_key: presentOrgKey(oldRow),
      };
    },

    revoke: async (
      input: { id: string; reason: 'manual' | 'leaked' },
      context: OperationContext,
    ) => {
      const current = await load(input.id, context.principal.organizationId);
      if (current.status === 'revoked') return presentOrgKey(current);
      const rows = await db
        .update(schema.apiKey)
        .set({
          status: 'revoked',
          revoked_at: now(),
          revoked_by_type: context.principal.actor.type,
          revoked_by_id: context.principal.actor.id,
          revoke_reason: input.reason,
          version: sql`${schema.apiKey.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(sql`${schema.apiKey.id} = ${current.id}`)
        .returning();
      const row = rows[0] as Row;
      await audit(context, 'org_api_key.revoke', 'delete', row, {
        before: auditView(current),
        after: { status: 'revoked', revoke_reason: input.reason },
      });
      return presentOrgKey(row);
    },
  };
}
