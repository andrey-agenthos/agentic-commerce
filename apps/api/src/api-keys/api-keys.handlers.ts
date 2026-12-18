import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ApiKey,
  type apiKeyList,
  type apiKeyRotate,
  type ListSpec,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { writeAudit } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { normalizeCidr, normalizeOrigin } from './network.js';
import type { ApiKeyEvents, ApiKeyOptions, PermissionCatalog } from './ports.js';
import { generateToken, hashToken, type EnvironmentKeyKind } from './token.js';

/** BR: at most 50 non-revoked keys per environment (F03 `api_keys.max_per_environment` raises it). */
export const DEFAULT_MAX_KEYS_PER_ENVIRONMENT = 50;
const MAX_EXPIRY_MS = 2 * 365 * 24 * 60 * 60 * 1000;

type Row = typeof schema.apiKey.$inferSelect;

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

function keyId(publicId: string): string {
  const id = decodePublicId('key', publicId);
  if (!id) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

function channelUuid(field: string, publicId: string): string {
  const id = decodePublicId('chn', publicId);
  if (!id) throw invalid(field, 'invalid_id');
  return id;
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

/** What the API shows of a key: never the hash, and the token only for a publishable key (BR-F04-03). */
export function presentKey(row: Row): ApiKey {
  return {
    id: encodePublicId('key', row.id),
    kind: row.kind,
    mode: row.mode,
    name: row.name,
    description: row.description,
    token_prefix: row.token_prefix,
    token_hint: row.token_hint,
    token: row.publishable_token,
    permissions: row.permissions,
    channel_ids: row.channel_ids?.map((id) => encodePublicId('chn', id)) ?? null,
    default_channel_id: row.default_channel_id
      ? encodePublicId('chn', row.default_channel_id)
      : null,
    allowed_origins: row.allowed_origins,
    ip_allowlist: row.ip_allowlist,
    server_rate_per_second: row.server_rate_per_second,
    api_version: row.api_version,
    status: row.status,
    expires_at: iso(row.expires_at),
    last_used_at: iso(row.last_used_at),
    revoked_at: iso(row.revoked_at),
    revoke_reason: row.revoke_reason,
    created_at: iso(row.created_at) as string,
    updated_at: iso(row.updated_at) as string,
    created_by_id: row.created_by_id,
    version: row.version,
    metadata: row.metadata,
  };
}

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'NOT_FOUND' });
  return context.environment;
}

async function loadKey(id: string, environmentId: string): Promise<Row> {
  const rows = await db
    .select()
    .from(schema.apiKey)
    .where(sql`${schema.apiKey.id} = ${id} and ${schema.apiKey.environment_id} = ${environmentId}`)
    .limit(1);
  const row = rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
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

function checkOrigins(origins: readonly string[]): string[] {
  if (origins.includes('*')) {
    if (origins.length > 1) throw invalid('allowed_origins', 'wildcard_must_stand_alone');
    return ['*'];
  }
  return origins.map((origin, index) => {
    const normalized = normalizeOrigin(origin);
    if (!normalized) throw invalid(`allowed_origins[${String(index)}]`, 'not_an_origin');
    return normalized;
  });
}

function checkCidrs(cidrs: readonly string[]): string[] {
  return cidrs.map((cidr, index) => {
    const normalized = normalizeCidr(cidr);
    if (!normalized) throw invalid(`ip_allowlist[${String(index)}]`, 'not_a_cidr');
    return normalized;
  });
}

type Config = {
  permissions?: readonly string[] | undefined;
  channel_ids?: readonly string[] | undefined;
  default_channel_id?: string | undefined;
  allowed_origins?: readonly string[] | undefined;
  ip_allowlist?: readonly string[] | undefined;
  server_rate_per_second?: number | null | undefined;
};

/** The validated form of the configuration fields, for a key of the given kind. */
function validateConfig(
  kind: EnvironmentKeyKind,
  config: Config,
  context: OperationContext,
  catalog: PermissionCatalog,
) {
  const known = catalog.environmentPermissions();
  let permissions: string[] | null = null;
  if (kind === 'restricted') {
    if (config.permissions !== undefined) {
      if (config.permissions.length === 0) throw invalid('permissions', 'required');
      const unknown = config.permissions.filter((code) => !known.has(code));
      if (unknown.length > 0) throw invalid('permissions', 'unknown_permission', { unknown });
      assertNoEscalation(config.permissions, context.principal.permissions);
      permissions = [...new Set(config.permissions)];
    }
  } else if (config.permissions !== undefined) {
    throw invalid('permissions', 'only_for_restricted_keys');
  }

  let channelIds: string[] | null = null;
  if (config.channel_ids !== undefined) {
    channelIds = [
      ...new Set(config.channel_ids.map((id, i) => channelUuid(`channel_ids[${String(i)}]`, id))),
    ];
  }
  let defaultChannel: string | null = null;
  if (config.default_channel_id !== undefined) {
    if (kind !== 'publishable') throw invalid('default_channel_id', 'only_for_publishable_keys');
    defaultChannel = channelUuid('default_channel_id', config.default_channel_id);
    if (channelIds && !channelIds.includes(defaultChannel)) {
      throw invalid('default_channel_id', 'not_in_channel_ids');
    }
  }
  let origins: string[] | null = null;
  if (config.allowed_origins !== undefined) {
    if (kind !== 'publishable') throw invalid('allowed_origins', 'only_for_publishable_keys');
    origins = checkOrigins(config.allowed_origins);
  }
  let cidrs: string[] | null = null;
  if (config.ip_allowlist !== undefined) {
    if (kind === 'publishable') throw invalid('ip_allowlist', 'not_for_publishable_keys');
    cidrs = checkCidrs(config.ip_allowlist);
  }
  // BR-F04-10b: only a key a server holds calls without a shopper address.
  if (config.server_rate_per_second !== undefined && kind === 'publishable') {
    throw invalid('server_rate_per_second', 'not_for_publishable_keys');
  }
  return {
    permissions,
    channelIds,
    defaultChannel,
    origins,
    cidrs,
    serverRate: config.server_rate_per_second,
  };
}

export type ApiKeyHandlerDeps = {
  options: ApiKeyOptions;
  catalog: PermissionCatalog;
  events: ApiKeyEvents;
  audit?: AuditWriter;
  maxKeysPerEnvironment?: number;
  now?: () => Date;
};

export function apiKeyHandlers(deps: ApiKeyHandlerDeps) {
  const now = deps.now ?? (() => new Date());
  const maxKeys = deps.maxKeysPerEnvironment ?? DEFAULT_MAX_KEYS_PER_ENVIRONMENT;

  return {
    list: async (input: z.output<typeof apiKeyList.input>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      if (list.filter) throw invalid('filter', 'not_supported');
      const cursorQuery = {
        op: 'api_key.list',
        filter: { kind: input.kind, status: input.status, mode: input.mode },
        search: list.search,
        channel: undefined,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const filters = [
        sql`environment_id = ${environment.id}`,
        input.kind ? sql`kind = ${input.kind}` : sql`true`,
        input.status ? sql`status = ${input.status}` : sql`true`,
        input.mode ? sql`mode = ${input.mode}` : sql`true`,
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
      return { ...page, items: page.items.map(presentKey) };
    },

    get: async (input: { id: string }, context: OperationContext) => {
      const row = await loadKey(keyId(input.id), environmentOf(context).id);
      return presentKey(row);
    },

    create: async (
      input: {
        kind: EnvironmentKeyKind;
        name: string;
        description?: string | undefined;
        expires_at?: string | undefined;
        api_version?: string | undefined;
      } & Config,
      context: OperationContext,
    ) => {
      const environment = environmentOf(context);
      const known = deps.catalog.environmentPermissions();
      if (input.kind === 'secret') {
        // BR-F04-04: a secret key is full environment admin, so only a full admin can mint one.
        assertNoEscalation([...known], context.principal.permissions);
      }
      const config = validateConfig(input.kind, input, context, deps.catalog);
      if (input.kind === 'restricted' && !config.permissions)
        throw invalid('permissions', 'required');
      if (input.kind === 'publishable') {
        if (!config.channelIds || config.channelIds.length === 0)
          throw invalid('channel_ids', 'required');
        config.defaultChannel ??=
          config.channelIds.length === 1 ? (config.channelIds[0] ?? null) : null;
      }
      const expiresAt = checkExpiry(input.expires_at, now());
      const mode = environment.kind === 'production' ? 'live' : 'test';

      const active = await db.execute<{ count: string; same_name: string | null }>(sql`
        select count(*)::text as count,
               (array_agg(id) filter (where name = ${input.name}))[1]::text as same_name
        from api_key where environment_id = ${environment.id} and status <> 'revoked'`);
      const counts = active.rows[0];
      if (counts?.same_name) {
        throw new ApiError({
          code: 'UNIQUE',
          field: 'name',
          details: { conflicting_id: encodePublicId('key', counts.same_name) },
        });
      }
      if (Number(counts?.count ?? 0) >= maxKeys) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: 'api_keys.max_per_environment', max: maxKeys },
        });
      }

      const generated = generateToken(input.kind, mode);
      const publishable = input.kind === 'publishable';
      const rows = await db
        .insert(schema.apiKey)
        .values({
          id: newId(),
          organization_id: environment.organizationId,
          store_id: environment.storeId,
          environment_id: environment.id,
          kind: input.kind,
          mode,
          name: input.name,
          description: input.description ?? null,
          token_prefix: generated.prefix as Row['token_prefix'],
          token_hint: generated.hint,
          secret_hash: publishable ? null : hashToken(generated.token, deps.options.pepper.secret),
          hash_key_id: publishable ? null : deps.options.pepper.id,
          publishable_token: publishable ? generated.token : null,
          permissions: config.permissions,
          channel_ids: config.channelIds,
          default_channel_id: config.defaultChannel,
          allowed_origins: config.origins,
          ip_allowlist: config.cidrs,
          server_rate_per_second: config.serverRate ?? null,
          api_version: input.api_version ?? null,
          expires_at: expiresAt,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const row = rows[0] as Row;
      const view = presentKey(row);
      await deps.events.emit('api_key.created', {
        api_key: view,
        request_id: context.requestId,
        actor: context.principal.actor,
      });
      return { ...view, secret: publishable ? null : generated.token };
    },

    update: async (
      input: {
        id: string;
        expected_version?: number | undefined;
        name?: string | undefined;
        description?: string | undefined;
        expires_at?: string | undefined;
        api_version?: string | undefined;
      } & Config,
      context: OperationContext,
    ) => {
      const environment = environmentOf(context);
      const current = await loadKey(keyId(input.id), environment.id);
      assertExpectedVersion(current.version, input.expected_version);
      if (current.status !== 'active' && current.status !== 'rolling_expiry') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: current.status } });
      }
      const kind = current.kind as EnvironmentKeyKind;
      const config = validateConfig(kind, input, context, deps.catalog);
      if (config.channelIds && config.channelIds.length === 0 && kind === 'publishable') {
        throw invalid('channel_ids', 'required');
      }
      const channelIds = config.channelIds ?? current.channel_ids;
      const defaultChannel = config.defaultChannel ?? current.default_channel_id;
      if (defaultChannel && channelIds && !channelIds.includes(defaultChannel)) {
        throw invalid('default_channel_id', 'not_in_channel_ids');
      }
      if (input.name !== undefined && input.name !== current.name) {
        const clash = await db.execute<{ id: string }>(sql`
          select id from api_key where environment_id = ${environment.id}
            and name = ${input.name} and status <> 'revoked' and id <> ${current.id} limit 1`);
        if (clash.rows[0]) {
          throw new ApiError({
            code: 'UNIQUE',
            field: 'name',
            details: { conflicting_id: encodePublicId('key', clash.rows[0].id) },
          });
        }
      }
      const changes = {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.api_version !== undefined && { api_version: input.api_version }),
        ...(input.expires_at !== undefined && { expires_at: checkExpiry(input.expires_at, now()) }),
        ...(config.permissions && { permissions: config.permissions }),
        ...(config.channelIds && { channel_ids: config.channelIds }),
        ...(config.defaultChannel && { default_channel_id: config.defaultChannel }),
        ...(config.origins && { allowed_origins: config.origins }),
        ...(config.cidrs && { ip_allowlist: config.cidrs }),
        ...(config.serverRate !== undefined && { server_rate_per_second: config.serverRate }),
      };
      const rows = await db
        .update(schema.apiKey)
        .set({
          ...changes,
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
      const view = presentKey(row);
      await deps.events.emit('api_key.updated', {
        api_key: view,
        changes: Object.keys(changes),
        request_id: context.requestId,
        actor: context.principal.actor,
      });
      return view;
    },

    rotate: async (input: z.output<typeof apiKeyRotate.input>, context: OperationContext) => {
      const environment = environmentOf(context);
      const current = await loadKey(keyId(input.id), environment.id);
      if (current.status !== 'active') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: current.status } });
      }
      if (current.kind === 'secret') {
        // BR-F04-04: handing out a new full-admin secret needs the full-admin permission set.
        assertNoEscalation(
          [...deps.catalog.environmentPermissions()],
          context.principal.permissions,
        );
      }
      const kind = current.kind as EnvironmentKeyKind;
      const overlapMs = {
        '0': 0,
        PT1H: 3_600_000,
        PT24H: 86_400_000,
        P3D: 259_200_000,
        P7D: 604_800_000,
      }[input.overlap];
      const at = now();
      const generated = generateToken(kind, current.mode ?? 'live');
      const publishable = kind === 'publishable';
      const newId_ = newId();
      // Names are unique among live keys: the old key gives its name to the new one.
      const oldName = `${current.name.slice(0, 88)} (previous)`;
      const actor = {
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
      };
      const oldRows = await db
        .update(schema.apiKey)
        .set({
          name: oldName,
          rotated_to_id: newId_,
          version: sql`${schema.apiKey.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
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
          id: newId_,
          organization_id: environment.organizationId,
          store_id: environment.storeId,
          environment_id: environment.id,
          kind,
          mode: current.mode,
          name: current.name,
          description: current.description,
          token_prefix: generated.prefix as Row['token_prefix'],
          token_hint: generated.hint,
          secret_hash: publishable ? null : hashToken(generated.token, deps.options.pepper.secret),
          hash_key_id: publishable ? null : deps.options.pepper.id,
          publishable_token: publishable ? generated.token : null,
          permissions: current.permissions,
          channel_ids: current.channel_ids,
          default_channel_id: current.default_channel_id,
          allowed_origins: current.allowed_origins,
          ip_allowlist: current.ip_allowlist,
          server_rate_per_second: current.server_rate_per_second,
          api_version: current.api_version,
          expires_at: current.expires_at,
          rotated_from_id: current.id,
          metadata: current.metadata,
          ...actor,
        })
        .returning();
      const newRow = newRows[0] as Row;
      const oldView = presentKey(oldRow);
      const newView = presentKey(newRow);
      if (deps.audit) {
        await writeAudit(deps.audit, context, {
          operation: 'api_key.rotate',
          action: 'update',
          resource: { type: 'api_key', id: current.id, display: oldRow.name },
          after: { rotated_to_id: newRow.id, overlap: input.overlap },
        });
      }
      await deps.events.emit('api_key.rotated', {
        api_key: newView,
        old_key: oldView,
        new_key: newView,
        overlap_ends_at: iso(oldRow.overlap_ends_at),
        request_id: context.requestId,
        actor: context.principal.actor,
      });
      return {
        new_key: { ...newView, secret: publishable ? null : generated.token },
        old_key: oldView,
      };
    },

    revoke: async (
      input: { id: string; reason: 'manual' | 'leaked' },
      context: OperationContext,
    ) => {
      const environment = environmentOf(context);
      const current = await loadKey(keyId(input.id), environment.id);
      if (current.status === 'revoked') return presentKey(current);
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
      const view = presentKey(rows[0] as Row);
      await deps.events.emit('api_key.revoked', {
        api_key: view,
        reason: input.reason,
        request_id: context.requestId,
        actor: context.principal.actor,
      });
      return view;
    },
  };
}
