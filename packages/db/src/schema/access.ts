import { sql, type SQL } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type PgColumn,
} from 'drizzle-orm/pg-core';
import { organizationId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { userAccount } from './identity.js';
import {
  environment,
  organization,
  organizationMember,
  platformRelease,
  store,
} from './tenancy.js';

// F02 roles and permissions (slice F02.3). Spec: features/F02 §5.4–5.6, §11. `permission` is the
// static catalog (class G, seeded by migration `0014_permission_catalog_seed` from §11.2), `role`
// and `role_permission` are class O. The foreign key `organization.ownership_transfer_demote_to_role_id
// → role.id` and the "org codes only on org-level roles" trigger are added by hand in the migration.

const std = standardColumns();
const stdNoMetadata = {
  id: std.id,
  created_at: std.created_at,
  updated_at: std.updated_at,
  created_by_type: std.created_by_type,
  created_by_id: std.created_by_id,
  updated_by_type: std.updated_by_type,
  updated_by_id: std.updated_by_id,
  version: std.version,
};

function oneOf(name: string, column: PgColumn | SQL, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column} IN (${list})`);
}

export const PERMISSION_SCOPES = ['org', 'environment'] as const;
export const ROLE_LEVELS = ['org', 'store'] as const;
export type RoleLevel = (typeof ROLE_LEVELS)[number];
export const SYSTEM_ROLE_KEYS = [
  'owner',
  'admin',
  'billing_manager',
  'developer',
  'member',
  'store_admin',
  'catalog_manager',
  'order_manager',
  'marketing_manager',
  'customer_support',
  'read_only',
] as const;
export type SystemRoleKey = (typeof SYSTEM_ROLE_KEYS)[number];

export const permission = pgTable(
  'permission',
  {
    code: text('code').primaryKey(),
    resource: text('resource').notNull(),
    action: text('action').notNull(),
    scope: text('scope', { enum: PERMISSION_SCOPES }).notNull(),
    module: text('module').notNull(),
    group_key: text('group_key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    /** Codes granted together with this one. Validated against the catalog by the seed test. */
    implies: text('implies')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    is_sensitive: boolean('is_sensitive').notNull().default(false),
    is_channel_scoped: boolean('is_channel_scoped').notNull().default(false),
    requires_entitlement: text('requires_entitlement'),
    is_grantable_to_users: boolean('is_grantable_to_users').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    introduced_in_version: text('introduced_in_version')
      .notNull()
      .references(() => platformRelease.version),
    deprecated_at: timestamptz('deprecated_at'),
  },
  (t) => [
    check('permission_code_format', sql`${t.code} ~ '^(org\\.)?[a-z_]+:[a-z_]+$'`),
    check('permission_scope_matches_code', sql`(${t.scope} = 'org') = (${t.code} like 'org.%')`),
    check('permission_module_format', sql`${t.module} ~ '^F\\d{2}$'`),
    oneOf('permission_scope_enum', t.scope, PERMISSION_SCOPES),
    index('ix_permission_module').on(t.module),
    index('ix_permission_group').on(t.group_key, t.sort),
  ],
);

export const role = pgTable(
  'role',
  {
    ...std,
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    level: text('level', { enum: ROLE_LEVELS }).notNull(),
    key: text('key', { enum: SYSTEM_ROLE_KEYS }),
    is_system: boolean('is_system').notNull().default(false),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color'),
    has_super_access: boolean('has_super_access').notNull().default(false),
    system_version: integer('system_version'),
    assignment_count: integer('assignment_count').notNull().default(0),
  },
  (t) => [
    tenantIsolation('organization'),
    check('role_system_has_key', sql`${t.is_system} = (${t.key} is not null)`),
    check('role_name_length', sql`char_length(${t.name}) between 2 and 64`),
    check('role_color_format', sql`${t.color} is null or ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check(
      'role_super_access_keys',
      sql`${t.has_super_access} = false or ${t.key} in ('owner', 'admin')`,
    ),
    oneOf('role_level_enum', t.level, ROLE_LEVELS),
    uniqueIndex('ux_role_name').on(t.organization_id, sql`lower(${t.name})`),
    uniqueIndex('ux_role_key')
      .on(t.organization_id, t.key)
      .where(sql`${t.key} is not null`),
    index('ix_role_level').on(t.organization_id, t.level),
  ],
);

export const rolePermission = pgTable(
  'role_permission',
  {
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    role_id: uuid('role_id')
      .notNull()
      .references(() => role.id, { onDelete: 'cascade' }),
    permission_code: text('permission_code')
      .notNull()
      .references(() => permission.code),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('organization'),
    primaryKey({ columns: [t.role_id, t.permission_code] }),
    index('ix_role_permission_code').on(t.permission_code),
  ],
);

export const ASSIGNMENT_SCOPES = ['organization', 'store', 'environment'] as const;
export type AssignmentScope = (typeof ASSIGNMENT_SCOPES)[number];
export const ASSIGNMENT_SOURCES = ['manual', 'invitation', 'jit', 'scim', 'system'] as const;
export type AssignmentSource = (typeof ASSIGNMENT_SOURCES)[number];

const ZERO_UUID = sql.raw(`'00000000-0000-0000-0000-000000000000'::uuid`);

export const roleAssignment = pgTable(
  'role_assignment',
  {
    ...stdNoMetadata,
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    member_id: uuid('member_id')
      .notNull()
      .references(() => organizationMember.id, { onDelete: 'cascade' }),
    role_id: uuid('role_id')
      .notNull()
      .references(() => role.id, { onDelete: 'restrict' }),
    scope_type: text('scope_type', { enum: ASSIGNMENT_SCOPES }).notNull(),
    store_id: uuid('store_id').references(() => store.id, { onDelete: 'cascade' }),
    environment_id: uuid('environment_id').references(() => environment.id, {
      onDelete: 'cascade',
    }),
    /** NULL = all environment types. Only for organization and store scope. */
    environment_types: text('environment_types').array(),
    /** NULL = all channels. Only for environment scope; the channel table arrives with F05. */
    channel_ids: uuid('channel_ids').array(),
    expires_at: timestamptz('expires_at'),
    source: text('source', { enum: ASSIGNMENT_SOURCES }).notNull().default('manual'),
    source_ref: text('source_ref'),
    granted_by_user_id: uuid('granted_by_user_id').references(() => userAccount.id),
  },
  (t) => [
    tenantIsolation('organization'),
    oneOf('role_assignment_scope_enum', t.scope_type, ASSIGNMENT_SCOPES),
    oneOf('role_assignment_source_enum', t.source, ASSIGNMENT_SOURCES),
    check(
      'role_assignment_scope_columns',
      sql`(${t.scope_type} = 'store') = (${t.store_id} is not null)
        and (${t.scope_type} = 'environment') = (${t.environment_id} is not null)`,
    ),
    check(
      'role_assignment_types_scope',
      sql`${t.environment_types} is null or (${t.scope_type} <> 'environment'
        and ${t.environment_types} <@ array['production','staging','development','sandbox']::text[])`,
    ),
    check(
      'role_assignment_channels_scope',
      sql`${t.channel_ids} is null or (${t.scope_type} = 'environment'
        and cardinality(${t.channel_ids}) <= 50)`,
    ),
    index('ix_role_assignment_member').on(t.member_id),
    index('ix_role_assignment_role').on(t.organization_id, t.role_id),
    index('ix_role_assignment_store')
      .on(t.store_id)
      .where(sql`${t.store_id} is not null`),
    index('ix_role_assignment_environment')
      .on(t.environment_id)
      .where(sql`${t.environment_id} is not null`),
    index('ix_role_assignment_expiry')
      .on(t.expires_at)
      .where(sql`${t.expires_at} is not null`),
    uniqueIndex('ux_role_assignment').on(
      t.member_id,
      t.role_id,
      t.scope_type,
      sql`coalesce(${t.store_id}, ${ZERO_UUID})`,
      sql`coalesce(${t.environment_id}, ${ZERO_UUID})`,
      t.source,
    ),
  ],
);
