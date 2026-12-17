import { encodePublicId, type ShipmentLabel } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';

// F17 §5.13 the `ShipmentLabel` resource and the §10.1 event payloads.

type LabelRow = schema.ShipmentLabelRow;

export const lblId = (id: string) => encodePublicId('lbl', id);
const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const amount = (value: string | null) => value;

export function presentLabel(row: LabelRow, accountName: string | null = null): ShipmentLabel {
  return {
    id: lblId(row.id),
    order_id: encodePublicId('ord', row.order_id),
    fulfillment_id: row.fulfillment_id === null ? null : encodePublicId('ful', row.fulfillment_id),
    return_id: row.return_id === null ? null : encodePublicId('ret', row.return_id),
    is_return: row.is_return,
    carrier_account: { id: encodePublicId('cra', row.carrier_account_id), name: accountName },
    carrier: row.carrier,
    service_code: row.service_code,
    service_name: row.service_name,
    status: row.status,
    tracking_number: row.tracking_number,
    tracking_url: row.tracking_url,
    parcels: row.parcels,
    label_format: row.label_format,
    label_size: row.label_size,
    has_label_file: row.label_asset_id !== null,
    return_code: row.return_code,
    pickup_point:
      row.pickup_point_provider !== null && row.pickup_point_external_id !== null
        ? { provider: row.pickup_point_provider, external_id: row.pickup_point_external_id }
        : null,
    sender_address: row.sender_address,
    recipient_address: row.recipient_address,
    recipient_email: row.recipient_email,
    recipient_phone: row.recipient_phone,
    declared_value_amount: amount(row.declared_value_amount),
    insurance_amount: amount(row.insurance_amount),
    cod_amount: amount(row.cod_amount),
    cost:
      row.cost_amount !== null && row.cost_currency !== null
        ? { amount: row.cost_amount, currency: row.cost_currency }
        : null,
    cost_breakdown: row.cost_breakdown,
    rate_reference: row.rate_reference,
    external_shipment_id: row.external_shipment_id,
    idempotency_key: row.idempotency_key,
    purchased_at: iso(row.purchased_at),
    voided_at: iso(row.voided_at),
    void_refund_status: row.void_refund_status,
    error:
      row.error_code === null ? null : { code: row.error_code, message: row.error_message ?? null },
    tracking_status: row.tracking_status,
    tracking_status_at: iso(row.tracking_status_at),
    estimated_delivery_on: row.estimated_delivery_on,
    delivered_at: iso(row.delivered_at),
    metadata: row.metadata,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Labels with their carrier account names. */
export async function presentLabels(rows: readonly LabelRow[]): Promise<ShipmentLabel[]> {
  const ids = [...new Set(rows.map((row) => row.carrier_account_id))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const accounts = await db
      .select({ id: schema.carrierAccount.id, name: schema.carrierAccount.name })
      .from(schema.carrierAccount)
      .where(inArray(schema.carrierAccount.id, ids));
    for (const account of accounts) names.set(account.id, account.name);
  }
  return rows.map((row) => presentLabel(row, names.get(row.carrier_account_id) ?? null));
}

export function purchasedEventData(row: LabelRow) {
  const label = presentLabel(row);
  return {
    label_id: label.id,
    order_id: label.order_id,
    fulfillment_id: label.fulfillment_id,
    return_id: label.return_id,
    is_return: label.is_return,
    carrier: label.carrier,
    service_code: label.service_code,
    tracking_number: label.tracking_number,
    tracking_url: label.tracking_url,
    parcels_count: label.parcels.length,
    cost: label.cost,
  };
}
