import { encodePublicId, type CarrierAccount } from '@commerce/contracts';
import { db, sql, type schema } from '@commerce/db';
import { providerOfCarrier } from '../pickup-points/directory.js';

// F17 §5.12 → §9.4 output of a carrier account (no secrets: they stay in the F24 connection).

type AccountRow = schema.CarrierAccountRow;

export const craId = (id: string) => encodePublicId('cra', id);

/** The account as events carry it (§10.1). */
export function accountEventData(
  row: AccountRow,
): Omit<CarrierAccount, 'private_metadata' | 'method_count' | 'pickup_point_provider'> {
  return {
    id: craId(row.id),
    name: row.name,
    carrier: row.carrier,
    integration_connection_id:
      row.integration_connection_id === null
        ? null
        : encodePublicId('con', row.integration_connection_id),
    app_id: row.app_id === null ? null : encodePublicId('app', row.app_id),
    mode: row.mode,
    account_number: row.account_number,
    is_active: row.is_active,
    services: row.services.map((service) => ({ ...service })),
    capabilities: { ...row.capabilities },
    default_label_format: row.default_label_format,
    default_label_size: row.default_label_size,
    sender_address_source: row.sender_address_source,
    custom_sender_address: row.custom_sender_address,
    dim_divisor: row.dim_divisor,
    tracking_poll_interval_minutes: row.tracking_poll_interval_minutes,
    rate_cache_ttl_seconds: row.rate_cache_ttl_seconds,
    health_status: row.health_status,
    last_health_check_at: row.last_health_check_at?.toISOString() ?? null,
    last_error: row.last_error,
    metadata: row.metadata,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Shipping methods per account (raw ids). */
export async function methodCounts(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{ id: string; n: string }>(sql`
    select carrier_account_id as id, count(*)::text as n from shipping_method
     where carrier_account_id in (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
     group by carrier_account_id`);
  return new Map(rows.rows.map((row) => [row.id, Number(row.n)]));
}

export async function presentAccounts(rows: readonly AccountRow[]): Promise<CarrierAccount[]> {
  const counts = await methodCounts(rows.map((row) => row.id));
  return rows.map((row) => ({
    ...accountEventData(row),
    private_metadata: row.private_metadata,
    method_count: counts.get(row.id) ?? 0,
    pickup_point_provider:
      row.capabilities.pickup_points || row.capabilities.pickup_points_sync
        ? providerOfCarrier(row.carrier)
        : null,
  }));
}
