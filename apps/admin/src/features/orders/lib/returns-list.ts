import {
  RETURN_LINE_RESOLUTION_VALUES,
  RETURN_METHOD_VALUES,
  RETURN_STATUS_VALUES,
  returnList,
  type ReturnListItem,
} from '@commerce/contracts';
import { createElement } from 'react';
import type { FilterChip, ListDefinition, ListRow } from '../../../shared/list';
import type { StatusTone } from '../../../shared/ui';
import { BulkApproveDialog, BulkExportDialog } from '../components/returns-bulk';
import { ReturnAge, ReturnResolutionLabel } from '../components/returns-cells';
import { returnMessages as m } from './return-messages';

type ReturnRow = ReturnListItem & ListRow;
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

type Choice = { value: string; label: string };

/** Reason and resolution are of the lines: their own inputs, not predicates on the return. */
const mapping = (chips: readonly FilterChip[]) => {
  const extra: Record<string, unknown> = {};
  const filter: FilterChip[] = [];
  for (const chip of chips) {
    if (chip.field === 'reason_id' || chip.field === 'resolution') {
      extra[chip.field] = [chip.value].flat().map(String);
    } else filter.push(chip);
  }
  return { filter, extra };
};
const named = (label: Label, choices: readonly Choice[]) =>
  choices.map((choice) => ({ value: choice.value, label, labelText: choice.label }));

/** The list with the store's own reasons, warehouses and channels as filter choices. */
export function returnsListFor(choices: {
  reasons: readonly Choice[];
  warehouses: readonly Choice[];
  channels: readonly Choice[];
}): ListDefinition<ReturnRow> {
  const fields = [
    { key: 'reason_id', label: m.filters.reason, choices: choices.reasons },
    { key: 'warehouse_id', label: m.filters.warehouse, choices: choices.warehouses },
    { key: 'channel_id', label: m.filters.channel, choices: choices.channels },
  ].filter((field) => field.choices.length > 0);
  return {
    ...returnsList,
    filterFields: [
      ...returnsList.filterFields,
      ...fields.map((field) => ({
        key: field.key,
        label: field.label,
        editor: 'multi_select' as const,
        options: named(field.label, field.choices),
      })),
    ],
  };
}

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
  filterMapping: mapping,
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
    { key: 'customer', label: m.columns.customer, type: 'person', default: true },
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
      key: 'reasons',
      label: m.columns.reasons,
      type: 'custom',
      default: true,
      render: (row) =>
        [...new Set((row as ReturnRow).lines.flatMap((line) => line.reason?.name ?? []))].join(
          ', ',
        ),
    },
    {
      key: 'resolution',
      label: m.columns.resolution,
      type: 'custom',
      default: true,
      render: (row) => createElement(ReturnResolutionLabel, { item: row as ReturnRow }),
    },
    { key: 'tracking_number', label: m.columns.tracking, type: 'text' },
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
    {
      key: 'age',
      label: m.columns.age,
      type: 'custom',
      align: 'right',
      default: true,
      render: (row, context) =>
        createElement(ReturnAge, { item: row as ReturnRow, now: context.now }),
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
    {
      key: 'resolution',
      label: m.filters.resolution,
      editor: 'multi_select',
      options: RETURN_LINE_RESOLUTION_VALUES.map((value) => ({
        value,
        label: m.resolution[value],
      })),
    },
    { key: 'overdue', label: m.filters.overdue, editor: 'boolean' },
  ],
  bulkActions: [
    {
      key: 'approve',
      label: m.bulk.approve,
      permission: 'returns:approve',
      idsOnly: true,
      dialog: (props) => createElement(BulkApproveDialog, props),
    },
    {
      key: 'export',
      label: m.bulk.export,
      permission: 'returns:read',
      dialog: (props) => createElement(BulkExportDialog, props),
    },
  ],
  emptyState: { title: m.emptyTitle, body: m.emptyBody },
};
