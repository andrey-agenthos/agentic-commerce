import { callOperation } from '@commerce/api-client';
import { warehouseBulkDelete, warehouseList } from '@commerce/contracts';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import { warehousesMessages as m } from './messages';
import type { WarehouseRow } from './types';

function idsOf(request: BulkRequest): string[] {
  return request.kind === 'ids' ? [...request.ids] : [];
}

/** The warehouses list of F10 §12.1 on the F25.4 framework. */
export const warehousesList: ListDefinition<WarehouseRow> = {
  resourceKey: 'warehouses',
  operation: warehouseList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/settings/warehouses/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'address.city', label: m.columns.city, type: 'text', default: true },
    { key: 'country', label: m.columns.country, type: 'country', default: true },
    { key: 'click_and_collect_option', label: m.columns.pickup, type: 'text', default: true },
    { key: 'is_active', label: m.columns.active, type: 'boolean', default: true },
    { key: 'is_private', label: m.columns.private, type: 'boolean', default: true },
    {
      key: 'updated_at',
      label: m.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    { key: 'is_active', label: m.filters.active, editor: 'boolean' },
    { key: 'is_private', label: m.filters.private, editor: 'boolean' },
    { key: 'country', label: m.filters.country, editor: 'text', ops: ['eq'] },
  ],
  bulkActions: [
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'warehouses:delete',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, warehouseBulkDelete, { ids: idsOf(request) });
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/settings/warehouses/new`,
    permission: 'warehouses:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/settings/warehouses/new`,
      permission: 'warehouses:write',
    },
  },
};
