import type { Shipment } from '@commerce/contracts';
import { csvText, toCsv } from '../../../shared/csv';
import type { Translate } from '../../../shared/i18n';
import { labelMessages } from './label-messages';
import { shipmentMessages as m } from './shipment-messages';

/** §12.10 Export: one row per shipment. */
export function shipmentsCsv(
  items: readonly Shipment[],
  t: Translate,
  dateTime: (value: string) => string,
): string {
  const header = [
    m.columns.order,
    m.columns.fulfillment,
    m.columns.carrier,
    m.columns.service,
    m.columns.number,
    m.columns.parcels,
    m.columns.label,
    m.columns.tracking,
    m.columns.lastUpdate,
    m.columns.estimated,
    m.columns.delivered,
    m.columns.cost,
    m.columns.currency,
    m.columns.created,
  ].map((label) => t(label));
  const rows = items.map((item) => [
    item.order.number ?? '',
    item.fulfillment?.number ?? '',
    csvText(item.carrier ?? ''),
    csvText(item.service_name ?? ''),
    csvText(item.tracking_number ?? ''),
    item.parcels_count === null ? '' : String(item.parcels_count),
    item.label_status ? t(labelMessages.statuses[item.label_status]) : '',
    item.tracking_status ? t(m.tracking[item.tracking_status]) : '',
    dateTime(item.last_update_at),
    item.estimated_delivery_on ?? '',
    item.delivered_at ? dateTime(item.delivered_at) : '',
    item.cost?.amount ?? '',
    item.cost?.currency ?? '',
    dateTime(item.created_at),
  ]);
  return toCsv([header, ...rows]);
}
