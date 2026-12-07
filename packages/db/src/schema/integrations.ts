// F24 integrations framework (slices F24.1, F24.2, F24.4). Spec: F24 §5.1, §5.2, §5.5.
// Differences from the spec tables, recorded in the spec in the same PR:
// - `integration_definition` is a global (G) table without RLS: rows with `environment_id IS NULL`
//   are the catalog, rows with an environment are custom-app definitions (F24.8) and are filtered
//   by the repository (06 TN-04 only checks tables whose `environment_id` is NOT NULL).
// - `integration_log` is an ordinary table until the daily partitions and the retention purge
//   arrive (the same step the F14 `customer_event` table took); `id` alone is the primary key.
// - `integration_connection.health_state` holds the rolling health window (the last 10 health
//   checks and per-minute call outcomes of the last 15 minutes, F24 §8.4); `debug_logging_until`
//   backs `set_debug_logging` (§5.5 sampling).
// - `credentials_ref` holds the credential blob sealed by the `SecretVault` of `@commerce/events`
//   (`enc:v1:…`) until a KMS-backed secret store exists (the same stand-in as `webhook_endpoint`).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const INTEGRATION_CATEGORY_VALUES = [
  'payment',
  'shipping',
  'tax',
  'fiscalization',
  'email',
  'sms',
  'push',
  'whatsapp',
  'viber',
  'erp',
  'oms',
  'wms',
  'accounting',
  'invoicing',
  'marketplace',
  'product_feed',
  'analytics',
  'data_warehouse',
  'session_replay',
  'fraud',
  'address_validation',
  'search',
  'cms',
  'helpdesk',
  'pim',
  'dam',
  'exchange_rates',
  'machine_translation',
  'chat',
] as const;
export type IntegrationCategoryValue = (typeof INTEGRATION_CATEGORY_VALUES)[number];
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const INTEGRATION_AUTH_TYPE_VALUES = [
  'none',
  'api_key',
  'basic',
  'oauth2',
  'certificate',
] as const;
export const CONNECTION_STATUS_VALUES = [
  'draft',
  'pending_authorization',
  'validating',
  'active',
  'reauthorization_required',
  'suspended',
  'disabled',
] as const;
export type ConnectionStatusValue = (typeof CONNECTION_STATUS_VALUES)[number];
export const HEALTH_STATUS_VALUES = ['unknown', 'healthy', 'degraded', 'error'] as const;
export const DISABLED_REASON_VALUES = [
  'manual',
  'plan_limit',
  'auth_failures',
  'app_uninstalled',
  'definition_deprecated',
  'environment_clone',
] as const;
export const INTEGRATION_LOG_KIND_VALUES = [
  'api_call',
  'inbound_webhook',
  'health_check',
  'oauth_refresh',
  'credential_test',
  'record_error',
  'conflict',
  'info',
  'alert',
] as const;
export const INTEGRATION_LOG_LEVEL_VALUES = ['debug', 'info', 'warn', 'error'] as const;

/** F24 §5.1 `integration_definition` (`int`). Global catalog. */
export const integrationDefinition = pgTable(
  'integration_definition',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    key: text('key').notNull(),
    name: text('name').notNull(),
    vendor: text('vendor').notNull(),
    category: text('category', { enum: INTEGRATION_CATEGORY_VALUES }).notNull(),
    secondary_categories: text('secondary_categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    provider_type: text('provider_type', { enum: ['builtin', 'app'] }).notNull(),
    environment_id: uuid('environment_id').references(() => environment.id, {
      onDelete: 'cascade',
    }),
    app_identifier: text('app_identifier'),
    short_description: text('short_description').notNull(),
    description: text('description').notNull().default(''),
    logo_url: text('logo_url').notNull(),
    website_url: text('website_url'),
    docs_url: text('docs_url'),
    support_url: text('support_url'),
    pricing_url: text('pricing_url'),
    regions: text('regions')
      .array()
      .notNull()
      .default(sql`'{GLOBAL}'::text[]`),
    supported_countries: text('supported_countries').array(),
    supported_currencies: text('supported_currencies').array(),
    capabilities: text('capabilities').array().notNull(),
    auth_type: text('auth_type', { enum: INTEGRATION_AUTH_TYPE_VALUES }).notNull(),
    auth_config: jsonb('auth_config').$type<Record<string, unknown>>().notNull().default({}),
    credentials_schema: jsonb('credentials_schema')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    settings_schema: jsonb('settings_schema')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    streams: jsonb('streams').$type<Record<string, unknown>[]>().notNull().default([]),
    mapping_types: jsonb('mapping_types').$type<Record<string, unknown>[]>().notNull().default([]),
    inbound_webhook: jsonb('inbound_webhook').$type<Record<string, unknown>>(),
    health_check: jsonb('health_check')
      .$type<{ interval_seconds: number; method: string }>()
      .notNull()
      .default({ interval_seconds: 900, method: 'health_check' }),
    rate_limit: jsonb('rate_limit').$type<{
      requests_per_second: number;
      burst: number;
      per: string;
    }>(),
    supports_test_mode: boolean('supports_test_mode').notNull().default(false),
    test_mode_strategy: text('test_mode_strategy', {
      enum: ['sandbox_credentials', 'same_credentials_flag', 'none'],
    })
      .notNull()
      .default('none'),
    allow_multiple_connections: boolean('allow_multiple_connections').notNull().default(true),
    is_channel_scoped: boolean('is_channel_scoped').notNull().default(false),
    required_entitlement: text('required_entitlement'),
    release_stage: text('release_stage', { enum: ['alpha', 'beta', 'ga', 'deprecated'] })
      .notNull()
      .default('ga'),
    catalog_priority: text('catalog_priority', { enum: ['P0', 'P1', 'P2'] }),
    definition_version: text('definition_version').notNull().default('1.0.0'),
    is_listed: boolean('is_listed').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_integration_definition_key')
      .on(t.key)
      .where(sql`${t.environment_id} IS NULL`),
    uniqueIndex('ux_integration_definition_env_key')
      .on(t.environment_id, t.key)
      .where(sql`${t.environment_id} IS NOT NULL`),
    index('ix_integration_definition_category').on(t.category, t.is_listed),
    index('ix_integration_definition_regions').using('gin', t.regions),
    index('ix_integration_definition_capabilities').using('gin', t.capabilities),
    check('integration_definition_key_format', sql`${t.key} ~ '^[a-z][a-z0-9_]{1,63}$'`),
    check(
      'integration_definition_category_enum',
      sql`${t.category} IN (${inList(INTEGRATION_CATEGORY_VALUES)})`,
    ),
    check(
      'integration_definition_app_identifier',
      sql`(${t.provider_type} = 'app') = (${t.app_identifier} IS NOT NULL)`,
    ),
    check('integration_definition_logo_https', sql`${t.logo_url} LIKE 'https://%'`),
  ],
);
export type IntegrationDefinitionRow = typeof integrationDefinition.$inferSelect;

/** F24 §5.2 `integration_connection` (`con`). */
export const integrationConnection = pgTable(
  'integration_connection',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    integration_definition_id: uuid('integration_definition_id')
      .notNull()
      .references(() => integrationDefinition.id),
    definition_key: text('definition_key').notNull(),
    definition_version: text('definition_version').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: CONNECTION_STATUS_VALUES }).notNull().default('draft'),
    status_reason: text('status_reason'),
    mode: text('mode', { enum: ['test', 'live'] }).notNull(),
    channel_ids: uuid('channel_ids').array(),
    app_id: uuid('app_id'),
    credentials_ref: text('credentials_ref'),
    credentials_hint: jsonb('credentials_hint')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    credentials_updated_at: timestamptz('credentials_updated_at'),
    credentials_expire_at: timestamptz('credentials_expire_at'),
    oauth_access_expires_at: timestamptz('oauth_access_expires_at'),
    oauth_scopes: text('oauth_scopes').array(),
    external_account_id: text('external_account_id'),
    external_account_name: text('external_account_name'),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    enabled_capabilities: text('enabled_capabilities').array(),
    health_status: text('health_status', { enum: HEALTH_STATUS_VALUES })
      .notNull()
      .default('unknown'),
    health_message: text('health_message'),
    health_checked_at: timestamptz('health_checked_at'),
    health_state: jsonb('health_state').$type<Record<string, unknown>>().notNull().default({}),
    consecutive_failures: integer('consecutive_failures').notNull().default(0),
    auth_failure_since: timestamptz('auth_failure_since'),
    last_success_at: timestamptz('last_success_at'),
    last_error_at: timestamptz('last_error_at'),
    last_error: jsonb('last_error').$type<Record<string, unknown>>(),
    inbound_token_hash: bytea('inbound_token_hash'),
    inbound_secret_ref: text('inbound_secret_ref'),
    inbound_registered_at: timestamptz('inbound_registered_at'),
    disabled_at: timestamptz('disabled_at'),
    disabled_reason: text('disabled_reason', { enum: DISABLED_REASON_VALUES }),
    connected_at: timestamptz('connected_at'),
    connected_by_type: text('connected_by_type'),
    connected_by_id: uuid('connected_by_id'),
    alert_muted_until: timestamptz('alert_muted_until'),
    debug_logging_until: timestamptz('debug_logging_until'),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_integration_connection_name')
      .on(t.environment_id, t.name)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_integration_connection_inbound_token').on(t.inbound_token_hash),
    index('ix_integration_connection_definition')
      .on(t.environment_id, t.definition_key)
      .where(sql`${t.deleted_at} IS NULL`),
    index('ix_integration_connection_status').on(t.environment_id, t.status),
    index('ix_integration_connection_health').on(t.environment_id, t.health_status),
    index('ix_integration_connection_oauth_expiry')
      .on(t.oauth_access_expires_at)
      .where(sql`${t.status} = 'active'`),
    index('ix_integration_connection_credentials_expiry')
      .on(t.credentials_expire_at)
      .where(sql`${t.status} = 'active'`),
    check('integration_connection_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check(
      'integration_connection_status_enum',
      sql`${t.status} IN (${inList(CONNECTION_STATUS_VALUES)})`,
    ),
    check('integration_connection_mode_enum', sql`${t.mode} IN ('test', 'live')`),
    check(
      'integration_connection_health_enum',
      sql`${t.health_status} IN (${inList(HEALTH_STATUS_VALUES)})`,
    ),
    check(
      'integration_connection_status_reason_length',
      sql`char_length(${t.status_reason}) <= 500`,
    ),
  ],
);
export type IntegrationConnectionRow = typeof integrationConnection.$inferSelect;

/** F24 §5.5 `integration_log` (`ilg`). */
export const integrationLog = pgTable(
  'integration_log',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    connection_id: uuid('connection_id')
      .notNull()
      .references(() => integrationConnection.id, { onDelete: 'cascade' }),
    sync_job_id: uuid('sync_job_id'),
    kind: text('kind', { enum: INTEGRATION_LOG_KIND_VALUES }).notNull(),
    level: text('level', { enum: INTEGRATION_LOG_LEVEL_VALUES }).notNull().default('info'),
    method: text('method'),
    direction: text('direction', { enum: ['outbound', 'inbound', 'internal'] }).notNull(),
    http_method: text('http_method'),
    url: text('url'),
    status_code: smallint('status_code'),
    duration_ms: integer('duration_ms'),
    request: jsonb('request').$type<Record<string, unknown>>(),
    response: jsonb('response').$type<Record<string, unknown>>(),
    error_code: text('error_code'),
    error_message: text('error_message'),
    provider_error_code: text('provider_error_code'),
    retryable: boolean('retryable'),
    entity_type: text('entity_type'),
    entity_id: uuid('entity_id'),
    external_id: text('external_id'),
    correlation_id: text('correlation_id'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_integration_log_connection').on(
      t.environment_id,
      t.connection_id,
      sql`${t.created_at} desc`,
    ),
    index('ix_integration_log_job').on(t.environment_id, t.sync_job_id),
    index('ix_integration_log_level')
      .on(t.environment_id, t.level, sql`${t.created_at} desc`)
      .where(sql`${t.level} IN ('warn', 'error')`),
    index('ix_integration_log_entity').on(t.environment_id, t.entity_id),
    index('ix_integration_log_correlation').on(t.environment_id, t.correlation_id),
    check('integration_log_kind_enum', sql`${t.kind} IN (${inList(INTEGRATION_LOG_KIND_VALUES)})`),
    check(
      'integration_log_level_enum',
      sql`${t.level} IN (${inList(INTEGRATION_LOG_LEVEL_VALUES)})`,
    ),
  ],
);
export type IntegrationLogRow = typeof integrationLog.$inferSelect;
