// F04 §5.17 `developer_settings` (slice F04.15; F04.23 reads the request-log fields). One writer:
// the T1-G track. One row per environment, created on the first update; until then every field
// has its default. `api_ip_allowlist` is text[] of CIDRs like `api_key.ip_allowlist`.
import { sql } from 'drizzle-orm';
import { boolean, integer, numeric, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';

export const MCP_CONFIRMATION_POLICIES = [
  'destructive',
  'destructive_and_bulk',
  'all_writes',
] as const;

export const developerSettings = pgTable(
  'developer_settings',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    default_api_version: text('default_api_version'),
    storefront_traffic_enabled: boolean('storefront_traffic_enabled').notNull().default(true),
    admin_allowed_origins: text('admin_allowed_origins')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    api_ip_allowlist: text('api_ip_allowlist').array(),
    request_log_sample_rate: numeric('request_log_sample_rate', { precision: 5, scale: 4 })
      .notNull()
      .default('0.0100'),
    request_log_debug_until: timestamptz('request_log_debug_until'),
    mcp_enabled: boolean('mcp_enabled').notNull().default(true),
    mcp_default_toolsets: text('mcp_default_toolsets')
      .array()
      .notNull()
      .default(sql`'{essentials}'::text[]`),
    mcp_confirmation_policy: text('mcp_confirmation_policy', { enum: MCP_CONFIRMATION_POLICIES })
      .notNull()
      .default('destructive_and_bulk'),
    mcp_allow_key_auth: boolean('mcp_allow_key_auth').notNull().default(true),
    mcp_calls_per_minute: integer('mcp_calls_per_minute'),
    app_install_allowed_domains: text('app_install_allowed_domains').array(),
    webhook_allow_http: boolean('webhook_allow_http').notNull().default(false),
    storefront_cache_enabled: boolean('storefront_cache_enabled').notNull().default(true),
    storefront_cache_ttl_seconds: integer('storefront_cache_ttl_seconds').notNull().default(300),
    storefront_cache_swr_seconds: integer('storefront_cache_swr_seconds').notNull().default(60),
    developer_contact_emails: text('developer_contact_emails')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('developer_settings_environment_uq').on(t.environment_id),
  ],
);
