import { STOCK_STATUS_VALUES, stockList } from '@commerce/contracts';
import { createElement } from 'react';
import type { ListDefinition } from '../../../shared/list';
import { BulkStocktake, BulkTransfer } from '../components/stock-bulk';
import { inventoryMessages as m } from './messages';
import { stocktakeMessages } from './stocktake-messages';
import { transferMessages } from './transfer-messages';
import type { StockRow } from './types';

/** The stock list of F10 §12.2 on the F25.4 framework. */
export const stockListDefinition: ListDefinition<StockRow> = {
  resourceKey: 'stock',
  operation: stockList,
  title: m.stock.title,
  resourceName: m.stock.resource,
  countLabel: m.stock.count,
  rowLabel: (row) => row.variant.sku ?? row.variant.id,
  rowHref: (row, base) => `${base}/inventory?item=${row.id}`,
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
  // The stock status is an input of its own, not a predicate.
  filterMapping: (chips) => {
    const status = chips.find((chip) => chip.field === 'stock_status')?.value;
    return {
      filter: chips.filter((chip) => chip.field !== 'stock_status'),
      extra: status === undefined ? {} : { stock_status: [status].flat().map(String) },
    };
  },
  filterFields: [
    {
      key: 'stock_status',
      label: m.stock.filter.status,
      editor: 'multi_select',
      options: STOCK_STATUS_VALUES.map((value) => ({
        value,
        label: m.stock.filter.statuses[value],
      })),
    },
    { key: 'sku', label: m.stock.filter.sku, editor: 'text', ops: ['contains', 'eq'] },
    { key: 'bin_location', label: m.stock.filter.bin, editor: 'text', ops: ['contains'] },
    { key: 'quantity_on_hand', label: m.stock.filter.onHand, editor: 'number_range' },
  ],
  bulkActions: [
    {
      key: 'transfer',
      label: transferMessages.form.selection,
      permission: 'inventory:transfer',
      idsOnly: true,
      dialog: (props) => createElement(BulkTransfer, props),
    },
    {
      key: 'stocktake',
      label: stocktakeMessages.form.selection,
      permission: 'inventory:stocktake',
      idsOnly: true,
      dialog: (props) => createElement(BulkStocktake, props),
    },
  ],
  secondaryActions: [
    {
      label: transferMessages.create,
      href: (base) => `${base}/inventory/transfers?item=new`,
      permission: 'inventory:transfer',
    },
    {
      label: stocktakeMessages.create,
      href: (base) => `${base}/inventory/stocktakes?item=new`,
      permission: 'inventory:stocktake',
    },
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
