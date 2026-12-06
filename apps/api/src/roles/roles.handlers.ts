import {
  ApiError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type Permission,
  type Role,
  type permissionList,
  type roleGet,
  type roleList,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { Entitlements } from '../entitlements/ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';

const LIST_SPEC: ListSpec = { sortable: ['name'], defaultSort: [{ field: 'name' }] };
const COLUMNS: SortColumns = { id: sql`r.id`, name: sql`r.name` };

type RoleRow = {
  id: string;
  level: 'org' | 'store';
  key: string | null;
  is_system: boolean;
  name: string;
  description: string | null;
  color: string | null;
  has_super_access: boolean;
  system_version: number | null;
  assignment_count: number;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
  permission_codes: string[];
};

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function presentRole(row: RoleRow): Role {
  return {
    id: encodePublicId('rol', row.id),
    level: row.level,
    key: row.key,
    is_system: row.is_system,
    name: row.name,
    description: row.description,
    color: row.color,
    has_super_access: row.has_super_access,
    system_version: row.system_version,
    assignment_count: row.assignment_count,
    permission_codes: [...row.permission_codes].sort(),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
  };
}

export const ROLE_SELECT = sql`
  select r.id, r.level, r.key, r.is_system, r.name, r.description, r.color, r.has_super_access,
         r.system_version, r.assignment_count, r.version, r.created_at, r.updated_at,
         coalesce(array(select rp.permission_code from role_permission rp where rp.role_id = r.id), '{}') as permission_codes
    from role r`;

export function roleHandlers(deps: { entitlements: Entitlements }): {
  permissionList: OperationHandler<typeof permissionList>;
  roleList: OperationHandler<typeof roleList>;
  roleGet: OperationHandler<typeof roleGet>;
} {
  return {
    async permissionList(input, context) {
      const organizationId = context.principal.organizationId;
      const rows = await db.select().from(schema.permission).orderBy(schema.permission.sort);
      const items: Permission[] = [];
      for (const row of rows) {
        if (row.deprecated_at !== null) continue;
        if (input.scope !== undefined && row.scope !== input.scope) continue;
        if (input.module !== undefined && row.module !== input.module) continue;
        if (input.group_key !== undefined && row.group_key !== input.group_key) continue;
        items.push({
          code: row.code,
          resource: row.resource,
          action: row.action,
          scope: row.scope,
          module: row.module,
          group_key: row.group_key,
          name: row.name,
          description: row.description,
          implies: row.implies,
          is_sensitive: row.is_sensitive,
          is_channel_scoped: row.is_channel_scoped,
          requires_entitlement: row.requires_entitlement,
          is_grantable_to_users: row.is_grantable_to_users,
          available:
            row.requires_entitlement === null ||
            (await deps.entitlements.has(organizationId, row.requires_entitlement)),
          sort: row.sort,
        });
      }
      return { items };
    },

    async roleList(input, context) {
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'role.list',
        filter: { level: input.level ?? null, is_system: input.is_system ?? null },
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<RoleRow>(sql`${ROLE_SELECT}
        where ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
          and ${input.level ? sql`r.level = ${input.level}` : sql`true`}
          and ${input.is_system === undefined ? sql`true` : sql`r.is_system = ${input.is_system}`}
          and ${list.search ? sql`r.name ilike ${`%${list.search.replaceAll(/[%_\\]/g, '\\$&')}%`}` : sql`true`}
        order by ${orderBy(list.sort, COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      return { items: page.items.map(presentRole), page_info: page.page_info };
    },

    async roleGet(input) {
      const id = decodePublicId('rol', input.id);
      if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
      const found = await db.execute<RoleRow>(sql`${ROLE_SELECT} where r.id = ${id}::uuid`);
      const row = found.rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      return presentRole(row);
    },
  };
}
