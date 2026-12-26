import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { role } from './access.js';
import { userAccount } from './identity.js';
import { environment } from './tenancy.js';

// F25 §5.1–5.2 (slice F25.5): UI state only; losing these tables never loses commerce data.

export type SavedViewDefinitionValue = Record<string, unknown>;

export const savedView = pgTable(
  'saved_view',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    resource_key: text('resource_key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    owner_user_id: uuid('owner_user_id').references(() => userAccount.id, {
      onDelete: 'set null',
    }),
    visibility: text('visibility', { enum: ['private', 'shared'] })
      .notNull()
      .default('private'),
    // Role ids (F02); a shared view with none is open to everyone who can open the list.
    shared_role_ids: uuid('shared_role_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    is_system: boolean('is_system').notNull().default(false),
    definition: jsonb('definition').$type<SavedViewDefinitionValue>().notNull(),
    definition_schema_version: integer('definition_schema_version').notNull().default(1),
    icon: text('icon'),
    color: text('color'),
    sort_order: integer('sort_order').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_svw_resource').on(t.environment_id, t.resource_key, t.visibility, t.sort_order),
    index('ix_svw_owner').on(t.environment_id, t.owner_user_id, t.resource_key),
    uniqueIndex('uq_svw_name_private')
      .on(t.environment_id, t.owner_user_id, t.resource_key, sql`lower(${t.name})`)
      .where(sql`${t.visibility} = 'private'`),
    uniqueIndex('uq_svw_name_shared')
      .on(t.environment_id, t.resource_key, sql`lower(${t.name})`)
      .where(sql`${t.visibility} = 'shared'`),
    check('saved_view_visibility', sql`${t.visibility} in ('private', 'shared')`),
    check('saved_view_name_length', sql`char_length(${t.name}) between 1 and 80`),
    check('saved_view_definition_size', sql`pg_column_size(${t.definition}) <= 32768`),
    check('saved_view_color', sql`${t.color} is null or ${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
  ],
);

// The environment-scoped keys of the preference catalog. Global and organization-scoped keys need
// a table without a tenant column and wait for the slice that reads them (F25 doc §5.2).
export const userPreference = pgTable(
  'user_preference',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    user_id: uuid('user_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.user_id, t.key] }),
    check('user_preference_value_size', sql`pg_column_size(${t.value}) <= 16384`),
  ],
);

export type DashboardWidgetValue = {
  instance_id: string;
  widget_key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  config: Record<string, unknown>;
};

// F25 §5.4 (slice F25.10): the home widgets of a person, a role or the whole environment.
export const dashboardLayout = pgTable(
  'dashboard_layout',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    layout_key: text('layout_key').notNull().default('home'),
    scope: text('scope', { enum: ['environment_default', 'role', 'user'] }).notNull(),
    role_id: uuid('role_id').references(() => role.id, { onDelete: 'cascade' }),
    user_id: uuid('user_id').references(() => userAccount.id, { onDelete: 'cascade' }),
    widgets: jsonb('widgets').$type<DashboardWidgetValue[]>().notNull().default([]),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_dashboard_layout_environment')
      .on(t.environment_id, t.layout_key)
      .where(sql`${t.scope} = 'environment_default'`),
    uniqueIndex('uq_dashboard_layout_role')
      .on(t.environment_id, t.layout_key, t.role_id)
      .where(sql`${t.scope} = 'role'`),
    uniqueIndex('uq_dashboard_layout_user')
      .on(t.environment_id, t.layout_key, t.user_id)
      .where(sql`${t.scope} = 'user'`),
    index('ix_dashboard_layout_role').on(t.role_id),
    index('ix_dashboard_layout_user').on(t.user_id),
    check('dashboard_layout_key', sql`${t.layout_key} in ('home', 'analytics_overview')`),
    check(
      'dashboard_layout_owner',
      sql`(${t.scope} = 'role') = (${t.role_id} is not null) and (${t.scope} = 'user') = (${t.user_id} is not null)`,
    ),
    check('dashboard_layout_widgets', sql`jsonb_array_length(${t.widgets}) <= 40`),
  ],
);
