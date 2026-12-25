import {
  STOCK_TRANSFER_STATUS_VALUES,
  stockTransferList,
  type StockTransfer,
} from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import {
  TransferArrival,
  TransferRoute,
  TransferTracking,
  TransferUnits,
} from '../components/transfer-cells';
import { transferMessages as m } from './transfer-messages';
import { TRANSFER_STATUS } from './transfer-status';

type TransferRow = StockTransfer & ListRow;

const path = (base: string, item: string) => `${base}/inventory/transfers?item=${item}`;
const CREATE = {
  label: m.create,
  href: (base: string) => path(base, 'new'),
  permission: 'inventory:transfer',
};

/** Inventory › Transfers (F10 §12.7) over `stock_transfer.list`; a row opens its sheet. */
export function transfersListFor(
  warehouses: readonly { id: string; name: string }[],
): ListDefinition<TransferRow> {
  const name = new Map(warehouses.map((item) => [item.id, item.name]));
  const warehouseFilters = [
    { key: 'source_warehouse_id', label: m.filters.source },
    { key: 'destination_warehouse_id', label: m.filters.destination },
  ].map((field) => ({
    ...field,
    editor: 'multi_select' as const,
    options: warehouses.map((item) => ({
      value: item.id,
      label: field.label,
      labelText: item.name,
    })),
  }));
  return {
    resourceKey: 'stock_transfers',
    operation: stockTransferList,
    title: m.title,
    resourceName: m.resource,
    countLabel: m.count,
    rowLabel: (row) => row.number,
    rowHref: (row, base) => path(base, row.id),
    defaultSort: [{ field: 'created_at', direction: 'desc' }],
    statusTabs: { field: 'status' },
    columns: [
      { key: 'number', label: m.columns.number, type: 'link', sortable: true, default: true },
      {
        key: 'status',
        label: m.columns.status,
        type: 'status',
        default: true,
        statuses: TRANSFER_STATUS,
      },
      {
        key: 'route',
        label: m.columns.route,
        type: 'custom',
        default: true,
        minWidth: 220,
        render: (row) => {
          const transfer = row as TransferRow;
          return (
            <TransferRoute
              source={name.get(transfer.source_warehouse_id) ?? transfer.source_warehouse_id}
              destination={
                name.get(transfer.destination_warehouse_id) ?? transfer.destination_warehouse_id
              }
            />
          );
        },
      },
      {
        key: 'lines',
        label: m.columns.lines,
        type: 'custom',
        align: 'right',
        default: true,
        render: (row) => (row as TransferRow).lines.length,
      },
      {
        key: 'units',
        label: m.columns.units,
        type: 'custom',
        align: 'right',
        default: true,
        render: (row) => <TransferUnits transfer={row as TransferRow} />,
      },
      {
        key: 'expected_arrival_on',
        label: m.columns.expected,
        type: 'custom',
        default: true,
        render: (row, context) => (
          <TransferArrival
            transfer={row as TransferRow}
            now={context.now}
            timeZone={context.formatting.timeZone}
          />
        ),
      },
      { key: 'shipped_at', label: m.columns.shipped, type: 'datetime', default: true },
      {
        key: 'tracking_number',
        label: m.columns.tracking,
        type: 'custom',
        default: true,
        render: (row) => <TransferTracking transfer={row as TransferRow} />,
      },
      {
        key: 'created_at',
        label: m.columns.created,
        type: 'datetime',
        sortable: true,
        default: true,
      },
      { key: 'updated_at', label: m.columns.updated, type: 'datetime' },
    ],
    filterFields: [
      {
        key: 'status',
        label: m.columns.status,
        editor: 'multi_select',
        options: STOCK_TRANSFER_STATUS_VALUES.map((value) => ({
          value,
          label: TRANSFER_STATUS[value].label,
        })),
      },
      ...(warehouses.length > 0 ? warehouseFilters : []),
      { key: 'is_overdue', label: m.filters.overdue, editor: 'boolean' },
      { key: 'shipped_at', label: m.filters.shipped, editor: 'date_range' },
      { key: 'created_at', label: m.filters.created, editor: 'date_range' },
    ],
    primaryAction: CREATE,
    emptyState: { title: m.emptyTitle, body: m.emptyBody, cta: CREATE },
  };
}
