import { stockList } from '@commerce/contracts';
import type { ListDefinition } from '../../../shared/list';
import { inventoryMessages as m } from './messages';
import type { StockRow } from './types';

/** The stock list of F10 §12.2 on the F25.4 framework. */
export const stockListDefinition: ListDefinition<StockRow> = {
  resourceKey: 'stock',
  operation: stockList,
  title: m.stock.title,
  resourceName: m.stock.resource,
  countLabel: m.stock.count,
  rowLabel: (row) => row.variant.sku ?? row.variant.id,
  rowHref: (row, base) =>
    `${base}/inventory/movements?search=${encodeURIComponent(row.variant.sku ?? '')}`,
  defaultSort: [{ field: 'sku', direction: 'asc' }],
  columns: [
    { key: 'variant.sku', label: m.stock.column.sku, type: 'link', sortable: true, default: true },
    { key: 'variant.product_name', label: m.stock.column.product, type: 'text', default: true },
    { key: 'warehouse.name', label: m.stock.column.warehouse, type: 'text', default: true },
    {
      key: 'quantity_on_hand',
      label: m.stock.column.onHand,
      type: 'number',
      sortable: true,
      align: 'right',
      default: true,
    },
    {
      key: 'quantity_allocated',
      label: m.stock.column.allocated,
      type: 'number',
      align: 'right',
      default: true,
    },
    {
      key: 'quantity_available',
      label: m.stock.column.available,
      type: 'number',
      sortable: true,
      align: 'right',
      default: true,
    },
    {
      key: 'quantity_sellable',
      label: m.stock.column.sellable,
      type: 'number',
      align: 'right',
      default: true,
    },
    { key: 'bin_location', label: m.stock.column.bin, type: 'text', default: true },
    {
      key: 'last_movement_at',
      label: m.stock.column.lastMovement,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    { key: 'sku', label: m.stock.filter.sku, editor: 'text', ops: ['contains', 'eq'] },
    { key: 'bin_location', label: m.stock.filter.bin, editor: 'text', ops: ['contains'] },
    { key: 'quantity_on_hand', label: m.stock.filter.onHand, editor: 'number_range' },
  ],
  primaryAction: {
    label: m.stock.adjust,
    href: (base) => `${base}/inventory/adjust`,
    permission: 'inventory:adjust',
  },
  emptyState: {
    title: m.stock.emptyTitle,
    body: m.stock.emptyBody,
    cta: {
      label: m.stock.adjust,
      href: (base) => `${base}/inventory/adjust`,
      permission: 'inventory:adjust',
    },
  },
};
