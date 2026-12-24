import {
  ApiError,
  PERMISSION_CATALOG,
  decodePublicId,
  encodePublicId,
  resolveList,
  type AuditExport,
  type AuditFilter,
  type ListSpec,
  type auditLogExport,
  type auditLogExportGet,
  type auditLogGet,
  type auditLogList,
  type auditLogListForResource,
  type auditLogVerifyIntegrity,
} from '@commerce/contracts';
import { db, newId, schema, sql, verifyAuditMonth } from '@commerce/db';
import { ALL, type AccessResolver } from '../access/index.js';
import type { AuditWriter } from '../audit/ports.js';
import { organizationError } from '../organizations/errors.js';
import { callingUserId } from '../organizations/organizations.handlers.js';
import type { Entitlements } from '../entitlements/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { tooManyRows } from './errors.js';
import { EXPORT_MAX_ROWS, type AuditExportStorage, type AuditRetention } from './ports.js';
import {
  AUDIT_COLUMNS,
  auditWhere,
  presentEntry,
  storedResourceId,
  uuidOf,
  type AuditRow,
} from './query.js';

const LIST_SPEC: ListSpec = {
  sortable: ['occurred_at'],
  defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
};
const COLUMNS: SortColumns = { id: sql`e.id`, occurred_at: sql`e.occurred_at` };
const DAY_MS = 86_400_000;

export type AuditLogDeps = {
  retention: AuditRetention;
  entitlements: Entitlements;
  audit: AuditWriter;
  storage: AuditExportStorage;
  access: AccessResolver;
  now: () => Date;
  /** Default `EXPORT_MAX_ROWS`; tests lower it. */
  maxExportRows?: number;
};

/** The read code that lets a member see the history of a resource type (BR-F02-94). */
/** Resource types whose read permission is another resource's (`product_review` → `reviews:read`). */
const READ_BASE: Record<string, string | undefined> = {
  product_variant: 'product',
  product_review: 'review',
};

export function readCodeFor(resourceType: string): string | undefined {
  const known = new Set(PERMISSION_CATALOG.map((p) => p.code));
  const base = READ_BASE[resourceType] ?? resourceType;
  return [`${base}s:read`, `${base}:read`].find((code) => known.has(code));
}

const FILTER_KEYS = [
  'from',
  'to',
  'store_ids',
  'environment_ids',
  'organization_level_only',
  'environment_types',
  'actor_types',
  'actor_ids',
  'api_key_ids',
  'app_ids',
  'mcp_session_ids',
  'operations',
  'resource_type',
  'resource_id',
  'categories',
  'outcomes',
  'channel_ids',
  'ip',
  'impersonated_only',
  'support_access_grant_id',
] as const;

export function filterOf(input: Record<string, unknown>): AuditFilter {
  const filter: Record<string, unknown> = {};
  for (const key of FILTER_KEYS) if (input[key] !== undefined) filter[key] = input[key];
  return filter;
}

/** The oldest instant a list may reach; a `from` before it is INVALID (AC-F02-31). */
export async function retentionStart(
  deps: Pick<AuditLogDeps, 'retention' | 'now'>,
  organizationId: string,
  from?: string,
): Promise<Date> {
  const days = await deps.retention.retentionDays(organizationId);
  const start = new Date(deps.now().getTime() - days * DAY_MS);
  if (from !== undefined && new Date(from) < start) {
    throw new ApiError({
      code: 'INVALID',
      field: 'from',
      details: { reason: 'beyond_retention', retention_days: days },
    });
  }
  return start;
}

function presentExport(
  row: typeof schema.auditLogExport.$inferSelect,
  downloadUrl: string | null,
): AuditExport {
  return {
    export_id: encodePublicId('aex', row.id),
    status: row.status,
    format: row.format,
    row_count: row.row_count,
    download_url: downloadUrl,
    expires_at: row.expires_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  };
}

const COST_FIELD = /cost/i;

export function auditLogHandlers(deps: AuditLogDeps): {
  list: OperationHandler<typeof auditLogList>;
  get: OperationHandler<typeof auditLogGet>;
  listForResource: OperationHandler<typeof auditLogListForResource>;
  export: OperationHandler<typeof auditLogExport>;
  exportGet: OperationHandler<typeof auditLogExportGet>;
  verifyIntegrity: OperationHandler<typeof auditLogVerifyIntegrity>;
} {
  async function page(
    input: {
      first: number;
      after?: string | undefined;
      sort?: unknown;
      search?: string | undefined;
    },
    context: OperationContext,
    op: string,
    cursorFilter: unknown,
    where: ReturnType<typeof auditWhere>,
    withChanges: boolean,
  ) {
    const list = resolveList(input, LIST_SPEC);
    const cursorQuery = { op, filter: cursorFilter, search: list.search, sort: list.sort };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const found = await db.execute<AuditRow>(sql`
      select ${AUDIT_COLUMNS}${withChanges ? sql`, e.changes` : sql``}
        from audit_log_entry e
       where ${where} and ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
       order by ${orderBy(list.sort, COLUMNS)}
       limit ${list.first + 1}`);
    return buildPage(found.rows, list, cursorQuery, context.cursors);
  }

  return {
    async list(input, context) {
      const organizationId = context.principal.organizationId;
      const filter = filterOf(input);
      const start = await retentionStart(deps, organizationId, filter.from);
      const result = await page(
        input,
        context,
        'audit_log.list',
        filter,
        auditWhere(filter, start, input.search),
        false,
      );
      return { items: result.items.map(presentEntry), page_info: result.page_info };
    },

    async get(input, context) {
      const id = decodePublicId('aud', input.id);
      if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
      const start = await retentionStart(deps, context.principal.organizationId);
      const found = await db.execute<AuditRow>(sql`
        select ${AUDIT_COLUMNS}, e.changes from audit_log_entry e
         where e.id = ${id}::uuid and e.occurred_at >= ${start} limit 1`);
      const row = found.rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      return presentEntry(row);
    },

    // BR-F02-94: the History tab of an entity page. The resource's own read permission decides,
    // not `org.audit_log:read`; a channel-restricted reader sees entries of their channels only.
    async listForResource(input, context) {
      const organizationId = context.principal.organizationId;
      const userId = callingUserId(context);
      const environmentId = uuidOf('env', input.environment_id, 'environment_id');
      const environment = await deps.access.environment(organizationId, environmentId);
      if (!environment) throw new ApiError({ code: 'NOT_FOUND' });
      const grant = await deps.access.effectivePermissions(userId, organizationId, {
        storeId: environment.store_id,
        environment: {
          id: environment.id,
          store_id: environment.store_id,
          type: environment.type,
        },
      });
      const code = readCodeFor(input.resource_type) ?? 'org.audit_log:read';
      const scope = grant.get(code);
      if (scope === undefined) throw new ApiError({ code: 'NOT_FOUND' });

      const start = await retentionStart(deps, organizationId);
      const resourceId = storedResourceId(input.resource_id);
      let where = sql`e.environment_id = ${environmentId}::uuid and e.occurred_at >= ${start}
        and ((e.resource_type = ${input.resource_type} and e.resource_id = ${resourceId})
          or (e.parent_resource_type = ${input.resource_type} and e.parent_resource_id = ${resourceId}))`;
      if (scope !== ALL) {
        const channels = [...scope];
        where =
          channels.length === 0
            ? sql`${where} and e.channel_id is null`
            : sql`${where} and (e.channel_id is null or e.channel_id in (${sql.join(
                channels.map((channel) => sql`${channel}::uuid`),
                sql`, `,
              )}))`;
      }
      const result = await page(
        input,
        context,
        'audit_log.list_for_resource',
        { environment_id: environmentId, type: input.resource_type, id: resourceId },
        where,
        true,
      );
      const canSeeCost = grant.has('products:read_cost');
      return {
        items: result.items.map((row) => {
          const entry = presentEntry(row);
          if (canSeeCost || entry.changes === null) return entry;
          const changes = Object.fromEntries(
            Object.entries(entry.changes).filter(([field]) => !COST_FIELD.test(field)),
          );
          return { ...entry, changes };
        }),
        page_info: result.page_info,
      };
    },

    // BR-F02-95: queue the export; the worker writes the file and emails the link.
    async export(input, context) {
      const organizationId = context.principal.organizationId;
      const userId = callingUserId(context);
      if (!(await deps.entitlements.has(organizationId, 'audit_log.export'))) {
        throw organizationError('FEATURE_NOT_IN_PLAN', {
          details: { feature: 'audit_log.export' },
        });
      }
      const filter = filterOf(input);
      const start = await retentionStart(deps, organizationId, filter.from);
      const counted = await db.execute<{ count: string }>(
        sql`select count(*) as count from audit_log_entry e where ${auditWhere(filter, start)}`,
      );
      const rows = Number(counted.rows[0]?.count ?? 0);
      if (rows > (deps.maxExportRows ?? EXPORT_MAX_ROWS)) throw tooManyRows(rows);

      const inserted = await db
        .insert(schema.auditLogExport)
        .values({
          id: newId(),
          organization_id: organizationId,
          requested_by_user_id: userId,
          format: input.format,
          include_changes: input.include_changes,
          filter: filter as Record<string, unknown>,
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new ApiError({ code: 'CONFLICT' });
      // The export is itself audited as a sensitive read (BR-F02-95).
      await deps.audit.write({
        operation: 'audit_log.export',
        action: 'export',
        category: 'sensitive_read',
        organizationId,
        resource: { type: 'audit_log_export', id: row.id, display: input.format },
        context: { format: input.format, include_changes: input.include_changes, filter },
        actor: context.principal.actor,
        requestId: context.requestId,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
        via: context.via,
      });
      return presentExport(row, null);
    },

    async exportGet(input, context) {
      const userId = callingUserId(context);
      const id = decodePublicId('aex', input.export_id);
      if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
      const rows = await db
        .select()
        .from(schema.auditLogExport)
        .where(
          sql`${schema.auditLogExport.id} = ${id}::uuid and ${schema.auditLogExport.requested_by_user_id} = ${userId}::uuid`,
        )
        .limit(1);
      const row = rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      const live =
        row.status === 'completed' &&
        row.storage_key !== null &&
        row.expires_at !== null &&
        row.expires_at > deps.now();
      return presentExport(
        row,
        live && row.storage_key !== null && row.expires_at !== null
          ? await deps.storage.signedUrl(row.storage_key, row.expires_at)
          : null,
      );
    },

    async verifyIntegrity(input, context) {
      const [year, month] = input.month.split('-').map(Number) as [number, number];
      const start = new Date(Date.UTC(year, month - 1, 1));
      const days = await deps.retention.retentionDays(context.principal.organizationId);
      const cutoff = new Date(deps.now().getTime() - days * DAY_MS);
      const results = await verifyAuditMonth(start, { truncatedHead: cutoff > start });
      const bad = results.find((result) => !result.verdict.ok);
      const brokenAt = bad && !bad.verdict.ok ? bad.verdict.brokenAt : null;
      return {
        ok: bad === undefined,
        month: input.month,
        chains: results.length,
        first_bad_id: brokenAt === null ? null : encodePublicId('aud', brokenAt),
      };
    },
  };
}
