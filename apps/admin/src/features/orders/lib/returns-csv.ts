import type { ReturnListItem } from '@commerce/contracts';
import { csvText, toCsv } from '../../../shared/csv';
import type { Translate } from '../../../shared/i18n';
import { returnMessages as m } from './return-messages';

/** §12.5 Export: one row per return line, with the return it belongs to. */
export function returnsCsv(
  items: readonly ReturnListItem[],
  t: Translate,
  dateTime: (value: string) => string,
): string {
  const header = [
    t(m.columns.number),
    t(m.columns.order),
    t(m.columns.customer),
    t(m.columns.email),
    t(m.columns.status),
    t(m.columns.requested),
    t(m.columns.method),
    t(m.columns.tracking),
    t(m.columns.product),
    t(m.columns.variant),
    t(m.columns.sku),
    t(m.columns.requestedUnits),
    t(m.columns.approvedUnits),
    t(m.columns.receivedUnits),
    t(m.create.reason),
    t(m.create.comment),
    t(m.create.resolution),
    t(m.columns.value),
    t(m.columns.currency),
  ];
  const rows = items.flatMap((item) =>
    item.lines.map((line) => [
      item.number,
      item.order_number ?? '',
      csvText(item.customer.name ?? ''),
      csvText(item.customer.email ?? ''),
      t(m.status[item.status]),
      dateTime(item.requested_at),
      t(m.method[item.return_method]),
      csvText(item.tracking_number ?? ''),
      csvText(line.product_name),
      csvText(line.variant_name ?? ''),
      csvText(line.sku ?? ''),
      String(line.quantity_requested),
      String(line.quantity_approved),
      String(line.quantity_received),
      csvText(line.reason?.name ?? ''),
      csvText(line.reason_comment ?? ''),
      t(m.resolution[line.resolution]),
      line.value_amount,
      item.currency,
    ]),
  );
  return toCsv([header, ...rows]);
}
