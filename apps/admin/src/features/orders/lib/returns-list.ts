import {
  RETURN_METHOD_VALUES,
  RETURN_STATUS_VALUES,
  returnList,
  type Return,
} from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import type { StatusTone } from '../../../shared/ui';
import { returnMessages as m } from './return-messages';

type ReturnRow = Return & ListRow;
type Label = (typeof m.status)['requested'];

export const RETURN_STATUS: Record<
  (typeof RETURN_STATUS_VALUES)[number],
  { label: Label; tone: StatusTone }
> = {
  requested: { label: m.status.requested, tone: 'warn' },
  approved: { label: m.status.approved, tone: 'info' },
  rejected: { label: m.status.rejected, tone: 'neutral' },
  in_transit: { label: m.status.in_transit, tone: 'info' },
  received: { label: m.status.received, tone: 'warn' },
  completed: { label: m.status.completed, tone: 'ok' },
  cancelled: { label: m.status.cancelled, tone: 'neutral' },
};

/** The returns list of §12.5 over `return.list` (slice F18.11, dashboard part). */
export const returnsList: ListDefinition<ReturnRow> = {
  resourceKey: 'returns',
  operation: returnList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.number,
  rowHref: (row, base) => `${base}/returns/${row.id}`,
  defaultSort: [{ field: 'requested_at', direction: 'desc' }],
  statusTabs: { field: 'status' },
  columns: [
    { key: 'number', label: m.columns.number, type: 'link', default: true, minWidth: 80 },
    {
      key: 'order_number',
      label: m.columns.order,
      type: 'custom',
      default: true,
      render: (row) =>
        (row as ReturnRow).order_number ? `#${(row as ReturnRow).order_number}` : '',
    },
    {
      key: 'status',
      label: m.columns.status,
      type: 'status',
      default: true,
      statuses: RETURN_STATUS,
    },
    {
      key: 'return_method',
      label: m.columns.method,
      type: 'status',
      default: true,
      statuses: Object.fromEntries(
        RETURN_METHOD_VALUES.map((value) => [value, { label: m.method[value], tone: 'neutral' }]),
      ),
    },
    {
      key: 'items',
      label: m.columns.items,
      type: 'custom',
      align: 'right',
      default: true,
      render: (row) =>
        (row as ReturnRow).lines.reduce((sum, line) => sum + line.quantity_requested, 0),
    },
    {
      key: 'items_value_amount',
      label: m.columns.value,
      type: 'custom',
      align: 'right',
      default: true,
      render: (row, context) => {
        const item = row as ReturnRow;
        return new Intl.NumberFormat(context.formatting.locale, {
          style: 'currency',
          currency: item.currency,
        }).format(Number(item.items_value_amount));
      },
    },
    {
      key: 'requested_at',
      label: m.columns.requested,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    {
      key: 'status',
      label: m.filters.status,
      editor: 'multi_select',
      options: RETURN_STATUS_VALUES.map((value) => ({ value, label: RETURN_STATUS[value].label })),
    },
    {
      key: 'return_method',
      label: m.filters.method,
      editor: 'multi_select',
      options: RETURN_METHOD_VALUES.map((value) => ({ value, label: m.method[value] })),
    },
    { key: 'requested_at', label: m.filters.requested, editor: 'date_range' },
  ],
  emptyState: { title: m.emptyTitle, body: m.emptyBody },
};
