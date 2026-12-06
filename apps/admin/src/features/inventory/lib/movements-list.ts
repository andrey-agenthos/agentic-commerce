import { stockMovementList } from '@commerce/contracts';
import type { ListDefinition } from '../../../shared/list';
import { inventoryMessages as m } from './messages';
import type { MovementRow } from './types';

/** The movement ledger of F10 §12.3 on the F25.4 framework. */
export const movementsListDefinition: ListDefinition<MovementRow> = {
  resourceKey: 'stock_movements',
  operation: stockMovementList,
  title: m.movements.title,
  resourceName: m.movements.resource,
  countLabel: m.movements.count,
  rowLabel: (row) => row.sku ?? row.id,
  rowHref: (row, base) => `${base}/inventory/movements?search=${encodeURIComponent(row.sku ?? '')}`,
  defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
  columns: [
    {
      key: 'occurred_at',
      label: m.movements.column.when,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'sku', label: m.movements.column.sku, type: 'link', default: true },
    { key: 'reason', label: m.movements.column.reason, type: 'text', default: true },
    {
      key: 'on_hand_delta',
      label: m.movements.column.onHandDelta,
      type: 'number',
      align: 'right',
      default: true,
    },
    {
      key: 'on_hand_after',
      label: m.movements.column.onHandAfter,
      type: 'number',
      align: 'right',
      default: true,
    },
    { key: 'note', label: m.movements.column.note, type: 'text', default: true },
    { key: 'actor.type', label: m.movements.column.actor, type: 'text', default: true },
  ],
  filterFields: [
    { key: 'reason', label: m.movements.filter.reason, editor: 'text', ops: ['eq'] },
    { key: 'occurred_at', label: m.movements.filter.occurredAt, editor: 'date_range' },
  ],
  emptyState: { title: m.movements.emptyTitle, body: m.movements.emptyBody },
};
