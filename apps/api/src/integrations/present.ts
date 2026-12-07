import {
  encodePublicId,
  type IntegrationCategory,
  type IntegrationConnection,
  type IntegrationDefinition,
  type IntegrationDefinitionSummary,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { ConnectionReference } from './ports.js';

type DefinitionRow = schema.IntegrationDefinitionRow;
type ConnectionRow = schema.IntegrationConnectionRow;

export const definitionId = (id: string) => encodePublicId('int', id);
export const connectionId = (id: string) => encodePublicId('con', id);
export const logId = (id: string) => encodePublicId('ilg', id);
export const channelId = (id: string) => encodePublicId('chn', id);

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

export function presentDefinitionSummary(
  row: DefinitionRow,
  extra: { installed: number; entitled: boolean },
): IntegrationDefinitionSummary {
  return {
    id: definitionId(row.id),
    key: row.key,
    name: row.name,
    vendor: row.vendor,
    category: row.category,
    secondary_categories: row.secondary_categories as IntegrationCategory[],
    provider_type: row.provider_type,
    short_description: row.short_description,
    logo_url: row.logo_url,
    regions: row.regions,
    supported_countries: row.supported_countries,
    supported_currencies: row.supported_currencies,
    capabilities: row.capabilities,
    auth_type: row.auth_type,
    supports_test_mode: row.supports_test_mode,
    allow_multiple_connections: row.allow_multiple_connections,
    is_channel_scoped: row.is_channel_scoped,
    required_entitlement: row.required_entitlement,
    release_stage: row.release_stage,
    catalog_priority: row.catalog_priority,
    definition_version: row.definition_version,
    installed_count: extra.installed,
    entitled: extra.entitled,
  };
}

export function presentDefinition(
  row: DefinitionRow,
  extra: { installed: number; entitled: boolean },
): IntegrationDefinition {
  return {
    ...presentDefinitionSummary(row, extra),
    description: row.description,
    website_url: row.website_url,
    docs_url: row.docs_url,
    support_url: row.support_url,
    pricing_url: row.pricing_url,
    app_identifier: row.app_identifier,
    auth_config: row.auth_config,
    credentials_schema: row.credentials_schema,
    settings_schema: row.settings_schema,
    streams: row.streams as IntegrationDefinition['streams'],
    mapping_types: row.mapping_types as IntegrationDefinition['mapping_types'],
    inbound_webhook: row.inbound_webhook as IntegrationDefinition['inbound_webhook'],
    health_check: row.health_check,
    rate_limit: row.rate_limit,
    test_mode_strategy: row.test_mode_strategy,
  };
}

/** The admin shape of a connection: hints only, never `credentials_ref` or the health window. */
export function presentConnection(
  row: ConnectionRow,
  category: IntegrationCategory,
  usedBy: readonly ConnectionReference[] = [],
): IntegrationConnection {
  const lastError = row.last_error as {
    code: string;
    message: string;
    method?: string | null;
    at: string;
    provider_code?: string | null;
  } | null;
  return {
    id: connectionId(row.id),
    definition_key: row.definition_key,
    definition_version: row.definition_version,
    name: row.name,
    category,
    status: row.status,
    status_reason: row.status_reason,
    mode: row.mode,
    channel_ids: row.channel_ids === null ? null : row.channel_ids.map(channelId),
    app_id: row.app_id === null ? null : encodePublicId('app', row.app_id),
    credentials_hint: row.credentials_hint,
    credentials_updated_at: iso(row.credentials_updated_at),
    credentials_expire_at: iso(row.credentials_expire_at),
    external_account:
      row.external_account_id === null
        ? null
        : { id: row.external_account_id, name: row.external_account_name },
    settings: row.settings,
    enabled_capabilities: row.enabled_capabilities,
    health: {
      status: row.health_status,
      message: row.health_message,
      checked_at: iso(row.health_checked_at),
    },
    last_success_at: iso(row.last_success_at),
    last_error: lastError
      ? {
          code: lastError.code,
          message: lastError.message,
          method: lastError.method ?? null,
          at: lastError.at,
          provider_code: lastError.provider_code ?? null,
        }
      : null,
    disabled_reason: row.disabled_reason,
    connected_at: iso(row.connected_at),
    alert_muted_until: iso(row.alert_muted_until),
    debug_logging_until: iso(row.debug_logging_until),
    used_by: [...usedBy],
    deleted_at: iso(row.deleted_at),
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** What audit entries and events carry of a connection: no credential reference, no health window. */
export function connectionSnapshot(row: ConnectionRow, category: IntegrationCategory) {
  const snapshot: Partial<ReturnType<typeof presentConnection>> = presentConnection(row, category);
  delete snapshot.used_by;
  return snapshot;
}
