import type { DeveloperSettings } from '@commerce/contracts';
import { currentScope, db, runInScope, schema, sql, type Scope } from '@commerce/db';

export type DeveloperSettingsRow = typeof schema.developerSettings.$inferSelect;

/** §5.17 defaults: what an environment without a `developer_settings` row has. */
export const DEFAULT_DEVELOPER_SETTINGS: DeveloperSettings = {
  default_api_version: null,
  storefront_traffic_enabled: true,
  admin_allowed_origins: [],
  api_ip_allowlist: null,
  request_log_sample_rate: 0.01,
  request_log_debug_until: null,
  mcp_enabled: true,
  mcp_default_toolsets: ['essentials'],
  mcp_confirmation_policy: 'destructive_and_bulk',
  mcp_allow_key_auth: true,
  mcp_calls_per_minute: null,
  app_install_allowed_domains: null,
  webhook_allow_http: false,
  storefront_cache_enabled: true,
  storefront_cache_ttl_seconds: 300,
  storefront_cache_swr_seconds: 60,
  developer_contact_emails: [],
  version: 0,
  updated_at: null,
};

export function presentDeveloperSettings(row: DeveloperSettingsRow | null): DeveloperSettings {
  if (!row) return DEFAULT_DEVELOPER_SETTINGS;
  return {
    default_api_version: row.default_api_version,
    storefront_traffic_enabled: row.storefront_traffic_enabled,
    admin_allowed_origins: row.admin_allowed_origins,
    api_ip_allowlist: row.api_ip_allowlist,
    request_log_sample_rate: Number(row.request_log_sample_rate),
    request_log_debug_until: row.request_log_debug_until
      ? new Date(row.request_log_debug_until).toISOString()
      : null,
    mcp_enabled: row.mcp_enabled,
    mcp_default_toolsets: row.mcp_default_toolsets,
    mcp_confirmation_policy: row.mcp_confirmation_policy,
    mcp_allow_key_auth: row.mcp_allow_key_auth,
    mcp_calls_per_minute: row.mcp_calls_per_minute,
    app_install_allowed_domains: row.app_install_allowed_domains,
    webhook_allow_http: row.webhook_allow_http,
    storefront_cache_enabled: row.storefront_cache_enabled,
    storefront_cache_ttl_seconds: row.storefront_cache_ttl_seconds,
    storefront_cache_swr_seconds: row.storefront_cache_swr_seconds,
    developer_contact_emails: row.developer_contact_emails,
    version: row.version,
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** Reads the row inside the current scope. */
export async function loadDeveloperSettingsRow(
  environmentId: string,
  lock = false,
): Promise<DeveloperSettingsRow | null> {
  const query = db
    .select()
    .from(schema.developerSettings)
    .where(sql`${schema.developerSettings.environment_id} = ${environmentId}`)
    .limit(1);
  const rows = await (lock ? query.for('update') : query);
  return rows[0] ?? null;
}

/** How long a process trusts what it read; an update in this process invalidates at once. */
export const DEVELOPER_SETTINGS_CACHE_MS = 30_000;

/**
 * The developer settings the request path needs (Storefront traffic switch and cache, request
 * logging), cached per environment for 30 s so a Storefront request does not read the row each
 * time. `developer_settings.update` invalidates the entry of its environment after commit.
 */
export class DeveloperSettingsReader {
  readonly #cache = new Map<string, { value: DeveloperSettings; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async read(environment: { id: string; organizationId: string }): Promise<DeveloperSettings> {
    const cached = this.#cache.get(environment.id);
    if (cached && cached.until > this.now()) return cached.value;
    const load = async () =>
      presentDeveloperSettings(await loadDeveloperSettingsRow(environment.id));
    const active = currentScope();
    const value =
      active?.kind === 'environment' && active.environmentId === environment.id
        ? await load()
        : await runInScope(
            {
              kind: 'environment',
              organizationId: environment.organizationId,
              environmentId: environment.id,
            } satisfies Scope,
            load,
          );
    this.#cache.set(environment.id, { value, until: this.now() + DEVELOPER_SETTINGS_CACHE_MS });
    return value;
  }

  invalidate(environmentId: string): void {
    this.#cache.delete(environmentId);
  }
}
