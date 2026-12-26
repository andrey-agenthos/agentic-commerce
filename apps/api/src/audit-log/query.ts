import { isIP } from 'node:net';
import {
  ApiError,
  decodeBase62,
  decodePublicId,
  encodePublicId,
  type AuditEntry,
  type AuditFilter,
} from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Public id prefixes of the resources audit entries name (02 entity registry). */
const RESOURCE_PREFIX: Record<string, string> = {
  organization: 'org',
  organization_member: 'mem',
  invitation: 'inv',
  role: 'rol',
  role_assignment: 'ras',
  store: 'str',
  environment: 'env',
  api_key: 'key',
  app: 'app',
  channel: 'chn',
  product: 'prd',
  product_variant: 'var',
  user_account: 'usr',
  audit_log_export: 'aex',
};
const ACTOR_PREFIX: Record<string, string> = { user: 'usr', api_key: 'key', app: 'app' };

function publish(prefix: string | undefined, id: string | null): string | null {
  if (id === null) return null;
  return prefix !== undefined && UUID.test(id) ? encodePublicId(prefix, id) : id;
}

/** `prefix_<base62>` or a raw uuid → the uuid; anything else is INVALID on `field`. */
export function uuidOf(prefix: string, value: string, field: string): string {
  const decoded = decodePublicId(prefix, value) ?? (UUID.test(value) ? value : undefined);
  if (decoded === undefined) throw new ApiError({ code: 'INVALID', field });
  return decoded;
}

/** A resource id as stored: the uuid behind any `xxx_<base62>` id, else the text itself. */
export function storedResourceId(value: string): string {
  const underscore = value.indexOf('_');
  if (underscore > 0) {
    const decoded = decodeBase62(value.slice(underscore + 1));
    if (decoded !== undefined) return decoded;
  }
  return value;
}

function anyOf(column: SQL, values: readonly string[]): SQL {
  return sql`${column} in (${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
}

function uuidIn(column: SQL, prefix: string, values: readonly string[], field: string): SQL {
  const ids = values.map((value) => uuidOf(prefix, value, field));
  return sql`${column} in (${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

/**
 * The WHERE clause of F02 §9.9, over the alias `e` of `audit_log_entry`. `notBefore` clamps the
 * range to the plan's retention. Values are always bound parameters.
 */
export function auditWhere(filter: AuditFilter, notBefore: Date, search?: string): SQL {
  const parts: SQL[] = [sql`e.occurred_at >= ${notBefore}`];
  if (filter.from) parts.push(sql`e.occurred_at >= ${new Date(filter.from)}`);
  if (filter.to) parts.push(sql`e.occurred_at < ${new Date(filter.to)}`);
  if (filter.store_ids?.length)
    parts.push(uuidIn(sql`e.store_id`, 'str', filter.store_ids, 'store_ids'));
  if (filter.environment_ids?.length) {
    parts.push(uuidIn(sql`e.environment_id`, 'env', filter.environment_ids, 'environment_ids'));
  }
  if (filter.organization_level_only === true) parts.push(sql`e.environment_id is null`);
  if (filter.environment_types?.length) {
    parts.push(
      sql`e.environment_id in (select id from environment where ${anyOf(sql`type`, filter.environment_types)})`,
    );
  }
  if (filter.actor_types?.length) parts.push(anyOf(sql`e.actor_type`, filter.actor_types));
  if (filter.actor_ids?.length) {
    parts.push(
      sql`e.actor_id in (${sql.join(
        filter.actor_ids.map((id) => {
          const decoded = [...Object.values(ACTOR_PREFIX)]
            .map((prefix) => decodePublicId(prefix, id))
            .find((value) => value !== undefined);
          if (decoded === undefined && !UUID.test(id)) {
            throw new ApiError({ code: 'INVALID', field: 'actor_ids' });
          }
          return sql`${decoded ?? id}::uuid`;
        }),
        sql`, `,
      )})`,
    );
  }
  if (filter.api_key_ids?.length) {
    parts.push(uuidIn(sql`e.api_key_id`, 'key', filter.api_key_ids, 'api_key_ids'));
  }
  if (filter.app_ids?.length) parts.push(uuidIn(sql`e.app_id`, 'app', filter.app_ids, 'app_ids'));
  if (filter.mcp_session_ids?.length) {
    parts.push(uuidIn(sql`e.mcp_session_id`, 'mcs', filter.mcp_session_ids, 'mcp_session_ids'));
  }
  if (filter.operations?.length) {
    // A name ending in a dot is a prefix ("order." matches every order operation).
    const clauses = filter.operations.map((name) =>
      name.endsWith('.')
        ? sql`e.operation like ${`${name.replaceAll(/[%_\\]/g, '\\$&')}%`}`
        : sql`e.operation = ${name}`,
    );
    parts.push(sql`(${sql.join(clauses, sql` or `)})`);
  }
  if (filter.resource_type) parts.push(sql`e.resource_type = ${filter.resource_type}`);
  if (filter.resource_id) parts.push(sql`e.resource_id = ${storedResourceId(filter.resource_id)}`);
  if (filter.categories?.length) parts.push(anyOf(sql`e.category`, filter.categories));
  if (filter.outcomes?.length) parts.push(anyOf(sql`e.outcome`, filter.outcomes));
  if (filter.channel_ids?.length) {
    parts.push(uuidIn(sql`e.channel_id`, 'chn', filter.channel_ids, 'channel_ids'));
  }
  if (filter.ip && isIP(filter.ip) === 0) throw new ApiError({ code: 'INVALID', field: 'ip' });
  if (filter.ip) parts.push(sql`e.ip = ${filter.ip}::inet`);
  if (filter.impersonated_only === true) parts.push(sql`e.impersonator_user_id is not null`);
  if (filter.support_access_grant_id) {
    if (!UUID.test(filter.support_access_grant_id)) {
      throw new ApiError({ code: 'INVALID', field: 'support_access_grant_id' });
    }
    parts.push(sql`e.support_access_grant_id = ${filter.support_access_grant_id}::uuid`);
  }
  if (search) {
    const like = `%${search.replaceAll(/[%_\\]/g, '\\$&')}%`;
    parts.push(sql`(e.resource_display ilike ${like} or e.actor_display ilike ${like})`);
  }
  return sql.join(parts, sql` and `);
}

export type AuditRow = {
  id: string;
  occurred_at: Date | string;
  organization_id: string;
  store_id: string | null;
  environment_id: string | null;
  category: AuditEntry['category'];
  operation: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  resource_display: string | null;
  parent_resource_type: string | null;
  parent_resource_id: string | null;
  outcome: AuditEntry['outcome'];
  error_code: string | null;
  changes?: Record<string, unknown> | null;
  context: Record<string, unknown>;
  actor_type: string;
  actor_id: string | null;
  actor_display: string | null;
  impersonator_user_id: string | null;
  support_access_grant_id: string | null;
  session_id: string | null;
  api_key_id: string | null;
  app_id: string | null;
  mcp_session_id: string | null;
  channel_id: string | null;
  ip: string | null;
  user_agent: string | null;
  geo_country: string | null;
  request_id: string | null;
};

/** Columns every read selects (the diff is added where it is wanted). */
export const AUDIT_COLUMNS = sql`e.id, e.occurred_at, e.organization_id, e.store_id, e.environment_id,
  e.category, e.operation, e.action, e.resource_type, e.resource_id, e.resource_display,
  e.parent_resource_type, e.parent_resource_id, e.outcome, e.error_code, e.context, e.actor_type,
  e.actor_id, e.actor_display, e.impersonator_user_id, e.support_access_grant_id, e.session_id,
  e.api_key_id, e.app_id, e.mcp_session_id, e.channel_id, e.ip::text as ip, e.user_agent,
  e.geo_country, e.request_id`;

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function presentEntry(row: AuditRow): AuditEntry {
  return {
    id: encodePublicId('aud', row.id),
    occurred_at: iso(row.occurred_at),
    organization_id: encodePublicId('org', row.organization_id),
    store_id: publish('str', row.store_id),
    environment_id: publish('env', row.environment_id),
    category: row.category,
    operation: row.operation,
    action: row.action,
    resource: {
      type: row.resource_type,
      id: publish(RESOURCE_PREFIX[row.resource_type], row.resource_id),
      display: row.resource_display,
    },
    parent_resource:
      row.parent_resource_type === null
        ? null
        : {
            type: row.parent_resource_type,
            id: publish(RESOURCE_PREFIX[row.parent_resource_type], row.parent_resource_id),
          },
    outcome: row.outcome,
    error_code: row.error_code,
    actor: {
      type: row.actor_type,
      id: publish(ACTOR_PREFIX[row.actor_type], row.actor_id),
      display: row.actor_display,
    },
    via: {
      session_id: publish('ses', row.session_id),
      api_key_id: publish('key', row.api_key_id),
      app_id: publish('app', row.app_id),
      mcp_session_id: publish('mcs', row.mcp_session_id),
    },
    impersonation:
      row.impersonator_user_id === null
        ? null
        : {
            user_id: encodePublicId('usr', row.impersonator_user_id),
            support_access_grant_id: row.support_access_grant_id,
          },
    channel_id: publish('chn', row.channel_id),
    ip: row.ip,
    user_agent: row.user_agent,
    geo_country: row.geo_country,
    request_id: row.request_id,
    changes: row.changes ?? null,
    context: row.context,
  };
}
