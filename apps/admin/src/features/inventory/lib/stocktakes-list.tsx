import { STOCKTAKE_STATUS_VALUES, stocktakeList, type Stocktake } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { StocktakeProgress, StocktakeScopeLabel } from '../components/stocktake-cells';
import { stocktakeMessages as m } from './stocktake-messages';
import { signed, STOCKTAKE_STATUS } from './stocktake-status';

type StocktakeRow = Stocktake & ListRow;

const CREATE = {
  label: m.create,
  href: (base: string) => `${base}/inventory/stocktakes?item=new`,
  permission: 'inventory:stocktake',
};

/** Inventory › Stocktakes (F10 §12.9) over `stocktake.list`; a row opens its page. */
export function stocktakesListFor(
  warehouses: readonly { id: string; name: string }[],
): ListDefinition<StocktakeRow> {
  const name = new Map(warehouses.map((item) => [item.id, item.name]));
  return {
    resourceKey: 'stocktakes',
    operation: stocktakeList,
    title: m.title,
    resourceName: m.resource,
    countLabel: m.count,
    rowLabel: (row) => row.number,
    rowHref: (row, base) => `${base}/inventory/stocktakes/${row.id}`,
    defaultSort: [{ field: 'created_at', direction: 'desc' }],
    statusTabs: { field: 'status' },
    columns: [
      { key: 'number', label: m.columns.number, type: 'link', default: true },
      { key: 'name', label: m.columns.name, type: 'text', default: true, minWidth: 180 },
      {
        key: 'warehouse_id',
        label: m.columns.warehouse,
        type: 'custom',
        default: true,
        render: (row) => {
          const id = (row as StocktakeRow).warehouse_id;
          return name.get(id) ?? id;
        },
      },
      {
        key: 'status',
        label: m.columns.status,
        type: 'status',
        default: true,
        statuses: STOCKTAKE_STATUS,
      },
      {
        key: 'scope',
        label: m.columns.scope,
        type: 'custom',
        default: true,
        render: (row) => <StocktakeScopeLabel type={(row as StocktakeRow).scope.type} />,
      },
      {
        key: 'counted_line_count',
        label: m.columns.counted,
        type: 'custom',
        align: 'right',
        default: true,
        render: (row) => <StocktakeProgress take={row as StocktakeRow} />,
      },
      {
        key: 'variance_units_net',
        label: m.columns.variance,
        type: 'custom',
        align: 'right',
        default: true,
        render: (row) => {
          const net = (row as StocktakeRow).variance_units_net;
          return net === null ? null : <span className="num">{signed(net)}</span>;
        },
      },
      { key: 'started_at', label: m.columns.started, type: 'datetime', default: true },
      { key: 'completed_at', label: m.columns.completed, type: 'datetime', default: true },
      { key: 'created_at', label: m.columns.created, type: 'datetime', sortable: true },
    ],
    filterFields: [
      {
        key: 'status',
        label: m.columns.status,
        editor: 'multi_select',
        options: STOCKTAKE_STATUS_VALUES.map((value) => ({
          value,
          label: STOCKTAKE_STATUS[value].label,
        })),
      },
      ...(warehouses.length > 0
        ? [
            {
              key: 'warehouse_id',
              label: m.columns.warehouse,
              editor: 'multi_select' as const,
              options: warehouses.map((item) => ({
                value: item.id,
                label: m.columns.warehouse,
                labelText: item.name,
              })),
            },
          ]
        : []),
      { key: 'started_at', label: m.columns.started, editor: 'date_range' },
      { key: 'completed_at', label: m.columns.completed, editor: 'date_range' },
    ],
    primaryAction: CREATE,
    emptyState: { title: m.emptyTitle, body: m.emptyBody, cta: CREATE },
  };
}
