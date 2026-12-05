import {
  encodePublicId,
  type Environment,
  type EnvironmentOperation,
  type Store,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';

export type StoreRow = typeof schema.store.$inferSelect;
export type EnvironmentRow = typeof schema.environment.$inferSelect;
export type OperationRow = typeof schema.environmentOperation.$inferSelect;

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value ? value.toISOString() : null);

export function presentOperation(row: OperationRow): EnvironmentOperation {
  return {
    id: encodePublicId('eop', row.id),
    store_id: encodePublicId('str', row.store_id),
    // The column is nullable in the catalog only; a CHECK keeps it set.
    environment_id: encodePublicId('env', row.environment_id ?? ''),
    type: row.type,
    status: row.status,
    steps: row.steps,
    progress_percent: row.progress_percent,
    warnings: row.warnings,
    result: row.result,
    error_code: row.error_code,
    error_message: row.error_message,
    started_at: isoOrNull(row.started_at),
    finished_at: isoOrNull(row.finished_at),
    created_at: iso(row.created_at),
  };
}

/** `https://{slug}.{region}.api.{platform}` (F02 §5.9). */
export function apiUrl(
  row: Pick<EnvironmentRow, 'slug' | 'region_code'>,
  platformDomain: string,
): string {
  return `https://${row.slug}.${row.region_code}.api.${platformDomain}`;
}

export function presentEnvironment(
  row: EnvironmentRow,
  platformDomain: string,
  currentOperation?: OperationRow | null,
): Environment {
  return {
    id: encodePublicId('env', row.id),
    organization_id: encodePublicId('org', row.organization_id),
    store_id: encodePublicId('str', row.store_id),
    name: row.name,
    slug: row.slug,
    type: row.type,
    region_code: row.region_code,
    status: row.status,
    status_reason: row.status_reason,
    status_changed_at: iso(row.status_changed_at),
    platform_version: row.platform_version,
    release_channel: row.release_channel,
    auto_upgrade_minor: row.auto_upgrade_minor,
    is_storefront_traffic_allowed: row.is_storefront_traffic_allowed,
    color: row.color,
    description: row.description,
    api_url: apiUrl(row, platformDomain),
    is_production: row.type === 'production',
    provisioned_at: isoOrNull(row.provisioned_at),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
    ...(currentOperation === undefined
      ? {}
      : { current_operation: currentOperation ? presentOperation(currentOperation) : null }),
  };
}

export function presentStore(row: StoreRow, environments: readonly EnvironmentRow[]): Store {
  return {
    id: encodePublicId('str', row.id),
    organization_id: encodePublicId('org', row.organization_id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    color: row.color,
    default_region_code: row.default_region_code,
    production_environment_id: row.production_environment_id
      ? encodePublicId('env', row.production_environment_id)
      : null,
    status: row.status,
    sort: row.sort,
    environments: environments.map((environment) => ({
      id: encodePublicId('env', environment.id),
      name: environment.name,
      slug: environment.slug,
      type: environment.type,
      status: environment.status,
      region_code: environment.region_code,
    })),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
  };
}

export function storeEventSnapshot(row: StoreRow) {
  return {
    id: encodePublicId('str', row.id),
    organization_id: encodePublicId('org', row.organization_id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    default_region_code: row.default_region_code,
    production_environment_id: row.production_environment_id
      ? encodePublicId('env', row.production_environment_id)
      : null,
    status: row.status,
    created_at: iso(row.created_at),
  };
}

export function environmentEventSnapshot(row: EnvironmentRow) {
  return {
    id: encodePublicId('env', row.id),
    organization_id: encodePublicId('org', row.organization_id),
    store_id: encodePublicId('str', row.store_id),
    name: row.name,
    slug: row.slug,
    type: row.type,
    region_code: row.region_code,
    status: row.status,
    platform_version: row.platform_version,
    created_at: iso(row.created_at),
  };
}

/** What the audit diff sees of a store or an environment: columns, no derived values. */
export function storeAuditSnapshot(row: StoreRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    description: row.description,
    color: row.color,
    default_region_code: row.default_region_code,
    status: row.status,
    sort: row.sort,
  };
}

export function environmentAuditSnapshot(row: EnvironmentRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    type: row.type,
    region_code: row.region_code,
    status: row.status,
    platform_version: row.platform_version,
    release_channel: row.release_channel,
  };
}
